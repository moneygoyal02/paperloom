/**
 * The two helpers from other authors, as a job uses them.
 *
 * The engine is this project's Rust code. Two things it leaves to programs that exist and are
 * good at them (docs/08-local-processing-plan.md): Tesseract recognises the text of scanned
 * pages, and qpdf arranges a PDF for fast web view. Both are C++ programs compiled to
 * WebAssembly by their packagers; their JavaScript sides are in ./generated, cut down to what is
 * used here (scripts/vendor-helpers.mjs).
 *
 * Like jobs.ts, nothing here knows where files come from: whoever calls hands in the compiled
 * program. A browser fetches a helper only when a job needs it - the reader of scanned pages
 * with the first page that has no text of its own, qpdf with the first file that is to be
 * arranged for fast web view.
 */
import { EngineError } from "./protocol";

/** Reads the text of pages that are pictures. One per worker; it is used for every page. */
export interface TextReader {
  /**
   * The text of the picture of a page: `pixels` holds four bytes for every pixel and may be a
   * view into the memory of the engine - it is copied before anything else is done. `alive` is
   * called while the reading goes on, which takes seconds.
   */
  read(pixels: Uint8Array, width: number, height: number, dpi: number, alive: () => void): string;
  /** The size of the reader's memory, in bytes. It grows and never shrinks. */
  memoryBytes(): number;
  /** Give back what the reader holds. */
  end(): void;
}

/**
 * Start Tesseract with what it has learned about English. `program(fast)` gives the compiled
 * program - the build with SIMD instructions where the browser has them, the plain one
 * otherwise - and `language()` the language data.
 */
export async function startTextReader(program: (fast: boolean) => Promise<WebAssembly.Module>, language: () => Promise<Uint8Array>): Promise<TextReader> {
  const tesseract = await import("./generated/tesseract");
  const [compiled, learned] = await Promise.all([program(tesseract.supportsFastBuild()), language()]);
  const { engine, memoryBytes } = await tesseract.createOCREngine(compiled);
  engine.loadModel(learned);
  return {
    read(pixels, width, height, dpi, alive) {
      // Told the resolution, Tesseract does not have to guess the size of the letters.
      engine.setVariable("user_defined_dpi", String(Math.round(dpi)));
      engine.loadImage({ data: pixels, width, height });
      try {
        return engine.getText(() => alive());
      } finally {
        engine.clearImage();
      }
    },
    memoryBytes,
    end() {
      engine.destroy();
    },
  };
}

/** The exit codes of qpdf with which it has written its result: all went well, or it had something to remark. */
const QPDF_WROTE = [0, 3];

/** The result leaves qpdf's file system in pieces of this size, each handed to the browser as a `Blob` at once. */
const PIECE = 8 * 1024 * 1024;

/**
 * A PDF arranged for fast web view ("linearized"): a reader that fetches it from a web server
 * can show the first page before the rest has arrived. `compiled` is qpdf; `password` opens a
 * file that is protected, which stays protected exactly as it was.
 *
 * `reproducible` asks for a file that is the same, byte for byte, every time: its identifier is
 * then made from its content instead of from the time of day. qpdf cannot do that for a file it
 * writes protected.
 *
 * qpdf itself needs little memory - 16 MB for a file of 61 MB - but it reads and writes files,
 * and its files are held in memory: the file that goes in, and the one that comes out. The first
 * is handed over without a copy and let go before the second is taken out in pieces; measured,
 * the whole costs three and a half times the size of the file at the same time, and up to 4.3
 * times before the browser has tidied up (docs/15-phase-3c-verification.md, section 5.7).
 */
export async function arrangeForWeb(compiled: WebAssembly.Module, file: Blob, password: string | undefined, reproducible: boolean): Promise<Blob> {
  const createQpdf = (await import("./generated/qpdf")).default;
  const said: string[] = [];
  // A program that has run cannot be run again: every file gets a new start of the same compiled program.
  const qpdf = await createQpdf({ wasmModule: compiled, print: () => undefined, printErr: (line: string) => said.push(line) });
  const failed = (reason: string): EngineError =>
    new EngineError({
      code: "CONVERSION_FAILED",
      message: "The file could not be arranged for fast web view. Turn that option off to get the optimized file without it.",
      detail: { reason: reason.slice(0, 300) },
    });
  let code: number;
  try {
    // The file system of qpdf keeps these bytes themselves, not a copy of them.
    qpdf.FS.writeFile("/in.pdf", new Uint8Array(await file.arrayBuffer()), { canOwn: true });
    const parameters = ["--linearize"];
    if (password) {
      parameters.push(`--password=${password}`);
    }
    if (reproducible) {
      parameters.push("--deterministic-id");
    }
    code = qpdf.callMain([...parameters, "/in.pdf", "/out.pdf"]);
  } catch (thrown) {
    throw failed(thrown instanceof Error ? thrown.message : String(thrown));
  }
  if (!QPDF_WROTE.includes(code)) {
    // qpdf names itself and the file before what it has to say.
    throw failed(said.map((line) => line.replace(/^this\.program: (\/in\.pdf: )?/, "")).join(" ") || `qpdf ended with code ${code}`);
  }
  const pieces: Blob[] = [];
  try {
    // What went in is not needed any more.
    qpdf.FS.unlink("/in.pdf");
    const size = qpdf.FS.stat("/out.pdf").size;
    const stream = qpdf.FS.open("/out.pdf", 0);
    for (let position = 0; position < size; position += PIECE) {
      const piece = new Uint8Array(Math.min(PIECE, size - position));
      if (qpdf.FS.read(stream, piece, 0, piece.length, position) !== piece.length) {
        throw new Error("the file ended early");
      }
      pieces.push(new Blob([piece as BlobPart]));
    }
    qpdf.FS.close(stream);
    qpdf.FS.unlink("/out.pdf");
  } catch (thrown) {
    throw failed(`qpdf wrote no file that can be read (${thrown instanceof Error ? thrown.message : String(thrown)})`);
  }
  if (pieces.length === 0) {
    throw failed("qpdf wrote an empty file");
  }
  return new Blob(pieces, { type: "application/pdf" });
}
