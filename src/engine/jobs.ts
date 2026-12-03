/**
 * The jobs of the local engine: how the files of a task are fed to the Rust engine and how its
 * results come back as `Blob`s.
 *
 * Every tool is run the same way (`runSession`): the files go in one at a time, and after each
 * file the results that are due are written - piece by piece, into `Blob`s of the browser, so
 * that neither the engine nor this code ever holds a whole result in memory.
 *
 * Nothing here knows about workers, messages or where the engine modules come from; that is the
 * business of worker.ts. The same code therefore runs in a browser worker and in the test process
 * (tests/engine/conformance.test.ts), against the same modules.
 */
import { EngineError, LOCAL_CODES, engineKindOf, isEngineQuestion, type EngineKind, type EngineModule, type JobAsset, type JobFile, type JobMetrics, type JobOutput, type JobRequest, type JobResult } from "./protocol";

/**
 * What a worker calls of the engine. The module that draws pages is called exactly like the
 * core - both are built from the same bindings (local-engine/crates/wasm/src/bindings.rs) - so
 * the core's declarations stand for both.
 */
export type Core = typeof import("./generated/core");
export type CoreMemory = import("./generated/core").InitOutput;
export type Images = typeof import("./generated/images");
export type ImagesMemory = import("./generated/images").InitOutput;
export type Fonts = typeof import("./generated/fonts");
export type FontsMemory = import("./generated/fonts").InitOutput;
export type Brotli = typeof import("./generated/brotli");
export type BrotliMemory = import("./generated/brotli").InitOutput;
export type Saslprep = typeof import("./generated/saslprep");
export type SaslprepMemory = import("./generated/saslprep").InitOutput;

/** What a job needs from its surroundings. Every module is fetched on first use, and only then. */
export interface JobHost {
  /** The module that runs the job: the core, or the module that draws pages (which holds the core). */
  engine(kind: EngineKind): Promise<{ bindings: Core; memory: CoreMemory }>;
  /** The picture decoders: for a picture that is not a JPEG. */
  images(): Promise<{ bindings: Images; memory: ImagesMemory }>;
  /** Cuts a font file down to the characters a job uses: for text outside the Latin alphabet. */
  fonts(): Promise<{ bindings: Fonts; memory: FontsMemory }>;
  /** The Brotli decoder: for a PDF whose streams are compressed with it. */
  brotli(): Promise<{ bindings: Brotli; memory: BrotliMemory }>;
  /** The full preparation of passwords: for a password beyond plain ASCII. */
  saslprep(): Promise<{ bindings: Saslprep; memory: SaslprepMemory }>;
  /** A font file, by its name in the manifest of the build. */
  fontFile(name: string): Promise<Uint8Array>;
  /** Called with every step the engine reports. */
  progress(fraction: number, message: string): void;
  /** Called often while a long step runs, as a sign of life. */
  alive(): void;
  /** Size of the WebAssembly memories held, in bytes. */
  memoryBytes(): number;
  /** Names of the module files held, and of those fetched since `resetLoadLog`. */
  modules(): string[];
  loadLog(): { milliseconds: number; loaded: string[]; transferBytes: Array<number | null> };
}

type Session = InstanceType<Core["Session"]>;

/**
 * Give back a session that was not finished. After the engine has stopped (a trap), this call
 * fails as well; the error that says why it stopped must be the one that is reported.
 */
function release(session: { free(): void } | null): void {
  try {
    session?.free();
  } catch {
    // The engine has stopped; the first error says why.
  }
}

/** Pieces of this size at most cross into the engine at once; a larger piece would be held twice while it is copied. */
const PIECE = 1024 * 1024;

/**
 * A result is gathered in pieces of this size, each of which is handed to the browser as a `Blob`
 * as soon as it is full. A browser may keep a `Blob` outside the memory of its scripts, so a large
 * result does not have to fit into the worker's memory twice - or at all.
 */
const FOLD = 8 * 1024 * 1024;

interface CipherLog {
  used: "platform" | "engine" | "none";
  streams: number;
  bytes: number;
}

export function isFileReadError(thrown: unknown): boolean {
  const name = (thrown as { name?: string } | null)?.name;
  return name === "NotReadableError" || name === "NotFoundError" || name === "SecurityError";
}

function unreadable(file: { name: string }): EngineError {
  return new EngineError({
    code: LOCAL_CODES.fileUnreadable,
    message: `“${file.name}” could not be read any more. It may have been moved, changed or deleted since you chose it. Choose it again.`,
    detail: { file: file.name },
  });
}

