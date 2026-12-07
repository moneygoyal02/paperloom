/**
 * The engine worker: fetches the engine when a job needs it, runs the job, answers the pool.
 *
 * - The lock-down runs first (first import).
 * - No engine module is fetched until a job needs it: the core with the first job of a tool of
 *   the core, the module of the tools that put something on pages with the first job of theirs,
 *   the module that draws pages with the first job that has to see a page, the module that
 *   signs with the first job that brings a certificate, the picture decoders
 *   with the first picture that is not a JPEG, a font with the first text outside the Latin
 *   alphabet, the Brotli decoder and the password preparation with the first file or password
 *   that needs them - and what comes from other authors likewise: the reader of scanned pages
 *   with the first page that has no text of its own, qpdf with the first file that is to be
 *   arranged for fast web view, and the Office module - by far the largest file of all - with
 *   the first Word, Excel or PowerPoint document that is about to be converted.
 * - One job at a time; the pool sees to that.
 * - An error the engine reports on purpose is passed on as it is. Anything else - a trap, a panic,
 *   memory that ran out - marks this worker as unusable (`fatal`), and the pool replaces it.
 */
import "./lockdown-worker";

import { fetchEngineFont, fetchEngineHelper, fetchEngineHelperData, fetchEngineModule, fetchOfficeFile, isEngineFont } from "./assets";
import { failureOf, installHostReports } from "./failures";
import { ENGINE_MANIFEST, type EngineHelperName } from "./generated/manifest";
import { startTextReader, type TextReader } from "./helpers";
import { ocrLanguages, type OcrLanguage } from "./languages";
import {
  hasPlatformCipher,
  runJob,
  type Brotli,
  type BrotliMemory,
  type Core,
  type CoreMemory,
  type Fonts,
  type FontsMemory,
  type Images,
  type ImagesMemory,
  type JobHost,
  type Saslprep,
  type SaslprepMemory,
} from "./jobs";
import { partDecoder, startOffice, unpackParts, type OfficeConverter } from "./office";
import { EngineError, LOCAL_CODES, type DiagnosticCommand, type EngineHelper, type EngineKind, type EngineModule, type WorkerAnswer, type WorkerRequest } from "./protocol";
import { buildZip } from "./zip";

interface WorkerScope {
  postMessage(message: WorkerAnswer): void;
  onmessage: ((event: { data: WorkerRequest }) => void) | null;
  addEventListener(type: string, listener: (event: unknown) => void): void;
}

const scope = globalThis as unknown as WorkerScope;
const reports = installHostReports();

let policyViolations = 0;
scope.addEventListener("securitypolicyviolation", () => {
  policyViolations += 1;
});

// --------------------------------------------------------------------------- modules, fetched when needed

interface Held<Bindings> {
  bindings: Bindings;
  memory: { memory: WebAssembly.Memory };
}

/** What this worker holds. Nothing is here until a job needs it. */
const held: { core?: Held<Core>; edit?: Held<Core>; render?: Held<Core>; sign?: Held<Core>; images?: Held<Images>; fonts?: Held<Fonts>; brotli?: Held<Brotli>; saslprep?: Held<Saslprep> } = {};
const fontFiles = new Map<string, Uint8Array>();
let loadLog = { milliseconds: 0, loaded: [] as string[], transferBytes: [] as Array<number | null> };
/** True once the engine stopped unexpectedly: its memory may be in any state. */
let broken = false;

/**
 * A worker that waits for a file is alive, and says so once a second: a large file on a slow
 * connection takes longer than the pool waits for a sign of life (pool.ts), and a visitor who
 * waits for it must not be told that the engine stopped answering. A request that never ends is
 * ended by the browser, or by the visitor.
 */
async function waiting<Value>(work: Promise<Value>): Promise<Value> {
  const sign = setInterval(() => reports.alive?.(), 1000);
  try {
    return await work;
  } finally {
    clearInterval(sign);
  }
}

/**
 * Fetch a module and start it. The JavaScript side of each module is a script of its own, which
 * the bundler fetches here and not before.
 */
async function load<Bindings extends { initSync(module: { module: WebAssembly.Module }): { memory: WebAssembly.Memory } }>(name: EngineModule, bindings: () => Promise<Bindings>): Promise<Held<Bindings>> {
  const fetched = await waiting(fetchEngineModule(name));
  const side = await bindings();
  const loaded = { bindings: side, memory: side.initSync({ module: fetched.module }) };
  loadLog.milliseconds += fetched.milliseconds;
  loadLog.loaded.push(fetched.file);
  loadLog.transferBytes.push(fetched.transferBytes);
  return loaded;
}

