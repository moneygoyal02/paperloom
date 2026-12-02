/**
 * The jobs of the local engine: how the files of a task are fed to the Rust engine and how its
 * results come back as `Blob`s.
 *
 * Nothing here knows about workers, messages or where the engine modules come from; that is the
 * business of worker.ts. The same code therefore runs in a browser worker and in the test process
 * (tests/engine/conformance.test.ts), against the same modules.
 */
import { EngineError, LOCAL_CODES, type JobFile, type JobMetrics, type JobOutput, type JobRequest, type JobResult } from "./protocol";

export type Core = typeof import("./generated/core");
export type CoreMemory = import("./generated/core").InitOutput;
export type Images = typeof import("./generated/images");
export type ImagesMemory = import("./generated/images").InitOutput;

/** What a job needs from its surroundings. */
export interface JobHost {
  /** The core module, fetched on first use. */
  core(): Promise<{ bindings: Core; memory: CoreMemory }>;
  /** The picture decoders, fetched on first use. */
  images(): Promise<{ bindings: Images; memory: ImagesMemory }>;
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

interface Outcome {
  summary(): string;
  takeOutput(index: number): Uint8Array;
  free(): void;
}

/** A finished job, and the files that were taken out of the engine while it ran. */
interface Finished {
  outcome: Outcome;
  early: Uint8Array[];
}

/** A session that finishes its files one by one. */
interface FileByFile {
  finishedCount(): number;
  takeFinished(): Uint8Array;
}

/**
 * Take a file out of the engine as soon as it is finished. A task with twenty files then never
 * holds twenty results in the engine's memory, only the one it is working on.
 */
function takeFinishedFiles(session: FileByFile, early: Uint8Array[]): void {
  while (early.length < session.finishedCount()) {
    early.push(session.takeFinished());
  }
}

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

interface CipherLog {
  used: "platform" | "engine" | "none";
  streams: number;
  bytes: number;
}

export function isFileReadError(thrown: unknown): boolean {
  const name = (thrown as { name?: string } | null)?.name;
  return name === "NotReadableError" || name === "NotFoundError" || name === "SecurityError";
}

function unreadable(file: JobFile): EngineError {
  return new EngineError({
    code: LOCAL_CODES.fileUnreadable,
    message: `“${file.name}” could not be read any more. It may have been moved, changed or deleted since you chose it. Choose it again.`,
    detail: { file: file.name },
  });
}

/** Copy a file into the engine piece by piece, so that no second complete copy is held outside it. */
async function readInto(engine: Core, file: JobFile, host: JobHost): Promise<InstanceType<Core["InputBuffer"]>> {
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
    if (isFileReadError(error)) {
      buffer.free();
      throw unreadable(file);
    }
    throw error;
  }
}

async function runMerge(engine: Core, job: JobRequest, host: JobHost): Promise<Finished> {
  let session: InstanceType<Core["MergeSession"]> | null = new engine.MergeSession(job.options, job.files.length, job.seed, host.progress);
  try {
    for (const file of job.files) {
      // `add` takes the buffer over, also when it fails.
      session.add(file.name, await readInto(engine, file, host), file.password);
    }
    const finished = session;
    session = null;
    return { outcome: finished.finish(), early: [] };
  } finally {
    release(session);
  }
}

/** Whether this environment has the platform's own AES. It needs a secure context (HTTPS or localhost). */
export function hasPlatformCipher(): boolean {
  return typeof crypto !== "undefined" && typeof crypto.subtle?.encrypt === "function";
}

async function runProtect(engine: Core, memory: CoreMemory, job: JobRequest, host: JobHost, cipher: CipherLog): Promise<Finished> {
  // The platform's AES is many times faster than AES inside WebAssembly. Without it, or when
  // asked, the engine encrypts everything itself; the file that comes out is the same.
  const usePlatform = job.cipher !== "engine" && hasPlatformCipher();
  const threshold = usePlatform ? Math.max(0, job.bulkThreshold ?? 64 * 1024) : -1;
  cipher.used = usePlatform ? "platform" : "engine";
  // Protecting with AES-256 uses one key for the whole file; the imported key is kept for it.
  let keyLabel = "";
  let key: CryptoKey | null = null;
  const early: Uint8Array[] = [];
  let session: InstanceType<Core["ProtectSession"]> | null = new engine.ProtectSession(job.options, job.files.length, job.seed, host.progress);
  try {
    for (const file of job.files) {
      session.prepare(file.name, await readInto(engine, file, host), file.password, threshold);
      const count = session.bulkCount();
      for (let index = 0; index < count; index += 1) {
        const raw = session.bulkKey(index);
        const label = raw.join(",");
        if (!key || label !== keyLabel) {
          key = await crypto.subtle.importKey("raw", raw as BufferSource, "AES-CBC", false, ["encrypt"]);
          keyLabel = label;
        }
        const iv = session.bulkIv(index);
        const length = session.bulkLength(index);
        // A view straight into the engine's memory, valid until the next call into the engine. The
        // platform copies the bytes when `encrypt` is called, before this function goes on.
        const plain = new Uint8Array(memory.memory.buffer, session.bulkPointer(index), length);
        const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv: iv as BufferSource }, key, plain));
        session.bulkStore(index, encrypted);
        cipher.streams += 1;
        cipher.bytes += length;
        host.alive();
      }
      session.finishFile();
      takeFinishedFiles(session, early);
    }
    const finished = session;
    session = null;
    return { outcome: finished.finish(), early };
  } finally {
    release(session);
  }
}

