/**
 * EPUB to PDF: how an e-book becomes a PDF on the visitor's device.
 *
 * An e-book in the EPUB format is an archive: its chapters are files of XHTML, a list says in
 * which order they are read, and style sheets and pictures lie beside them. Nothing in it says
 * where a page ends - that is the point of the format. To make pages of it, the text has to be
 * typeset, and the application has a typesetter: the one inside the Office module, which
 * Word to PDF uses (office.ts). So the book is read here and written as a Word document - its
 * paragraphs, headings, lists, tables and pictures, in their order (word.ts) -, and that
 * document is converted. The module is the one that is published for the Office tools,
 * unchanged; what was verified of it holds for a book as well.
 *
 * What is kept of a book: all of its text in its order; what its markup says a part is - a
 * heading of some rank, a list, a table, a quotation, verse in fixed lines; emphasis, by the
 * elements and by the style sheets (italics, bold, small capitals, sizes, raised and lowered
 * letters); how a paragraph is set (centred or justified, indented, with space above); where
 * a new page is asked for; its pictures in the formats the converter reads; links to the web.
 *
 * What is not: the fonts and colours of the book - the text is set in the fonts of the Office
 * module -, text that flows around something, columns, backgrounds, drawings (SVG) and
 * formulas (MathML), film and sound, and whatever a script would do. A link inside the book -
 * to a note, to a chapter - is text in the PDF and no link: the converter does not make them.
 * The bookmarks of the PDF are the headings of the book. The result says what of this a book
 * actually had.
 *
 * A book that is protected against copying (DRM) cannot be read, and is turned away.
 */
import { BookStyles, fontSizeInPoints, lengthInPoints, parseDeclarations, type Declarations } from "./book-styles";
import { OFFICE_MEMORY, bookBytes } from "./limits";
import { allElements, childElements, firstElement, parseMarkup, textOf, type MarkupElement, type MarkupNode } from "./markup";
import { remarkSentences, type Converted, type OfficeConverter, type OfficeHost } from "./office";
import { holdsWideLetters, openArchive, type OpenArchive } from "./package";
import { EngineError, EngineStopped, LOCAL_CODES, type JobFile, type JobMetrics, type JobOutput, type JobRequest, type JobResult } from "./protocol";
import { wordParts, type FontKind, type WordBlock, type WordCell, type WordDocument, type WordParagraph, type WordTable, type WordText } from "./word";
import { buildPackage } from "./zip";

const MB = 1024 * 1024;

// --------------------------------------------------------------------------- the settings of a task

/** The paper sizes of the tool, in points. */
export const BOOK_PAPER: Record<string, { width: number; height: number }> = {
  a5: { width: 419.53, height: 595.28 },
  a4: { width: 595.28, height: 841.89 },
  letter: { width: 612, height: 792 },
  a3: { width: 841.89, height: 1190.55 },
  legal: { width: 612, height: 1008 },
};

export interface BookSettings {
  /** The page, in points. */
  width: number;
  height: number;
  margin: number;
  /** The size of ordinary text, in points. */
  fontSize: number;
}

function invalid(message: string): EngineError {
  return new EngineError({ code: "INVALID_OPTIONS", message, detail: {} });
}

/** What a task asks for, with what the form of the tool starts with where it says nothing. */
export function bookSettings(options: Record<string, unknown>): BookSettings {
  const paper = options.pageSize === undefined ? "a5" : options.pageSize;
  if (typeof paper !== "string" || !Object.hasOwn(BOOK_PAPER, paper)) {
    throw invalid("The page size is one of A5, A4, US Letter, A3 and US Legal.");
  }
  const orientation = options.orientation === undefined ? "portrait" : options.orientation;
  if (orientation !== "portrait" && orientation !== "landscape") {
    throw invalid("The orientation is portrait or landscape.");
  }
  const number = (value: unknown, usual: number, least: number, most: number, what: string): number => {
    if (value === undefined || value === null || value === "") {
      return usual;
    }
    const given = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(given) || given < least || given > most) {
      throw invalid(`${what} is a number from ${least} to ${most}.`);
    }
    return given;
  };
  const fontSize = number(options.fontSize, 11, 6, 30, "The font size");
  const margin = (number(options.margin, 15, 0, 50, "The margin") * 72) / 25.4;
  const { width, height } = BOOK_PAPER[paper];
  const turned = orientation === "landscape";
  const page = { width: turned ? height : width, height: turned ? width : height };
  // The widest margin on the smallest paper still leaves 48 mm for the text: there is no margin that leaves no page.
  return { ...page, margin, fontSize };
}

// --------------------------------------------------------------------------- what a book is

/** A book as it was opened: what it says of itself, and its chapters in reading order. */
export interface Book {
  title: string;
  author: string;
  /** The language as the book names it; empty where it names none. */
  language: string;
  /** The files of the chapters, as the archive names them, in the order they are read. */
  chapters: string[];
  /** Parts of the reading order that are no text: a drawing as a page of its own. */
  otherParts: number;
  archive: OpenArchive;
  /** The name the archive has for a path - which may be written in other capitals than the book writes it. Null where it holds none. */
  nameOf(path: string): string | null;
}

function refuse(code: string, file: JobFile, message: string, reason: string, more: Record<string, unknown> = {}): EngineError {
  return new EngineError({ code, message, detail: { file: file.name, reason, ...more } });
}

const notABook = (file: JobFile, reason: string): EngineError =>
  refuse("CORRUPT_FILE", file, `“${file.name}” is not a readable EPUB file. It may be damaged, or be another kind of file than its name says.`, reason);

const damagedBook = (file: JobFile, part: string): EngineError =>
  refuse(
    "CORRUPT_FILE",
    file,
    `“${file.name}” is a damaged e-book: a part of it (${part}) cannot be read. Nothing was converted. If you have another copy of the book, use that.`,
    "a damaged part",
    { part },
  );

/** The folder a path lies in, with its stroke; empty for a file at the top. */
const folderOf = (path: string): string => path.slice(0, path.lastIndexOf("/") + 1);

/**
 * Where a reference leads inside the archive, from the folder of the file that makes it. Null
 * for what leads out of the book (an address of the web, data written into the reference) and
 * for a reference to a place in the same file.
 */
export function pathInBook(folder: string, reference: string): string | null {
  let target = reference.trim().split("#")[0].split("?")[0];
  if (target === "" || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//")) {
    return null;
  }
  try {
    target = decodeURIComponent(target);
  } catch {
    // Not written as an address should be: taken as it stands.
  }
  const steps: string[] = [];
  for (const step of (target.startsWith("/") ? target.slice(1) : folder + target).split("/")) {
    if (step === "..") {
      steps.pop();
    } else if (step !== "" && step !== ".") {
      steps.push(step);
    }
  }
  return steps.join("/");
}

/** The text of a file of a book: UTF-8 unless its first bytes or its first line say otherwise. */
export function decodeBookText(bytes: Uint8Array): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  let head = "";
  for (let index = 0; index < Math.min(bytes.length, 160); index += 1) {
    head += String.fromCharCode(bytes[index]);
  }
  const named = /^\s*<\?xml[^>]*\bencoding\s*=\s*["']([A-Za-z0-9._:-]+)["']/.exec(head)?.[1];
  if (named && !/^utf-?8$/i.test(named)) {
    try {
      return new TextDecoder(named).decode(bytes);
    } catch {
      // A name no decoder knows: the usual one decides.
    }
  }
  return new TextDecoder("utf-8").decode(bytes);
}

/** No single file of a book is read above this size: a chapter is some hundred kilobytes, a picture some megabytes. */
const LARGEST_PART = 256 * MB;

/** The ways a book hides the fonts it brings from other programs. That is no protection of the book: nothing else is touched. */
const FONT_OBFUSCATION = new Set(["http://www.idpf.org/2008/embedding", "http://ns.adobe.com/pdf/enc#RC"]);

/** The kinds of file that hold a chapter. */
const isChapter = (type: string, path: string): boolean => /^(application\/xhtml\+xml|text\/html|application\/x-dtbook\+xml|text\/x-oeb1-document)$/i.test(type) || (type === "" && /\.(x?html?|xml)$/i.test(path));

/**
 * Open a book: find its list of files and its reading order. A file that is no archive, an
 * archive that is no book, a book of which a part is not what the archive says, and a book
 * that is protected against copying are each refused with their reason.
 */
