/**
 * What the page and an engine worker say to each other.
 *
 * The page sends small messages and `Blob`s (a `File` is a `Blob`); the worker reads the bytes
 * itself and answers with `Blob`s. No file content ever passes through the page's own memory.
 */

/**
 * The tools whose work the engine does, in a worker on the visitor's device - in the order they
 * came: the 16 of phase 2 (docs/09-phase-2-plan.md, section 3.1), the 19 of phase 3
 * (docs/12-phase-3-plan.md), the three of step 4a that convert Office documents, the tools of
 * step 4b, which are built around what was there, and the tool for e-books of step 4c
 * (docs/17-phase-4-plan.md). They are all the tools of the site but one: HTML to PDF is not in
 * this list, because the visitor's browser prints the page itself and no worker has any part in it.
 */
export const LOCAL_TOOLS = [
  "merge-pdf",
  "split-pdf",
  "remove-pages",
  "extract-pages",
  "organize-pdf",
  "rotate-pdf",
  "add-page-numbers",
  "add-watermark",
  "crop-pdf",
  "repair-pdf",
  "remove-metadata",
  "jpg-to-pdf",
  "png-to-pdf",
  "protect-pdf",
  "unlock-pdf",
  "change-permissions",
  "pdf-to-jpg",
  "pdf-to-png",
  "pdf-to-txt",
  "edit-pdf",
  "add-text",
  "add-images",
  "add-shapes",
  "add-signatures",
  "highlight-text",
  "draw-on-pdf",
  "add-annotations",
  "fill-pdf-forms",
  "flatten-pdf",
  "txt-to-pdf",
  "pdf-to-html",
  "compress-pdf",
  "optimize-pdf",
  "compare-pdf",
  "redact-pdf",
  "word-to-pdf",
  "excel-to-pdf",
  "powerpoint-to-pdf",
  "linearize-pdf",
  "pdf-to-powerpoint",
  "sign-pdf",
  "epub-to-pdf",
] as const;

export type LocalTool = (typeof LOCAL_TOOLS)[number];

/**
 * The tools that convert Office documents. None of the engine's own modules does their work: a
 * converter from another author does, in a module of its own that only a task of these tools
 * fetches (office.ts). `engineKindOf` is never asked about them.
 */
export const OFFICE_TOOLS = ["word-to-pdf", "excel-to-pdf", "powerpoint-to-pdf"] as const;

export type OfficeTool = (typeof OFFICE_TOOLS)[number];

export function isOfficeTool(tool: string): tool is OfficeTool {
  return (OFFICE_TOOLS as readonly string[]).includes(tool);
}

/**
 * The tool that converts an e-book. The worker reads the book and writes it as a Word document
 * itself (book.ts), and the Office module typesets that document: a task of this tool fetches
 * the Office module like the three tools above, and nothing of the engine. `engineKindOf` is
 * never asked about it either.
 */
export const BOOK_TOOL = "epub-to-pdf";

/** Whether the pages of a tool's results are set by the Office module: the three Office tools, and the tool for e-books. */
export function usesOfficeModule(tool: string): boolean {
  return isOfficeTool(tool) || tool === BOOK_TOOL;
}

/**
 * The tools whose files the worker makes itself, out of what a helper from other authors or a
 * module of the engine gives it. Linearize PDF hands every file to qpdf as it came (web-view.ts)
 * and fetches no module of the engine at all. PDF to PowerPoint asks the module that draws
 * pages for their pictures - jobs of PDF to PNG and PDF to JPG, for which `engineKindOf` is
 * asked - and puts them into a presentation (slides.ts). `engineKindOf` is never asked about
 * these tools themselves.
 */
export const WORKER_TOOLS = ["linearize-pdf", "pdf-to-powerpoint"] as const;

export type WorkerTool = (typeof WORKER_TOOLS)[number];

export function isWorkerTool(tool: string): tool is WorkerTool {
  return (WORKER_TOOLS as readonly string[]).includes(tool);
}

/**
 * The module that runs a job. There are four, and each of the three larger ones holds the core
 * as well, so a job fetches exactly one of them:
 *
 * - `core`: every tool that only rearranges, marks or protects a PDF.
 * - `edit`: the tools that put something on pages - the editor, the form filler, Flatten PDF.
 *   They are a module of their own so that the core does not grow by what they need.
 * - `render`: a job that has to see what a page shows - to draw it, to read its text, or to
 *   take something out of it. That module is several times the size of the others. It holds
 *   the tools of `edit` too, for those of their jobs that have to see the pages (`needsPages`);
 *   every other job of theirs never fetches it.
 * - `sign`: a job of Sign PDF that brings a certificate. The module reads the certificate with
 *   its key and makes the digital signature; it holds the tools of `edit` too, for a mark that
 *   comes with the certificate. `engineKindOf` never names it: whether a job brings a
 *   certificate is not among its options but among its files (sign.ts).
 */
export type EngineKind = "core" | "edit" | "render" | "sign";

const RENDER_TOOLS: ReadonlySet<string> = new Set(["pdf-to-jpg", "pdf-to-png", "pdf-to-txt", "pdf-to-html", "compress-pdf", "optimize-pdf", "compare-pdf", "redact-pdf", "find-text"]);

