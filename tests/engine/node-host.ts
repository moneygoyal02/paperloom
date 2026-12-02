/**
 * Runs the engine's jobs in the test process: the same job code as the browser worker
 * (src/engine/jobs.ts) and the same WebAssembly files (public/engine), read from disk instead of
 * fetched. One process holds one engine instance, like one worker does.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { installHostReports, type HostReports } from "../../src/engine/failures";
import { ENGINE_MANIFEST } from "../../src/engine/generated/manifest";
import type { Core, CoreMemory, Images, ImagesMemory, JobHost } from "../../src/engine/jobs";
import type { CheckCase, CheckManifest } from "../../src/components/engine-check/types";
import type { JobFile } from "../../src/engine/protocol";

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

function moduleFromDisk(name: "core" | "images"): WebAssembly.Module {
  const entry = ENGINE_MANIFEST.modules[name];
  const bytes = readFileSync(join(PROJECT_ROOT, "public", "engine", entry.file));
  const checksum = createHash("sha256").update(bytes).digest("hex");
  if (checksum !== entry.sha256) {
    throw new Error(`public/engine/${entry.file} does not have the checksum of the manifest.`);
  }
  return new WebAssembly.Module(bytes);
}

export interface NodeEngine {
  host: JobHost;
  reports: HostReports;
  /** Which modules have been loaded so far. */
  loaded: string[];
  progress: Array<{ fraction: number; message: string }>;
}

export function nodeEngine(): NodeEngine {
  const reports = installHostReports();
  let core: { bindings: Core; memory: CoreMemory } | null = null;
  let images: { bindings: Images; memory: ImagesMemory } | null = null;
  const loaded: string[] = [];
  const progress: Array<{ fraction: number; message: string }> = [];
  const host: JobHost = {
    async core() {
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
    progress(fraction, message) {
      progress.push({ fraction, message });
    },
    alive() {},
    memoryBytes: () => (core?.memory.memory.buffer.byteLength ?? 0) + (images?.memory.memory.buffer.byteLength ?? 0),
    modules: () => [...loaded],
    loadLog: () => ({ milliseconds: 0, loaded: [...loaded], transferBytes: loaded.map(() => null) }),
  };
  return { host, reports, loaded, progress };
}
