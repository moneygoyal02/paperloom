/**
 * How much the engine may use on this device, and what to do with a task that needs more.
 *
 * The browser does not say how much memory is free. `navigator.deviceMemory` is a coarse, clamped
 * hint that only Chromium offers, only in secure contexts, and that differs between browsers on the
 * same computer (docs/09-phase-2-plan.md, section 2.2). So a device is put into a class, every
 * class has a conservative budget, and a missing hint means the conservative class.
 *
 * THE PHONE VALUES ARE PROVISIONAL. They are not derived from measurements; the test on real
 * phones is deferred (docs/09-phase-2-plan.md, sections 6 and 13). The computer values were checked
 * against the desktop verifications of steps 2a, 2b, 3a, 3b and 3c (docs/10-phase-2-verification.md,
 * docs/11-phase-2b-verification.md, docs/13-phase-3a-verification.md,
 * docs/14-phase-3b-verification.md, docs/15-phase-3c-verification.md).
 */
import { EDITOR_TOOLS, isSwitchedOn, needsPages, type EngineTool } from "./protocol";

const MB = 1024 * 1024;

export type DeviceKind = "phone" | "computer";
export type DeviceSize = "small" | "medium" | "large";

/** What a browser tells about the device. Every field may be missing. */
export interface DeviceHints {
  /** The browser says it is a phone or tablet (client hint, user agent, or an iPad presenting itself as a Mac). */
  mobile: boolean;
  /** `navigator.deviceMemory`: 0.25 - 8 in most Chromium versions, 32 in newer ones, absent elsewhere. */
  deviceMemory?: number;
  /** `navigator.hardwareConcurrency`: clamped by some browsers, altered by Brave. */
  hardwareConcurrency?: number;
}

export interface DeviceProfile {
  kind: DeviceKind;
  size: DeviceSize;
  /** For the interface and for reports: "Computer, large". */
  label: string;
  /** Everything the engine may hold at once, in bytes. */
  budgetBytes: number;
  /** The most workers that run at the same time. */
  maxWorkers: number;
  /** Keep an idle worker for a while so that the next task starts at once. Never on phones. */
  keepWarm: boolean;
  /** True while the class rests on assumptions instead of measurements on such devices. */
  provisional: boolean;
  /** True when the memory hint was missing and the conservative class was taken. */
  assumed: boolean;
}

interface NavigatorLike {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  deviceMemory?: number;
  hardwareConcurrency?: number;
  userAgentData?: { mobile?: boolean };
}

export function readDeviceHints(source: NavigatorLike | undefined = typeof navigator === "undefined" ? undefined : (navigator as NavigatorLike)): DeviceHints {
  if (!source) {
    return { mobile: false };
  }
  const agent = source.userAgent ?? "";
  // An iPad asks for desktop pages by presenting itself as a Mac; a Mac has no touch screen.
  const padAsMac = source.platform === "MacIntel" && (source.maxTouchPoints ?? 0) > 1;
  const mobile = source.userAgentData?.mobile === true || /Android|iPhone|iPad|iPod|Mobile|Silk|Kindle|Opera Mini|IEMobile/i.test(agent) || padAsMac;
  const memory = typeof source.deviceMemory === "number" && source.deviceMemory > 0 ? source.deviceMemory : undefined;
  const processors = typeof source.hardwareConcurrency === "number" && source.hardwareConcurrency > 0 ? source.hardwareConcurrency : undefined;
  return { mobile, deviceMemory: memory, hardwareConcurrency: processors };
}

/** The classes of docs/09-phase-2-plan.md, section 6. */
export function classifyDevice(hints: DeviceHints): DeviceProfile {
  const memory = hints.deviceMemory;
  const assumed = memory === undefined;
  let size: DeviceSize;
  let budgetBytes: number;
  let ceiling: number;
  if (hints.mobile) {
    // Without the hint a phone counts as the smallest phone.
    size = memory === undefined || memory <= 2 ? "small" : memory < 8 ? "medium" : "large";
    budgetBytes = { small: 256 * MB, medium: 384 * MB, large: 512 * MB }[size];
    ceiling = 1;
  } else {
    // Without the hint a computer counts as a medium one.
    size = memory === undefined ? "medium" : memory <= 2 ? "small" : memory < 8 ? "medium" : "large";
    budgetBytes = { small: 384 * MB, medium: 1024 * MB, large: 2048 * MB }[size];
    ceiling = { small: 1, medium: 2, large: 4 }[size];
  }
  // The processor count is only an upper hint: half of what is reported, at least one, never above the class.
  const half = Math.max(1, Math.floor((hints.hardwareConcurrency ?? 2) / 2));
  const kind: DeviceKind = hints.mobile ? "phone" : "computer";
  return {
    kind,
    size,
    label: `${kind === "phone" ? "Phone" : "Computer"}, ${size}${assumed ? " (assumed)" : ""}`,
    budgetBytes,
    maxWorkers: Math.min(half, ceiling),
    keepWarm: !hints.mobile,
    provisional: hints.mobile,
    assumed,
  };
}

