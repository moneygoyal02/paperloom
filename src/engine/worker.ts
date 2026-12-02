/**
 * The engine worker: fetches the engine when a job needs it, runs the job, answers the pool.
 *
 * - The lock-down runs first (first import).
 * - No engine module is fetched until a job needs it: the core with the first job, the picture
 *   decoders with the first picture that is not a JPEG.
 * - One job at a time; the pool sees to that.
 * - An error the engine reports on purpose is passed on as it is. Anything else - a trap, a panic,
 *   memory that ran out - marks this worker as unusable (`fatal`), and the pool replaces it.
 */
import "./lockdown-worker";

import { fetchEngineModule } from "./assets";
import { installHostReports, knownFailure, unexpectedFailure } from "./failures";
import { ENGINE_MANIFEST } from "./generated/manifest";
import { hasPlatformCipher, runJob, type Core, type CoreMemory, type Images, type ImagesMemory, type JobHost } from "./jobs";
import { LOCAL_CODES, type DiagnosticCommand, type WorkerAnswer, type WorkerRequest } from "./protocol";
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

let core: { bindings: Core; memory: CoreMemory } | null = null;
let images: { bindings: Images; memory: ImagesMemory } | null = null;
let loadLog = { milliseconds: 0, loaded: [] as string[], transferBytes: [] as Array<number | null> };
/** True once the engine stopped unexpectedly: its memory may be in any state. */
let broken = false;

async function needCore(): Promise<{ bindings: Core; memory: CoreMemory }> {
  if (!core) {
    const fetched = await fetchEngineModule("core");
    // The JavaScript side of the module is a script of its own, fetched here and not before.
    const bindings = await import("./generated/core");
    core = { bindings, memory: bindings.initSync({ module: fetched.module }) };
    loadLog.milliseconds += fetched.milliseconds;
    loadLog.loaded.push(fetched.file);
    loadLog.transferBytes.push(fetched.transferBytes);
  }
  return core;
}

async function needImages(): Promise<{ bindings: Images; memory: ImagesMemory }> {
  if (!images) {
    const fetched = await fetchEngineModule("images");
    const bindings = await import("./generated/images");
    images = { bindings, memory: bindings.initSync({ module: fetched.module }) };
    loadLog.milliseconds += fetched.milliseconds;
    loadLog.loaded.push(fetched.file);
    loadLog.transferBytes.push(fetched.transferBytes);
  }
  return images;
}

function memoryBytes(): number {
  return (core?.memory.memory.buffer.byteLength ?? 0) + (images?.memory.memory.buffer.byteLength ?? 0);
}

function heldModules(): string[] {
  return [...(core ? [ENGINE_MANIFEST.modules.core.file] : []), ...(images ? [ENGINE_MANIFEST.modules.images.file] : [])];
}

// --------------------------------------------------------------------------- signs of life

function hostFor(id: number): JobHost {
  let lastProgress = 0;
  let lastSign = 0;
  return {
    core: needCore,
    images: needImages,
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
        engineVersion: core ? core.bindings.engineVersion() : null,
        imagesVersion: images ? images.bindings.imagesVersion() : null,
        closed: (globalThis as unknown as { __paperloomClosed?: string[] }).__paperloomClosed ?? [],
        policyViolations,
        secureContext: typeof isSecureContext === "boolean" ? isSecureContext : null,
        platformCipher: hasPlatformCipher(),
        streams: typeof Blob.prototype.stream === "function",
      };
    }
    case "load": {
      if (diagnostic.module === "core") {
        await needCore();
      } else {
        await needImages();
      }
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
  const work: Promise<WorkerAnswer> =
    request.type === "run"
      ? runJob(request.job, hostFor(id)).then((result) => ({ type: "done", id, result }))
      : diagnose(request.diagnostic).then((value) => ({ type: "diagnosed", id, value, memoryBytes: memoryBytes() }));
  work
    .then((answer) => scope.postMessage(answer))
    .catch((thrown: unknown) => {
      // An answer the engine gave on purpose (a wrong password, a damaged file), a file that could
      // not be read, or an engine module that could not be fetched: the engine is in a defined state.
      const known = reports.outOfMemory || reports.panic ? null : knownFailure(thrown);
      if (known) {
        scope.postMessage({ type: "failed", id, fatal: false, error: known });
        return;
      }
      broken = true;
      scope.postMessage({ type: "failed", id, fatal: true, error: unexpectedFailure(thrown, reports) });
    });
};
