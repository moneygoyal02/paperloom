/**
 * Telling apart the two ways a job can end without a result.
 *
 * - The engine answers on purpose: a wrong password, a damaged file, options that make no sense.
 *   It throws a JSON text with `code`, `message` and `detail`, and stays in a defined state.
 * - The engine stops: memory ran out, or a defect made it stop. WebAssembly then throws a
 *   `RuntimeError`, and the instance must not be used again. Just before it stops, the Rust side
 *   tells the host why, through the functions installed here.
 *
 * The Office module reports to the same functions (local-engine/office/src/lib.rs), and to a
 * third: a conversion is one long call, and from inside it the module says that it is alive.
 */
import { EngineError, EngineStopped, LOCAL_CODES, type EngineFailure } from "./protocol";

export interface OutOfMemoryReport {
  /** Bytes asked for by the allocation that was refused. */
  requested: number;
  /** Bytes the engine held at that moment. */
  used: number;
  /** The limit of the task, or -1 when the browser itself refused. */
  limit: number;
}

export interface HostReports {
  outOfMemory: OutOfMemoryReport | null;
  panic: string | null;
  /** Who is told that a module is alive in the middle of a long call: the job that is running, if it wants to know. */
  alive: (() => void) | null;
  /** Forget what the last job reported. Who listens for signs of life stays. */
  reset(): void;
}

/**
 * Give the Rust side its two reporting functions. They are looked up by name on the global scope,
 * so they must be installed before the engine's first call.
 */
export function installHostReports(scope: object = globalThis): HostReports {
  const reports: HostReports = {
    outOfMemory: null,
    panic: null,
    alive: null,
    reset() {
      reports.outOfMemory = null;
      reports.panic = null;
    },
  };
  (scope as { __paperloomHost?: unknown }).__paperloomHost = {
    outOfMemory(requested: number, used: number, limit: number) {
      reports.outOfMemory = { requested, used, limit };
    },
    panicked(message: string) {
      reports.panic = message;
    },
    alive() {
      reports.alive?.();
    },
  };
  return reports;
}

/** An error the engine or the job code raised on purpose, or null for anything else. */
export function knownFailure(thrown: unknown): EngineFailure | null {
  if (thrown instanceof EngineError) {
    return { code: thrown.code, message: thrown.message, detail: thrown.detail };
  }
  if (typeof thrown !== "string" || !thrown.startsWith("{")) {
    return null;
  }
  try {
    const parsed = JSON.parse(thrown) as Partial<EngineFailure>;
    return typeof parsed.code === "string" && typeof parsed.message === "string" ? { code: parsed.code, message: parsed.message, detail: parsed.detail ?? {} } : null;
  } catch {
    return null;
  }
}

const BROWSER_REFUSED = "The browser could not give the processing engine more memory. Close other tabs and try again, or use a smaller file.";

/** Anything else that was thrown: the engine stopped. Says why, as far as it is known. */
export function unexpectedFailure(thrown: unknown, reports: HostReports): EngineFailure {
  const reason = thrown instanceof Error ? `${thrown.name}: ${thrown.message}` : String(thrown);
  if (reports.outOfMemory) {
    const byLimit = reports.outOfMemory.limit >= 0;
    return {
      code: LOCAL_CODES.outOfMemory,
      message: byLimit ? "This task needs more memory than it was given on this device. Try a smaller file, or fewer files at once." : BROWSER_REFUSED,
      detail: { ...reports.outOfMemory, refusedBy: byLimit ? "engine limit" : "browser", reason },
    };
  }
  // Memory that cannot be had shows as a RangeError in some browsers before the allocator hears of it.
  if (thrown instanceof RangeError || /out of memory|allocation failed|allocation size overflow|invalid array (buffer )?length/i.test(reason)) {
    return { code: LOCAL_CODES.outOfMemory, message: BROWSER_REFUSED, detail: { refusedBy: "browser", reason } };
  }
  return {
    code: LOCAL_CODES.engineFailure,
    message: "The processing engine stopped unexpectedly. Nothing was changed; please try again.",
    detail: { reason, ...(reports.panic ? { panic: reports.panic } : {}) },
  };
}

/**
 * How a job ended that threw: with what answer, and whether its worker can go on (`fatal` says
 * that it cannot).
 *
 * - An answer given on purpose, with nothing reported besides: the worker stays.
 * - Work that stopped on a file it can name (`EngineStopped`: a document the converter gave up
 *   on): its own words, unless memory ran out - then that is said, of that file.
 * - Anything else: the engine stopped, and why is taken from what it reported.
 */
export function failureOf(thrown: unknown, reports: HostReports): { error: EngineFailure; fatal: boolean } {
  if (!(thrown instanceof EngineStopped)) {
    const known = reports.outOfMemory || reports.panic ? null : knownFailure(thrown);
    return known ? { error: known, fatal: false } : { error: unexpectedFailure(thrown, reports), fatal: true };
  }
  const general = unexpectedFailure(thrown.thrown, reports);
  if (general.code === LOCAL_CODES.outOfMemory) {
    const file = typeof thrown.detail.file === "string" ? thrown.detail.file : null;
    return { error: { ...general, message: file ? `“${file}”: ${general.message}` : general.message, detail: { ...thrown.detail, ...general.detail } }, fatal: true };
  }
  return { error: { code: thrown.code, message: thrown.message, detail: { ...thrown.detail, ...general.detail } }, fatal: true };
}
