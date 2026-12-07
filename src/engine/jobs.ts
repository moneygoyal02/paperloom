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
import { arrangeForWeb, type TextReader } from "./helpers";
import { ocrLanguageOf, type OcrLanguage } from "./languages";
import { answerAboutDocument, runOfficeJob, type OfficeConverter } from "./office";
import { CERTIFICATE, bringsCertificate, runMarkJob } from "./sign";
import { runSlidesJob } from "./slides";
import { runLinearizeJob } from "./web-view";
import { BOOK_TOOL, EngineError, LOCAL_CODES, engineKindOf, isEngineQuestion, isOfficeTool, isSwitchedOn, type EngineKind, type JobAsset, type JobFile, type JobMetrics, type JobOutput, type JobRequest, type JobResult, type WantedModule } from "./protocol";

/**
 * What a worker calls of the engine. The two modules that hold more tools than the core are
 * called exactly like the core - all three are built from the same bindings
 * (local-engine/crates/wasm/src/bindings.rs) - so the core's declarations stand for all of them.
 * What only those two can be asked is declared by `Edit`.
 */
export type Core = typeof import("./generated/core");
export type CoreMemory = import("./generated/core").InitOutput;
export type Edit = typeof import("./generated/edit");
/** What only the module that draws pages can be given: the reader of scanned pages. */
export type Render = typeof import("./generated/render");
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
  /** The module that runs the job: the core, or one of the three that hold more tools besides it. */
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
  /** The reader of scanned pages (Tesseract, a helper from other authors), with what it has learned about a language: for a page without text of its own. */
  textReader(language: OcrLanguage): Promise<TextReader>;
  /** The reader failed: it must not be used again, and the next job that needs one gets a new one. */
  dropTextReader(): void;
  /** qpdf (a helper from other authors), compiled: for a file that is to be arranged for fast web view. */
  qpdf(): Promise<WebAssembly.Module>;
  /** The Office module (a converter from another author) with its fonts, started: for a Word, Excel or PowerPoint document. */
  office(): Promise<OfficeConverter>;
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
 * What a digital signature adds to a file: the signature with the certificates it brings - twice
 * their size, written out as text - and a few small objects around it. A certificate with the
 * chain of its issuers is a few kilobytes; this is room for the longest chains there are.
 */
const SIGNATURE_ROOM = 96 * 1024;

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

/**
 * Copy a file into the engine piece by piece, so that no second complete copy is held outside it.
 * `room` is what the engine may add to the file where it holds it: with that much room to spare,
 * the file does not have to move for it.
 */