/** The tools of the editor: they place the elements a visitor put on the pages of one PDF. */
export const EDITOR_TOOLS: ReadonlySet<string> = new Set(["edit-pdf", "add-text", "add-images", "add-shapes", "add-signatures", "highlight-text", "draw-on-pdf", "add-annotations"]);

/** Everything the module `edit` is fetched for: its tools, and the question about a form. */
const EDIT_TOOLS: ReadonlySet<string> = new Set([...EDITOR_TOOLS, "fill-pdf-forms", "flatten-pdf", "txt-to-pdf", "form-fields"]);

/**
 * The kinds of element that have to see the page they are put on: marks on text, which follow
 * its lines, and the eraser, which takes out what lies under it.
 */
const SEEING: ReadonlySet<string> = new Set(["highlight", "underline", "strikeout", "erase"]);

/** A yes/no option as the engine reads it (`opt_bool` in local-engine/crates/core/src/options.rs). */
export function isSwitchedOn(value: unknown): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return value !== 0;
  }
  if (typeof value === "string") {
    return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
  }
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  return typeof value === "object" && value !== null && Object.keys(value).length > 0;
}

/**
 * Whether a job of the tools that put something on pages has to see the pages: a mark that
 * follows the text has to read it, what is erased has to be found, and pages that become
 * pictures have to be drawn. The engine decides the same way (`needs_pages` in
 * local-engine/crates/edit/src/lib.rs); a job that is sent to the wrong module is refused there.
 */
export function needsPages(tool: string, options: Record<string, unknown>): boolean {
  if (tool === "flatten-pdf") {
    return isSwitchedOn(options.rasterize);
  }
  if (!EDITOR_TOOLS.has(tool)) {
    return false;
  }
  const elements: unknown[] = Array.isArray(options.elements) ? options.elements : [];
  const seeing = elements.some((element) => typeof element === "object" && element !== null && !Array.isArray(element) && SEEING.has((element as { type?: unknown }).type as string));
  return seeing || (tool === "highlight-text" && Array.isArray(options.searches) && options.searches.length > 0);
}

export function engineKindOf(tool: string, options: Record<string, unknown>): EngineKind {
  // Trimming white margins automatically is the one way of cropping that has to look at the pages.
  if (RENDER_TOOLS.has(tool) || (tool === "crop-pdf" && options.mode === "auto")) {
    return "render";
  }
  if (EDIT_TOOLS.has(tool)) {
    return needsPages(tool, options) ? "render" : "edit";
  }
  return "core";
}

/**
 * What the interface asks about a file before a task: can it be opened, what does it say about
 * itself, which fields does its form have, and where does a text stand on its pages - and, of an
 * Office document, what it holds: its slides, its cells, the pixels of its pictures, by which
 * the memory of its conversion is estimated (office.ts). That last question needs no module at all.
 */
export const ENGINE_QUESTIONS = ["describe-pdf", "document-info", "form-fields", "find-text", "describe-document"] as const;

export type EngineQuestion = (typeof ENGINE_QUESTIONS)[number];

/** Everything the engine can be asked to do. */
export type EngineTool = LocalTool | EngineQuestion;

export const ENGINE_TOOLS: readonly EngineTool[] = [...LOCAL_TOOLS, ...ENGINE_QUESTIONS];

export function isLocalTool(tool: string): tool is LocalTool {
  return (LOCAL_TOOLS as readonly string[]).includes(tool);
}

export function isEngineQuestion(tool: string): tool is EngineQuestion {
  return (ENGINE_QUESTIONS as readonly string[]).includes(tool);
}

/**
 * The modules of the engine. A job needs `core`, `edit`, `render` or `sign` (see `EngineKind`);
 * the others are fetched by the job that needs them.
 */
export type EngineModule = "core" | "edit" | "render" | "sign" | "images" | "fonts" | "brotli" | "saslprep";

/**
 * The helpers from other authors, which are no part of the engine: `ocr` (Tesseract) reads the
 * text of scanned pages, `qpdf` arranges a PDF for fast web view. Each is fetched by the first
 * job that needs it, and by nothing else.
 */
export type EngineHelper = "ocr" | "qpdf";

/**
 * The two files of the Office module - the converter, and the fonts that stand in for those of
 * Office documents. A task of the three Office tools fetches both, and nothing else does.
 */
export type OfficeFile = "office" | "office-fonts";

/** What a job can turn out to need while it runs: the engine says so, and the job is run again with it. */
export type WantedModule = "brotli" | "saslprep" | "ocr";

export interface JobFile {
  blob: Blob;
  name: string;
  password?: string;
}

/** A file that is used, not worked on: the picture of a watermark, one that is placed on a page, or the certificate of a signer. */
export interface JobAsset {
  /** What it is used as: "watermark", "certificate", or the name by which elements name the picture. */
  key: string;
  blob: Blob;
  name: string;
}