export async function readBook(bytes: Uint8Array, file: JobFile): Promise<Book> {
  const archive = openArchive(bytes);
  if (!archive) {
    throw notABook(file, "no archive");
  }
  const lower = new Map<string, string>();
  for (const name of archive.names) {
    if (!lower.has(name.toLowerCase())) {
      lower.set(name.toLowerCase(), name);
    }
  }
  const nameOf = (path: string): string | null => (archive.sizeOf(path) !== null ? path : (lower.get(path.toLowerCase()) ?? null));
  /** A part the book cannot do without, as text. */
  const part = async (path: string): Promise<string> => {
    const name = nameOf(path);
    if (name === null || (archive.sizeOf(name) ?? 0) > LARGEST_PART) {
      throw damagedBook(file, path);
    }
    const read = await archive.read(name);
    if (!read || !read.sound) {
      throw damagedBook(file, path);
    }
    return decodeBookText(read.data);
  };

  if (nameOf("META-INF/container.xml") === null) {
    throw notABook(file, "no container");
  }
  const container = parseMarkup(await part("META-INF/container.xml"));
  const roots = allElements(container, "rootfile").filter((root) => (root.attributes["full-path"] ?? "") !== "");
  const root = roots.find((candidate) => candidate.attributes["media-type"] === "application/oebps-package+xml") ?? roots[0];
  const packagePath = root ? pathInBook("", root.attributes["full-path"]) : null;
  if (!packagePath || nameOf(packagePath) === null) {
    throw notABook(file, "no package document");
  }

  // Protection: a book whose chapters or pictures are encrypted cannot be read by anybody but its shop's program.
  if (nameOf("META-INF/encryption.xml") !== null) {
    const encryption = parseMarkup(await part("META-INF/encryption.xml"));
    const locked = allElements(encryption, "encrypteddata").some((entry) => {
      const method = firstElement(entry, "encryptionmethod")?.attributes.algorithm ?? "";
      return !FONT_OBFUSCATION.has(method);
    });
    if (locked) {
      throw refuse(
        "UNSUPPORTED_FILE",
        file,
        `“${file.name}” is protected against copying (DRM): its chapters are encrypted, and only the program of the shop it came from can read them. It cannot be converted.`,
        "protected",
      );
    }
  }

  const document = parseMarkup(await part(packagePath));
  const folder = folderOf(nameOf(packagePath) ?? packagePath);
  const metadata = firstElement(document, "metadata");
  const said = (tag: string): string[] =>
    metadata
      ? allElements(metadata, tag)
          .map((element) => textOf(element).replace(/\s+/g, " ").trim())
          .filter(Boolean)
      : [];
  const items = new Map<string, { path: string; type: string }>();
  const manifest = firstElement(document, "manifest");
  for (const item of manifest ? childElements(manifest, "item") : []) {
    const path = pathInBook(folder, item.attributes.href ?? "");
    if (item.attributes.id && path) {
      items.set(item.attributes.id, { path, type: (item.attributes["media-type"] ?? "").trim() });
    }
  }
  const spine = firstElement(document, "spine");
  let order = (spine ? childElements(spine, "itemref") : []).map((reference) => items.get(reference.attributes.idref ?? "")).filter((item): item is { path: string; type: string } => item !== undefined);
  if (order.length === 0) {
    // A book without a reading order: its chapters in the order its list names them.
    order = [...items.values()].filter((item) => isChapter(item.type, item.path));
  }
  const chapters: string[] = [];
  let otherParts = 0;
  for (const item of order) {
    if (!isChapter(item.type, item.path)) {
      otherParts += 1;
      continue;
    }
    const name = nameOf(item.path);
    if (name === null) {
      // The book names a chapter its file does not hold: a PDF without it would not be the book.
      throw damagedBook(file, item.path);
    }
    if (!chapters.includes(name)) {
      chapters.push(name);
    }
  }
  if (chapters.length === 0) {
    throw refuse("EMPTY_FILE", file, `“${file.name}” has no chapters: there is nothing in it to convert.`, "no chapters");
  }
  return { title: said("title")[0] ?? "", author: said("creator").join(", "), language: said("language")[0] ?? "", chapters, otherParts, archive, nameOf };
}

// --------------------------------------------------------------------------- pictures

export interface PictureFacts {
  extension: "png" | "jpeg" | "gif" | "bmp";
  width: number;
  height: number;
  /** How many bytes a pixel takes once the picture is unpacked: one for grey, three for colour, four with transparency. */
  channels: number;
}

/** What kind of picture a file is and how large, from how it begins. Null for a kind the converter does not read. */
export function pictureFacts(data: Uint8Array): PictureFacts | null {
  const sized = (extension: PictureFacts["extension"], width: number, height: number, channels: number): PictureFacts | null =>
    width > 0 && height > 0 && width <= 65_535 && height <= 65_535 ? { extension, width, height, channels } : null;
  if (data.length >= 26 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    // The kind of colour: grey, colour, colours from a list (written out as colour), and each of the first two with transparency.
    const channels = [1, 0, 3, 3, 2, 0, 4][data[25]] || 4;
    return sized("png", view.getUint32(16), view.getUint32(20), channels);
  }
  if (data.length >= 10 && data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x38) {
    return sized("gif", data[6] | (data[7] << 8), data[8] | (data[9] << 8), 4);
  }
  if (data.length >= 26 && data[0] === 0x42 && data[1] === 0x4d) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    return sized("bmp", Math.abs(view.getInt32(18, true)), Math.abs(view.getInt32(22, true)), 4);
  }
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8) {
    // A JPEG file: its parts are gone through up to the one that says how large the picture is.
    let at = 2;
    while (at + 9 <= data.length) {
      if (data[at] !== 0xff) {
        return null;
      }
      const marker = data[at + 1];
      if (marker === 0xff) {
        at += 1;
        continue;
      }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const parts = at + 9 < data.length ? data[at + 9] : 3;
        return sized("jpeg", (data[at + 7] << 8) | data[at + 8], (data[at + 5] << 8) | data[at + 6], parts === 1 ? 1 : parts === 4 ? 4 : 3);
      }
      const length = (data[at + 2] << 8) | data[at + 3];
      if (marker === 0xda || length < 2) {
        return null;
      }
      at += 2 + length;
    }
  }
  return null;
}

// --------------------------------------------------------------------------- how text is set

/** What an element hands on to what is inside it. */
interface Inherited {
  bold: boolean;
  italic: boolean;
  smallCaps: boolean;
  underline: boolean;
  strike: boolean;
  vertical: "super" | "sub" | null;
  /** The size of the letters, in points. */
  size: number;
  font: FontKind;
  transform: "none" | "upper" | "lower" | "capitalize";
  space: "normal" | "pre" | "pre-wrap" | "pre-line";
  align: "left" | "center" | "right" | "both";
  /** How far the first line of a paragraph is moved in, in points. */
  indent: number;
  /** The sign of the items of a list (`list-style-type`). */
  marker: string;
  link: string | null;
}

const MONO = new Set(["monospace", "courier", "courier new", "consolas", "menlo", "monaco", "lucida console", "andale mono", "liberation mono", "dejavu sans mono", "source code pro", "ui-monospace"]);
const SANS = new Set([
  "sans-serif", "arial", "helvetica", "helvetica neue", "verdana", "tahoma", "trebuchet ms", "gill sans", "calibri", "segoe ui", "roboto", "open sans", "liberation sans", "dejavu sans", "lucida sans",
  "lucida grande", "futura", "optima", "system-ui", "ui-sans-serif", "noto sans", "source sans pro", "lato",
]);
const SERIF = new Set([
  "serif", "times", "times new roman", "georgia", "garamond", "palatino", "palatino linotype", "book antiqua", "baskerville", "cambria", "liberation serif", "dejavu serif", "charter", "minion pro", "caslon",
  "ui-serif", "noto serif", "source serif pro", "bookerly", "literata",
]);