function isJpeg(head: Uint8Array): boolean {
  return head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
}

async function runImages(engine: Core, job: JobRequest, host: JobHost): Promise<Finished> {
  const early: Uint8Array[] = [];
  let session: InstanceType<Core["ImagesSession"]> | null = new engine.ImagesSession(job.options, job.files.length, job.seed, host.progress);
  try {
    for (let index = 0; index < job.files.length; index += 1) {
      const file = job.files[index];
      let head: Uint8Array;
      try {
        head = new Uint8Array(await file.blob.slice(0, 3).arrayBuffer());
      } catch (error) {
        throw isFileReadError(error) ? unreadable(file) : error;
      }
      if (isJpeg(head)) {
        // A JPEG goes into the PDF exactly as it is: no decoding, no loss, no second module.
        const buffer = await readInto(engine, file, host);
        if (buffer.inspectJpeg() !== "ok") {
          buffer.free();
          throw engine.unreadableImage(file.name, index, false);
        }
        session.addJpeg(file.name, buffer);
        takeFinishedFiles(session, early);
        continue;
      }
      const decoder = (await host.images()).bindings;
      let bytes: Uint8Array;
      try {
        bytes = new Uint8Array(await file.blob.arrayBuffer());
      } catch (error) {
        throw isFileReadError(error) ? unreadable(file) : error;
      }
      let decoded: import("./generated/images").Decoded;
      try {
        decoded = decoder.decodeImage(bytes);
      } catch (reason) {
        // The decoders answer with one of two words; anything else is a failure of the module.
        if (reason === "unreadable" || reason === "too-many-pixels") {
          throw engine.unreadableImage(file.name, index, reason === "too-many-pixels");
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
      session.addFrames(file.name);
      takeFinishedFiles(session, early);
    }
    const finished = session;
    session = null;
    return { outcome: finished.finish(), early };
  } finally {
    release(session);
  }
}

export async function runJob(job: JobRequest, host: JobHost): Promise<JobResult> {
  const started = performance.now();
  const { bindings: engine, memory } = await host.core();
  engine.setMemoryLimit(job.memoryLimit > 0 ? job.memoryLimit : 0);
  engine.resetMemoryPeak();
  const cipher: CipherLog = { used: "none", streams: 0, bytes: 0 };
  const inputBytes = job.files.reduce((sum, file) => sum + file.blob.size, 0);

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

  if (job.tool === "describe-pdf") {
    if (job.files.length !== 1) {
      throw new EngineError({ code: "INVALID_OPTIONS", message: "One file is described at a time.", detail: {} });
    }
    const file = job.files[0];
    const facts = JSON.parse(engine.describePdf(file.name, await readInto(engine, file, host), file.password)) as Record<string, unknown>;
    return { outputs: [], stats: facts, notes: [], metrics: metrics(0) };
  }

  let finished: Finished;
  if (job.tool === "merge-pdf") {
    finished = await runMerge(engine, job, host);
  } else if (job.tool === "protect-pdf") {
    finished = await runProtect(engine, memory, job, host, cipher);
  } else if (job.tool === "jpg-to-pdf" || job.tool === "png-to-pdf") {
    finished = await runImages(engine, job, host);
  } else {
    throw new EngineError({ code: "INVALID_OPTIONS", message: `The tool “${String(job.tool)}” is not part of the local engine.`, detail: {} });
  }

  const { outcome, early } = finished;
  try {
    const summary = JSON.parse(outcome.summary()) as { outputs: Array<Record<string, unknown>>; stats: Record<string, unknown>; notes: string[] };
    const outputs: JobOutput[] = summary.outputs.map((entry, index) => {
      const { name, mime, size, ...facts } = entry;
      // The bytes leave the engine's memory here (or did, while the job ran) and live on as a Blob of the browser.
      const bytes = index < early.length ? early[index] : outcome.takeOutput(index);
      const blob = new Blob([bytes as BlobPart], { type: String(mime) });
      if (blob.size !== Number(size)) {
        throw new Error(`The file “${String(name)}” came out of the engine with ${blob.size} bytes instead of ${String(size)}.`);
      }
      return { name: String(name), mime: String(mime), size: Number(size), blob, facts };
    });
    return { outputs, stats: summary.stats, notes: summary.notes, metrics: metrics(outputs.reduce((sum, output) => sum + output.size, 0)) };
  } finally {
    release(outcome);
  }
}