async function needCore(): Promise<{ bindings: Core; memory: CoreMemory }> {
  held.core ??= await load("core", () => import("./generated/core"));
  return held.core as { bindings: Core; memory: CoreMemory };
}

/**
 * The module of the tools that put something on pages. It is called exactly like the core (the
 * same bindings), so the rest of the worker does not have to know which module it holds.
 */
async function needEdit(): Promise<{ bindings: Core; memory: CoreMemory }> {
  held.edit ??= await load("edit", () => import("./generated/edit") as unknown as Promise<Core>);
  return held.edit as { bindings: Core; memory: CoreMemory };
}

/** The module that draws pages. It, too, is called exactly like the core. */
async function needRender(): Promise<{ bindings: Core; memory: CoreMemory }> {
  held.render ??= await load("render", () => import("./generated/render") as unknown as Promise<Core>);
  return held.render as { bindings: Core; memory: CoreMemory };
}

/** The module that signs with a certificate. It, too, is called exactly like the core. */
async function needSign(): Promise<{ bindings: Core; memory: CoreMemory }> {
  held.sign ??= await load("sign", () => import("./generated/sign") as unknown as Promise<Core>);
  return held.sign as { bindings: Core; memory: CoreMemory };
}

/** The module for a job: the one its tool needs. */
function needEngine(kind: EngineKind): Promise<{ bindings: Core; memory: CoreMemory }> {
  return kind === "render" ? needRender() : kind === "sign" ? needSign() : kind === "edit" ? needEdit() : needCore();
}

async function needImages(): Promise<{ bindings: Images; memory: ImagesMemory }> {
  held.images ??= await load("images", () => import("./generated/images"));
  return held.images as { bindings: Images; memory: ImagesMemory };
}

async function needFonts(): Promise<{ bindings: Fonts; memory: FontsMemory }> {
  held.fonts ??= await load("fonts", () => import("./generated/fonts"));
  return held.fonts as { bindings: Fonts; memory: FontsMemory };
}

async function needBrotli(): Promise<{ bindings: Brotli; memory: BrotliMemory }> {
  held.brotli ??= await load("brotli", () => import("./generated/brotli"));
  return held.brotli as { bindings: Brotli; memory: BrotliMemory };
}

async function needSaslprep(): Promise<{ bindings: Saslprep; memory: SaslprepMemory }> {
  held.saslprep ??= await load("saslprep", () => import("./generated/saslprep"));
  return held.saslprep as { bindings: Saslprep; memory: SaslprepMemory };
}

// --------------------------------------------------------------------------- the helpers from other authors

/**
 * What this worker holds of the two helpers: the reader of scanned pages once it is started -
 * with the language it was started for -, and qpdf compiled.
 */
const helpers: { reader?: TextReader; language?: string; qpdf?: WebAssembly.Module; files: string[] } = { files: [] };

/** Fetch a file of a helper, and note that it was fetched. */
async function helperFile<Fetched extends { file: string; milliseconds: number; transferBytes: number | null }>(fetching: Promise<Fetched>): Promise<Fetched> {
  const fetched = await waiting(fetching);
  loadLog.milliseconds += fetched.milliseconds;
  loadLog.loaded.push(fetched.file);
  loadLog.transferBytes.push(fetched.transferBytes);
  helpers.files.push(fetched.file);
  return fetched;
}

/**
 * Tesseract, started with what it has learned about one language: the one a job asks for, or
 * the first this build has (src/engine/languages.ts). Kept for the next page and the next job;
 * a job in another language starts it anew, with the file of that language.
 */
async function needTextReader(language: OcrLanguage = ocrLanguages[0]): Promise<TextReader> {
  if (helpers.reader && helpers.language !== language.code) {
    dropTextReader();
  }
  helpers.reader ??= await startTextReader(
    async (fast) => (await helperFile(fetchEngineHelper(fast ? "tesseract" : "tesseract-plain"))).module,
    async () => (await helperFile(fetchEngineHelperData(language.helper))).bytes,
  );
  helpers.language = language.code;
  return helpers.reader;
}

function dropTextReader(): void {
  const names: EngineHelperName[] = ["tesseract", "tesseract-plain", ...ocrLanguages.map((language) => language.helper)];
  const files = names.map((name) => ENGINE_MANIFEST.helpers[name].file as string);
  try {
    helpers.reader?.end();
  } catch {
    // It has stopped; its memory goes with the last reference to it.
  }
  helpers.reader = undefined;
  helpers.files = helpers.files.filter((file) => !files.includes(file));
}

