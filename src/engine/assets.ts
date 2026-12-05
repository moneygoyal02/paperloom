/**
 * Fetches the engine's files: its WebAssembly modules, the font files for text outside the
 * Latin alphabet, the two helpers from other authors, and the two files of the Office module.
 * This is the only module of the engine that makes a request (the lint rules in
 * eslint.config.mjs forbid it everywhere else in src/engine), and all it can ask for is a file
 * of this site, by the name recorded in the build's manifest.
 *
 * - Nothing is fetched before a job needs it, and a file is fetched once per worker.
 * - The browser checks the file against the checksum of the manifest (Subresource Integrity), so a
 *   module that was changed or cut short on the way is refused instead of run.
 * - No cookies, no referrer and no redirects.
 */
import { ENGINE_MANIFEST, type EngineFontName, type EngineHelperName, type EngineModuleName, type OfficeFileName } from "./generated/manifest";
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

/** Fetch a WebAssembly file of this site, have the browser check it, and compile it. */
async function fetchCompiled(name: string, address: string, entry: { file: string; integrity: string }): Promise<FetchedModule> {
  if (typeof WebAssembly !== "object" || typeof WebAssembly.compile !== "function") {
    throw unavailable(name, "This browser has no WebAssembly.");
  }
  const started = performance.now();
  let response: Response;
  try {
    response = await fetch(address, {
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
      return { module: compiled, file: entry.file, milliseconds: performance.now() - started, streamed: true, transferBytes: transferred(address) };
    }
    const compiled = await WebAssembly.compile(await response.arrayBuffer());
    return { module: compiled, file: entry.file, milliseconds: performance.now() - started, streamed: false, transferBytes: transferred(address) };
  } catch (error) {
    throw unavailable(name, error instanceof Error ? error.message : "The module could not be compiled.");
  }
}

export async function fetchEngineModule(name: EngineModuleName): Promise<FetchedModule> {
  return fetchCompiled(name, engineFileAddress(name), ENGINE_MANIFEST.modules[name]);
}

export function isEngineFont(name: string): name is EngineFontName {
  return Object.prototype.hasOwnProperty.call(ENGINE_MANIFEST.fonts, name);
}

export function engineFontAddress(name: EngineFontName): string {
  return `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/engine/${ENGINE_MANIFEST.fonts[name].file}`;
}

export interface FetchedFont {
  bytes: Uint8Array;
  file: string;
  milliseconds: number;
  transferBytes: number | null;
}

/** Fetch a file of this site as it is, and have the browser check it. `failed` makes the error. */
async function fetchBytes(address: string, entry: { file: string; integrity: string }, failed: (reason: string) => EngineError): Promise<FetchedFont> {
  const started = performance.now();
  let response: Response;
  try {
    response = await fetch(address, {
      method: "GET",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      integrity: entry.integrity,
    });
  } catch (error) {
    throw failed(error instanceof Error ? error.message : "The request failed.");
  }
  if (!response.ok) {
    throw failed(`The server answered ${response.status}.`);
  }
  try {
    const bytes = new Uint8Array(await response.arrayBuffer());
    return { bytes, file: entry.file, milliseconds: performance.now() - started, transferBytes: transferred(address) };
  } catch (error) {
    throw failed(error instanceof Error ? error.message : "The file could not be read.");
  }
}

/**
 * A font file for text the fonts built into PDF readers cannot draw. Fetched like a module: by
 * its name in the manifest, checked against its checksum, without cookies, referrer or redirects.
 */
export async function fetchEngineFont(name: EngineFontName): Promise<FetchedFont> {
  return fetchBytes(
    engineFontAddress(name),
    ENGINE_MANIFEST.fonts[name],
    (reason) =>
      new EngineError({
        code: LOCAL_CODES.engineUnavailable,
        message: "The font for this text could not be loaded. Check your connection and try again.",
        detail: { font: name, reason },
      }),
  );
}

// --------------------------------------------------------------------------- the helpers from other authors

export function engineHelperAddress(name: EngineHelperName): string {
  return `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/engine/${ENGINE_MANIFEST.helpers[name].file}`;
}

/**
 * The program of a helper - Tesseract or qpdf -, compiled. Fetched like a module of the engine:
 * by its name in the manifest, checked against its checksum, without cookies, referrer or redirects.
 */
export async function fetchEngineHelper(name: EngineHelperName): Promise<FetchedModule> {
  return fetchCompiled(name, engineHelperAddress(name), ENGINE_MANIFEST.helpers[name]);
}

/** A file a helper works with: what Tesseract has learned about a language. */
export async function fetchEngineHelperData(name: EngineHelperName): Promise<FetchedFont> {
  return fetchBytes(engineHelperAddress(name), ENGINE_MANIFEST.helpers[name], (reason) => unavailable(name, reason));
}

// --------------------------------------------------------------------------- the Office module

export function officeFileAddress(name: OfficeFileName): string {
  return `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/engine/${ENGINE_MANIFEST.office[name].file}`;
}

/**
 * A file of the Office module: the converter, or the fonts that stand in for those of Office
 * documents - each compressed, in parts (scripts/office-files.mjs). Fetched like every other
 * file of the engine: by its name in the manifest, checked by the browser against its checksum,
 * without cookies, referrer or redirects. It arrives as it is stored: its ending tells a host
 * nothing that would make it change the bytes on the way.
 */
export async function fetchOfficeFile(name: OfficeFileName): Promise<FetchedFont> {
  return fetchBytes(
    officeFileAddress(name),
    ENGINE_MANIFEST.office[name],
    (reason) =>
      new EngineError({
        code: LOCAL_CODES.engineUnavailable,
        message: "The converter for Office documents could not be loaded. Check your connection and try again; if it keeps failing, an extension may be blocking it.",
        detail: { file: ENGINE_MANIFEST.office[name].file, reason },
      }),
  );
}
