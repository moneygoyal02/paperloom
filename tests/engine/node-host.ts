/**
 * Runs the engine's jobs in the test process: the same job code as the browser worker
 * (src/engine/jobs.ts) and the same WebAssembly files (public/engine), read from disk instead of
 * fetched. One process holds one engine instance, like one worker does.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { installHostReports, type HostReports } from "../../src/engine/failures";
import { ENGINE_MANIFEST, type EngineHelperName } from "../../src/engine/generated/manifest";
import { startTextReader, type TextReader } from "../../src/engine/helpers";
import type { Brotli, BrotliMemory, Core, CoreMemory, Fonts, FontsMemory, Images, ImagesMemory, JobHost, Saslprep, SaslprepMemory } from "../../src/engine/jobs";
import { partDecoder, startOffice, unpackParts, type OfficeConverter } from "../../src/engine/office";
import type { CheckCase, CheckManifest } from "../../src/components/engine-check/types";
import type { EngineModule, JobFile } from "../../src/engine/protocol";

export type { CheckCase, CheckManifest };

export const PROJECT_ROOT = join(__dirname, "..", "..");
/**
 * The reference of the engine check: the sample files and what the native engine made of every
 * case. It is committed, so these tests need no Rust toolchain; `npm run check:reference` makes it
 * again after a change to the engine.
 */
export const CHECK_FOLDER = join(PROJECT_ROOT, "tests", "engine", "reference");

let manifest: CheckManifest | null = null;
const checkedSamples = new Set<string>();

export function readCheckManifest(): CheckManifest {
  manifest ??= JSON.parse(readFileSync(join(CHECK_FOLDER, "manifest.json"), "utf8")) as CheckManifest;
  return manifest;
}

/**
 * A sample file of the reference. Results are compared by checksum, so the input has to be the
 * file the reference was made with: it is compared with the manifest the first time it is read.
 */
export function sampleFile(name: string, password?: string): JobFile {
  const bytes = readFileSync(join(CHECK_FOLDER, "files", name));
  if (!checkedSamples.has(name)) {
    const recorded = readCheckManifest().samples.find((sample) => sample.name === name);
    if (!recorded) {
      throw new Error(`tests/engine/reference/manifest.json does not list ${name}.`);
    }
    if (bytes.length !== recorded.bytes || createHash("sha256").update(bytes).digest("hex") !== recorded.sha256) {
      throw new Error(`tests/engine/reference/files/${name} is not the file its manifest describes. The reference files must be stored unchanged (see .gitattributes).`);
    }
    checkedSamples.add(name);
  }
  return { blob: new Blob([bytes]), name, password };
}

export async function sha256(blob: Blob): Promise<string> {
  return createHash("sha256")
    .update(new Uint8Array(await blob.arrayBuffer()))
    .digest("hex");
}

function moduleFromDisk(name: EngineModule): WebAssembly.Module {
  const entry = ENGINE_MANIFEST.modules[name];
  const bytes = readFileSync(join(PROJECT_ROOT, "public", "engine", entry.file));
  const checksum = createHash("sha256").update(bytes).digest("hex");
  if (checksum !== entry.sha256) {
    throw new Error(`public/engine/${entry.file} does not have the checksum of the manifest.`);
  }
  return new WebAssembly.Module(bytes);
}

/** A file of one of the helpers from other authors, read from disk and compared with the manifest like a module. */
function helperFromDisk(name: EngineHelperName) {
  const entry = ENGINE_MANIFEST.helpers[name];
  const bytes = readFileSync(join(PROJECT_ROOT, "public", "engine", entry.file));
  if (createHash("sha256").update(bytes).digest("hex") !== entry.sha256) {
    throw new Error(`public/engine/${entry.file} does not have the checksum of the manifest.`);
  }
  return bytes;
}

/** A file of the Office module, read from disk and compared with the manifest like a module. */
function officeFromDisk(name: "module" | "fonts"): Uint8Array {
  const entry = ENGINE_MANIFEST.office[name];
  const bytes = readFileSync(join(PROJECT_ROOT, "public", "engine", entry.file));
  if (bytes.length !== entry.bytes || createHash("sha256").update(bytes).digest("hex") !== entry.sha256) {
    throw new Error(`public/engine/${entry.file} does not have the checksum of the manifest.`);
  }
  return new Uint8Array(bytes);
}