/** Which of the three kinds of font a list of font names asks for: the first name that is known decides. */
export function fontKindOf(families: string): FontKind | null {
  for (const written of families.split(",")) {
    const name = written.trim().replace(/^["']|["']$/g, "").toLowerCase();
    if (MONO.has(name)) {
      return "mono";
    }
    if (SANS.has(name)) {
      return "sans";
    }
    if (SERIF.has(name)) {
      return "serif";
    }
  }
  return null;
}

/** What a browser gives the elements of a page before any style sheet speaks. */
const BLOCK_SPACE = { "margin-top": "1em", "margin-bottom": "1em" };
const BY_ELEMENT: Record<string, Declarations> = {
  b: { "font-weight": "bold" },
  strong: { "font-weight": "bold" },
  th: { "font-weight": "bold", "text-align": "center" },
  i: { "font-style": "italic" },
  em: { "font-style": "italic" },
  cite: { "font-style": "italic" },
  dfn: { "font-style": "italic" },
  var: { "font-style": "italic" },
  address: { "font-style": "italic" },
  u: { "text-decoration": "underline" },
  ins: { "text-decoration": "underline" },
  s: { "text-decoration": "line-through" },
  strike: { "text-decoration": "line-through" },
  del: { "text-decoration": "line-through" },
  sup: { "vertical-align": "super" },
  sub: { "vertical-align": "sub" },
  small: { "font-size": "smaller" },
  big: { "font-size": "larger" },
  code: { "font-family": "monospace" },
  tt: { "font-family": "monospace" },
  kbd: { "font-family": "monospace" },
  samp: { "font-family": "monospace" },
  pre: { "font-family": "monospace", "white-space": "pre", ...BLOCK_SPACE },
  p: BLOCK_SPACE,
  dl: BLOCK_SPACE,
  ul: { ...BLOCK_SPACE, "list-style-type": "disc" },
  ol: { ...BLOCK_SPACE, "list-style-type": "decimal" },
  blockquote: { ...BLOCK_SPACE, "margin-left": "40px", "margin-right": "40px" },
  figure: { ...BLOCK_SPACE, "margin-left": "40px", "margin-right": "40px" },
  dd: { "margin-left": "40px" },
  center: { "text-align": "center" },
  caption: { "text-align": "center" },
  h1: { "font-size": "2em", "font-weight": "bold", "margin-top": "0.67em", "margin-bottom": "0.67em" },
  h2: { "font-size": "1.5em", "font-weight": "bold", "margin-top": "0.83em", "margin-bottom": "0.83em" },
  h3: { "font-size": "1.17em", "font-weight": "bold", "margin-top": "1em", "margin-bottom": "1em" },
  h4: { "font-size": "1em", "font-weight": "bold", "margin-top": "1.33em", "margin-bottom": "1.33em" },
  h5: { "font-size": "0.83em", "font-weight": "bold", "margin-top": "1.67em", "margin-bottom": "1.67em" },
  h6: { "font-size": "0.67em", "font-weight": "bold", "margin-top": "2.33em", "margin-bottom": "2.33em" },
};

/** Elements that begin on a line of their own. */
const BLOCKS = new Set([
  "address", "article", "aside", "blockquote", "body", "caption", "center", "dd", "details", "dir", "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
  "header", "hgroup", "html", "legend", "li", "main", "menu", "nav", "ol", "p", "pre", "section", "summary", "ul", "tbody", "thead", "tfoot", "tr", "td", "th", "#document",
]);

/** Elements that hold nothing a reader of a printed page is shown. */
const NOT_SHOWN = new Set(["head", "script", "style", "title", "meta", "link", "template", "rt", "rp", "param", "source", "track", "map", "area", "datalist", "colgroup", "col", "input", "select", "textarea", "button"]);

/** Elements that hold film, sound, or a page or program of their own. */
const MEDIA = new Set(["audio", "video", "object", "embed", "iframe", "canvas", "applet"]);

/** How the items of a list are marked. */
type ListFormat = "bullet" | "decimal" | "lowerLetter" | "upperLetter" | "lowerRoman" | "upperRoman";

const LIST_SIGNS: Record<string, ListFormat> = {
  disc: "bullet",
  circle: "bullet",
  square: "bullet",
  decimal: "decimal",
  "decimal-leading-zero": "decimal",
  "lower-alpha": "lowerLetter",
  "lower-latin": "lowerLetter",
  "upper-alpha": "upperLetter",
  "upper-latin": "upperLetter",
  "lower-roman": "lowerRoman",
  "upper-roman": "upperRoman",
};

/** How an `ol` names its numbers with the attribute `type`. */
const LIST_TYPES: Record<string, string> = { "1": "decimal", a: "lower-alpha", A: "upper-alpha", i: "lower-roman", I: "upper-roman" };

/** A number in Roman numerals, as lists count with them; in digits where the numerals end. */
export function romanNumeral(number: number): string {
  if (!Number.isInteger(number) || number <= 0 || number >= 4000) {
    return String(number);
  }
  const steps: Array<[number, string]> = [[1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"], [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"]];
  let rest = number;
  let numeral = "";
  for (const [value, letters] of steps) {
    while (rest >= value) {
      numeral += letters;
      rest -= value;
    }
  }
  return numeral;
}

/** A number as lists count with letters: a to z, then aa, ab and so on. */
export function letterNumeral(number: number): string {
  if (!Number.isInteger(number) || number <= 0) {
    return String(number);
  }
  let name = "";
  for (let rest = number; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    name = String.fromCharCode(97 + ((rest - 1) % 26)) + name;
  }
  return name;
}

/** The sign of an item: of a list of the given kind, with the given number, so many lists deep. */
export function listSign(format: ListFormat, number: number, depth: number): string {
  switch (format) {
    case "bullet":
      return depth % 2 === 0 ? "\u2022" : "\u2013";
    case "lowerLetter":
      return `${letterNumeral(number)}.`;
    case "upperLetter":
      return `${letterNumeral(number).toUpperCase()}.`;
    case "lowerRoman":
      return `${romanNumeral(number)}.`;
    case "upperRoman":
      return `${romanNumeral(number).toUpperCase()}.`;
    default:
      return `${number}.`;
  }
}

/** About how wide a sign is, in the size of its letters: narrow letters a third of it, wide ones nine tenths, the others between. */
function signWidth(sign: string): number {
  let width = 0;
  for (const letter of sign) {
    width += /[iIl.]/.test(letter) ? 0.3 : /[mMwW]/.test(letter) ? 0.9 : /[A-Z]/.test(letter) ? 0.7 : 0.5;
  }
  return width;
}

/** A list that is open: how its items are marked, the number of the next one, and how far their signs stand out. */
interface OpenList {
  format: ListFormat;
  next: number;
  hang: number;
  depth: number;
}

interface Frame {
  left: number;
  right: number;
  heading: number;
  align: Inherited["align"];
  indent: number;
  /** The item of a list whose sign the next paragraph begins with. */
  item: { sign: string; hang: number; style: Inherited; used: boolean } | null;
}

/** What was counted while a book was written as a document. */
export interface BookCounts {
  chapters: number;
  paragraphs: number;
  headings: number;
  /** The pictures that are placed; one that is placed twice counts twice. */
  pictures: number;
  /** The pixels of the pictures of the book that are placed, each picture once. */
  picturePixels: number;
  /** What those pictures hold once they are unpacked, in bytes. */
  pictureBytes: number;
  /** What they take as they lie in the book, packed, in bytes. */
  pictureFileBytes: number;
  /** What the largest of them holds once it is unpacked, in bytes. */
  largestPictureBytes: number;
  tables: number;
  cells: number;
  /** The letters of the text. */
  characters: number;
  /** Links that lead to the web. */
  links: number;
}

/** What a book holds that the PDF does not show, or shows otherwise. */
export interface BookLeftOut {
  /** Pictures in a format the converter does not read. */
  pictures: number;
  /** Pictures the book names and its file does not hold. */
  missing: number;
  /** Drawings written into the text (SVG). */
  drawings: number;
  /** Formulas (MathML), which are written as their plain text. */
  formulas: number;
  /** Film, sound, embedded pages. */
  media: number;
  /** Links that lead to a place inside the book. */
  innerLinks: number;
  /** Parts of the reading order that are no text. */
  otherParts: number;
}

/** Letters of Chinese, Japanese and Korean writing, and the punctuation that goes with them: they are set without spaces between them. */
const WIDE = "\u2E80-\u303F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFF60\uFFE0-\uFFE6";
const LINE_END_BETWEEN_WIDE = new RegExp(`([${WIDE}])[ \\t\\f]*[\\n\\r][ \\t\\n\\r\\f]*(?=[${WIDE}])`, "g");

/**
 * Stands for a line end beside a wide letter at the edge of a piece of text, until it is known
 * what stands on its other side - which may be in another element (`settleLineEnds`). It is a
 * code no XML file may hold, so no book writes it.
 */
const HELD = "\uFFFE";
const WIDE_THEN_LINE_END = new RegExp(`([${WIDE}])[ \\t\\f]*[\\n\\r][ \\t\\n\\r\\f]*$`);
const LINE_END_THEN_WIDE = new RegExp(`^[ \\t\\f]*[\\n\\r][ \\t\\n\\r\\f]*(?=[${WIDE}])`);
const WIDE_LETTER = new RegExp(`[${WIDE}]`);

/**
 * Text as a page shows it: every run of spaces and line ends is one space. A line end between
 * two letters of Chinese or Japanese is none at all: such text has no spaces between its
 * letters, and a file only breaks its lines to be readable as a file. Where the line end stands
 * at the edge of the text, beside such a letter, it is held back until the paragraph is whole.
 */
const collapse = (text: string): string =>
  text
    .replaceAll(HELD, "")
    .replace(LINE_END_BETWEEN_WIDE, "$1")
    .replace(WIDE_THEN_LINE_END, `$1${HELD}`)
    .replace(LINE_END_THEN_WIDE, HELD)
    .replace(/[ \t\n\r\f]+/g, " ");

/**
 * The line ends that were held back in a paragraph: none where a wide letter stands on both
 * sides - in whatever piece of the paragraph -, and a space everywhere else, unless a space or
 * the beginning of the line is beside it already. Returns how many signs the text lost.
 */
function settleLineEnds(inlines: WordParagraph["inlines"]): number {
  let lost = 0;
  // The sign before a place and the sign after it, across the pieces of text; a picture or a line break is no letter.
  const before = (piece: number, at: number): string => {
    for (let index = piece, end = at; index >= 0; index -= 1, end = -1) {
      const inline = inlines[index];
      if (inline.kind !== "text") {
        return "";
      }
      const text = end < 0 ? inline.text : inline.text.slice(0, end);
      if (text !== "") {
        return text[text.length - 1];
      }
    }
    return "";
  };
  const after = (piece: number, at: number): string => {
    for (let index = piece, start = at + 1; index < inlines.length; index += 1, start = 0) {
      const inline = inlines[index];
      if (inline.kind !== "text") {
        return "";
      }
      const text = inline.text.slice(start).replaceAll(HELD, "");
      if (text !== "") {
        return text[0];
      }
    }
    return "";
  };
  for (let piece = 0; piece < inlines.length; piece += 1) {
    const inline = inlines[piece];
    if (inline.kind !== "text" || !inline.text.includes(HELD)) {
      continue;
    }
    for (let at = inline.text.indexOf(HELD); at !== -1; at = inline.text.indexOf(HELD, at)) {
      const left = before(piece, at);
      const right = after(piece, at);
      const none = (WIDE_LETTER.test(left) && WIDE_LETTER.test(right)) || left === "" || left === " " || right === " ";
      inline.text = `${inline.text.slice(0, at)}${none ? "" : " "}${inline.text.slice(at + 1)}`;
      if (none) {
        lost += 1;
      } else {
        at += 1;
      }
    }
  }
  return lost;
}

/** Text whose spaces are kept: those a line begins with and those that follow another are written so that they stay. */
function keptSpaces(line: string): string {
  let column = 0;
  let expanded = "";
  for (const letter of line) {
    if (letter === "\t") {
      const width = 8 - (column % 8);
      expanded += " ".repeat(width);
      column += width;
    } else {
      expanded += letter;
      column += 1;
    }
  }
  return expanded.replace(/^ +/, (spaces) => "\u00a0".repeat(spaces.length)).replace(/ {2,}/g, (spaces) => "\u00a0".repeat(spaces.length - 1) + " ");
}

function transformed(text: string, how: Inherited["transform"]): string {
  if (how === "upper") {
    return text.toUpperCase();
  }
  if (how === "lower") {
    return text.toLowerCase();
  }
  if (how === "capitalize") {
    return text.replace(/(^|[\s\u00a0(\[“"‘'-])(\p{L})/gu, (whole, before: string, letter: string) => before + letter.toUpperCase());
  }
  return text;
}

/**
 * Writes the chapters of a book as the paragraphs of a document. One of these is used for one
 * book: `chapter` is called for each chapter in turn, and `document` is what they came to.
 */
export class BookComposer {
  readonly document: WordDocument;
  readonly counts: BookCounts = { chapters: 0, paragraphs: 0, headings: 0, pictures: 0, picturePixels: 0, pictureBytes: 0, pictureFileBytes: 0, largestPictureBytes: 0, tables: 0, cells: 0, characters: 0, links: 0 };
  readonly leftOut: BookLeftOut = { pictures: 0, missing: 0, drawings: 0, formulas: 0, media: 0, innerLinks: 0, otherParts: 0 };
  /** Whether the text holds letters of Chinese, Japanese or Korean. */
  wideText = false;

  private blocks: WordBlock[];
  private paragraph: WordParagraph | null = null;
  /** Whether the paragraph that is open ends with a space - or has nothing in it yet -, so that a further space is none. */
  private spaceEnds = true;
  /** The space that is waiting for the next paragraph: the largest of the margins met since the last one. */
  private gap = 0;
  private breakPage = false;
  private frame: Frame = { left: 0, right: 0, heading: 0, align: "left", indent: 0, item: null };
  private lists = 0;
  private cells = 0;
  private justified = 0;
  private styles = new BookStyles();
  private readonly root: Inherited;
  private readonly textWidth: number;
  private readonly textHeight: number;
  /** The pictures of the book that were read, by their names in the archive; null for one that cannot be shown. */
  private readonly pictures = new Map<string, { media: number; facts: PictureFacts } | null>();
  private chapterFolder = "";

  constructor(
    private readonly book: Book,
    private readonly settings: BookSettings,
  ) {
    this.document = {
      blocks: [],
      media: [],
      title: book.title,
      author: book.author,
      language: book.language,
      page: { width: settings.width, height: settings.height, margin: settings.margin },
      fontSize: settings.fontSize,
      hyphenate: false,
    };
    this.blocks = this.document.blocks;
    this.textWidth = settings.width - 2 * settings.margin;
    this.textHeight = settings.height - 2 * settings.margin;
    this.root = {
      bold: false,
      italic: false,
      smallCaps: false,
      underline: false,
      strike: false,
      vertical: null,
      size: settings.fontSize,
      font: "serif",
      transform: "none",
      space: "normal",
      align: "left",
      indent: 0,
      marker: "disc",
      link: null,
    };
  }

  /** Everything is written: what the whole book decides is decided here. */
  finish(): void {
    this.closeParagraph();
    // Words are divided at the ends of lines where the book sets its text to both edges, as printed books do.
    this.document.hyphenate = this.justified * 2 > this.counts.paragraphs;
  }

  // ------------------------------------------------------------------------- a chapter

  /**
   * Write one chapter. `sheets` gives the text of a style sheet of the book by its name in the
   * archive (null where the book does not hold it), `picture` the bytes of a picture.
   */
  async chapter(name: string, source: string, sheets: (name: string) => Promise<string | null>, picture: (name: string) => Promise<Uint8Array | null>): Promise<void> {
    const tree = parseMarkup(source);
    this.chapterFolder = folderOf(name);
    this.counts.chapters += 1;

    // The style sheets the chapter names, in their order, and then what it writes into itself.
    this.styles = new BookStyles();
    const head = firstElement(tree, "head");
    for (const element of head ? allHeadStyles(head) : []) {
      if (element.tag === "style") {
        this.styles.add(textOf(element));
        continue;
      }
      const path = pathInBook(this.chapterFolder, element.attributes.href ?? "");
      const sheet = path ? this.book.nameOf(path) : null;
      const css = sheet ? await sheets(sheet) : null;
      if (css !== null) {
        this.styles.add(css);
      }
    }

    // Its pictures are read before it is gone through, so that going through it needs no waiting.
    for (const reference of pictureReferences(tree)) {
      const path = pathInBook(this.chapterFolder, reference);
      const pictureName = path ? this.book.nameOf(path) : null;
      if (pictureName === null || this.pictures.has(pictureName)) {
        continue;
      }
      const data = await picture(pictureName);
      const facts = data ? pictureFacts(data) : null;
      if (data && facts) {
        this.document.media.push({ extension: facts.extension, data });
        this.pictures.set(pictureName, { media: this.document.media.length - 1, facts });
        const unpacked = facts.width * facts.height * facts.channels;
        this.counts.picturePixels += facts.width * facts.height;
        this.counts.pictureBytes += unpacked;
        this.counts.pictureFileBytes += data.length;
        this.counts.largestPictureBytes = Math.max(this.counts.largestPictureBytes, unpacked);
      } else {
        this.pictures.set(pictureName, null);
      }
    }

    // A chapter begins on a new page, as a reader shows it.
    this.closeParagraph();
    this.gap = 0;
    this.breakPage = this.document.blocks.length > 0;
    this.frame = { left: 0, right: 0, heading: 0, align: "left", indent: 0, item: null };
    const body = firstElement(tree, "body") ?? tree;
    const html = firstElement(tree, "html");
    this.element(body, this.root, html && html !== body ? [html] : []);
    this.closeParagraph();
    this.gap = 0;
  }

  // ------------------------------------------------------------------------- paragraphs

  private openParagraph(): WordParagraph {
    if (this.paragraph) {
      return this.paragraph;
    }
    const frame = this.frame;
    const paragraph: WordParagraph = {
      kind: "paragraph",
      inlines: [],
      heading: frame.heading,
      align: frame.align,
      indentLeft: frame.left,
      indentRight: frame.right,
      firstLine: frame.indent,
      spaceBefore: this.gap,
      pageBreakBefore: this.breakPage,
      keepNext: frame.heading > 0,
    };
    if (frame.item && !frame.item.used) {
      // The first paragraph of an item of a list begins with its sign, which stands out to the left of the text.
      const { sign, hang, style } = frame.item;
      frame.item.used = true;
      paragraph.firstLine = -hang;
      paragraph.inlines.push({ kind: "text", text: `${sign}\t`, bold: style.bold, italic: false, underline: false, strike: false, smallCaps: false, vertical: null, size: style.size, font: style.font, link: null });
    }
    this.gap = 0;
    this.breakPage = false;
    this.paragraph = paragraph;
    this.spaceEnds = true;
    return paragraph;
  }

  private closeParagraph(): void {
    const paragraph = this.paragraph;
    if (!paragraph) {
      return;
    }
    this.paragraph = null;
    this.spaceEnds = true;
    const inlines = paragraph.inlines;
    // The paragraph is whole: the line ends that were held back beside wide letters are settled.
    this.counts.characters -= settleLineEnds(inlines);
    for (let index = inlines.length - 1; index >= 0; index -= 1) {
      const inline = inlines[index];
      if (inline.kind === "text" && inline.text === "") {
        inlines.splice(index, 1);
      }
    }
    // A space at the end of a paragraph is none.
    const last = inlines[inlines.length - 1];
    if (last?.kind === "text" && last.text.endsWith(" ")) {
      last.text = last.text.slice(0, -1);
      if (last.text === "") {
        inlines.pop();
      }
    }
    const shows = inlines.some((inline) => inline.kind !== "break");
    if (!shows) {
      if (inlines.length === 0) {
        // Nothing was written: the paragraph is not there, and what it had taken is given back.
        this.gap = Math.max(this.gap, paragraph.spaceBefore);
        this.breakPage = this.breakPage || paragraph.pageBreakBefore;
        return;
      }
      // Line breaks and nothing else: empty lines. The paragraph is one line itself.
      inlines.pop();
      paragraph.heading = 0;
      paragraph.keepNext = false;
    } else if (inlines[inlines.length - 1].kind === "break") {
      // A line break before the end of a paragraph breaks nothing.
      inlines.pop();
    }
    if (paragraph.heading > 0) {
      const title = inlines.some((inline) => inline.kind === "text" && inline.text.trim() !== "");
      if (title) {
        this.counts.headings += 1;
      } else {
        // A heading that is a picture gives no bookmark.
        paragraph.heading = 0;
        paragraph.keepNext = false;
      }
    }
    if (paragraph.align === "both") {
      this.justified += 1;
    }
    this.counts.paragraphs += 1;
    this.blocks.push(paragraph);
  }

  private text(written: string, style: Inherited): void {
    if (written === "") {
      return;
    }
    if (style.space === "pre" || style.space === "pre-wrap") {
      const lines = written.replace(/\r\n?/g, "\n").split("\n");
      lines.forEach((line, index) => {
        if (index > 0) {
          this.lineBreak();
        }
        if (line !== "") {
          this.run(keptSpaces(line), style);
          this.spaceEnds = false;
        }
      });
      return;
    }
    if (style.space === "pre-line") {
      const lines = written.replace(/\r\n?/g, "\n").split("\n");
      lines.forEach((line, index) => {
        if (index > 0) {
          this.lineBreak();
        }
        this.flowing(collapse(line), style);
      });
      return;
    }
    this.flowing(collapse(written), style);
  }

  /** Text whose spaces are one space each, and none at the beginning of a paragraph or after another. */
  private flowing(text: string, style: Inherited): void {
    let rest = text;
    // A line end that is held back counts as a space here: two of them side by side are one.
    if (this.spaceEnds && (rest.startsWith(" ") || rest.startsWith(HELD))) {
      rest = rest.slice(1);
    }
    if (rest === "") {
      return;
    }
    this.run(rest, style);
    this.spaceEnds = rest.endsWith(" ") || rest.endsWith(HELD);
  }

  private run(text: string, style: Inherited): void {
    const shown = transformed(text, style.transform);
    const paragraph = this.openParagraph();
    this.counts.characters += shown.length;
    if (!this.wideText && holdsWideLetters(shown)) {
      this.wideText = true;
    }
    const last = paragraph.inlines[paragraph.inlines.length - 1];
    if (
      last?.kind === "text" &&
      last.bold === style.bold &&
      last.italic === style.italic &&
      last.underline === style.underline &&
      last.strike === style.strike &&
      last.smallCaps === style.smallCaps &&
      last.vertical === style.vertical &&
      last.size === style.size &&
      last.font === style.font &&
      last.link === style.link
    ) {
      last.text += shown;
      return;
    }
    const run: WordText = {
      kind: "text",
      text: shown,
      bold: style.bold,
      italic: style.italic,
      underline: style.underline,
      strike: style.strike,
      smallCaps: style.smallCaps,
      vertical: style.vertical,
      size: style.size,
      font: style.font,
      link: style.link,
    };
    paragraph.inlines.push(run);
  }

  private lineBreak(): void {
    const paragraph = this.openParagraph();
    const last = paragraph.inlines[paragraph.inlines.length - 1];
    if (last?.kind === "text" && (last.text.endsWith(" ") || last.text.endsWith(HELD))) {
      last.text = last.text.slice(0, -1);
      if (last.text === "") {
        paragraph.inlines.pop();
      }
    }
    paragraph.inlines.push({ kind: "break" });
    this.spaceEnds = true;
  }

  /** The page break that is waiting, where what comes next is no paragraph that could carry it. */
  private carryBreak(): void {
    if (!this.breakPage || this.cells > 0) {
      return;
    }
    this.breakPage = false;
    this.blocks.push({ kind: "paragraph", inlines: [], heading: 0, align: "left", indentLeft: 0, indentRight: 0, firstLine: 0, spaceBefore: 0, pageBreakBefore: true, keepNext: false });
  }

  // ------------------------------------------------------------------------- elements

  /** What the style sheets and the element itself say of it, the later over the earlier. */
  private declared(node: MarkupElement, around: MarkupElement[]): Declarations {
    let fromBrowser: Declarations | undefined = BY_ELEMENT[node.tag];
    if ((node.tag === "ul" || node.tag === "ol") && this.listOpen.length > 0) {
      // A list inside a list has no space of its own above and below it.
      fromBrowser = { ...fromBrowser, "margin-top": "0", "margin-bottom": "0" };
    }
    const fromSheets = this.styles.size > 0 ? this.styles.declarationsFor(node, around) : null;
    const own = node.attributes.style ? parseDeclarations(node.attributes.style) : null;
    const declared: Declarations = { ...fromBrowser, ...fromSheets, ...own };
    // What the markup itself says of an element, where no style says otherwise.
    const aligned = node.attributes.align?.toLowerCase();
    if (aligned && declared["text-align"] === undefined && /^(left|right|center|justify)$/.test(aligned) && node.tag !== "img" && node.tag !== "table") {
      declared["text-align"] = aligned;
    }
    if (node.tag === "ol" && fromSheets?.["list-style-type"] === undefined && own?.["list-style-type"] === undefined && node.attributes.type && LIST_TYPES[node.attributes.type]) {
      declared["list-style-type"] = LIST_TYPES[node.attributes.type];
    }
    return declared;
  }

  private inherit(parent: Inherited, declared: Declarations, tag: string): Inherited {
    const style: Inherited = { ...parent };
    const root = this.settings.fontSize;
    const vertical = declared["vertical-align"]?.toLowerCase();
    if (vertical === "super" || vertical === "sub") {
      style.vertical = vertical;
    } else if (vertical === "baseline") {
      style.vertical = null;
    }
    // Raised and lowered letters are made smaller by the typesetter: a size of their own would make them smaller twice.
    const size = vertical === "super" || vertical === "sub" ? null : fontSizeInPoints(declared["font-size"], parent.size, root);
    if (size !== null) {
      style.size = Math.min(root * 4, Math.max(root * 0.5, size));
    }
    const weight = declared["font-weight"]?.toLowerCase();
    if (weight) {
      if (weight === "bold" || weight === "bolder" || Number(weight) >= 600) {
        style.bold = true;
      } else if (weight === "normal" || weight === "lighter" || Number(weight) > 0) {
        style.bold = false;
      }
    }
    const slant = declared["font-style"]?.toLowerCase();
    if (slant === "italic" || slant === "oblique") {
      style.italic = true;
    } else if (slant === "normal") {
      style.italic = false;
    }
    const variant = (declared["font-variant"] ?? declared["font-variant-caps"])?.toLowerCase();
    if (variant) {
      style.smallCaps = variant.includes("small-caps") ? true : variant === "normal" ? false : style.smallCaps;
    }
    const decoration = declared["text-decoration"]?.toLowerCase();
    if (decoration) {
      style.underline = style.underline || decoration.includes("underline");
      style.strike = style.strike || decoration.includes("line-through");
    }
    const family = declared["font-family"];
    if (family) {
      style.font = fontKindOf(family) ?? style.font;
      // Typewriter letters look larger than others of their size: a browser sets them smaller, unless a size is asked for.
      if (style.font === "mono" && parent.font !== "mono" && size === null) {
        style.size = Math.max(root * 0.5, parent.size * 0.85);
      }
    }
    const transform = declared["text-transform"]?.toLowerCase();
    if (transform === "uppercase") {
      style.transform = "upper";
    } else if (transform === "lowercase") {
      style.transform = "lower";
    } else if (transform === "capitalize") {
      style.transform = "capitalize";
    } else if (transform === "none") {
      style.transform = "none";
    }
    const space = declared["white-space"]?.toLowerCase();
    if (space === "pre" || space === "pre-wrap" || space === "pre-line") {
      style.space = space;
    } else if (space === "break-spaces") {
      style.space = "pre-wrap";
    } else if (space === "normal" || space === "nowrap") {
      style.space = "normal";
    }
    const align = declared["text-align"]?.toLowerCase();
    if (align === "center" || align === "-webkit-center" || align === "-moz-center") {
      style.align = "center";
    } else if (align === "right" || align === "end") {
      style.align = "right";
    } else if (align === "justify") {
      style.align = "both";
    } else if (align === "left" || align === "start") {
      style.align = "left";
    }
    const indent = lengthInPoints(declared["text-indent"], style.size, root, this.textWidth);
    if (indent !== null) {
      style.indent = Math.max(-this.textWidth / 4, Math.min(this.textWidth / 3, indent));
    }
    const marker = declared["list-style-type"]?.trim().split(/\s+/)[0]?.toLowerCase();
    if (marker) {
      style.marker = marker;
    }
    if (tag === "pre" && declared["white-space"] === undefined) {
      style.space = "pre";
    }
    return style;
  }

  private children(node: MarkupElement, style: Inherited, around: MarkupElement[]): void {
    const inside = [...around, node];
    for (const child of node.children) {
      if (typeof child === "string") {
        this.text(child, style);
      } else {
        this.element(child, style, inside);
      }
    }
  }

  private element(node: MarkupElement, parent: Inherited, around: MarkupElement[]): void {
    const tag = node.tag;
    if (NOT_SHOWN.has(tag)) {
      return;
    }
    const kind = `${node.attributes["epub:type"] ?? ""} ${node.attributes.role ?? ""}`;
    if (Object.hasOwn(node.attributes, "hidden") || /\bpagebreak\b/.test(kind)) {
      // Where a page of the printed book began: a mark for programs, not for readers.
      return;
    }
    const declared = this.declared(node, around);
    const display = declared.display?.toLowerCase() ?? "";
    if (display === "none" || declared.visibility?.toLowerCase() === "hidden") {
      return;
    }
    if (MEDIA.has(tag)) {
      this.leftOut.media += 1;
      return;
    }
    if (tag === "br") {
      this.lineBreak();
      return;
    }
    if (tag === "wbr") {
      return;
    }
    if (tag === "math") {
      this.leftOut.formulas += 1;
      this.text(` ${collapse(textOf(node)).trim()} `, parent);
      return;
    }

    const style = this.inherit(parent, declared, tag);
    const em = style.size;
    const root = this.settings.fontSize;
    const length = (property: string, basis: number | null): number => Math.max(0, lengthInPoints(declared[property], em, root, basis) ?? 0);

    if (tag === "img" || tag === "image") {
      this.picture(node, style, declared);
      return;
    }
    if (tag === "svg") {
      this.drawing(node, style);
      return;
    }
    if (tag === "hr") {
      this.closeParagraph();
      this.gap = Math.max(this.gap, length("margin-top", null), em * 0.5);
      const mark = this.openParagraph();
      mark.align = "center";
      mark.firstLine = 0;
      mark.heading = 0;
      mark.keepNext = false;
      this.run("*\u00a0\u00a0\u00a0*\u00a0\u00a0\u00a0*", { ...this.root, size: parent.size });
      this.spaceEnds = false;
      this.closeParagraph();
      this.gap = Math.max(length("margin-bottom", null), em * 0.5);
      return;
    }
    if (tag === "table" && this.cells === 0) {
      this.table(node, style, declared, around);
      return;
    }

    const block = display === "block" || display === "list-item" || display === "flex" || display === "grid" || display === "table" || (BLOCKS.has(tag) && display !== "inline") || tag === "table";
    if (!block) {
      let inner = style;
      if (tag === "a" && node.attributes.href !== undefined) {
        const address = node.attributes.href.trim();
        if (/^(https?:|mailto:|tel:)/i.test(address)) {
          inner = { ...style, link: address, underline: declared["text-decoration"]?.toLowerCase().startsWith("none") ? style.underline : true };
          this.counts.links += 1;
        } else if (address !== "") {
          // A place inside the book: the converter makes no links to those, so it does not look like one either.
          inner = { ...style, underline: parent.underline };
          this.leftOut.innerLinks += 1;
        }
      }
      if (tag === "q") {
        this.text("\u201c", inner);
        this.children(node, inner, around);
        this.text("\u201d", inner);
        return;
      }
      this.children(node, inner, around);
      return;
    }

    // An element that begins on a line of its own.
    this.closeParagraph();
    const outer = this.frame;
    const whole = tag === "body" || tag === "html" || tag === "#document";
    if ((declared["break-before"] ?? "").toLowerCase() === "page" && this.cells === 0) {
      this.breakPage = this.breakPage || this.blocks.length > 0;
    }
    if (!whole) {
      this.gap = Math.max(this.gap, length("margin-top", null));
    }
    const room = this.textWidth - outer.left - outer.right;
    // The margins of the whole page are those of the tool, not those of the book.
    let left = whole ? 0 : length("margin-left", room) + length("padding-left", room);
    const right = whole ? 0 : length("margin-right", room) + length("padding-right", room);
    let item: Frame["item"] = null;
    let list: OpenList | null = null;
    const isList = tag === "ul" || tag === "ol" || tag === "menu" || tag === "dir";
    if (isList) {
      const format = style.marker === "none" ? null : (LIST_SIGNS[style.marker] ?? (tag === "ol" ? "decimal" : "bullet"));
      if (format !== null) {
        const start = Number.parseInt(node.attributes.start ?? "", 10);
        const first = tag === "ol" && Number.isFinite(start) ? start : 1;
        const items = childElements(node, "li").length;
        // The signs stand in the room the list is moved in by, and that room is as wide as the widest of them takes.
        let widest = 0;
        for (let number = first; number < first + Math.min(items, 4000); number += 1) {
          widest = Math.max(widest, signWidth(listSign(format, number, this.lists)));
        }
        const hang = Math.max(em * 1.65, em * (widest + 0.5));
        left = length("margin-left", room) + Math.max(em * 2.2, hang + em * 0.55);
        list = { format, next: first, hang, depth: this.lists };
      }
    } else if (tag === "li") {
      const open = this.listOpen[this.listOpen.length - 1];
      if (open) {
        const given = Number.parseInt(node.attributes.value ?? "", 10);
        if (open.format !== "bullet" && Number.isFinite(given)) {
          open.next = given;
        }
        item = { sign: listSign(open.format, open.next, open.depth), hang: open.hang, style, used: false };
        open.next += 1;
      }
    }
    // Deep inside lists and quotations half of the line stays for the text.
    const most = this.textWidth / 2;
    const heading = /^h[1-6]$/.test(tag) && this.cells === 0 ? Number(tag[1]) : tag === "li" || tag === "td" || tag === "th" ? 0 : outer.heading;
    // Lines that are kept as they are written - verse, a listing - are not stretched to the right edge where one of them is too long for the page and goes on below.
    const kept = style.space === "pre" || style.space === "pre-wrap";
    this.frame = {
      left: Math.min(most, outer.left + left),
      right: Math.min(most / 2, outer.right + right),
      heading,
      align: kept && style.align === "both" ? "left" : style.align,
      indent: kept ? 0 : style.indent,
      item: item ?? (tag === "li" ? null : outer.item),
    };
    if (isList) {
      this.listOpen.push(list);
      this.lists += list ? 1 : 0;
      this.frame.item = null;
    }

    const first = node.children[0];
    if (tag === "pre" && typeof first === "string" && /^\r?\n/.test(first)) {
      // A line break directly after the start of a <pre> is not part of its text.
      this.children({ ...node, children: [first.replace(/^\r?\n/, ""), ...node.children.slice(1)] }, style, around);
    } else {
      this.children(node, style, around);
    }

    this.closeParagraph();
    if (isList) {
      this.lists -= this.listOpen.pop() ? 1 : 0;
    }
    this.frame = outer;
    if (!whole) {
      this.gap = Math.max(this.gap, length("margin-bottom", null));
    }
    if ((declared["break-after"] ?? "").toLowerCase() === "page" && this.cells === 0) {
      this.breakPage = true;
    }
  }

  /** The lists that are open, the innermost last: null for one whose items carry no sign. */
  private readonly listOpen: Array<OpenList | null> = [];

  // ------------------------------------------------------------------------- pictures

  private picture(node: MarkupElement, style: Inherited, declared: Declarations): void {
    const reference = node.attributes.src ?? node.attributes.href ?? node.attributes["xlink:href"] ?? "";
    if (reference.trim() === "") {
      return;
    }
    const path = pathInBook(this.chapterFolder, reference);
    const name = path ? this.book.nameOf(path) : null;
    const known = name ? this.pictures.get(name) : undefined;
    if (!known) {
      // Not in the book, or not in a format the converter reads: what the book says the picture shows stands for it.
      if (name === null && !/^\s*data:/i.test(reference)) {
        this.leftOut.missing += 1;
      } else {
        this.leftOut.pictures += 1;
      }
      const says = (node.attributes.alt ?? "").trim();
      if (says !== "") {
        this.text(`[${says}]`, style);
      }
      return;
    }
    const { facts, media } = known;
    const room = Math.max(36, this.textWidth - this.frame.left - this.frame.right);
    const em = style.size;
    const root = this.settings.fontSize;
    // A pixel is three quarters of a point, as on a screen.
    let width = facts.width * 0.75;
    let height = facts.height * 0.75;
    const wanted = (value: string | undefined, basis: number): number | null => {
      if (!value) {
        return null;
      }
      const written = /^\d+(\.\d+)?$/.test(value.trim()) ? `${value.trim()}px` : value.trim();
      const size = lengthInPoints(written, em, root, basis);
      return size !== null && size > 0 ? size : null;
    };
    const wide = wanted(declared.width, room) ?? wanted(node.attributes.width, room);
    const high = wanted(declared.height, this.textHeight) ?? wanted(node.attributes.height, this.textHeight);
    if (wide !== null) {
      height = (height * wide) / width;
      width = wide;
    } else if (high !== null) {
      width = (width * high) / height;
      height = high;
    }
    // No wider than the line, and no higher than what a page holds with a line of text.
    const most = Math.min(1, room / width, (this.textHeight - 2 * em) / height);
    width *= most;
    height *= most;
    const paragraph = this.openParagraph();
    paragraph.inlines.push({ kind: "picture", media, width: Math.max(1, width), height: Math.max(1, height), alt: (node.attributes.alt ?? "").trim() });
    this.spaceEnds = false;
    this.counts.pictures += 1;
  }

  /** A drawing written into the text. One that only frames a picture - the cover of many books - is that picture. */
  private drawing(node: MarkupElement, style: Inherited): void {
    const images = allElements(node, "image");
    const shapes = ["path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "use"].some((tag) => firstElement(node, tag) !== null);
    if (images.length === 0 || shapes) {
      this.leftOut.drawings += 1;
    }
    if (images.length === 0) {
      return;
    }
    this.closeParagraph();
    const outer = this.frame;
    this.frame = { ...outer, align: "center", indent: 0, heading: 0 };
    for (const image of images) {
      this.picture(image, style, {});
    }
    this.closeParagraph();
    this.frame = outer;
  }

  // ------------------------------------------------------------------------- tables

  private table(node: MarkupElement, style: Inherited, declared: Declarations, around: MarkupElement[]): void {
    this.closeParagraph();
    const em = style.size;
    const root = this.settings.fontSize;
    this.gap = Math.max(this.gap, lengthInPoints(declared["margin-top"], em, root, null) ?? 0, em * 0.5);
    const inside = [...around, node];

    // The rows of this table: its own, and those of its parts - not those of a table inside a cell.
    const rows: Array<{ row: MarkupElement; around: MarkupElement[] }> = [];
    let caption: MarkupElement | null = null;
    // The heading of the table: the rows it marks as such, as long as they are its first.
    let headerRows = 0;
    for (const child of childElements(node)) {
      if (child.tag === "tr") {
        rows.push({ row: child, around: inside });
      } else if (child.tag === "thead" || child.tag === "tbody" || child.tag === "tfoot") {
        const first = rows.length === 0;
        for (const row of childElements(child, "tr")) {
          rows.push({ row, around: [...inside, child] });
        }
        if (child.tag === "thead" && first) {
          headerRows = rows.length;
        }
      } else if (child.tag === "caption") {
        caption = child;
      }
    }
    if (headerRows === 0 && rows.length > 1) {
      const cells = childElements(rows[0].row).filter((cell) => cell.tag === "td" || cell.tag === "th");
      headerRows = cells.length > 0 && cells.every((cell) => cell.tag === "th") ? 1 : 0;
    }
    // A heading is repeated on every page of its table: one that is most of the table is none.
    if (headerRows * 2 > rows.length) {
      headerRows = 0;
    }
    if (caption) {
      this.element(caption, style, inside);
      this.closeParagraph();
    }

    const outer = { blocks: this.blocks, frame: this.frame, gap: this.gap, breakPage: this.breakPage, lists: this.lists };
    const grid: WordCell[][] = [];
    const weights: number[] = [];
    /** For every column: how many more rows a cell from above goes on, and how many columns that cell takes. */
    const pending: Array<{ rows: number; span: number }> = [];
    let lines = Number.parseFloat(node.attributes.border ?? "0") > 0 || hasBorder(declared);
    this.cells += 1;
    for (const { row, around: aroundRow } of rows) {
      const cells: WordCell[] = [];
      let column = 0;
      const continued = (): void => {
        while (pending[column] && pending[column].rows > 0) {
          const span = pending[column].span;
          cells.push({ blocks: [], span, merge: "continue" });
          for (let index = 0; index < span; index += 1) {
            if (pending[column + index]) {
              pending[column + index].rows -= 1;
            }
          }
          column += span;
        }
      };
      const insideRow = [...aroundRow, row];
      for (const cell of childElements(row)) {
        if (cell.tag !== "td" && cell.tag !== "th") {
          continue;
        }
        continued();
        const span = Math.max(1, Math.min(50, Number.parseInt(cell.attributes.colspan ?? "1", 10) || 1));
        const deep = Math.max(1, Math.min(500, Number.parseInt(cell.attributes.rowspan ?? "1", 10) || 1));
        const said = this.declared(cell, insideRow);
        lines = lines || hasBorder(said);
        const inherited = this.inherit(style, said, cell.tag);
        this.blocks = [];
        this.frame = { left: 0, right: 0, heading: 0, align: inherited.align, indent: 0, item: null };
        this.gap = 0;
        this.breakPage = false;
        const before = this.counts.characters;
        this.children(cell, inherited, insideRow);
        this.closeParagraph();
        const blocks = this.blocks.filter((block): block is WordParagraph => block.kind === "paragraph");
        for (const block of blocks) {
          block.pageBreakBefore = false;
          block.heading = 0;
          block.keepNext = false;
        }
        cells.push({ blocks, span, merge: deep > 1 ? "start" : "none" });
        const letters = (this.counts.characters - before) / span;
        for (let index = 0; index < span; index += 1) {
          weights[column + index] = Math.max(weights[column + index] ?? 0, letters);
          if (deep > 1) {
            pending[column + index] = { rows: index === 0 ? deep - 1 : 0, span };
          }
        }
        column += span;
        this.counts.cells += 1;
      }
      continued();
      grid.push(cells);
    }
    this.cells -= 1;
    this.blocks = outer.blocks;
    this.frame = outer.frame;
    this.gap = outer.gap;
    this.breakPage = outer.breakPage;
    this.lists = outer.lists;

    const columns = Math.max(0, ...grid.map((cells) => cells.reduce((sum, cell) => sum + cell.span, 0)));
    if (columns === 0) {
      return;
    }
    // Every row is as wide as the table: a row that is short gets an empty cell.
    for (const cells of grid) {
      const taken = cells.reduce((sum, cell) => sum + cell.span, 0);
      if (taken < columns) {
        cells.push({ blocks: [], span: columns - taken, merge: "none" });
      }
    }
    // A column gets room by what it holds, between a narrow and a wide one of four times its width.
    const room = Math.max(72, this.textWidth - this.frame.left - this.frame.right);
    const shares: number[] = [];
    for (let column = 0; column < columns; column += 1) {
      shares.push(Math.min(40, Math.max(10, weights[column] ?? 0)));
    }
    const all = shares.reduce((sum, share) => sum + share, 0);
    const table: WordTable = { kind: "table", rows: grid, widths: shares.map((share) => (room * share) / all), indentLeft: this.frame.left, spaceBefore: this.gap, lines, headerRows };
    this.carryBreak();
    this.blocks.push(table);
    this.counts.tables += 1;
    this.gap = Math.max(lengthInPoints(declared["margin-bottom"], em, root, null) ?? 0, em * 0.5);
  }
}

/** Whether what is said of a table or a cell draws a line around it. */
function hasBorder(declared: Declarations): boolean {
  for (const property of ["border", "border-top", "border-bottom", "border-left", "border-right", "border-width", "border-style"]) {
    const value = declared[property]?.toLowerCase();
    if (value && !/^(none|0|0px|hidden|medium none|0 none)\b/.test(value) && !/\bnone\b/.test(value)) {
      return true;
    }
  }
  return false;
}

/** The style sheets a chapter names and the styles it writes into itself, in their order. */
function allHeadStyles(head: MarkupElement): MarkupElement[] {
  const found: MarkupElement[] = [];
  const look = (node: MarkupElement): void => {
    for (const child of node.children) {
      if (typeof child === "string") {
        continue;
      }
      if (child.tag === "style") {
        found.push(child);
      } else if (child.tag === "link" && /\bstylesheet\b/i.test(child.attributes.rel ?? "") && !/\balternate\b/i.test(child.attributes.rel ?? "")) {
        found.push(child);
      } else {
        look(child);
      }
    }
  };
  look(head);
  return found;
}

/** The pictures a chapter names. */
function pictureReferences(tree: MarkupElement): string[] {
  const found: string[] = [];
  const look = (node: MarkupNode): void => {
    if (typeof node === "string") {
      return;
    }
    if (node.tag === "img" || node.tag === "image") {
      const reference = node.attributes.src ?? node.attributes.href ?? node.attributes["xlink:href"];
      if (reference) {
        found.push(reference);
      }
    }
    for (const child of node.children) {
      look(child);
    }
  };
  look(tree);
  return found;
}

// --------------------------------------------------------------------------- a book as a document

/** A book written as a Word document, and what is known of it. */
export interface WrittenBook {
  document: WordDocument;
  counts: BookCounts;
  leftOut: BookLeftOut;
  wideText: boolean;
}

/**
 * Read the chapters of a book and write them as one document. `step` is told how far this
 * is, from 0 to 1, with the number of the chapter.
 */
export async function writeBook(book: Book, file: JobFile, settings: BookSettings, step: (fraction: number, chapter: number) => void = () => undefined): Promise<WrittenBook> {
  const composer = new BookComposer(book, settings);
  composer.leftOut.otherParts = book.otherParts;
  const sheets = new Map<string, string | null>();
  const sheet = async (name: string): Promise<string | null> => {
    if (!sheets.has(name)) {
      const size = book.archive.sizeOf(name) ?? 0;
      const read = size <= 8 * MB ? await book.archive.read(name) : null;
      // A style sheet that cannot be read is done without: the text does not depend on it.
      sheets.set(name, read?.sound ? decodeBookText(read.data) : null);
    }
    return sheets.get(name) ?? null;
  };
  const picture = async (name: string): Promise<Uint8Array | null> => {
    if ((book.archive.sizeOf(name) ?? 0) > LARGEST_PART) {
      return null;
    }
    const read = await book.archive.read(name);
    if (read && !read.sound) {
      throw damagedBook(file, name);
    }
    return read?.data ?? null;
  };
  for (let index = 0; index < book.chapters.length; index += 1) {
    const name = book.chapters[index];
    if ((book.archive.sizeOf(name) ?? 0) > LARGEST_PART) {
      throw damagedBook(file, name);
    }
    const read = await book.archive.read(name);
    if (!read || !read.sound) {
      throw damagedBook(file, name);
    }
    await composer.chapter(name, decodeBookText(read.data), sheet, picture);
    step((index + 1) / book.chapters.length, index + 1);
  }
  composer.finish();
  return { document: composer.document, counts: composer.counts, leftOut: composer.leftOut, wideText: composer.wideText };
}

/** A number with what it counts: "one picture", "12 pictures". */
const counted = (count: number, one: string, many: string): string => `${count === 1 ? "one" : count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
const megabytes = (bytes: number): string => `${Math.max(1, Math.round(bytes / MB)).toLocaleString("en-US")} MB`;
const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** What a book holds, in words: "135 chapters, 164 pictures of 43 megapixels". */
export function bookInWords(counts: BookCounts): string {
  const parts = [counted(counts.chapters, "chapter", "chapters")];
  if (counts.pictures > 0) {
    const megapixels = counts.picturePixels / 1_000_000;
    parts.push(`${counted(counts.pictures, "picture", "pictures")}${megapixels >= 1 ? ` of ${Math.round(megapixels).toLocaleString("en-US")} megapixels` : ""}`);
  }
  if (counts.tables > 0) {
    parts.push(counted(counts.tables, "table", "tables"));
  }
  return parts.join(", ");
}

/** What the PDF of a book does not show as the book has it, in sentences. Nothing where the book had nothing of the kind. */
export function leftOutInWords(leftOut: BookLeftOut, counts: BookCounts): string[] {
  const sentences: string[] = [];
  const one = (count: number): boolean => count === 1;
  if (counts.headings === 0) {
    sentences.push("This book marks none of its text as a heading, so the PDF has no bookmarks.");
  } else if (one(counts.headings)) {
    sentences.push("The PDF has one bookmark: the one heading of the book.");
  } else {
    sentences.push(`The bookmarks of the PDF are the ${counts.headings.toLocaleString("en-US")} headings of the book.`);
  }
  if (leftOut.innerLinks > 0) {
    sentences.push(
      sentence(`${counted(leftOut.innerLinks, "link", "links")} inside the book - to a note, to a chapter - ${one(leftOut.innerLinks) ? "is text in the PDF, not a link" : "are text in the PDF, not links"}. Links to the web work.`),
    );
  }
  if (leftOut.pictures > 0) {
    sentences.push(`Not shown: ${counted(leftOut.pictures, "picture", "pictures")} in a format the converter does not read (WebP, SVG and others). Where the book says what such a picture shows, those words stand in its place.`);
  }
  if (leftOut.missing > 0) {
    sentences.push(sentence(`${counted(leftOut.missing, "picture", "pictures")} the book names ${one(leftOut.missing) ? "is" : "are"} not in its file.`));
  }
  if (leftOut.drawings > 0) {
    sentences.push(`Not drawn: ${counted(leftOut.drawings, "drawing", "drawings")} written into the text (SVG).`);
  }
  if (leftOut.formulas > 0) {
    sentences.push(sentence(`${counted(leftOut.formulas, "formula", "formulas")} ${one(leftOut.formulas) ? "is" : "are"} written as plain text, without the layout of a formula.`));
  }
  if (leftOut.media > 0) {
    sentences.push(`Left out: ${counted(leftOut.media, "film, sound or embedded page", "films, sounds or embedded pages")}.`);
  }
  if (leftOut.otherParts > 0) {
    sentences.push(`Left out: ${counted(leftOut.otherParts, "part", "parts")} of the book that ${one(leftOut.otherParts) ? "is" : "are"} no text - a drawing as a page of its own.`);
  }
  return sentences;
}

// --------------------------------------------------------------------------- the task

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

function tooLarge(file: JobFile, counts: BookCounts, needed: number, limit: number): EngineError {
  return new EngineError({
    code: LOCAL_CODES.tooLarge,
    message: `“${file.name}” is too large to be converted on this device: it holds ${bookInWords(counts)}. Converting it would take about ${megabytes(needed)} of memory, and this device gives a task ${megabytes(limit)}. Nothing was changed.`,
    detail: { file: file.name, estimateBytes: needed, budgetBytes: limit, ...counts },
  });
}

/** The answer to a book the converter gave up on, from what it threw. */
function failed(thrown: unknown, file: JobFile): unknown {
  const failure = {
    code: "CONVERSION_FAILED",
    message: `“${file.name}” could not be converted: the converter could not lay it out. Nothing was changed.`,
    detail: { file: file.name } as Record<string, unknown>,
  };
  if (typeof thrown !== "string") {
    // Not an answer of the converter: it stopped, and its memory may be in any state (failures.ts).
    return new EngineStopped({ ...failure, message: `“${file.name}” could not be converted: the converter stopped on something in this book. Nothing was changed.` }, thrown);
  }
  failure.detail.reason = thrown.slice(thrown.indexOf(":") + 1).trim().slice(0, 400);
  return new EngineError(failure);
}

/** The name of the PDF of a book: its own, with the other ending. */
function pdfName(name: string): string {
  const dot = name.lastIndexOf(".");
  return `${dot > 0 ? name.slice(0, dot) : name}.pdf`;
}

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

/** A book read and written as a document, with what its conversion will take. */
async function prepare(file: JobFile, settings: BookSettings, step: (fraction: number, chapter: number) => void): Promise<{ written: WrittenBook; parts: ReturnType<typeof wordParts>; documentBytes: number; estimateBytes: number }> {
  const bytes = await bytesOf(file);
  const book = await readBook(bytes, file);
  const written = await writeBook(book, file, settings, step);
  if (written.counts.characters === 0 && written.counts.pictures === 0) {
    throw new EngineError({ code: "EMPTY_FILE", message: `“${file.name}” has no text and no pictures that could be put on a page.`, detail: { file: file.name } });
  }
  const parts = wordParts(written.document);
  const documentBytes = parts.parts.reduce((sum, part) => sum + (part.data instanceof Blob ? part.data.size : part.data.length), 0);
  return { written, parts, documentBytes, estimateBytes: bookBytes(written.counts, parts.textBytes, documentBytes) };
}

/**
 * What the page asks about a book before a task (the question "describe-document" with the
 * tool "epub-to-pdf"): what it holds, and what converting it would take. Nothing of the Office
 * module is fetched for the answer. A file that is no book, a damaged one and a protected one
 * are refused here as they would be by the task.
 */
export async function describeBook(job: JobRequest): Promise<Record<string, unknown>> {
  if (job.files.length !== 1) {
    throw invalid("A question about a document names the tool that is to convert it, and one file.");
  }
  const { written, estimateBytes } = await prepare(job.files[0], bookSettings(job.options), () => undefined);
  const { counts, leftOut } = written;
  return {
    kind: "epub",
    chapters: counts.chapters,
    paragraphs: counts.paragraphs,
    headings: counts.headings,
    characters: counts.characters,
    pictures: counts.pictures,
    picturePixels: counts.picturePixels,
    tables: counts.tables,
    wideText: written.wideText,
    estimateBytes,
    holds: bookInWords(counts),
    caution: leftOut.pictures > 0 ? sentence(`${counted(leftOut.pictures, "of its pictures is", "of its pictures are")} in a format that cannot be shown (WebP, SVG and others).`) : "",
  };
}

export async function runBookJob(job: JobRequest, host: OfficeHost): Promise<JobResult> {
  const started = performance.now();
  const count = job.files.length;
  if (count === 0) {
    throw invalid("Choose at least one e-book.");
  }
  const settings = bookSettings(job.options);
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
    const { written, parts, estimateBytes } = await prepare(file, settings, (fraction, chapter) => {
      host.alive();
      step(0.1 * fraction, `Reading “${file.name}”: chapter ${chapter}`);
    });

    // Does it fit? Asked before the module is fetched, and before every book.
    if (job.memoryLimit > 0 && estimateBytes > job.memoryLimit) {
      throw tooLarge(file, written.counts, estimateBytes, job.memoryLimit);
    }
    const document = new Uint8Array(await (await buildPackage(parts.parts, "application/vnd.openxmlformats-officedocument.wordprocessingml.document")).arrayBuffer());

    if (!converter) {
      step(0.12, "Fetching the converter");
      converter = await host.office();
      converter.setMemoryLimit(job.memoryLimit > 0 ? Math.max(job.memoryLimit - OFFICE_MEMORY.outsideBytes, 32 * MB) : 0);
      converter.resetMemoryPeak();
    }
    if (written.wideText && !wideFont) {
      step(0.14, "Fetching a font for Chinese, Japanese and Korean");
      converter.addFont(await host.fontFile("DroidSansFallback"));
      wideFont = true;
    }

    step(0.15, `Setting “${file.name}” on pages`);
    // A moment for the message to leave: the conversion is one call that cannot be interrupted.
    await new Promise((resolve) => setTimeout(resolve, 0));
    let converted: Converted;
    try {
      converted = converter.convert(document, "docx");
    } catch (thrown) {
      throw failed(thrown, file);
    }
    host.alive();

    const sentences = [...leftOutInWords(written.leftOut, written.counts), ...remarkSentences(converted.remarks, written.wideText)];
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
      facts: { pages: converted.pages, source: file.name, chapters: written.counts.chapters, headings: written.counts.headings, pictures: written.counts.pictures },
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
  return { outputs, stats: { books: count, pages }, notes, metrics };
}