/** Copy a file into the engine piece by piece, so that no second complete copy is held outside it. */
async function readInto(engine: Core, file: { blob: Blob; name: string }, host: JobHost): Promise<InstanceType<Core["InputBuffer"]>> {
  const buffer = new engine.InputBuffer(file.blob.size);
  try {
    if (typeof file.blob.stream === "function") {
      const reader = file.blob.stream().getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        for (let offset = 0; offset < value.length; offset += PIECE) {
          buffer.append(value.subarray(offset, offset + PIECE));
        }
        host.alive();
      }
    } else {
      // A browser without streams of files: the file is read whole and copied in pieces.
      const whole = new Uint8Array(await file.blob.arrayBuffer());
      for (let offset = 0; offset < whole.length; offset += PIECE) {
        buffer.append(whole.subarray(offset, offset + PIECE));
      }
    }
    return buffer;
  } catch (error) {
    release(buffer);
    throw isFileReadError(error) ? unreadable(file) : error;
  }
}

async function readWhole(file: { blob: Blob; name: string }): Promise<Uint8Array> {
  try {
    return new Uint8Array(await file.blob.arrayBuffer());
  } catch (error) {
    throw isFileReadError(error) ? unreadable(file) : error;
  }
}

async function isJpeg(file: { blob: Blob; name: string }): Promise<boolean> {
  let head: Uint8Array;
  try {
    head = new Uint8Array(await file.blob.slice(0, 3).arrayBuffer());
  } catch (error) {
    throw isFileReadError(error) ? unreadable(file) : error;
  }
  return head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
}

/** Whether this environment has the platform's own AES. It needs a secure context (HTTPS or localhost). */
export function hasPlatformCipher(): boolean {
  return typeof crypto !== "undefined" && typeof crypto.subtle?.encrypt === "function";
}

/** A file that is being written by the engine, gathered into `Blob`s. */
class Collector {
  private readonly folded: Blob[] = [];
  private pending: BlobPart[] = [];
  private pendingBytes = 0;

  add(piece: Uint8Array): void {
    this.pending.push(piece as BlobPart);
    this.pendingBytes += piece.length;
    if (this.pendingBytes >= FOLD) {
      this.fold();
    }
  }

  private fold(): void {
    if (this.pending.length > 0) {
      this.folded.push(new Blob(this.pending));
      this.pending = [];
      this.pendingBytes = 0;
    }
  }

  finish(mime: string): Blob {
    this.fold();
    return new Blob(this.folded, { type: mime });
  }
}

/** The key of the platform cipher that was imported last: a file protected with AES-256 uses one key throughout. */
interface KeyCache {
  label: string;
  key: CryptoKey | null;
}

/**
 * Write the result the session has ready. The large streams of a protected file are encrypted
 * here with the platform's AES - many times faster than AES inside WebAssembly - and stay here
 * until the file is written; the engine encrypts everything else while it writes. The file that
 * comes out is the same, whoever encrypted what.
 */
async function writeResult(session: Session, memory: CoreMemory, keys: KeyCache, cipher: CipherLog, host: JobHost): Promise<Blob> {
  const held: Array<Uint8Array | null> = [];
  const count = session.bulkCount();
  for (let index = 0; index < count; index += 1) {
    const raw = session.bulkKey(index);
    const label = raw.join(",");
    if (!keys.key || label !== keys.label) {
      keys.key = await crypto.subtle.importKey("raw", raw as BufferSource, "AES-CBC", false, ["encrypt"]);
      keys.label = label;
    }
    const iv = session.bulkIv(index);
    const length = session.bulkLength(index);
    // A view straight into the engine's memory, valid until the next call into the engine. The
    // platform copies the bytes when `encrypt` is called, before this function goes on.
    const plain = new Uint8Array(memory.memory.buffer, session.bulkPointer(index), length);
    const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv: iv as BufferSource }, keys.key, plain));
    held.push(encrypted);
    // From here on the engine does not hold the content of this stream any more.
    session.bulkTaken(index, encrypted.length);
    cipher.streams += 1;
    cipher.bytes += length;
    host.alive();
  }

  const collector = new Collector();
  session.write(
    (piece: Uint8Array) => {
      collector.add(piece);
    },
    (index: number, length: number) => {
      const stream = held[index];
      if (!stream || stream.length !== length) {
        throw new Error(`The engine asked for encrypted stream ${index} with ${length} bytes, which is not what was made for it.`);
      }
      collector.add(stream);
      held[index] = null;
    },
  );
  host.alive();
  return collector.finish("application/pdf");
}