export interface NodeEngine {
  host: JobHost;
  reports: HostReports;
  /** Which modules have been loaded so far. */
  loaded: string[];
  progress: Array<{ fraction: number; message: string }>;
  /** How often a job said that it was alive - from outside a long call, or from inside one (the Office module). */
  signs(): number;
  /** The size of the memory of every module that was loaded, in bytes: a memory never shrinks, so this is the most each one held. */
  memoryByModule(): Record<string, number>;
}

/** A font file of the build, read from disk and compared with the manifest like a module. */
function fontFromDisk(name: string): Uint8Array {
  const entry = (ENGINE_MANIFEST.fonts as Record<string, { file: string; sha256: string } | undefined>)[name];
  if (!entry) {
    throw new Error(`The manifest of the engine lists no font called ${name}.`);
  }
  const bytes = readFileSync(join(PROJECT_ROOT, "public", "engine", entry.file));
  if (createHash("sha256").update(bytes).digest("hex") !== entry.sha256) {
    throw new Error(`public/engine/${entry.file} does not have the checksum of the manifest.`);
  }
  return new Uint8Array(bytes);
}

/**
 * `plainTextReader`: read scanned pages with the build of Tesseract for browsers without the SIMD
 * instructions of WebAssembly, whatever this version of Node could run.
 */
/**
 * What the modules report to - why one stopped, and that one is alive. A process has one of each
 * module, however many engines a test makes for itself, so it has one place they report to.
 */
let hostReports: HostReports | null = null;

