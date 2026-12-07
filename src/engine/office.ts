/**
 * Word to PDF, Excel to PDF and PowerPoint to PDF: how a task of these three tools is run.
 *
 * The work is done by the Office module - a converter from another author with a typesetter
 * inside it, forty times the size of the core (docs/17-phase-4-plan.md). A task of these tools
 * fetches that module and its fonts, and no other tool does; it uses nothing of the engine that
 * runs every other tool.
 *
 * - Before the module is fetched, every document is looked into (package.ts): what it is, and
 *   whether what it holds - cells, slides, the pixels of its pictures - can fit into what this
 *   device gives a task. A document that cannot is turned away with the reason, instead of
 *   being tried until the browser gives up. The page asks the same before a task starts
 *   (`describeDocument`), so that it can say what a task will take and ask first where that is
 *   much for the device.
 * - The module is told the limit of the task, and holds to it: a document that turns out to
 *   need more than was estimated stops with "memory ran out", not with the end of the tab.
 * - One document at a time. What the typesetter remembered of a document is given back before
 *   the next one.
 * - A .csv file is no workbook: it is read here and handed on as one (csv.ts).
 *
 * Like jobs.ts, nothing here knows about workers or where the module comes from, so the same
 * code runs in the tests.
 */
import { readCsv, workbookOf } from "./csv";
import { OFFICE_MEMORY, officeBytes } from "./limits";
import { holdsEncryptedPackage, holdsWideLetters, isOldContainer, isZip, readPackageFacts, type PackageFacts, type PackageKind } from "./package";
import { EngineError, EngineStopped, LOCAL_CODES, type JobFile, type JobMetrics, type JobOutput, type JobRequest, type JobResult, type OfficeTool } from "./protocol";

/** What each of the three tools converts, and how a visitor is told about it. */
export const OFFICE_DOCUMENTS: Record<OfficeTool, { kind: PackageKind; called: string; old: string; program: string }> = {
  "word-to-pdf": { kind: "docx", called: "Word document", old: ".doc", program: "Word" },
  "excel-to-pdf": { kind: "xlsx", called: "Excel workbook", old: ".xls", program: "Excel" },
  "powerpoint-to-pdf": { kind: "pptx", called: "PowerPoint presentation", old: ".ppt", program: "PowerPoint" },
};

/** What the converter gives back for a document. */
export interface Converted {
  pdf: Uint8Array;
  pages: number;
  /** What it had to remark, as fields: see `remarkSentences`. */
  remarks: string[];
}

/** What a task can ask of a conversion besides the document. */
export interface ConvertSettings {
  /** A presentation: print the slides it hides as well. */
  hiddenSlides?: boolean;
}

/** The Office module as a task uses it: started, with its fonts. */
export interface OfficeConverter {
  /** Convert a document. A document that cannot be converted throws a text that begins with the kind of the failure. */
  convert(data: Uint8Array, kind: PackageKind, settings?: ConvertSettings): Converted;
  /** One more font file, for text the fonts of the module cannot draw. */
  addFont(data: Uint8Array): void;
  /** The size of the module's memory, in bytes. It grows and never shrinks. */
  memoryBytes(): number;
  /** The most the module may hold from now on, in bytes; zero for no limit. A conversion that needs more stops. */
  setMemoryLimit(bytes: number): void;
  /** The most the module has held at once since the peak was last reset, as its allocator counts it. */
  memoryPeak(): number;
  resetMemoryPeak(): void;
  version(): string;
}

/** The module as wasm-bindgen writes it (scripts/build-office.mjs). */
export type OfficeBindings = typeof import("./generated/office");

/**
 * The module, started, as a task uses it: with the fonts that stand in for those of Office
 * documents, and the one setting every conversion has - a font no rule knows a stand-in for is
 * set in Liberation Serif, and the result says so (docs/17-phase-4-plan.md, section 12).
 */