// --------------------------------------------------------------------------- estimates

/**
 * How much memory a job takes: a part for every byte of all its files together, a part for every
 * byte of its largest file, and a fixed part.
 *
 * Measured in step 2b with the engine that ships (docs/11-phase-2b-verification.md, "Memory";
 * `node scripts/measure-engine-memory.mjs` repeats it). What counts is the size of the WebAssembly
 * memory after the job, not what the allocator counted: the memory never shrinks, and holes left
 * by freed blocks are part of what the device gave.
 *
 * - A tool that changes one file at a time reads a file, writes its result and hands that on
 *   before it reads the next file. Files that consist mostly of pictures (scans, photos - which is
 *   what large PDFs are) took 2.0 to 2.1 times the size of the largest file between 32 and
 *   128 MB, and no more for ten files of mixed sizes than for the largest of them alone (the
 *   engine keeps nothing from one file to the next: local-engine/crates/core/src/kept.rs). Small
 *   files add the fixed part: 8 MB of photos took 18.5 MB when protected, alone or as one of eight.
 * - A tool that puts several files into one result holds all of them and, while a file is read,
 *   that file a second time: two files of 64 MB took 206 MB, eight of 32 MB took 308 MB, one of
 *   8 MB with one of 120 MB took 264 MB.
 * - Files that consist of text and structure took 5 to 7 times their size (8.6 to 10.5 in step
 *   2a). Such files are small (16 MB of them are about 19,000 pages), and the estimate does NOT
 *   cover them: it would turn away most picture files without need. For them the second guard
 *   applies - the engine's own limit, set to the device budget for every job. A job that needs
 *   more than the budget stops by itself with a clear message instead of taking what the browser
 *   will give.
 * - Pictures other than JPEG are decoded to raw pixels, whose number has little to do with the
 *   size of the file. Their factor is an assumption, not a measurement; the same second guard
 *   applies.
 *
 * The numbers below are the measured ones, rounded up.
 */
export interface MemoryModel {
  /** Bytes of memory for every byte of all files together. Zero for a tool that works on one file at a time. */
  perTotal: number;
  /** Bytes of memory for every byte of the largest file. */
  perLargest: number;
  fixedBytes: number;
}

/**
 * A tool that changes one file at a time and hands each result on before it reads the next file.
 * Cutting a file into parts is the same: every part is handed on when it is finished.
 */
const ONE_FILE_AT_A_TIME: MemoryModel = { perTotal: 0, perLargest: 2.25, fixedBytes: 16 * MB };
/** A tool that makes one result out of all its files. */
const ALL_FILES_TOGETHER: MemoryModel = { perTotal: 1.1, perLargest: 1.15, fixedBytes: 16 * MB };

/**
 * A photograph of 12 megapixels with four bytes a pixel: what a page may show, unpacked. A
 * picture is unpacked whole to be drawn, however small it is shown, and its size on the page says
 * nothing about it.
 */
const PICTURE_BYTES = 48 * MB;

/**
 * The tools that look at the pages of one file at a time (docs/12-phase-3-plan.md; measured in
 * step 3a: docs/13-phase-3a-verification.md, "Memory"). While a file is opened it is held twice -
 * by the core, which knows passwords and repairs, and by the renderer - and once from then on:
 * 64 MB of photographs or of scans took 2.0 to 2.1 times their size until the first page was
 * looked at, like the tools of phase 2.
 *
 * - Reading text: nothing comes on top. The pictures of a page are not unpacked for it.
 * - Drawing pages: what the pictures of the pages need comes on top (`pageBytes`). It depends on
 *   how large the pages are drawn and on the photographs they show, not on the size of the file.
 * - Trimming white margins: the document stays open as the core has it, to be changed (64 MB of
 *   photographs took 2.7 times their size), and the pages are looked at small; but a photograph
 *   on a page is unpacked whole to be drawn.
 */