export function nodeEngine(choices: { plainTextReader?: boolean } = {}): NodeEngine {
  hostReports ??= installHostReports();
  const reports = hostReports;
  let core: { bindings: Core; memory: CoreMemory } | null = null;
  let edit: { bindings: Core; memory: CoreMemory } | null = null;
  let render: { bindings: Core; memory: CoreMemory } | null = null;
  /** The module that signs with a certificate. */
  let signing: { bindings: Core; memory: CoreMemory } | null = null;
  let images: { bindings: Images; memory: ImagesMemory } | null = null;
  let fonts: { bindings: Fonts; memory: FontsMemory } | null = null;
  let brotli: { bindings: Brotli; memory: BrotliMemory } | null = null;
  let saslprep: { bindings: Saslprep; memory: SaslprepMemory } | null = null;
  let reader: TextReader | null = null;
  let readerLanguage: string | null = null;
  let qpdf: WebAssembly.Module | null = null;
  let office: { converter: OfficeConverter; memory: WebAssembly.Memory } | null = null;
  let signs = 0;
  const fontFiles = new Map<string, Uint8Array>();
  const loaded: string[] = [];
  const progress: Array<{ fraction: number; message: string }> = [];
  const host: JobHost = {
    async engine(kind) {
      if (kind === "render") {
        // The module that draws pages is called exactly like the core.
        if (!render) {
          const bindings = (await import("../../src/engine/generated/render.js")) as unknown as Core;
          render = { bindings, memory: bindings.initSync({ module: moduleFromDisk("render") }) };
          loaded.push("render");
        }
        return render;
      }
      if (kind === "sign") {
        // So is the module that signs with a certificate.
        if (!signing) {
          const bindings = (await import("../../src/engine/generated/sign.js")) as unknown as Core;
          signing = { bindings, memory: bindings.initSync({ module: moduleFromDisk("sign") }) };
          loaded.push("sign");
        }
        return signing;
      }
      if (kind === "edit") {
        // So is the module of the tools that put something on pages.
        if (!edit) {
          const bindings = (await import("../../src/engine/generated/edit.js")) as unknown as Core;
          edit = { bindings, memory: bindings.initSync({ module: moduleFromDisk("edit") }) };
          loaded.push("edit");
        }
        return edit;
      }
      if (!core) {
        const bindings = (await import("../../src/engine/generated/core.js")) as unknown as Core;
        core = { bindings, memory: bindings.initSync({ module: moduleFromDisk("core") }) };
        loaded.push("core");
      }
      return core;
    },
    async images() {
      if (!images) {
        const bindings = (await import("../../src/engine/generated/images.js")) as unknown as Images;
        images = { bindings, memory: bindings.initSync({ module: moduleFromDisk("images") }) };
        loaded.push("images");
      }
      return images;
    },
    async fonts() {
      if (!fonts) {
        const bindings = (await import("../../src/engine/generated/fonts.js")) as unknown as Fonts;
        fonts = { bindings, memory: bindings.initSync({ module: moduleFromDisk("fonts") }) };
        loaded.push("fonts");
      }
      return fonts;
    },
    async brotli() {
      if (!brotli) {
        const bindings = (await import("../../src/engine/generated/brotli.js")) as unknown as Brotli;
        brotli = { bindings, memory: bindings.initSync({ module: moduleFromDisk("brotli") }) };
        loaded.push("brotli");
      }
      return brotli;
    },
    async saslprep() {
      if (!saslprep) {
        const bindings = (await import("../../src/engine/generated/saslprep.js")) as unknown as Saslprep;
        saslprep = { bindings, memory: bindings.initSync({ module: moduleFromDisk("saslprep") }) };
        loaded.push("saslprep");
      }
      return saslprep;
    },
    async fontFile(name) {
      let bytes = fontFiles.get(name);
      if (!bytes) {
        bytes = fontFromDisk(name);
        fontFiles.set(name, bytes);
        loaded.push(`font:${name}`);
      }
      return bytes;
    },
    async textReader(language) {
      // Like a worker: one reader, started anew for a job in another language.
      if (reader && readerLanguage !== language.code) {
        reader.end();
        reader = null;
      }
      if (!reader) {
        reader = await startTextReader(
          async (fast) => {
            const program = fast && !choices.plainTextReader ? "tesseract" : "tesseract-plain";
            loaded.push(`helper:${program}`);
            return new WebAssembly.Module(helperFromDisk(program));
          },
          async () => {
            loaded.push(`helper:${language.helper}`);
            return new Uint8Array(helperFromDisk(language.helper));
          },
        );
        readerLanguage = language.code;
      }
      return reader;
    },
    dropTextReader() {
      reader = null;
    },
    async qpdf() {
      if (!qpdf) {
        qpdf = new WebAssembly.Module(helperFromDisk("qpdf"));
        loaded.push("helper:qpdf");
      }
      return qpdf;
    },
    async office() {
      // The module says from inside a conversion that it is alive: to the engine whose task this is.
      reports.alive = () => host.alive();
      if (!office) {
        // As a worker does it (src/engine/worker.ts): both files of the module, unpacked part by
        // part with the engine's own Brotli decoder, the module compiled and started with its fonts.
        const record = ENGINE_MANIFEST.office;
        const decoder = (await host.brotli()).bindings;
        const decode = partDecoder((part) => new decoder.BrotliReader(part));
        const unpacked = unpackParts(officeFromDisk("module"), record.module.parts, decode);
        if (createHash("sha256").update(unpacked.whole).digest("hex") !== record.module.unpackedSha256) {
          throw new Error(`public/engine/${record.module.file} does not unpack to the module the manifest records.`);
        }
        const bindings = await import("../../src/engine/generated/office.js");
        const memory = bindings.initSync({ module: new WebAssembly.Module(unpacked.whole) }).memory;
        office = { converter: startOffice(bindings, memory, unpackParts(officeFromDisk("fonts"), record.fonts.parts, decode).pieces), memory };
        // Named like the files of the two helpers: they, too, come from other authors, and a case names them the same way.
        loaded.push("helper:office", "helper:office-fonts");
      }
      return office.converter;
    },
    progress(fraction, message) {
      progress.push({ fraction, message });
    },
    alive() {
      signs += 1;
    },
    memoryBytes: () => [core, edit, render, signing, images, fonts, brotli, saslprep].reduce((sum, module) => sum + (module?.memory.memory.buffer.byteLength ?? 0), 0) + (reader?.memoryBytes() ?? 0) + (office?.memory.buffer.byteLength ?? 0),
    modules: () => [...loaded],
    loadLog: () => ({ milliseconds: 0, loaded: [...loaded], transferBytes: loaded.map(() => null) }),
  };
  const memoryByModule = (): Record<string, number> => ({
    ...Object.fromEntries(
      Object.entries({ core, edit, render, sign: signing, images, fonts, brotli, saslprep })
        .filter(([, module]) => module !== null)
        .map(([name, module]) => [name, module?.memory.memory.buffer.byteLength ?? 0]),
    ),
    ...(reader ? { "helper:tesseract": reader.memoryBytes() } : {}),
    ...(office ? { "helper:office": office.memory.buffer.byteLength } : {}),
  });
  return { host, reports, loaded, progress, memoryByModule, signs: () => signs };
}