export function startOffice(bindings: OfficeBindings, memory: WebAssembly.Memory, fonts: Uint8Array[]): OfficeConverter {
  const office = new bindings.Office();
  office.setLastResort("Liberation Serif");
  for (const font of fonts) {
    office.addFont(font);
  }
  return {
    convert(data, kind, settings = {}) {
      office.setHiddenSlides(settings.hiddenSlides === true);
      const converted = office.convert(data, kind);
      try {
        const remarks = converted.remarks;
        return { pdf: converted.takePdf(), pages: converted.pages, remarks: remarks === "" ? [] : remarks.split("\n") };
      } finally {
        converted.free();
      }
    },
    addFont: (data) => office.addFont(data),
    memoryBytes: () => memory.buffer.byteLength,
    setMemoryLimit: (bytes) => bindings.setMemoryLimit(bytes > 0 ? bytes : 0),
    memoryPeak: () => bindings.memoryPeak(),
    resetMemoryPeak: () => bindings.resetMemoryPeak(),
    version: () => bindings.officeVersion(),
  };
}

/** What a task of these tools needs from its surroundings. */
export interface OfficeHost {
  /** The Office module with its fonts: fetched with the first document that is about to be converted. */
  office(): Promise<OfficeConverter>;
  /** A font file of the engine, by its name in the manifest of the build. */
  fontFile(name: string): Promise<Uint8Array>;
  progress(fraction: number, message: string): void;
  alive(): void;
  memoryBytes(): number;
  modules(): string[];
  loadLog(): { milliseconds: number; loaded: string[]; transferBytes: Array<number | null> };
}

// --------------------------------------------------------------------------- what a document takes

const MB = 1024 * 1024;

