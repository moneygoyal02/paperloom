/**
 * Fetches the engine's WebAssembly modules. This is the only module of the engine that makes a
 * request (the lint rules in eslint.config.mjs forbid it everywhere else in src/engine), and all
 * it can ask for is a file of this site, by the name recorded in the build's manifest.
 *
 * - Nothing is fetched before a job needs it, and a module is fetched once per worker.
 * - The browser checks the file against the checksum of the manifest (Subresource Integrity), so a
 *   module that was changed or cut short on the way is refused instead of run.
 * - No cookies, no referrer and no redirects.
 */
import { ENGINE_MANIFEST, type EngineModuleName } from "./generated/manifest";
import { EngineError, LOCAL_CODES } from "./protocol";

export interface FetchedModule {
  module: WebAssembly.Module;
  file: string;
  /** Fetching and compiling, in milliseconds. */
  milliseconds: number;
  /** Compiled while it arrived. Needs the host to label the file as `application/wasm`. */
  streamed: boolean;
  /**
   * Bytes that came over the network for the file, as the browser reports them: the compressed
   * size on a first visit, close to zero when the browser already had the file. Null where the
   * browser does not tell.
   */
  transferBytes: number | null;
}

/** What the browser says the request for a file cost on the network. */
function transferred(address: string): number | null {
  try {
    const entries = performance.getEntriesByType("resource").filter((entry) => entry.name.endsWith(address));
    const size = (entries.at(-1) as PerformanceResourceTiming | undefined)?.transferSize;
    return typeof size === "number" ? size : null;
  } catch {
    return null;
  }
}

/**
 * The address of a module. The site is served from the root of its host today; the prefix is
 * here for the day it is not (it is empty unless NEXT_PUBLIC_BASE_PATH is set at build time, and
 * nothing else in the application supports a sub-folder yet).
 */
export function engineFileAddress(name: EngineModuleName): string {
  return `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/engine/${ENGINE_MANIFEST.modules[name].file}`;
}

function unavailable(name: string, reason: string): EngineError {
  return new EngineError({
    code: LOCAL_CODES.engineUnavailable,
    message: "The processing engine could not be loaded. Check your connection and try again; if it keeps failing, your browser may be too old or an extension may be blocking it.",
    detail: { module: name, reason },
  });
}

export async function fetchEngineModule(name: EngineModuleName): Promise<FetchedModule> {
  if (typeof WebAssembly !== "object" || typeof WebAssembly.compile !== "function") {
    throw unavailable(name, "This browser has no WebAssembly.");
  }
  const entry = ENGINE_MANIFEST.modules[name];
  const started = performance.now();
  let response: Response;
  try {
    response = await fetch(engineFileAddress(name), {
      method: "GET",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      integrity: entry.integrity,
    });
  } catch (error) {
    throw unavailable(name, error instanceof Error ? error.message : "The request failed.");
  }
  if (!response.ok) {
    throw unavailable(name, `The server answered ${response.status}.`);
  }

  try {
    const labelled = (response.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/wasm");
    if (labelled && typeof WebAssembly.compileStreaming === "function") {
      const compiled = await WebAssembly.compileStreaming(response);
      return { module: compiled, file: entry.file, milliseconds: performance.now() - started, streamed: true, transferBytes: transferred(engineFileAddress(name)) };
    }
    const compiled = await WebAssembly.compile(await response.arrayBuffer());
    return { module: compiled, file: entry.file, milliseconds: performance.now() - started, streamed: false, transferBytes: transferred(engineFileAddress(name)) };
  } catch (error) {
    throw unavailable(name, error instanceof Error ? error.message : "The module could not be compiled.");
  }
}