const ONE_FILE_LOOKED_AT: MemoryModel = { perTotal: 0, perLargest: 2.25, fixedBytes: 16 * MB };
const ONE_FILE_LOOKED_AT_AND_CHANGED: MemoryModel = { perTotal: 0, perLargest: 2.9, fixedBytes: 16 * MB + PICTURE_BYTES };

/*
 * The tools that put something on the pages of one file - the editor, the form filler, Flatten
 * PDF - read the file, change it and write it, like the tools of phase 2, and were measured to
 * take what those take (docs/14-phase-3b-verification.md, "Memory": 64 MB of photographs took
 * 2.03 to 2.07 times their size, whatever was put on the pages). Three things come on top, and
 * each is counted where it occurs instead of being assumed for every job:
 *
 * - The pictures a job places (`picturesBytes`), which the page knows when the task starts.
 * - Marks that follow the text keep the file open a second time, to be read. Reading text
 *   unpacks no pictures, and the file is not held twice as long as it is being written: 64 MB
 *   of photographs took 2.06 times their size, so the same model serves.
 * - Pages that are turned into pictures: what is drawn (`pageBytes`), and the result, which is
 *   held until it is complete (`resultBytes`).
 */

/*
 * The tools of step 3c (measured: docs/15-phase-3c-verification.md, "Memory").
 *
 * - Text that becomes pages: every line is laid out and written as instructions of a page.
 *   1 MB of text took 9.6 MB, 4 MB took 34 MB.
 * - A PDF as a web page: the file is open twice, and its pictures stand in the web page written
 *   out as text, a third larger than they are - once in the pages as they are made, and once
 *   more when the web page is put together from them. 64 MB of photographs took 308 MB, a scan
 *   of 64 MB 304 MB and 128 MB of photographs 612 MB: 4.8 times the file. A picture that is no
 *   JPEG file is unpacked to be packed again for a browser. Without the pictures a web page
 *   costs what reading text costs. Not covered, like files of text: sheets that are stored far
 *   smaller than a web page can hold them - a fax of 400 sheets (22 MB) became a web page of
 *   58 MB and took 176 MB, and a longer one takes seven times its size.
 * - Compress and Optimize: the file is open twice, a picture at a time is unpacked, made smaller
 *   and packed again, and the new pictures are kept until the file is written. 64 MB of
 *   photographs took 185 to 206 MB; three such files in one task no more than one.
 * - Compare: both files are open twice, to be read and to give their pages to the report:
 *   two files of 64 MB took 261 MB.
 * - Redact, and the eraser of Edit PDF: the file is open twice; a picture under a mark is
 *   unpacked, blanked and packed again, and every page that was changed is drawn before and
 *   after as its proof. The new pictures are kept until the file is written, and can come to
 *   more than the file: a photograph is packed again with its colours at full resolution. A
 *   box on each of the 26 photographs of 64 MB took 316 MB - 345 MB where the pages also had
 *   remarks and form fields -, a word looked for in the same file 274 MB, one box 214 MB.
 */
const TEXT_TO_PAGES: MemoryModel = { perTotal: 0, perLargest: 9.5, fixedBytes: 16 * MB };
const AS_WEB_PAGE: MemoryModel = { perTotal: 0, perLargest: 5, fixedBytes: 16 * MB + PICTURE_BYTES };
const TWO_FILES_COMPARED: MemoryModel = { perTotal: 2.1, perLargest: 0, fixedBytes: 16 * MB + PICTURE_BYTES };
const ONE_FILE_REDACTED: MemoryModel = { perTotal: 0, perLargest: 3.6, fixedBytes: 16 * MB + 2.5 * PICTURE_BYTES };

/**
 * Fast web view is the work of qpdf, after the engine has written its file - and the memory of
 * the engine does not shrink while qpdf works. qpdf itself takes little (16 MB for a file of
 * 61 MB), but its files are held in memory: the one that goes in, the one that comes out, and
 * the pieces in which the result is handed on. Measured: 4.3 times the file at most before the
 * browser tidies up, of which three and a half are in use at the same time.
 */
const ARRANGED_FOR_WEB = { perLargest: 3.5, fixedBytes: 24 * MB };

