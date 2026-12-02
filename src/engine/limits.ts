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
 * against the desktop verification of step 2a (docs/10-phase-2-verification.md).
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
 * How much memory a job takes, as a multiple of its input plus a fixed part.
 *
 * Measured in step 2a with the engine that ships (docs/10-phase-2-verification.md, "Memory"). What
 * counts is the size of the WebAssembly memory after the job, not what the allocator counted: the
 * memory never shrinks, and holes left by freed blocks are part of what the device gave.
 *
 * - Files that consist mostly of pictures (scans, photos - which is what large PDFs are) took
 *   2.0 to 2.8 times their size when merged and 3.0 to 3.7 times when protected. The factors
 *   below are these, rounded up.
 * - Files that consist of text and structure took 8.6 to 10.5 times their size. Such files are
 *   small (16 MB of them are about 19,000 pages), and the estimate does NOT cover them: it would
 *   turn away most picture files without need. For them the second guard applies - the engine's
 *   own limit, set to the device budget for every job. A job that needs more than the budget
 *   stops by itself with a clear message instead of taking what the browser will give.
 * - A job that makes one result for each file hands every result on as soon as it is finished, so
 *   it needs what its largest file needs, however many files there are.
 * - Pictures other than JPEG are decoded to raw pixels, whose number has little to do with the
 *   size of the file. Their factor is a guess until the decoders check the dimensions first
 *   (step 2b).
 */
export interface MemoryModel {
  factor: number;
  fixedBytes: number;
  /** "sum": all files are held together. "largest": one file at a time. */
  basis: "sum" | "largest";
}

export const MEMORY_MODELS: Record<EngineTool, MemoryModel> = {
  "merge-pdf": { factor: 2.5, fixedBytes: 16 * MB, basis: "sum" },
  "protect-pdf": { factor: 4, fixedBytes: 16 * MB, basis: "largest" },
  "jpg-to-pdf": { factor: 3.5, fixedBytes: 8 * MB, basis: "sum" },
  "png-to-pdf": { factor: 12, fixedBytes: 16 * MB, basis: "sum" },
  "describe-pdf": { factor: 2.5, fixedBytes: 4 * MB, basis: "largest" },
};

/** The estimated memory of a job, from the sizes of its files. */
export function estimatePeakBytes(tool: EngineTool, fileSizes: number[]): number {
  const { factor, fixedBytes, basis } = MEMORY_MODELS[tool];
  const relevant = basis === "sum" ? fileSizes.reduce((sum, size) => sum + size, 0) : Math.max(0, ...fileSizes);
  return Math.ceil(relevant * factor) + fixedBytes;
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
 * The input a tool takes on this budget without a warning, and at all: the size of all files
 * together, or of the largest file for a tool that works on one file at a time.
 */
export function inputLimits(tool: EngineTool, budgetBytes: number): { comfortableBytes: number; largestBytes: number; basis: "sum" | "largest" } {
  const { factor, fixedBytes, basis } = MEMORY_MODELS[tool];
  return {
    comfortableBytes: Math.max(0, Math.floor((budgetBytes / 2 - fixedBytes) / factor)),
    largestBytes: Math.max(0, Math.floor((budgetBytes - fixedBytes) / factor)),
    basis,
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