/** Hand the frames of a picture that is not a JPEG to the session. `refuse` makes the error for a file that is no picture. */
async function pushFrames(session: Session, file: { blob: Blob; name: string }, host: JobHost, refuse: (tooManyPixels: boolean) => unknown): Promise<void> {
  const decoder = (await host.images()).bindings;
  const bytes = await readWhole(file);
  let decoded: import("./generated/images").Decoded;
  try {
    decoded = decoder.decodeImage(bytes);
  } catch (reason) {
    // The decoders answer with one of two words; anything else is a failure of the module.
    if (reason === "unreadable" || reason === "too-many-pixels") {
      throw refuse(reason === "too-many-pixels");
    }
    throw reason;
  }
  try {
    const frames = decoded.frameCount();
    for (let frame = 0; frame < frames; frame += 1) {
      session.pushFrame(decoded.width(frame), decoded.height(frame), decoded.components(frame), decoded.dpiX(frame), decoded.dpiY(frame), decoded.takeSamples(frame), decoded.takeAlpha(frame));
      host.alive();
    }
  } finally {
    decoded.free();
  }
}

/** A picture as one of the files of the job: a JPEG goes in exactly as it is, anything else as pixels. */
async function addPicture(engine: Core, session: Session, file: JobFile, index: number, host: JobHost): Promise<void> {
  if (await isJpeg(file)) {
    // No decoding, no loss, no second module.
    const buffer = await readInto(engine, file, host);
    if (buffer.inspectJpeg() !== "ok") {
      release(buffer);
      throw engine.unreadableImage(file.name, index, false);
    }
    session.add(file.name, buffer, undefined);
    return;
  }
  await pushFrames(session, file, host, (tooManyPixels) => engine.unreadableImage(file.name, index, tooManyPixels));
  session.addFrames(file.name);
}

/** A file that is used, not worked on: today the picture of a watermark. */
async function giveAsset(engine: Core, session: Session, asset: JobAsset, host: JobHost): Promise<void> {
  if (await isJpeg(asset)) {
    const buffer = await readInto(engine, asset, host);
    if (buffer.inspectJpeg() !== "ok") {
      release(buffer);
      throw engine.unusableAsset(asset.key, asset.name);
    }
    session.assetJpeg(asset.key, asset.name, buffer);
    return;
  }
  await pushFrames(session, asset, host, () => engine.unusableAsset(asset.key, asset.name));
  session.assetFrames(asset.key, asset.name);
}

/**
 * Text outside the Latin alphabet: the engine names a font file, and gets it cut down to the
 * characters it asked for - first a font for other alphabets, then one for Chinese, Japanese and
 * Korean, each only if characters are still missing.
 */
async function giveFonts(session: Session, host: JobHost): Promise<void> {
  for (let round = 0; round < 4; round += 1) {
    const wanted = session.fontWanted();
    if (!wanted) {
      return;
    }
    const characters = session.fontCharacters();
    const [module, file] = await Promise.all([host.fonts(), host.fontFile(wanted)]);
    let prepared: Uint8Array;
    try {
      prepared = module.bindings.prepareFont(file, characters, wanted);
    } catch (reason) {
      throw new EngineError({ code: LOCAL_CODES.engineUnavailable, message: "The font for this text could not be used.", detail: { font: wanted, reason: String(reason) } });
    }
    session.font(prepared);
    host.alive();
  }
}

interface Summary {
  outputs: Array<Record<string, unknown>>;
  stats: Record<string, unknown>;
  notes: string[];
}

/** One job from its first file to its last result. */
async function runSession(engine: Core, memory: CoreMemory, job: JobRequest, host: JobHost, cipher: CipherLog): Promise<{ summary: Summary; blobs: Blob[] }> {
  const pictures = job.tool === "jpg-to-pdf" || job.tool === "png-to-pdf";
  const blobs: Blob[] = [];
  const keys: KeyCache = { label: "", key: null };
  let session: Session | null = new engine.Session(job.tool, job.options, job.files.length, job.seed, host.progress);
  try {
    // Without the platform's AES, or when asked, the engine encrypts everything itself.
    const usePlatform = job.cipher !== "engine" && hasPlatformCipher();
    session.setBulkThreshold(usePlatform ? Math.max(0, job.bulkThreshold ?? 64 * 1024) : -1);

    await giveFonts(session, host);
    for (const asset of job.assets ?? []) {
      await giveAsset(engine, session, asset, host);
    }

    const writeWhatIsDue = async (active: Session): Promise<void> => {
      while (active.next()) {
        if (active.currentProtected()) {
          cipher.used = usePlatform ? "platform" : "engine";
        }
        blobs.push(await writeResult(active, memory, keys, cipher, host));
      }
    };
    for (let index = 0; index < job.files.length; index += 1) {
      const file = job.files[index];
      if (pictures) {
        await addPicture(engine, session, file, index, host);
      } else {
        // `add` takes the buffer over, also when it fails.
        session.add(file.name, await readInto(engine, file, host), file.password);
      }
      await writeWhatIsDue(session);
    }
    session.complete();
    await writeWhatIsDue(session);

    const finished = session;
    session = null;
    // `finish` uses the session up, also when it fails.
    return { summary: JSON.parse(finished.finish()) as Summary, blobs };
  } finally {
    release(session);
  }
}