/**
 * Recognising the text of a scanned page: the page is drawn at 300 dots per inch - at most 12
 * million pixels, four bytes each - and Tesseract takes its picture over. Tesseract with what it
 * has learned about English held 28 MB, 90 MB after a sheet of A4 and 115 MB after the largest
 * page it is given.
 */
const SCANNED_PAGE_BYTES = 48 * MB + 120 * MB;

export const MEMORY_MODELS: Record<EngineTool, MemoryModel> = {
  "merge-pdf": ALL_FILES_TOGETHER,
  "organize-pdf": ALL_FILES_TOGETHER,
  "split-pdf": ONE_FILE_AT_A_TIME,
  "extract-pages": ONE_FILE_AT_A_TIME,
  "remove-pages": ONE_FILE_AT_A_TIME,
  "rotate-pdf": ONE_FILE_AT_A_TIME,
  "add-page-numbers": ONE_FILE_AT_A_TIME,
  "add-watermark": ONE_FILE_AT_A_TIME,
  "crop-pdf": ONE_FILE_AT_A_TIME,
  "repair-pdf": ONE_FILE_AT_A_TIME,
  "remove-metadata": ONE_FILE_AT_A_TIME,
  "unlock-pdf": ONE_FILE_AT_A_TIME,
  "change-permissions": ONE_FILE_AT_A_TIME,
  "protect-pdf": ONE_FILE_AT_A_TIME,
  // A JPEG goes into the result as it is, without a second copy: 24 photos of 8 MB took 205 MB.
  "jpg-to-pdf": { perTotal: 1.15, perLargest: 0, fixedBytes: 8 * MB },
  "png-to-pdf": { perTotal: 12, perLargest: 0, fixedBytes: 16 * MB },
  "pdf-to-jpg": ONE_FILE_LOOKED_AT,
  "pdf-to-png": ONE_FILE_LOOKED_AT,
  "pdf-to-txt": ONE_FILE_LOOKED_AT,
  "edit-pdf": ONE_FILE_AT_A_TIME,
  "add-text": ONE_FILE_AT_A_TIME,
  "add-images": ONE_FILE_AT_A_TIME,
  "add-shapes": ONE_FILE_AT_A_TIME,
  "add-signatures": ONE_FILE_AT_A_TIME,
  "highlight-text": ONE_FILE_AT_A_TIME,
  "draw-on-pdf": ONE_FILE_AT_A_TIME,
  "add-annotations": ONE_FILE_AT_A_TIME,
  "fill-pdf-forms": ONE_FILE_AT_A_TIME,
  "flatten-pdf": ONE_FILE_AT_A_TIME,
  "txt-to-pdf": TEXT_TO_PAGES,
  "pdf-to-html": AS_WEB_PAGE,
  "compress-pdf": ONE_FILE_LOOKED_AT_AND_CHANGED,
  "optimize-pdf": ONE_FILE_LOOKED_AT_AND_CHANGED,
  "compare-pdf": TWO_FILES_COMPARED,
  "redact-pdf": ONE_FILE_REDACTED,
  "find-text": ONE_FILE_LOOKED_AT,
  "describe-pdf": { perTotal: 0, perLargest: 2.5, fixedBytes: 4 * MB },
  "document-info": { perTotal: 0, perLargest: 2.5, fixedBytes: 4 * MB },
  "form-fields": { perTotal: 0, perLargest: 2.5, fixedBytes: 4 * MB },
};

/** Whether a job of an editor erases something: then it is the work of the tool that redacts. */
function erases(tool: EngineTool, options: Record<string, unknown>): boolean {
  const elements: unknown[] = EDITOR_TOOLS.has(tool) && Array.isArray(options.elements) ? options.elements : [];
  return elements.some((element) => typeof element === "object" && element !== null && (element as { type?: unknown }).type === "erase");
}

/**
 * The model of a job. Some tools have two: cropping looks at the pages only when asked to find
 * the margins itself, Flatten PDF draws them only when asked to turn them into pictures, an
 * editor takes content out of a page only with its eraser, a web page costs most with the
 * pictures in it, and Optimize PDF calls qpdf only for fast web view.
 */