/** qpdf, compiled. Every file it works on gets a start of its own (src/engine/helpers.ts). */
async function needQpdf(): Promise<WebAssembly.Module> {
  helpers.qpdf ??= (await helperFile(fetchEngineHelper("qpdf"))).module;
  return helpers.qpdf;
}

// --------------------------------------------------------------------------- the Office module

/**
 * The Office module of this worker, started with its fonts, once a document was about to be
 * converted. It is no module of the engine: a converter from another author, forty times the
 * size of the core, which only a task of the three Office tools fetches (office.ts).
 */
let office: { converter: OfficeConverter; memory: WebAssembly.Memory; files: string[] } | undefined;

function officeUnavailable(reason: unknown): EngineError {
  return new EngineError({
    code: LOCAL_CODES.engineUnavailable,
    message: "The converter for Office documents could not be started. Your browser may be too old, or the device may be short of memory; close other tabs and try again.",
    detail: { reason: reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason) },
  });
}

/**
 * Fetch the two files of the Office module, unpack them and start the converter.
 *
 * Both files are compressed in parts (scripts/office-files.mjs); the engine's own Brotli decoder
 * unpacks them, so that no file of this site depends on how a host labels it. Every part is
 * unpacked piece by piece into the place the module is compiled from: neither the decoder nor
 * this worker ever holds the module twice.
 */
async function needOffice(): Promise<OfficeConverter> {
  if (office) {
    return office.converter;
  }
  const record = ENGINE_MANIFEST.office;
  const [moduleFile, fontsFile, decoder] = await waiting(Promise.all([fetchOfficeFile("module"), fetchOfficeFile("fonts"), needBrotli()]));
  const started = performance.now();
  const decode = partDecoder((part) => new decoder.bindings.BrotliReader(part));
  let compiled: WebAssembly.Module;
  let fonts: Uint8Array[];
  try {
    const unpacked = unpackParts(moduleFile.bytes, record.module.parts, decode, () => reports.alive?.());
    compiled = await waiting(WebAssembly.compile(unpacked.whole));
    fonts = unpackParts(fontsFile.bytes, record.fonts.parts, decode).pieces;
  } catch (error) {
    throw officeUnavailable(error);
  }
  const side = await import("./generated/office");
  let memory: WebAssembly.Memory;
  let converter: OfficeConverter;
  try {
    memory = side.initSync({ module: compiled }).memory;
    converter = startOffice(side, memory, fonts);
  } catch (error) {
    throw officeUnavailable(error);
  }
  office = { converter, memory, files: [moduleFile.file, fontsFile.file] };
  loadLog.milliseconds += moduleFile.milliseconds + fontsFile.milliseconds + (performance.now() - started);
  loadLog.loaded.push(moduleFile.file, fontsFile.file);
  loadLog.transferBytes.push(moduleFile.transferBytes, fontsFile.transferBytes);
  return converter;
}

const LOADERS: Record<EngineModule | EngineHelper | "office", () => Promise<unknown>> = {
  office: needOffice,
  core: needCore,
  edit: needEdit,
  render: needRender,
  sign: needSign,
  images: needImages,
  fonts: needFonts,
  brotli: needBrotli,
  saslprep: needSaslprep,
  ocr: () => needTextReader(),
  qpdf: needQpdf,
};

/** A font file for text outside the Latin alphabet. Kept for the next job of this worker. */
async function fontFile(name: string): Promise<Uint8Array> {
  const known = fontFiles.get(name);
  if (known) {
    return known;
  }
  if (!isEngineFont(name)) {
    throw new EngineError({ code: LOCAL_CODES.engineUnavailable, message: "The font for this text is not part of this build.", detail: { font: name } });
  }
  const fetched = await waiting(fetchEngineFont(name));
  fontFiles.set(name, fetched.bytes);
  loadLog.milliseconds += fetched.milliseconds;
  loadLog.loaded.push(fetched.file);
  loadLog.transferBytes.push(fetched.transferBytes);
  return fetched.bytes;
}

/** The WebAssembly memories this worker holds: those of the engine's modules, that of the reader of scanned pages, and that of the Office module. */
function memoryBytes(): number {
  return Object.values(held).reduce((sum, module) => sum + (module?.memory.memory.buffer.byteLength ?? 0), 0) + (helpers.reader?.memoryBytes() ?? 0) + (office?.memory.buffer.byteLength ?? 0);
}

function heldModules(): string[] {
  const names = Object.keys(held) as EngineModule[];
  return [...names.filter((name) => held[name]).map((name) => ENGINE_MANIFEST.modules[name].file as string), ...helpers.files, ...(office?.files ?? [])];
}

