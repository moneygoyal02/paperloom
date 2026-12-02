/**
 * Telling apart the two ways a job can end without a result.
 *
 * - The engine answers on purpose: a wrong password, a damaged file, options that make no sense.
 *   It throws a JSON text with `code`, `message` and `detail`, and stays in a defined state.
 * - The engine stops: memory ran out, or a defect made it stop. WebAssembly then throws a
 *   `RuntimeError`, and the instance must not be used again. Just before it stops, the Rust side
 *   tells the host why, through the two functions installed here.
 */
import { EngineError, LOCAL_CODES, type EngineFailure } from "./protocol";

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