export function memoryModel(tool: EngineTool, options: Record<string, unknown> = {}): MemoryModel {
  if (tool === "crop-pdf" && options.mode === "auto") {
    return ONE_FILE_LOOKED_AT_AND_CHANGED;
  }
  if (tool === "flatten-pdf" && needsPages(tool, options)) {
    return ONE_FILE_LOOKED_AT;
  }
  if (erases(tool, options)) {
    return ONE_FILE_REDACTED;
  }
  if (tool === "pdf-to-html" && options.images !== undefined && !isSwitchedOn(options.images)) {
    return ONE_FILE_LOOKED_AT;
  }
  if (tool === "optimize-pdf" && isSwitchedOn(options.linearize)) {
    const model = MEMORY_MODELS[tool];
    return { perTotal: model.perTotal, perLargest: model.perLargest + ARRANGED_FOR_WEB.perLargest, fixedBytes: model.fixedBytes + ARRANGED_FOR_WEB.fixedBytes };
  }
  return MEMORY_MODELS[tool];
}

/**
 * What the page knows about a job besides the sizes of its files. Every part may be missing -
 * a file whose preview could not be opened has no page count - and what is missing is left out
 * of the estimate: the engine's own limit is the guard then.
 */
export interface JobFacts {
  /** The pages of the longest file, as far as the page has opened the files: the tool that needs the number works on one file at a time. */
  pages?: number;
  /** The pictures the job places on pages or uses as a watermark. */
  pictures?: PictureFact[];
}

/**
 * How a picture file is taken: a JPEG goes into the result as it is; a PNG is unpacked and
 * packed again, and its file says how well its pixels pack; so is any other kind, whose file
 * says nothing about that.
 */
export type PictureKind = "jpeg" | "png" | "other";

export interface PictureFact {
  /** The size of the file, in bytes. */
  bytes: number;
  kind: PictureKind;
  /** Width times height, where the page has looked at the picture. */
  pixels?: number;
}

/** The kind of a picture by what its file says of itself. The engine looks at the first bytes of a file; an estimate may go by its name. */
export function pictureKind(file: { name: string; type?: string }): PictureKind {
  if (file.type === "image/jpeg" || /\.(jpe?g|jfif)$/i.test(file.name)) {
    return "jpeg";
  }
  return file.type === "image/png" || /\.png$/i.test(file.name) ? "png" : "other";
}

/** A pixel unpacked takes this many bytes at most: red, green, blue, and how much it lets through. */
const UNPACKED_BYTES_PER_PIXEL = 4;

/** A pixel packed again for the PDF takes this many bytes at most: the pixels of a photograph hardly pack at all. */
const PACKED_BYTES_PER_PIXEL = 3;

/**
 * A PNG file holds its pixels packed the way a PDF holds them, only with more care. Packed
 * again, a photograph took 1.9 times its file; so the file bounds what its pixels pack into,
 * and eight times its size leaves room to spare. A drawing or a screenshot with a file of a
 * few kilobytes is then known to pack into next to nothing. Files of other kinds do not say
 * that: a photograph of 1 MB as WebP packs into 29 MB.
 */
const PACKED_BYTES_PER_PNG_BYTE = 8;

/**
 * Where the pixels of a picture are not known, its file has to do: so many bytes of memory for
 * every byte of it. That is right for a photograph stored as PNG and far too low for a drawing,
 * whose file says little about its pixels; the engine refuses a picture with more pixels than
 * the device can unpack (`mostPixels` in jobs.ts).
 */
const BYTES_PER_PACKED_BYTE = 12;

/**
 * What one picture needs, in bytes: what the document keeps of it until the result is written,
 * and what it takes besides while it is handed over (measured: docs/14-phase-3b-verification.md,
 * "Memory"). A picture that is not a JPEG is unpacked - its file is held until that is done -
 * and then packed for the PDF; the decoders hold what it was packed into until the document
 * has it.
 */
function pictureCost(picture: PictureFact, copies: number): { kept: number; taking: number } {
  if (picture.kind === "jpeg") {
    // As it is, with a little for what is written around it.
    return { kept: Math.ceil(picture.bytes * 1.15) * copies, taking: 0 };
  }
  if (!(typeof picture.pixels === "number" && picture.pixels > 0)) {
    return { kept: picture.bytes * BYTES_PER_PACKED_BYTE, taking: 0 };
  }
  const unpacked = picture.pixels * UNPACKED_BYTES_PER_PIXEL;
  const packed = Math.min(picture.pixels * PACKED_BYTES_PER_PIXEL, picture.kind === "png" ? picture.bytes * PACKED_BYTES_PER_PNG_BYTE : Number.POSITIVE_INFINITY);
  return { kept: packed * copies, taking: Math.max(picture.bytes + unpacked, unpacked + packed) };
}