export interface JobRequest {
  tool: EngineTool;
  files: JobFile[];
  assets?: JobAsset[];
  options: Record<string, unknown>;
  /** The most the engine may hold during this job, in bytes. Zero means no limit of its own. */
  memoryLimit: number;
  /** Tests and the check page only: makes every random value reproducible, so that the result can be compared byte for byte. */
  seed?: string;
  /**
   * Who encrypts large streams when a file is protected: the browser's own AES where it exists
   * ("platform"), or the engine. "engine" is the fall-back and can be forced for comparison.
   */
  cipher?: "platform" | "engine";
  /** Streams of at least this many bytes are left to the platform cipher. */
  bulkThreshold?: number;
}

export interface JobOutput {
  name: string;
  mime: string;
  size: number;
  blob: Blob;
  /** Facts about this file, such as its number of pages. */
  facts: Record<string, unknown>;
}

export interface JobMetrics {
  /** The whole job inside the worker, in milliseconds. */
  milliseconds: number;
  /** Of that: fetching and compiling engine modules. Zero when they were already there. */
  loadMilliseconds: number;
  inputBytes: number;
  outputBytes: number;
  /** The most the core held at once during this job, as counted by its allocator. */
  enginePeakBytes: number;
  /** Size of the WebAssembly memories of this worker after the job. They grow and never shrink. */
  memoryBytes: number;
  /** Modules this worker fetched for this job. */
  modulesLoaded: string[];
  /** For each of them, the bytes that came over the network, where the browser tells (see assets.ts). */
  modulesLoadedBytes: Array<number | null>;
  /** Modules this worker holds after the job. */
  modules: string[];
  cipher: "platform" | "engine" | "none";
  /** Streams and bytes encrypted by the platform cipher. */
  platformStreams: number;
  platformBytes: number;
}

export interface JobResult {
  outputs: JobOutput[];
  stats: Record<string, unknown>;
  notes: string[];
  metrics: JobMetrics;
}

/** An error as the interface shows it: a code it can act on, a message for the visitor, and what the engine adds. */
export interface EngineFailure {
  code: string;
  message: string;
  detail: Record<string, unknown>;
}

/** Measurements and probes for the check page. They never touch a visitor's file. */
export type DiagnosticCommand =
  | { command: "state" }
  | { command: "load"; module: EngineModule | EngineHelper | "office" }
  | { command: "allocate"; megabytes: number; limitBytes?: number }
  | { command: "release" }
  | { command: "fail" }
  /** The worker ends itself without an answer, as if something outside had ended it. */
  | { command: "vanish" }
  | { command: "aes"; megabytes: number; keyBytes: 16 | 32; cipher: "platform" | "engine"; decrypt?: boolean }
  | { command: "network" ; foreign: string }
  | { command: "zip"; files: Array<{ name: string; blob: Blob }> };

export type WorkerRequest =
  | { type: "run"; id: number; job: JobRequest }
  /** Several results as one archive. The answer is `diagnosed` with `{ blob, size }`. */
  | { type: "zip"; id: number; files: Array<{ name: string; blob: Blob }> }
  | { type: "diagnostic"; id: number; diagnostic: DiagnosticCommand };

export type WorkerAnswer =
  | { type: "progress"; id: number; fraction: number; message: string }
  /** A sign of life while a long step runs. */
  | { type: "alive"; id: number }
  | { type: "done"; id: number; result: JobResult }
  | { type: "diagnosed"; id: number; value: unknown; memoryBytes: number }
  /** `fatal` means the engine instance of this worker must not be used again. */
  | { type: "failed"; id: number; error: EngineFailure; fatal: boolean };

/** Error codes that only the local path produces. The other codes are those of the engine. */
export const LOCAL_CODES = {
  /** The engine reached the limit of its task, or the browser refused more memory. */
  outOfMemory: "OUT_OF_MEMORY",
  /** The engine stopped in a way that was not foreseen. */
  engineFailure: "ENGINE_FAILURE",
  /** An engine file could not be fetched, or was not the expected file. */
  engineUnavailable: "ENGINE_UNAVAILABLE",
  /** A chosen file could not be read any more (moved, deleted, changed). */
  fileUnreadable: "FILE_UNREADABLE",
  cancelled: "CANCELLED",
  /** No sign of life from the worker for too long. */
  timeout: "ENGINE_TIMEOUT",
  /** The task needs more memory than this device is allowed. */
  tooLarge: "TOO_LARGE_FOR_DEVICE",
} as const;

export class EngineError extends Error {
  readonly code: string;
  readonly detail: Record<string, unknown>;

  constructor(failure: EngineFailure) {
    super(failure.message);
    this.name = "EngineError";
    this.code = failure.code;
    this.detail = failure.detail;
  }
}

/**
 * The work stopped in the middle - not an answer, but a module that gave up: its memory may be
 * in any state, and the worker that holds it must not be used again. It says what a visitor can
 * be told about the file that was being worked on, and carries what was thrown.
 */
export class EngineStopped extends EngineError {
  readonly thrown: unknown;

  constructor(failure: EngineFailure, thrown: unknown) {
    super(failure);
    this.name = "EngineStopped";
    this.thrown = thrown;
  }
}