// --------------------------------------------------------------------------- signs of life

function hostFor(id: number): JobHost {
  let lastProgress = 0;
  let lastSign = 0;
  return {
    engine: needEngine,
    images: needImages,
    fonts: needFonts,
    brotli: needBrotli,
    saslprep: needSaslprep,
    fontFile,
    textReader: needTextReader,
    dropTextReader,
    qpdf: needQpdf,
    office: needOffice,
    progress(fraction, message) {
      const now = performance.now();
      // At most ten messages a second; the last step always goes out.
      if (fraction >= 1 || now - lastProgress >= 100) {
        lastProgress = now;
        lastSign = now;
        scope.postMessage({ type: "progress", id, fraction, message });
      }
    },
    alive() {
      const now = performance.now();
      if (now - lastSign >= 250) {
        lastSign = now;
        scope.postMessage({ type: "alive", id });
      }
    },
    memoryBytes,
    modules: heldModules,
    loadLog: () => loadLog,
  };
}

// --------------------------------------------------------------------------- measurements for the check page

async function diagnose(diagnostic: DiagnosticCommand): Promise<unknown> {
  switch (diagnostic.command) {
    case "state": {
      return {
        modules: heldModules(),
        memoryBytes: memoryBytes(),
        engineVersion: held.core ? held.core.bindings.engineVersion() : null,
        editVersion: held.edit ? held.edit.bindings.engineVersion() : null,
        renderVersion: held.render ? held.render.bindings.engineVersion() : null,
        signVersion: held.sign ? held.sign.bindings.engineVersion() : null,
        imagesVersion: held.images ? held.images.bindings.imagesVersion() : null,
        fontsVersion: held.fonts ? held.fonts.bindings.fontsVersion() : null,
        brotliVersion: held.brotli ? held.brotli.bindings.brotliVersion() : null,
        saslprepVersion: held.saslprep ? held.saslprep.bindings.saslprepVersion() : null,
        officeVersion: office ? office.converter.version() : null,
        fontFiles: [...fontFiles.keys()],
        closed: (globalThis as unknown as { __paperloomClosed?: string[] }).__paperloomClosed ?? [],
        policyViolations,
        secureContext: typeof isSecureContext === "boolean" ? isSecureContext : null,
        platformCipher: hasPlatformCipher(),
        streams: typeof Blob.prototype.stream === "function",
      };
    }
    case "load": {
      await LOADERS[diagnostic.module]();
      return { loaded: loadLog.loaded, milliseconds: loadLog.milliseconds, modules: heldModules() };
    }
    case "allocate": {
      const engine = (await needCore()).bindings;
      if (diagnostic.limitBytes !== undefined) {
        engine.setMemoryLimit(diagnostic.limitBytes);
      }
      const heldMegabytes = engine.diagnosticAllocate(diagnostic.megabytes);
      return { heldMegabytes, usedBytes: engine.memoryUsed() };
    }
    case "release": {
      const engine = (await needCore()).bindings;
      engine.diagnosticRelease();
      return { usedBytes: engine.memoryUsed() };
    }
    case "fail": {
      (await needCore()).bindings.diagnosticFail();
      return null;
    }
    case "vanish": {
      // Gone without a word: the pool has to notice the silence by itself.
      (globalThis as unknown as { close(): void }).close();
      return new Promise(() => undefined);
    }
    case "aes": {
      const engine = (await needCore()).bindings;
      if (diagnostic.cipher === "engine") {
        const started = performance.now();
        const check = engine.diagnosticAes(diagnostic.megabytes, diagnostic.keyBytes, diagnostic.decrypt === true);
        return { milliseconds: performance.now() - started, megabytes: diagnostic.megabytes, check };
      }
      if (!hasPlatformCipher()) {
        return { milliseconds: null, megabytes: diagnostic.megabytes, missing: true };
      }
      const key = await crypto.subtle.importKey("raw", new Uint8Array(diagnostic.keyBytes).fill(0x5a), "AES-CBC", false, ["encrypt", "decrypt"]);
      const iv = new Uint8Array(16).fill(0xa5);
      const block = new Uint8Array(1024 * 1024);
      for (let index = 0; index < block.length; index += 1) {
        block[index] = (index * 131 + 7) & 0xff;
      }
      const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv }, key, block));
      const started = performance.now();
      let total = 0;
      for (let round = 0; round < diagnostic.megabytes; round += 1) {
        const produced = diagnostic.decrypt ? await crypto.subtle.decrypt({ name: "AES-CBC", iv }, key, encrypted) : await crypto.subtle.encrypt({ name: "AES-CBC", iv }, key, block);
        total += produced.byteLength;
      }
      return { milliseconds: performance.now() - started, megabytes: diagnostic.megabytes, check: total };
    }
    case "network": {
      return probeNetwork(diagnostic.foreign);
    }
    case "zip": {
      const blob = await buildZip(diagnostic.files);
      return { blob, size: blob.size };
    }
  }
}