/**
 * What the pictures of a job need on top of its files, in bytes. They are handed over one
 * after the other: what each leaves behind adds up, and the most one of them takes while it is
 * handed over comes on top once.
 *
 * `copies` is how often a picture is kept: once by the document it is placed in - and a second
 * time by a tool that works on several files and needs it again for the next one.
 */
export function picturesBytes(pictures: PictureFact[] = [], copies = 1): number {
  let kept = 0;
  let taking = 0;
  for (const picture of pictures) {
    const cost = pictureCost(picture, copies);
    kept += cost.kept;
    taking = Math.max(taking, cost.taking);
  }
  return kept + taking;
}

/** Dots per inch of the three resolutions a page can be drawn at, as the engine reads them. */
const RESOLUTIONS: Record<string, number> = { screen: 96, normal: 150, high: 300 };

/** The engine draws no page with more pixels than this (local-engine/crates/render/src/draw.rs). */
const MOST_PIXELS = 40_000_000;

/**
 * The page the estimate assumes, in points: as wide as a sheet of Letter and as high as one of
 * A4, the two sizes nearly every PDF has.
 */
const COMMON_PAGE = { width: 612, height: 842 };

/**
 * What a page costs while it is drawn and written, as a multiple of its picture of four bytes a
 * pixel. A JPEG file is written from the pixels as they are and is small. A PNG file of a page
 * that is a photograph is half the size of its pixels, and it is held next to them until the
 * worker has taken it. Pages that are flattened to pictures become JPEG files.
 */
const PAGE_FACTOR: Record<string, number> = { "pdf-to-jpg": 1.15, "pdf-to-png": 1.75, "flatten-pdf": 1.15 };

/** The pixels of a page that Flatten PDF turns into a picture: at the resolution that was asked for, 200 dots per inch unless said otherwise. */
function flattenedPixels(options: Record<string, unknown>): number {
  const wanted = Number(options.dpi);
  const resolution = Number.isFinite(wanted) && wanted > 0 ? Math.min(600, Math.max(72, wanted)) : 200;
  return Math.min(Math.ceil((COMMON_PAGE.width * resolution) / 72) * Math.ceil((COMMON_PAGE.height * resolution) / 72), MOST_PIXELS);
}

/**
 * What the pages a job draws need on top of the file, in bytes.
 *
 * The size of a page is not known before the file is opened, so the common one is assumed, and
 * a photograph of 12 megapixels on it. A larger sheet - a poster, a plan - or a larger photograph
 * is not covered. For those the second guard applies, the engine's own limit; and the engine
 * looks at the size of every page before it draws it, and answers instead of trying when the
 * page cannot fit.
 */
export function pageBytes(tool: EngineTool, options: Record<string, unknown> = {}): number {
  if (tool === "pdf-to-txt") {
    // Reading text draws nothing - unless the pages are scans whose text is to be recognised.
    return isSwitchedOn(options.ocr) ? SCANNED_PAGE_BYTES : 0;
  }
  if (tool === "flatten-pdf") {
    if (!needsPages(tool, options)) {
      return 0;
    }
    return Math.ceil(flattenedPixels(options) * 4 * PAGE_FACTOR[tool]) + PICTURE_BYTES;
  }
  if (tool !== "pdf-to-jpg" && tool !== "pdf-to-png") {
    return 0;
  }
  if (options.mode === "extract") {
    // One picture of the file at a time, unpacked, and its file next to it: a photograph of 24
    // megapixels (72 MB) as a PNG file of half that size, and what waits to be taken.
    return 128 * MB;
  }
  const asked = Number(options.dpi);
  const dpi = Number.isFinite(asked) && asked > 0 ? Math.min(600, Math.max(36, asked)) : (RESOLUTIONS[String(options.quality ?? "normal")] ?? RESOLUTIONS.normal);
  const pixels = Math.min(Math.ceil((COMMON_PAGE.width * dpi) / 72) * Math.ceil((COMMON_PAGE.height * dpi) / 72), MOST_PIXELS);
  return Math.ceil(pixels * 4 * PAGE_FACTOR[tool]) + PICTURE_BYTES;
}