const megabytes = (bytes: number): string => `${Math.max(1, Math.round(bytes / MB)).toLocaleString("en-US")} MB`;
const counted = (count: number, one: string, many: string): string => `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

/** What a document holds, in words: "120 slides, pictures of 300 megapixels". */
export function holdsInWords(kind: PackageKind, facts: Pick<PackageFacts, "slides" | "cells" | "picturePixels">): string {
  const holds: string[] = [];
  if (facts.slides > 0) {
    holds.push(counted(facts.slides, "slide", "slides"));
  }
  if (facts.cells > 0) {
    holds.push(kind === "docx" ? counted(facts.cells, "table cell", "table cells") : counted(facts.cells, "cell", "cells"));
  }
  if (facts.picturePixels >= 500_000) {
    holds.push(`pictures of ${counted(Math.round(facts.picturePixels / 1_000_000), "megapixel", "megapixels")}`);
  }
  return holds.join(", ");
}

/**
 * What is said of a Word document that places things on its pages - shapes, text boxes, frames,
 * tables that stand where they were put. The converter sets text that runs from line to line
 * and from page to page; what is placed does not always come out as Word shows it. Measured on
 * the documents Microsoft hands out with Word: of the nineteen that place something, one came
 * out within every measure (docs/18-phase-4a-verification.md). Empty for a document that
 * places nothing.
 */
export function placedInWords(placed: number): string {
  if (placed <= 0) {
    return "";
  }
  const what = placed === 1 ? "one shape, text box or table" : `${placed.toLocaleString("en-US")} shapes, text boxes or tables`;
  return `This document places ${what} freely on its pages. What is placed like that does not always come out as Word shows it - a shape can lose its fill or stand somewhere else, and text can run over it. Please compare the PDF with the document.`;
}

/** The answer to a document that cannot fit: what it holds, what that takes, what the device gives. */
function tooLarge(file: JobFile, kind: PackageKind, facts: PackageFacts, needed: number, limit: number): EngineError {
  const holds = holdsInWords(kind, facts);
  return new EngineError({
    code: LOCAL_CODES.tooLarge,
    message: `“${file.name}” is too large to be converted on this device${holds ? `: it holds ${holds}` : ""}. Converting it would take about ${megabytes(needed)} of memory, and this device gives a task ${megabytes(limit)}. Nothing was changed.`,
    detail: { file: file.name, estimateBytes: needed, budgetBytes: limit, ...facts },
  });
}

// --------------------------------------------------------------------------- what a document is

function unreadable(file: JobFile): EngineError {
  return new EngineError({
    code: LOCAL_CODES.fileUnreadable,
    message: `“${file.name}” could not be read any more. It may have been moved, changed or deleted since you chose it. Choose it again.`,
    detail: { file: file.name },
  });
}

async function bytesOf(file: JobFile): Promise<Uint8Array> {
  try {
    return new Uint8Array(await file.blob.arrayBuffer());
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    throw name === "NotReadableError" || name === "NotFoundError" || name === "SecurityError" ? unreadable(file) : error;
  }
}

const KIND_NAMES: Record<PackageKind, string> = { docx: "a Word document", xlsx: "an Excel workbook", pptx: "a PowerPoint presentation" };
const KIND_ENDINGS: Record<PackageKind, string> = { docx: ".docx", xlsx: ".xlsx", pptx: ".pptx" };

/** The answer to a file that is not the kind of document the tool converts. */
function notADocument(file: JobFile, tool: OfficeTool, bytes: Uint8Array, facts: PackageFacts | null): EngineError {
  const { called, old, program, kind } = OFFICE_DOCUMENTS[tool];
  const refuse = (code: string, message: string, reason: string): EngineError => new EngineError({ code, message, detail: { file: file.name, reason } });
  if (isOldContainer(bytes)) {
    return holdsEncryptedPackage(bytes)
      ? refuse("UNSUPPORTED_FILE", `“${file.name}” is protected with a password. Open it in ${program}, remove the password, save it, and convert that file.`, "protected")
      : refuse("UNSUPPORTED_FILE", `“${file.name}” is in the format ${program} wrote before 2007 (${old}), whatever its name says. Open it in ${program}, save it as ${KIND_ENDINGS[kind]}, and convert that file.`, "old format");
  }
  if (facts?.kind && facts.kind !== kind) {
    return refuse("CORRUPT_FILE", `“${file.name}” is not ${KIND_NAMES[kind]}: it is ${KIND_NAMES[facts.kind]}.`, "another kind of document");
  }
  return refuse("CORRUPT_FILE", `“${file.name}” is not a readable ${called}. It may be damaged, or be another kind of file than its name says.`, "not a document");
}

/**
 * The answer to a document of which a part is not what its archive says: it cannot be
 * unpacked, has another checksum, or is missing. The converter would give up on some such
 * parts and leave others out without a word - a sheet, a slide -, so nothing is converted.
 */
function damaged(file: JobFile, tool: OfficeTool, part: string): EngineError {
  const { called, program } = OFFICE_DOCUMENTS[tool];
  return new EngineError({
    code: "CORRUPT_FILE",
    message: `“${file.name}” is a damaged ${called}: a part of it (${part}) cannot be read. Nothing was converted. If you have another copy, use that; otherwise ${program} may be able to repair the file when it opens it - save it again then, and convert that file.`,
    detail: { file: file.name, reason: "a damaged part", part },
  });
}

/** What the converter says of a slide it could not read and left out (local-engine/office: `skipped`, with this reason). */
const SLIDE_LEFT_OUT = /^slide (\d+) \(([^)]*)\) failed to parse/;

/** The answer to a document the converter gave up on, from what it threw. */
function failed(thrown: unknown, file: JobFile, tool: OfficeTool): unknown {
  const { called, program } = OFFICE_DOCUMENTS[tool];
  if (typeof thrown !== "string") {
    // Not an answer of the converter: it stopped. Its memory may be in any state, and the
    // worker says why as far as the module reported it (failures.ts).
    return new EngineStopped(
      {
        code: "CONVERSION_FAILED",
        message: `“${file.name}” could not be converted: the converter stopped on something in this document. The document may be damaged, or hold something the converter cannot handle. Nothing was changed.`,
        detail: { file: file.name },
      },
      thrown,
    );
  }
  const colon = thrown.indexOf(":");
  const kind = colon > 0 ? thrown.slice(0, colon) : "";
  const reason = thrown.slice(colon + 1).trim().slice(0, 400);
  const answer = (code: string, message: string): EngineError => new EngineError({ code, message, detail: { file: file.name, reason } });
  switch (kind) {
    case "protected":
      return answer("UNSUPPORTED_FILE", `“${file.name}” is protected with a password. Open it in ${program}, remove the password, save it, and convert that file.`);
    case "unreadable":
      return answer("CORRUPT_FILE", `“${file.name}” is not a readable ${called}. It may be damaged.`);
    default:
      return answer("CONVERSION_FAILED", `“${file.name}” could not be converted: the converter could not lay it out. Nothing was changed.`);
  }
}

// --------------------------------------------------------------------------- what the converter remarks

/**
 * The fonts whose stand-ins have the same widths, letter for letter: a line and a page break
 * where they broke. Any other font is replaced by one with other widths.
 */
const SAME_WIDTHS: Record<string, string> = {
  calibri: "Carlito",
  cambria: "Caladea",
  arial: "Liberation Sans",
  helvetica: "Liberation Sans",
  "times new roman": "Liberation Serif",
  times: "Liberation Serif",
  "courier new": "Liberation Mono",
  courier: "Liberation Mono",
};

const listed = (names: string[]): string => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/**
 * The remarks of the converter in the words of this application. A remark is fields with a tab
 * between them (local-engine/office/src/lib.rs): "fallback", the format, what was asked for and
 * what stood in; "unsupported", the format and the element; "partial", the format, the element
 * and what is missing; "skipped", the format and the reason. `wideText` says that the font for
 * Chinese, Japanese and Korean was handed in.
 */
export function remarkSentences(remarks: string[], wideText = false): string[] {
  const sameWidths: string[] = [];
  const otherWidths: string[] = [];
  const sentences: string[] = [];
  const once = (sentence: string): void => {
    if (!sentences.includes(sentence)) {
      sentences.push(sentence);
    }
  };
  for (const remark of remarks) {
    const [kind, , first = "", second = ""] = remark.split("\t");
    if (kind === "fallback") {
      if (second === ".notdef") {
        if (!wideText) {
          once("Some text is in a script that none of the fonts of this tool can draw; it appears as empty boxes.");
        }
      } else if (second === "frame with its title") {
        once("A chart that was saved without the numbers it draws is shown as a frame with its title.");
      } else if (second === "data table") {
        once("A chart of a kind the converter does not draw is written as a table of its numbers.");
      } else if (second === "paragraphs narrowed as a whole") {
        once(`${first.charAt(0).toUpperCase()}${first.slice(1)} is narrowed by the whole paragraph, not line by line: pages can break at other places than in Word.`);
      } else if (second === "the section's default header/footer") {
        once("A header or footer of its own for the even pages is not kept: every page has the header and the footer of the odd pages.");
      } else if (second === "page-level section split") {
        once("A section that begins in the next column begins on a new page.");
      } else if (second === "text list") {
        once("A SmartArt diagram is written as a list of its text, without its shapes.");
      } else if (SAME_WIDTHS[first.toLowerCase()] === second) {
        sameWidths.push(`${first} by ${second}`);
      } else {
        otherWidths.push(`${first} by ${second}`);
      }
    } else if (kind === "unsupported") {
      once(`Not drawn: ${first}.`);
    } else if (kind === "partial") {
      once(`Drawn in part: ${first}${second ? ` (${second})` : ""}.`);
    } else if (kind === "skipped") {
      once(`Passed over: ${first}.`);
    }
  }
  if (wideText) {
    sentences.unshift("Text in Chinese, Japanese or Korean is set in Droid Sans Fallback, whatever font the document names; a script beyond those and the Latin, Greek and Cyrillic alphabets appears as empty boxes.");
  }
  if (otherWidths.length > 0) {
    sentences.unshift(`Replaced by a font with other widths, so lines may break at other places: ${listed([...new Set(otherWidths)])}.`);
  }
  if (sameWidths.length > 0) {
    sentences.unshift(`Replaced by fonts of the same widths, so lines break where they broke: ${listed([...new Set(sameWidths)])}.`);
  }
  return sentences;
}

// --------------------------------------------------------------------------- the task

interface Prepared {
  /** What is handed to the converter: the document itself, or the workbook made of a .csv file. */
  data: Uint8Array;
  kind: PackageKind;
  facts: PackageFacts;
  /** Whether its text holds letters of Chinese, Japanese or Korean: a font of its own is fetched for those. */
  wideText: boolean;
  /** For a .csv file: how its table was put on paper. */
  notes: string[];
}

/** The paper of a table that names none: Letter where a browser says it is in a country that uses it, A4 everywhere else. */
export function paperHere(language: string = typeof navigator === "undefined" ? "" : (navigator.language ?? "")): "a4" | "letter" {
  return /-(US|CA|MX|PH|CL|CO|VE|CR|GT|PA|DO|PR)\b/i.test(language) ? "letter" : "a4";
}

/** Whether a file is a table of text - by its name, and by not being a packed document under that name. */
function isTableOfText(file: JobFile, bytes: Uint8Array): boolean {
  return /\.csv$/i.test(file.name) && !isZip(bytes) && !isOldContainer(bytes);
}

async function prepare(file: JobFile, tool: OfficeTool, options: Record<string, unknown>): Promise<Prepared> {
  const bytes = await bytesOf(file);
  const { kind } = OFFICE_DOCUMENTS[tool];
  if (kind === "xlsx" && isTableOfText(file, bytes)) {
    const table = readCsv(bytes, file.name);
    const paper = options.paper === "a4" || options.paper === "letter" ? options.paper : paperHere();
    const wideText = table.rows.some((row) => row.some(holdsWideLetters));
    return {
      data: workbookOf(table, { paper }),
      kind,
      // The text of a table is about what its file holds: every field is printed as it is written.
      facts: { kind, slides: 0, sheets: 1, effects: 0, cells: table.rows.length * table.columns, textBytes: bytes.length, pictures: 0, picturePixels: 0, losslessPictureBytes: 0, otherPictureBytes: 0, wideText, placed: 0, damagedPart: null },
      wideText,
      notes: [
        `A .csv file is a table of text: its ${counted(table.rows.length, "row", "rows")} are laid out as a sheet on ${paper === "a4" ? "A4" : "Letter"} paper, every field as it is written.`,
      ],
    };
  }
  const facts = await readPackageFacts(bytes);
  if (!facts || facts.kind !== kind) {
    throw notADocument(file, tool, bytes, facts);
  }
  if (facts.damagedPart) {
    throw damaged(file, tool, facts.damagedPart);
  }
  return { data: bytes, kind, facts, wideText: facts.wideText, notes: [] };
}

/** The name of the PDF of a document: its own, with the other ending. */
export function pdfName(name: string): string {
  const dot = name.lastIndexOf(".");
  return `${dot > 0 ? name.slice(0, dot) : name}.pdf`;
}

/** The names of the results of a task: two documents of the same name must not give the same file. */
function distinctNames(names: string[]): string[] {
  const taken = new Set<string>();
  return names.map((name) => {
    const dot = name.lastIndexOf(".");
    let candidate = name;
    for (let count = 2; taken.has(candidate.toLowerCase()); count += 1) {
      candidate = `${name.slice(0, dot)} (${count})${name.slice(dot)}`;
    }
    taken.add(candidate.toLowerCase());
    return candidate;
  });
}

/**
 * What the page asks about a document before a task: what it holds, and what converting it
 * would take. Nothing of the Office module is needed for the answer, and nothing is fetched.
 * A file that is no document of the tool's kind is refused here as it would be by the task.
 */
export async function describeDocument(job: JobRequest): Promise<Record<string, unknown>> {
  const tool = job.options.tool;
  if (typeof tool !== "string" || !Object.hasOwn(OFFICE_DOCUMENTS, tool) || job.files.length !== 1) {
    throw new EngineError({ code: "INVALID_OPTIONS", message: "A question about a document names the tool that is to convert it, and one file.", detail: {} });
  }
  const file = job.files[0];
  const prepared = await prepare(file, tool as OfficeTool, job.options);
  const { kind, facts } = prepared;
  return {
    kind,
    slides: facts.slides,
    sheets: facts.sheets,
    effects: facts.effects,
    cells: facts.cells,
    textBytes: facts.textBytes,
    pictures: facts.pictures,
    picturePixels: facts.picturePixels,
    losslessPictureBytes: facts.losslessPictureBytes,
    otherPictureBytes: facts.otherPictureBytes,
    wideText: facts.wideText,
    placed: facts.placed,
    estimateBytes: officeBytes(kind, facts, file.blob.size),
    holds: holdsInWords(kind, facts),
    caution: placedInWords(facts.placed),
  };
}

/**
 * The question as a job: its answer, and what the worker held while it gave it. `describe` is
 * who answers: this file for the documents of Office, book.ts for an e-book.
 */
export async function answerAboutDocument(
  job: JobRequest,
  host: Pick<OfficeHost, "memoryBytes" | "modules" | "loadLog">,
  describe: (job: JobRequest) => Promise<Record<string, unknown>> = describeDocument,
): Promise<JobResult> {
  const started = performance.now();
  const stats = await describe(job);
  const log = host.loadLog();
  return {
    outputs: [],
    stats,
    notes: [],
    metrics: {
      milliseconds: performance.now() - started,
      loadMilliseconds: log.milliseconds,
      inputBytes: job.files.reduce((sum, file) => sum + file.blob.size, 0),
      outputBytes: 0,
      enginePeakBytes: 0,
      memoryBytes: host.memoryBytes(),
      modulesLoaded: log.loaded,
      modulesLoadedBytes: log.transferBytes,
      modules: host.modules(),
      cipher: "none",
      platformStreams: 0,
      platformBytes: 0,
    },
  };
}

/** Unpacks a part of a published file into the place that was made for it; fails where it does not fill that place exactly. */
export type PartDecoder = (part: Uint8Array, target: Uint8Array) => void;

/** What a Brotli decoder that hands out its data piece by piece looks like (local-engine/crates/brotli). */
export interface PieceReader {
  /** The next piece, of at most `most` bytes; empty once all of the data was read. */
  read(most: number): Uint8Array;
  free(): void;
}

/** No more than this is asked of the decoder at once: what it holds beside its window. */
const DECODED_PIECE = 1024 * 1024;

/** A decoder of parts, from a decoder that hands out data piece by piece. */
export function partDecoder(open: (part: Uint8Array) => PieceReader): PartDecoder {
  return (part, target) => {
    const reader = open(part);
    try {
      let at = 0;
      for (;;) {
        const piece = reader.read(DECODED_PIECE);
        if (piece.length === 0) {
          break;
        }
        if (at + piece.length > target.length) {
          throw new Error(`a part decodes to more than the ${target.length} bytes that were recorded`);
        }
        target.set(piece, at);
        at += piece.length;
      }
      if (at !== target.length) {
        throw new Error(`a part decodes to ${at} bytes instead of ${target.length}`);
      }
    } finally {
      reader.free();
    }
  };
}

/**
 * A published file, unpacked. Its parts were compressed each for itself and stand one after the
 * other; which is how long is in the manifest of the build (scripts/office-files.mjs). Every
 * part is unpacked straight into its place in the whole, so that nothing is held twice: the
 * pieces that are returned are views of the whole, in the order of the parts.
 */
export function unpackParts(
  file: Uint8Array,
  parts: ReadonlyArray<{ bytes: number; unpackedBytes: number }>,
  decode: PartDecoder,
  sign: () => void = () => undefined,
): { whole: Uint8Array<ArrayBuffer>; pieces: Uint8Array[] } {
  const whole = new Uint8Array(parts.reduce((sum, part) => sum + part.unpackedBytes, 0));
  const pieces: Uint8Array[] = [];
  let offset = 0;
  let at = 0;
  for (const part of parts) {
    if (offset + part.bytes > file.length) {
      throw new Error(`the file has ${file.length} bytes, fewer than its parts together`);
    }
    const target = whole.subarray(at, at + part.unpackedBytes);
    decode(file.subarray(offset, offset + part.bytes), target);
    pieces.push(target);
    offset += part.bytes;
    at += part.unpackedBytes;
    sign();
  }
  if (offset !== file.length) {
    throw new Error(`the parts are ${offset} bytes together, the file has ${file.length}`);
  }
  return { whole, pieces };
}

export async function runOfficeJob(job: JobRequest, host: OfficeHost): Promise<JobResult> {
  const started = performance.now();
  const tool = job.tool as OfficeTool;
  const count = job.files.length;
  if (count === 0) {
    throw new EngineError({ code: "INVALID_OPTIONS", message: "Choose at least one document.", detail: {} });
  }
  const settings: ConvertSettings = { hiddenSlides: tool === "powerpoint-to-pdf" && job.options.hiddenSlides === true };
  const names = distinctNames(job.files.map((file) => pdfName(file.name)));
  const outputs: JobOutput[] = [];
  const notes: string[] = [];
  let pages = 0;
  let converter: OfficeConverter | null = null;
  let wideFont = false;

  for (let index = 0; index < count; index += 1) {
    const file = job.files[index];
    const step = (part: number, message: string): void => host.progress((index + part) / count, message);
    step(0, `Reading “${file.name}”`);
    const prepared = await prepare(file, tool, job.options);

    // Does it fit? Asked before the module is fetched, and before every document.
    const needed = officeBytes(prepared.kind, prepared.facts, file.blob.size);
    if (job.memoryLimit > 0 && needed > job.memoryLimit) {
      throw tooLarge(file, prepared.kind, prepared.facts, needed, job.memoryLimit);
    }

    if (!converter) {
      step(0.05, "Fetching the converter");
      converter = await host.office();
      // The second guard: the module itself holds no more than the task was given, less what
      // the task takes that the module's allocator never sees.
      converter.setMemoryLimit(job.memoryLimit > 0 ? Math.max(job.memoryLimit - OFFICE_MEMORY.outsideBytes, 32 * MB) : 0);
      converter.resetMemoryPeak();
    }
    if (prepared.wideText && !wideFont) {
      step(0.1, "Fetching a font for Chinese, Japanese and Korean");
      converter.addFont(await host.fontFile("DroidSansFallback"));
      wideFont = true;
    }

    step(0.15, `Converting “${file.name}”`);
    // A moment for the message to leave: the conversion is one call that cannot be interrupted.
    // While it runs, the module itself says that it is alive.
    await new Promise((resolve) => setTimeout(resolve, 0));
    let converted: Converted;
    try {
      converted = converter.convert(prepared.data, prepared.kind, settings);
    } catch (thrown) {
      throw failed(thrown, file, tool);
    }
    host.alive();
    // A slide the converter could not read is left out of its PDF, with a remark. A PDF that
    // lacks a slide is no conversion of the presentation: the task ends here, and says why.
    for (const remark of converted.remarks) {
      const [kind, , reason = ""] = remark.split("\t");
      const leftOut = kind === "skipped" ? SLIDE_LEFT_OUT.exec(reason) : null;
      if (leftOut) {
        throw damaged(file, tool, leftOut[2] || `slide ${leftOut[1]}`);
      }
    }

    const caution = placedInWords(prepared.facts.placed);
    const sentences = [...(caution ? [caution] : []), ...prepared.notes, ...remarkSentences(converted.remarks, prepared.wideText)];
    for (const sentence of sentences) {
      const note = count > 1 ? `${file.name}: ${sentence}` : sentence;
      if (!notes.includes(note)) {
        notes.push(note);
      }
    }
    pages += converted.pages;
    outputs.push({
      name: names[index],
      mime: "application/pdf",
      size: converted.pdf.length,
      blob: new Blob([converted.pdf as BlobPart], { type: "application/pdf" }),
      facts: { pages: converted.pages, source: file.name },
    });
    step(1, "Done");
  }

  const log = host.loadLog();
  const metrics: JobMetrics = {
    milliseconds: performance.now() - started,
    loadMilliseconds: log.milliseconds,
    inputBytes: job.files.reduce((sum, file) => sum + file.blob.size, 0),
    outputBytes: outputs.reduce((sum, output) => sum + output.size, 0),
    enginePeakBytes: converter?.memoryPeak() ?? 0,
    memoryBytes: host.memoryBytes(),
    modulesLoaded: log.loaded,
    modulesLoadedBytes: log.transferBytes,
    modules: host.modules(),
    cipher: "none",
    platformStreams: 0,
    platformBytes: 0,
  };
  return { outputs, stats: { documents: count, pages }, notes, metrics };
}