async function answerQuestion(engine: Core, job: JobRequest, host: JobHost): Promise<Record<string, unknown>> {
  if (job.files.length !== 1) {
    throw new EngineError({ code: "INVALID_OPTIONS", message: "One file is asked about at a time.", detail: {} });
  }
  const file = job.files[0];
  const buffer = await readInto(engine, file, host);
  // Both take the buffer over, also when they fail.
  const answer = job.tool === "describe-pdf" ? engine.describePdf(file.name, buffer, file.password) : engine.documentInfo(file.name, buffer, file.password);
  return JSON.parse(answer) as Record<string, unknown>;
}

/**
 * The modules a job turned out to need while it ran: the engine could not know before it read the
 * file (Brotli) or the password (SASLprep). They are fetched, given to the engine, and the job is
 * run again from its first file.
 */
async function giveWanted(engine: Core, wanted: EngineModule[], host: JobHost): Promise<void> {
  for (const name of wanted) {
    if (name === "brotli") {
      const decoder = (await host.brotli()).bindings;
      engine.setBrotliDecoder((data: Uint8Array, limit: number) => decoder.brotliDecode(data, limit));
    } else if (name === "saslprep") {
      const preparer = (await host.saslprep()).bindings;
      engine.setPasswordPreparer((password: string) => preparer.saslprep(password));
    }
  }
}

export async function runJob(job: JobRequest, host: JobHost): Promise<JobResult> {
  const started = performance.now();
  const { bindings: engine, memory } = await host.engine(engineKindOf(job.tool, job.options));
  engine.setMemoryLimit(job.memoryLimit > 0 ? job.memoryLimit : 0);
  engine.resetMemoryPeak();
  const inputBytes = job.files.reduce((sum, file) => sum + file.blob.size, 0);
  // What an earlier job may have left behind is of no interest to this one.
  engine.modulesWanted();

  for (let attempt = 0; ; attempt += 1) {
    const cipher: CipherLog = { used: "none", streams: 0, bytes: 0 };
    let outcome: { summary: Summary; blobs: Blob[] } | null = null;
    let facts: Record<string, unknown> | null = null;
    let failure: { thrown: unknown } | null = null;
    try {
      if (isEngineQuestion(job.tool)) {
        facts = await answerQuestion(engine, job, host);
      } else {
        outcome = await runSession(engine, memory, job, host, cipher);
      }
    } catch (thrown) {
      failure = { thrown };
    }

    // Did the job need a module that was not there? Then what it gave - a result or an error - does not count.
    let wanted: EngineModule[] = [];
    try {
      wanted = engine.modulesWanted().split(",").filter((name): name is EngineModule => name === "brotli" || name === "saslprep");
    } catch {
      // The engine has stopped; what the job threw says why.
    }
    if (wanted.length > 0 && attempt < 2) {
      await giveWanted(engine, wanted, host);
      continue;
    }
    if (failure) {
      throw failure.thrown;
    }

    const metrics = (outputBytes: number): JobMetrics => {
      const log = host.loadLog();
      return {
        milliseconds: performance.now() - started,
        loadMilliseconds: log.milliseconds,
        inputBytes,
        outputBytes,
        enginePeakBytes: engine.memoryPeak(),
        memoryBytes: host.memoryBytes(),
        modulesLoaded: log.loaded,
        modulesLoadedBytes: log.transferBytes,
        modules: host.modules(),
        cipher: cipher.used,
        platformStreams: cipher.streams,
        platformBytes: cipher.bytes,
      };
    };
    if (facts) {
      return { outputs: [], stats: facts, notes: [], metrics: metrics(0) };
    }

    const { summary, blobs } = outcome as { summary: Summary; blobs: Blob[] };
    if (summary.outputs.length !== blobs.length) {
      throw new Error(`The engine reports ${summary.outputs.length} files and wrote ${blobs.length}.`);
    }
    const outputs: JobOutput[] = summary.outputs.map((entry, index) => {
      const { name, mime, size, ...rest } = entry;
      const written = blobs[index];
      if (written.size !== Number(size)) {
        throw new Error(`The file “${String(name)}” came out of the engine with ${written.size} bytes instead of ${String(size)}.`);
      }
      const blob = written.type === String(mime) ? written : written.slice(0, written.size, String(mime));
      return { name: String(name), mime: String(mime), size: Number(size), blob, facts: rest };
    });
    return { outputs, stats: summary.stats, notes: summary.notes, metrics: metrics(outputs.reduce((sum, output) => sum + output.size, 0)) };
  }
}