/**
 * A page as a JPEG picture takes this many bytes for every pixel at most: sharp text drawn small
 * took 0.24, photographs and scans 0.17 to 0.20, text at 96 dots per inch and more 0.06.
 */
const RESULT_BYTES_PER_PIXEL = 0.25;

/**
 * What the result of a job needs while it is put together, where that is more than the model of
 * the tool holds: a PDF whose pages were turned into pictures is held until its last page is
 * drawn, and it grows with every page - 5,000 pages of text became 610 MB. Without the number
 * of pages nothing can be said, and the engine's own limit ends such a job.
 */
export function resultBytes(tool: EngineTool, options: Record<string, unknown> = {}, pages = 0): number {
  if (tool !== "flatten-pdf" || !needsPages(tool, options) || !(pages > 0)) {
    return 0;
  }
  return Math.ceil(pages * flattenedPixels(options) * RESULT_BYTES_PER_PIXEL);
}

/** Whether a tool is judged by all its files together ("sum") or by its largest file. */
export type LimitBasis = "sum" | "largest";

/** What a job needs besides its files: the pages it draws, the pictures it places, and a result that is held whole. */
function besidesTheFiles(tool: EngineTool, options: Record<string, unknown>, facts: JobFacts): number {
  // A watermark is put on every file of the task: the tool keeps the picture for the next file
  // while the file it is working on holds a copy (measured: 8 MB more for a JPEG of 8 MB).
  const copies = tool === "add-watermark" ? 2 : 1;
  return pageBytes(tool, options) + picturesBytes(facts.pictures, copies) + resultBytes(tool, options, facts.pages);
}

/** The estimated memory of a job, from the sizes of its files, from what it is asked to do with them, and from what else the page knows. */
export function estimatePeakBytes(tool: EngineTool, fileSizes: number[], options: Record<string, unknown> = {}, facts: JobFacts = {}): number {
  const { perTotal, perLargest, fixedBytes } = memoryModel(tool, options);
  const total = fileSizes.reduce((sum, size) => sum + size, 0);
  const largest = Math.max(0, ...fileSizes);
  return Math.ceil(total * perTotal + largest * perLargest) + fixedBytes + besidesTheFiles(tool, options, facts);
}

export type Verdict = "run" | "warn" | "refuse";

/** Up to half of the budget a task runs; up to the whole budget the visitor is warned and decides; above it the task is refused. */
export function assess(estimateBytes: number, budgetBytes: number): Verdict {
  if (estimateBytes <= budgetBytes / 2) {
    return "run";
  }
  return estimateBytes <= budgetBytes ? "warn" : "refuse";
}

/**
 * The input a tool takes on this budget without a warning, and at all.
 *
 * Both sizes are those of one file that is given alone, which is what a tool that works on one
 * file at a time is judged by. For a tool that holds all its files together they are a promise for
 * the files together: whatever stays below is taken. Several smaller files may come to more -
 * the second copy is only of the largest one - and the estimate, not this number, decides.
 */
export function inputLimits(tool: EngineTool, budgetBytes: number, options: Record<string, unknown> = {}, facts: JobFacts = {}): { comfortableBytes: number; largestBytes: number; basis: LimitBasis } {
  const { perTotal, perLargest, fixedBytes } = memoryModel(tool, options);
  const perByte = perTotal + perLargest;
  const taken = fixedBytes + besidesTheFiles(tool, options, facts);
  return {
    comfortableBytes: Math.max(0, Math.floor((budgetBytes / 2 - taken) / perByte)),
    largestBytes: Math.max(0, Math.floor((budgetBytes - taken) / perByte)),
    basis: perTotal > 0 ? "sum" : "largest",
  };
}

// --------------------------------------------------------------------------- what is remembered

/**
 * Two small notes, and nothing else, are kept by the local path:
 *
 * - `paperloom.task` in session storage while a task runs: the tool, the estimated memory and the
 *   start time. It is removed when the task ends in any way the page can see. If it is still there
 *   when a page loads, the browser ended the page during that task.
 * - `paperloom.limit` in local storage after such an end: the estimated memory of the task that
 *   failed and the date. No file name, no content. The device is then offered a lower limit.
 */
export const TASK_NOTE_KEY = "paperloom.task";
export const LEARNED_LIMIT_KEY = "paperloom.limit";