async function readInto(engine: Core, file: { blob: Blob; name: string }, host: JobHost, room = 0): Promise<InstanceType<Core["InputBuffer"]>> {
  const buffer = new engine.InputBuffer(file.blob.size + room);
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

/**
 * The most pixels one picture that is not a JPEG may have on this device. Unpacked, a pixel
 * takes up to four bytes, and packed again for the PDF it can take nearly as much once more
 * (measured: docs/14-phase-3b-verification.md, "Memory"). A picture that would need more than
 * the device may give is refused before any of it is unpacked. Zero leaves the limit of the
 * decoders alone, which is for a job without a memory limit.
 */
export function mostPixels(memoryLimit: number): number {
  return memoryLimit > 0 ? Math.floor(memoryLimit / 8) : 0;
}

/**
 * Hand the frames of a picture that is not a JPEG to the session. `refuse` makes the error for a
 * file that cannot be used; where it makes none, such a file hands over no frames, and whoever
 * takes the picture finds none.
 */
async function pushFrames(session: Session, file: { blob: Blob; name: string }, host: JobHost, most: number, refuse: (tooManyPixels: boolean) => unknown): Promise<void> {
  const decoder = (await host.images()).bindings;
  const bytes = await readWhole(file);
  let decoded: import("./generated/images").Decoded;
  try {
    decoded = decoder.decodeImage(bytes, most);
  } catch (reason) {
    // The decoders answer with one of two words; anything else is a failure of the module.
    if (reason === "unreadable" || reason === "too-many-pixels") {
      const refusal = refuse(reason === "too-many-pixels");
      if (refusal === null || refusal === undefined) {
        return;
      }
      throw refusal;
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
async function addPicture(engine: Core, session: Session, file: JobFile, index: number, host: JobHost, most: number): Promise<void> {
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
  await pushFrames(session, file, host, most, (tooManyPixels) => engine.unreadableImage(file.name, index, tooManyPixels));
  session.addFrames(file.name);
}

/**
 * A file that is used, not worked on: the picture of a watermark, a picture that is placed on a
 * page. A file that is no picture is handed over all the same - a JPEG as it is, anything else
 * without frames - and the tool it was given to refuses it in its own words. A picture with more
 * pixels than this device can unpack is refused here, in the words of the engine.
 *
 * `asItIs` is for the one file that is no picture and is not meant to be one: the certificate
 * of a signer. It goes in as the file it is, by the way a JPEG takes, and nothing looks into it
 * on the way.
 */
async function giveAsset(engine: Core, session: Session, asset: JobAsset, host: JobHost, most: number, asItIs = false): Promise<void> {
  if (asItIs || (await isJpeg(asset))) {
    // `assetJpeg` takes the buffer over, also when it fails.
    session.assetJpeg(asset.key, asset.name, await readInto(engine, asset, host));
    return;
  }
  await pushFrames(session, asset, host, most, (tooManyPixels) => (tooManyPixels ? engine.unreadableImage(asset.name, 0, true) : null));
  session.assetFrames(asset.key, asset.name);
}

/** A picture inside a job is at most this large; a larger one is to be handed in as a file. */
const MAX_INLINE_BYTES = 8 * 1024 * 1024;
/** The data URL of a picture: its file, written out as text. */
const INLINE_PICTURE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,(.+)$/s;
/** The name such a picture has in answers: it has no file name. */
const INLINE_NAME = "image";

/** A picture that was taken out of the description of a job: its file, or why there is none. */
interface InlinePicture {
  key: string;
  bytes: Uint8Array | null;
  failure: EngineError | null;
}

/**
 * Read a file written in base 64. Characters that are not part of the writing are passed over;
 * a text that cannot be a whole file gives nothing. (The same rules as the native program:
 * local-engine/crates/edit/src/inline.rs.)
 */
export function decodeBase64(text: string): Uint8Array | null {
  const bytes = new Uint8Array(Math.floor(text.length / 4) * 3 + 3);
  let length = 0;
  let held = 0;
  let count = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    let six: number;
    if (code >= 65 && code <= 90) {
      six = code - 65;
    } else if (code >= 97 && code <= 122) {
      six = code - 71;
    } else if (code >= 48 && code <= 57) {
      six = code + 4;
    } else if (code === 43) {
      six = 62;
    } else if (code === 47) {
      six = 63;
    } else {
      continue;
    }
    held = (held << 6) | six;
    count += 1;
    if (count === 4) {
      bytes[length] = (held >> 16) & 0xff;
      bytes[length + 1] = (held >> 8) & 0xff;
      bytes[length + 2] = held & 0xff;
      length += 3;
      held = 0;
      count = 0;
    }
  }
  if (count === 1) {
    // One character more than whole groups of four cannot be the end of a file.
    return null;
  }
  if (count === 2) {
    bytes[length] = (held >> 4) & 0xff;
    length += 1;
  } else if (count === 3) {
    bytes[length] = (held >> 10) & 0xff;
    bytes[length + 1] = (held >> 2) & 0xff;
    length += 2;
  }
  return bytes.subarray(0, length);
}

/** What the engine takes for "given": nothing, an empty text, zero and "no" are not. */
function isGiven(value: unknown): boolean {
  if (value === null || value === undefined) {
    return false;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return value !== 0;
  }
  if (typeof value === "string") {
    return value !== "";
  }
  return Array.isArray(value) ? value.length > 0 : typeof value === "object" && Object.keys(value).length > 0;
}

/**
 * Take the pictures out of the elements of a job. A signature that was drawn in the browser
 * comes inside its element, as a data URL; the engine takes pictures one way only - as files
 * handed in beside the job, by a name. So every such picture gets a name here, its element names
 * it (`asset`), and the same picture carried by several elements is taken once.
 */
export function takeInlinePictures(options: Record<string, unknown>): { options: Record<string, unknown>; pictures: InlinePicture[] } {
  const elements = options.elements;
  if (!Array.isArray(elements)) {
    return { options, pictures: [] };
  }
  const isElement = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
  const names = new Set<string>(elements.filter(isElement).map((element) => (isGiven(element.asset) ? String(element.asset) : "")));
  const taken = new Map<string, InlinePicture>();
  const changed = elements.map((element: unknown) => {
    if (!isElement(element) || element.type !== "image" || isGiven(element.asset) || typeof element.dataUrl !== "string") {
      return element;
    }
    const file = INLINE_PICTURE.exec(element.dataUrl)?.[1];
    if (!file) {
      // Not a picture: the tool finds the element without one, and says so.
      return element;
    }
    let picture = taken.get(element.dataUrl);
    if (!picture) {
      let number = 1;
      while (names.has(`inline-${number}`)) {
        number += 1;
      }
      names.add(`inline-${number}`);
      picture = { key: `inline-${number}`, bytes: null, failure: null };
      if (file.length > Math.floor((MAX_INLINE_BYTES * 4) / 3) + 16) {
        picture.failure = new EngineError({ code: "LIMIT_EXCEEDED", message: "An inline image is too large. Upload it as a file instead.", detail: {} });
      } else {
        picture.bytes = decodeBase64(file);
        if (!picture.bytes) {
          picture.failure = new EngineError({ code: "INVALID_OPTIONS", message: "An image element contains invalid image data.", detail: {} });
        }
      }
      taken.set(element.dataUrl, picture);
    }
    const { dataUrl: _dataUrl, asset: _asset, ...rest } = element;
    return { ...rest, asset: picture.key };
  });
  return taken.size > 0 ? { options: { ...options, elements: changed }, pictures: [...taken.values()] } : { options, pictures: [] };
}

/**
 * Text outside the Latin alphabet: the engine names a font file, and gets it cut down to the
 * characters it asked for - first a font for other alphabets, then one for Chinese, Japanese and
 * Korean, each only if characters are still missing. A job that writes in several faces asks
 * for each of them: twelve faces, two files each, are the most there can be.
 */
async function giveFonts(session: Session, host: JobHost): Promise<void> {
  for (let round = 0; round < 32; round += 1) {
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

/**
 * Lets whoever asked for a job look at each of its files as soon as it is written, and say
 * whether the file is kept. One that is not kept is let go at once: it stands in the result with
 * its name, its size and what is said of it, and with nothing in it. (slides.ts asks for the
 * pictures of pages, and does not hold on to a picture it is going to ask for again in another
 * format.) A job that is run again from its first file - because it turned out to need another
 * module - asks again about every file.
 */
export type Keeps = (file: Blob, index: number) => boolean | Promise<boolean>;

/** What stands in the place of a file that was not kept. */
const NOT_KEPT = new Blob([]);

/** One job from its first file to its last result. */
async function runSession(engine: Core, memory: CoreMemory, job: JobRequest, host: JobHost, cipher: CipherLog, keeps?: Keeps): Promise<{ summary: Summary; blobs: Blob[] }> {
  const pictures = job.tool === "jpg-to-pdf" || job.tool === "png-to-pdf";
  const blobs: Blob[] = [];
  const keys: KeyCache = { label: "", key: null };
  // The engine checks the job before it sees any of its pictures; so the pictures that came
  // inside the job are taken out of it first, and handed in when the engine has taken the job.
  const { options, pictures: inline } = takeInlinePictures(job.options);
  let session: Session | null = new engine.Session(job.tool, options, job.files.length, job.seed, host.progress);
  try {
    // Without the platform's AES, or when asked, the engine encrypts everything itself.
    const usePlatform = job.cipher !== "engine" && hasPlatformCipher();
    session.setBulkThreshold(usePlatform ? Math.max(0, job.bulkThreshold ?? 64 * 1024) : -1);

    const most = mostPixels(job.memoryLimit);
    await giveFonts(session, host);
    for (const asset of job.assets ?? []) {
      await giveAsset(engine, session, asset, host, most, job.tool === "sign-pdf" && asset.key === CERTIFICATE);
    }
    for (const picture of inline) {
      if (!picture.bytes) {
        throw picture.failure;
      }
      await giveAsset(engine, session, { key: picture.key, blob: new Blob([picture.bytes as BlobPart]), name: INLINE_NAME }, host, most);
    }

    const writeWhatIsDue = async (active: Session): Promise<void> => {
      while (active.next()) {
        if (active.currentProtected()) {
          cipher.used = usePlatform ? "platform" : "engine";
        }
        const written = await writeResult(active, memory, keys, cipher, host);
        blobs.push(!keeps || (await keeps(written, blobs.length)) ? written : NOT_KEPT);
      }
    };
    for (let index = 0; index < job.files.length; index += 1) {
      const file = job.files[index];
      if (pictures) {
        await addPicture(engine, session, file, index, host, most);
      } else {
        // `add` takes the buffer over, also when it fails. A file that is signed as it came
        // grows by its signature where it lies: it is given the room for that from the start.
        session.add(file.name, await readInto(engine, file, host, job.tool === "sign-pdf" ? SIGNATURE_ROOM : 0), file.password);
      }
      // A tool that learns from the file which characters it has to write asks for their font now.
      await giveFonts(session, host);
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

async function answerQuestion(engine: Core, memory: CoreMemory, job: JobRequest, host: JobHost): Promise<Record<string, unknown>> {
  if (job.files.length !== 1) {
    throw new EngineError({ code: "INVALID_OPTIONS", message: "One file is asked about at a time.", detail: {} });
  }
  if (job.tool === "find-text") {
    // Where a text stands is found the way a tool works - page after page, with progress - only
    // that no file comes of it: the answer is what the job says at its end.
    const { summary } = await runSession(engine, memory, job, host, { used: "none", streams: 0, bytes: 0 });
    return summary.stats;
  }
  const file = job.files[0];
  const buffer = await readInto(engine, file, host);
  // Each of them takes the buffer over, also when it fails.
  const answer =
    job.tool === "describe-pdf"
      ? engine.describePdf(file.name, buffer, file.password)
      : job.tool === "document-info"
        ? engine.documentInfo(file.name, buffer, file.password)
        : // The question about a form goes to a module that knows forms (`engineKindOf`).
          (engine as unknown as Edit).formFields(file.name, buffer, file.password);
  return JSON.parse(answer) as Record<string, unknown>;
}

/**
 * The reader of scanned pages, as this worker has it. The engine is given a function once and
 * calls it in the middle of a job, without waiting: so the reader has to be there before the
 * job starts, and has to give its signs of life to the job that is running now.
 */
const scans: { host: JobHost | null; reader: TextReader | null; language: string | null; given: boolean } = { host: null, reader: null, language: null, given: false };

/** The text of the picture of a page, for the engine. */
function readPage(pixels: Uint8Array, width: number, height: number, dpi: number): string {
  const { host, reader } = scans;
  if (!host || !reader) {
    throw new Error("no reader of scanned pages");
  }
  try {
    return reader.read(pixels, width, height, dpi, () => host.alive());
  } catch (thrown) {
    // A reader that stopped in the middle of a page is in no state to read another one.
    scans.reader = null;
    host.dropTextReader();
    throw thrown;
  }
}

/**
 * The modules a job turned out to need while it ran: the engine could not know before it read the
 * file (Brotli), the password (SASLprep) or a page without text (the reader of scanned pages).
 * They are fetched, given to the engine, and the job is run again from its first file.
 */
async function giveWanted(engine: Core, wanted: WantedModule[], host: JobHost, language: OcrLanguage): Promise<void> {
  for (const name of wanted) {
    if (name === "brotli") {
      const decoder = (await host.brotli()).bindings;
      engine.setBrotliDecoder((data: Uint8Array, limit: number) => decoder.brotliDecode(data, limit));
    } else if (name === "saslprep") {
      const preparer = (await host.saslprep()).bindings;
      engine.setPasswordPreparer((password: string) => preparer.saslprep(password));
    } else if (name === "ocr") {
      scans.reader = await host.textReader(language);
      scans.language = language.code;
      // Asked for by the module that draws pages only, which is the module that can take it.
      (engine as unknown as Render).setTextReader(readPage);
      scans.given = true;
    }
  }
}

/**
 * Fast web view is not the engine's work but qpdf's: the file the engine wrote goes through
 * qpdf, and what the job says about its size is brought up to date.
 */
async function arrangeResult(outcome: { summary: Summary; blobs: Blob[] }, job: JobRequest, host: JobHost, cipher: CipherLog): Promise<void> {
  const written = outcome.blobs[0];
  const record = outcome.summary.outputs[0];
  if (!written || !record) {
    return;
  }
  host.progress(0.9, "Arranging for fast web view");
  const compiled = await host.qpdf();
  host.alive();
  // A file that was written protected cannot get an identifier made from its content.
  const arranged = await arrangeForWeb(compiled, written, job.files[0]?.password, cipher.used === "none");
  outcome.blobs[0] = arranged;
  record.size = arranged.size;
  const stats = outcome.summary.stats;
  const original = Number(stats.originalSize);
  if ("outputSize" in stats) {
    stats.outputSize = arranged.size;
  }
  if ("savedPercent" in stats && original > 0) {
    stats.savedPercent = Math.round(Math.max(0, ((original - arranged.size) * 100) / original) * 10) / 10;
  }
  host.progress(1, "Done");
}

/**
 * The reader of e-books is a script of its own: it holds a reader of web pages, one of style
 * sheets and a writer of Word documents, which no other tool needs. A task of EPUB to PDF fetches
 * it, and the question about a book; nothing else does.
 */
const bookReader = (): Promise<typeof import("./book")> => import("./book");

export async function runJob(job: JobRequest, host: JobHost, keeps?: Keeps): Promise<JobResult> {
  // Office documents are the work of a module of their own (office.ts). Nothing of the engine is
  // fetched for them - and nothing at all for the question about what a document holds.
  if (isOfficeTool(job.tool)) {
    return runOfficeJob(job, host);
  }
  // An e-book is read and written as a Word document here (book.ts); the same module sets its pages.
  if (job.tool === BOOK_TOOL) {
    return (await bookReader()).runBookJob(job, host);
  }
  if (job.tool === "describe-document") {
    return job.options.tool === BOOK_TOOL ? answerAboutDocument(job, host, (await bookReader()).describeBook) : answerAboutDocument(job, host);
  }
  // Linearize PDF is the work of qpdf alone: no module of the engine is fetched for it.
  if (job.tool === "linearize-pdf") {
    return runLinearizeJob(job, host);
  }
  // PDF to PowerPoint asks the engine for the pictures of the pages - jobs of their own, run
  // here like any other - and puts them into a presentation itself (slides.ts).
  if (job.tool === "pdf-to-powerpoint") {
    return runSlidesJob(job, host, (inner, progress, innerKeeps) => runJob(inner, { ...host, progress }, innerKeeps));
  }
  // Sign PDF without a certificate is a mark on a page: a job of the editor, in the editor's
  // module, said in the words of Sign PDF (sign.ts). With a certificate it is the work of the
  // module that signs, which no other job fetches.
  if (job.tool === "sign-pdf" && !bringsCertificate(job)) {
    return runMarkJob(job, () => host.alive(), (inner) => runJob(inner, host, keeps));
  }
  const started = performance.now();
  // The language scanned pages are read in. One this build has no data for is refused here,
  // before the engine is fetched and before a file is opened.
  const language = ocrLanguageOf(job.tool === "pdf-to-txt" && isSwitchedOn(job.options.ocr) ? job.options : {});
  const { bindings: engine, memory } = await host.engine(job.tool === "sign-pdf" ? "sign" : engineKindOf(job.tool, job.options));
  engine.setMemoryLimit(job.memoryLimit > 0 ? job.memoryLimit : 0);
  engine.resetMemoryPeak();
  const inputBytes = job.files.reduce((sum, file) => sum + file.blob.size, 0);
  // What an earlier job may have left behind is of no interest to this one.
  engine.modulesWanted();
  scans.host = host;
  if (scans.given && (!scans.reader || scans.language !== language.code) && job.tool === "pdf-to-txt" && isSwitchedOn(job.options.ocr)) {
    // The engine of this worker has been given the reader, and the reader has failed since -
    // or it reads another language than this job asks for.
    scans.reader = await host.textReader(language);
    scans.language = language.code;
  }

  for (let attempt = 0; ; attempt += 1) {
    const cipher: CipherLog = { used: "none", streams: 0, bytes: 0 };
    let outcome: { summary: Summary; blobs: Blob[] } | null = null;
    let facts: Record<string, unknown> | null = null;
    let failure: { thrown: unknown } | null = null;
    try {
      if (isEngineQuestion(job.tool)) {
        facts = await answerQuestion(engine, memory, job, host);
      } else {
        outcome = await runSession(engine, memory, job, host, cipher, keeps);
      }
    } catch (thrown) {
      failure = { thrown };
    }

    // Did the job need a module that was not there? Then what it gave - a result or an error - does not count.
    let wanted: WantedModule[] = [];
    try {
      wanted = engine.modulesWanted().split(",").filter((name): name is WantedModule => name === "brotli" || name === "saslprep" || name === "ocr");
    } catch {
      // The engine has stopped; what the job threw says why.
    }
    // A job can turn out to need each of the three once.
    if (wanted.length > 0 && attempt < 3) {
      await giveWanted(engine, wanted, host, language);
      continue;
    }
    if (failure) {
      throw failure.thrown;
    }
    if (outcome && job.tool === "optimize-pdf" && isSwitchedOn(job.options.linearize)) {
      await arrangeResult(outcome, job, host, cipher);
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
      if (written !== NOT_KEPT && written.size !== Number(size)) {
        throw new Error(`The file “${String(name)}” came out of the engine with ${written.size} bytes instead of ${String(size)}.`);
      }
      const blob = written === NOT_KEPT || written.type === String(mime) ? written : written.slice(0, written.size, String(mime));
      return { name: String(name), mime: String(mime), size: Number(size), blob, facts: rest };
    });
    return { outputs, stats: summary.stats, notes: summary.notes, metrics: metrics(outputs.reduce((sum, output) => sum + output.size, 0)) };
  }
}