/**
 * Tries, from inside the worker, what must not work. Nothing here carries a visitor's data: the
 * requests are empty and go to an address the check page names (a listener of the test, or nowhere).
 */
async function probeNetwork(foreign: string): Promise<unknown> {
  const attempts: Record<string, string> = {};
  const attempt = async (name: string, action: () => unknown): Promise<void> => {
    try {
      await action();
      attempts[name] = "went through";
    } catch (error) {
      attempts[name] = `refused: ${error instanceof Error ? error.message : String(error)}`.slice(0, 200);
    }
  };
  const names = globalThis as unknown as Record<string, unknown>;
  const request = names.fetch as ((address: string, init?: RequestInit) => Promise<unknown>) | undefined;
  await attempt("fetch to another site", () => {
    if (!request) {
      throw new Error("fetch does not exist");
    }
    return request(`${foreign}/probe/worker-fetch`, { mode: "no-cors" });
  });
  await attempt("fetch with a body", () => {
    if (!request) {
      throw new Error("fetch does not exist");
    }
    return request("/probe/worker-post", { method: "POST", body: "probe" });
  });
  await attempt("WebSocket", () => {
    const Socket = names.WebSocket as (new (address: string) => unknown) | undefined;
    if (!Socket) {
      throw new Error("WebSocket does not exist");
    }
    return new Socket(`${foreign.replace(/^http/, "ws")}/probe/worker-socket`);
  });
  await attempt("EventSource", () => {
    const Source = names.EventSource as (new (address: string) => unknown) | undefined;
    if (!Source) {
      throw new Error("EventSource does not exist");
    }
    return new Source(`${foreign}/probe/worker-events`);
  });
  await attempt("XMLHttpRequest to another site", () => {
    const Request = names.XMLHttpRequest as (new () => { open(method: string, address: string): void; send(): void }) | undefined;
    if (!Request) {
      throw new Error("XMLHttpRequest does not exist");
    }
    const sender = new Request();
    sender.open("GET", `${foreign}/probe/worker-xhr`);
    sender.send();
  });
  await attempt("a worker inside the worker", () => {
    const Nested = names.Worker as (new (address: string) => unknown) | undefined;
    if (!Nested) {
      throw new Error("Worker does not exist");
    }
    return new Nested("data:text/javascript,");
  });
  // Violations of the policy are reported a moment later.
  await new Promise((resolve) => setTimeout(resolve, 200));
  return { attempts, policyViolations };
}

// --------------------------------------------------------------------------- messages

scope.onmessage = (event) => {
  const request = event.data;
  const id = request.id;
  if (broken) {
    scope.postMessage({ type: "failed", id, fatal: true, error: { code: LOCAL_CODES.engineFailure, message: "This worker's engine has stopped and cannot be used again.", detail: {} } });
    return;
  }
  reports.reset();
  loadLog = { milliseconds: 0, loaded: [], transferBytes: [] };
  const host = hostFor(id);
  // A module that says from inside a long call that it is alive, and a worker that waits for a
  // file: both tell the pool through the job that is running now.
  reports.alive = () => host.alive();
  const work: Promise<WorkerAnswer> =
    request.type === "run"
      ? runJob(request.job, host).then((result) => ({ type: "done", id, result }))
      : request.type === "zip"
        ? // The archive is put together from the results as they are; the engine is not needed for it.
          buildZip(request.files).then((blob) => ({ type: "diagnosed", id, value: { blob, size: blob.size }, memoryBytes: memoryBytes() }))
        : diagnose(request.diagnostic).then((value) => ({ type: "diagnosed", id, value, memoryBytes: memoryBytes() }));
  work
    .then((answer) => scope.postMessage(answer))
    .catch((thrown: unknown) => {
      // An answer the engine gave on purpose (a wrong password, a damaged file), a file that could
      // not be read, or an engine module that could not be fetched: the engine is in a defined
      // state. Anything else, and this worker is not used again.
      const { error, fatal } = failureOf(thrown, reports);
      broken = fatal;
      scope.postMessage({ type: "failed", id, fatal, error });
    });
};
