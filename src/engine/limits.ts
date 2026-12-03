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
 * against the desktop verifications of steps 2a, 2b and 3a (docs/10-phase-2-verification.md,
 * docs/11-phase-2b-verification.md, docs/13-phase-3a-verification.md).
 */
import type { EngineTool } from "./protocol";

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
  "describe-pdf": { perTotal: 0, perLargest: 2.5, fixedBytes: 4 * MB },
  "document-info": { perTotal: 0, perLargest: 2.5, fixedBytes: 4 * MB },
};

/** The model of a job. One tool has two: cropping looks at the pages only when asked to find the margins itself. */
export function memoryModel(tool: EngineTool, options: Record<string, unknown> = {}): MemoryModel {
  return tool === "crop-pdf" && options.mode === "auto" ? ONE_FILE_LOOKED_AT_AND_CHANGED : MEMORY_MODELS[tool];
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
 * worker has taken it.
 */
const PAGE_FACTOR: Record<string, number> = { "pdf-to-jpg": 1.15, "pdf-to-png": 1.75 };

/**
 * What the pictures of a job need on top of the file, in bytes.
 *
 * The size of a page is not known before the file is opened, so the common one is assumed, and
 * a photograph of 12 megapixels on it. A larger sheet - a poster, a plan - or a larger photograph
 * is not covered. For those the second guard applies, the engine's own limit; and the engine
 * looks at the size of every page before it draws it, and answers instead of trying when the
 * page cannot fit.
 */
export function pageBytes(tool: EngineTool, options: Record<string, unknown> = {}): number {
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

/** Whether a tool is judged by all its files together ("sum") or by its largest file. */
export type LimitBasis = "sum" | "largest";

/** The estimated memory of a job, from the sizes of its files and from what it is asked to do with them. */
export function estimatePeakBytes(tool: EngineTool, fileSizes: number[], options: Record<string, unknown> = {}): number {
  const { perTotal, perLargest, fixedBytes } = memoryModel(tool, options);
  const total = fileSizes.reduce((sum, size) => sum + size, 0);
  const largest = Math.max(0, ...fileSizes);
  return Math.ceil(total * perTotal + largest * perLargest) + fixedBytes + pageBytes(tool, options);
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
export function inputLimits(tool: EngineTool, budgetBytes: number, options: Record<string, unknown> = {}): { comfortableBytes: number; largestBytes: number; basis: LimitBasis } {
  const { perTotal, perLargest, fixedBytes } = memoryModel(tool, options);
  const perByte = perTotal + perLargest;
  const taken = fixedBytes + pageBytes(tool, options);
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