/** A learned limit is forgotten after this many days: browsers and devices change. */
export const LEARNED_LIMIT_DAYS = 90;

/** The budget offered after a failure, as a part of the estimate that failed. */
export const LEARNED_LIMIT_FACTOR = 0.9;

export interface TaskNote {
  tool: string;
  /** Estimated peak memory of the task, in bytes. */
  bytes: number;
  /** When the task started (milliseconds since 1970). */
  started: number;
}

export interface LearnedLimit {
  /** Estimated peak memory of the task that ended with the page, in bytes. */
  bytes: number;
  /** The day it happened, as YYYY-MM-DD. */
  date: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function storage(kind: "sessionStorage" | "localStorage"): StorageLike | null {
  try {
    // Reading the property itself throws where storage is blocked.
    return typeof window === "undefined" ? null : window[kind];
  } catch {
    return null;
  }
}

function readJson<T>(store: StorageLike | null, key: string): T | null {
  try {
    const text = store?.getItem(key);
    return text ? (JSON.parse(text) as T) : null;
  } catch {
    return null;
  }
}

export function noteTaskStart(tool: string, estimateBytes: number, store: StorageLike | null = storage("sessionStorage"), now: number = Date.now()): void {
  try {
    store?.setItem(TASK_NOTE_KEY, JSON.stringify({ tool, bytes: Math.round(estimateBytes), started: now } satisfies TaskNote));
  } catch {
    // Storage that is full or blocked must not stop a task.
  }
}

export function noteTaskEnd(store: StorageLike | null = storage("sessionStorage")): void {
  try {
    store?.removeItem(TASK_NOTE_KEY);
  } catch {
    // As above.
  }
}

/**
 * Called once when a page loads. If the last task of this tab ended with the page, the note is
 * returned (so that the visitor can be told), removed, and turned into a learned limit.
 */
export function takeInterruptedTask(
  session: StorageLike | null = storage("sessionStorage"),
  local: StorageLike | null = storage("localStorage"),
  now: number = Date.now(),
): TaskNote | null {
  const note = readJson<TaskNote>(session, TASK_NOTE_KEY);
  if (!note || typeof note.bytes !== "number" || typeof note.tool !== "string") {
    return null;
  }
  noteTaskEnd(session);
  const known = readLearnedLimit(local, now);
  // Keep the smaller failure: it is the stricter lesson.
  if (!known || note.bytes < known.bytes) {
    try {
      local?.setItem(LEARNED_LIMIT_KEY, JSON.stringify({ bytes: Math.round(note.bytes), date: new Date(now).toISOString().slice(0, 10) } satisfies LearnedLimit));
    } catch {
      // As above.
    }
  }
  return note;
}

export function readLearnedLimit(local: StorageLike | null = storage("localStorage"), now: number = Date.now()): LearnedLimit | null {
  const learned = readJson<LearnedLimit>(local, LEARNED_LIMIT_KEY);
  if (!learned || typeof learned.bytes !== "number" || !/^\d{4}-\d{2}-\d{2}$/.test(String(learned.date))) {
    return null;
  }
  const age = (now - Date.parse(`${learned.date}T00:00:00Z`)) / 86_400_000;
  if (!(age >= 0 && age <= LEARNED_LIMIT_DAYS)) {
    try {
      local?.removeItem(LEARNED_LIMIT_KEY);
    } catch {
      // As above.
    }
    return null;
  }
  return learned;
}

export function forgetLearnedLimit(local: StorageLike | null = storage("localStorage")): void {
  try {
    local?.removeItem(LEARNED_LIMIT_KEY);
  } catch {
    // As above.
  }
}

/** The budget of a device after what it has taught: a task like the one that failed is refused next time. */
export function applyLearnedLimit(profile: DeviceProfile, learned: LearnedLimit | null): DeviceProfile {
  if (!learned) {
    return profile;
  }
  const lowered = Math.floor(learned.bytes * LEARNED_LIMIT_FACTOR);
  return lowered < profile.budgetBytes ? { ...profile, budgetBytes: lowered, label: `${profile.label}, lowered after a failed task on ${learned.date}` } : profile;
}

/** The profile of this device, with what earlier visits have taught. */
export function currentDeviceProfile(): DeviceProfile {
  return applyLearnedLimit(classifyDevice(readDeviceHints()), readLearnedLimit());
}
