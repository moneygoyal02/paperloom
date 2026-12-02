// Shows what the engine holds between the files of one task, and where: for looking into
// fragmentation. A WebAssembly memory only grows, so a small block that stays in the middle of
// the memory can force it to grow although enough is free in all.
//
//   node --import tsx scripts/experiments/trace-allocations.mjs [tool] [megabytes of each file, in order]
//   node --import tsx scripts/experiments/trace-allocations.mjs protect-pdf 8,32,12,28,16,24,20,32,8,32
//
// It builds the core with the feature "trace-alloc" (local-engine/crates/core/src/alloc.rs) into a
// folder of its own - the modules that ship are not touched - and runs one job through the job
// code of the browser worker (src/engine/jobs.ts), with files made on the spot
// (src/components/engine-check/big-file.ts). After each result it prints the size of the memory,
// what is held, and the largest free stretches between the blocks that are held.
//
// Needs the Rust toolchain of scripts/build-engine.mjs (CARGO and WASM_BINDGEN may point at it).
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { syntheticPdf } from "../../src/components/engine-check/big-file.ts";
import { runJob } from "../../src/engine/jobs.ts";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const workspace = join(projectRoot, "local-engine");
const TARGET = "wasm32-unknown-unknown";
const MB = 1024 * 1024;

const tool = process.argv[2] ?? "protect-pdf";
const sizes = (process.argv[3] ?? "8,32,12,28,16,24,20,32,8,32").split(",").map(Number);
const OPTIONS = {
  "protect-pdf": { password: "trace" },
  "rotate-pdf": { angle: 90 },
  "add-page-numbers": {},
  "change-permissions": { ownerPassword: "trace" },
  "remove-pages": { pages: "1" },
};

// --------------------------------------------------------------------------- a core that keeps a list

const targetFolder = join(workspace, "target", "trace");
const bindgenFolder = join(projectRoot, "tests", ".tmp", "trace-core");
if (!process.argv.includes("--no-build")) {
  execFileSync(process.env.CARGO || "cargo", ["build", "--profile", "wasm", "-p", "paperloom-wasm", "--features", "trace-alloc", "--target", TARGET, "--locked", "--target-dir", targetFolder], {
    cwd: workspace,
    stdio: "inherit",
    env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: ["--cfg", 'getrandom_backend="wasm_js"'].join("\x1f") },
  });
  rmSync(bindgenFolder, { recursive: true, force: true });
  execFileSync(process.env.WASM_BINDGEN || "wasm-bindgen", ["--target", "web", "--out-dir", bindgenFolder, "--out-name", "core", join(targetFolder, TARGET, "wasm", "paperloom_wasm.wasm")], { stdio: "inherit" });
}

globalThis.__paperloomHost = {
  outOfMemory: (requested, used) => console.error(`out of memory: ${requested} bytes asked for, ${used} in use`),
  panicked: (message) => console.error(`the engine stopped: ${message}`),
};
const core = await import(pathToFileURL(join(bindgenFolder, "core.js")).href);
const instance = core.initSync({ module: new WebAssembly.Module(readFileSync(join(bindgenFolder, "core_bg.wasm"))) });
const memoryBytes = () => instance.memory.buffer.byteLength;

// --------------------------------------------------------------------------- what is held, and where

const megabytes = (bytes) => `${(bytes / MB).toFixed(1)} MB`;

function describe(label) {
  const held = JSON.parse(core.diagnosticHeld());
  const total = held.reduce((sum, [, size]) => sum + size, 0);
  const end = memoryBytes();
  // The free stretches: between two blocks that are held, and from the last one to the end of the memory.
  const gaps = [];
  for (let index = 0; index < held.length; index += 1) {
    const [address, size] = held[index];
    const next = index + 1 < held.length ? held[index + 1][0] : end;
    gaps.push({ from: address + size, bytes: next - (address + size), after: held[index] });
  }
  gaps.sort((a, b) => b.bytes - a.bytes);
  const first = held[0]?.[0] ?? 0;
  console.log(`\n${label}: memory ${megabytes(end)}, held ${megabytes(total)} in ${held.length} blocks, counted ${megabytes(core.memoryUsed())}`);
  console.log(`  largest free stretches: ${gaps.slice(0, 4).map((gap) => `${megabytes(gap.bytes)} at ${megabytes(gap.from)}`).join(", ")}`);
  // Blocks that sit above the first large free stretch split what is free.
  const largest = gaps[0];
  const above = held.filter(([address]) => largest && address > largest.from + 4096 && address < end);
  if (above.length > 0 && above.length <= 400) {
    const span = above.reduce((sum, [, size]) => sum + size, 0);
    console.log(`  held above the largest free stretch: ${above.length} blocks, ${span} bytes in all, from ${megabytes(above[0][0])} to ${megabytes(above.at(-1)[0])}`);
    console.log(`    sizes: ${above.slice(0, 40).map(([address, size]) => `${size}@${(address / MB).toFixed(2)}`).join(" ")}${above.length > 40 ? " ..." : ""}`);
  }
  console.log(`  the blocks begin at ${megabytes(first)}; the largest five: ${[...held].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([address, size]) => `${megabytes(size)}@${megabytes(address)}`).join(", ")}`);
  if (process.argv.includes("--blocks")) {
    // Every block that is held, as size@address (addresses in megabytes), without the list this call itself needed.
    console.log(`  all: ${held.filter(([, size]) => size < 100_000).map(([address, size]) => `${size}@${(address / MB).toFixed(3)}`).join(" ")}`);
  }
}

// --------------------------------------------------------------------------- one job, as the worker runs it

// After every result that was written, say what is held.
let results = 0;
const write = core.Session.prototype.write;
core.Session.prototype.write = function (...parameters) {
  const answer = write.apply(this, parameters);
  results += 1;
  describe(`after result ${results}${sizes[results - 1] ? ` (a file of ${sizes[results - 1]} MB)` : ""}`);
  return answer;
};
if (process.argv.includes("--inside")) {
  const add = core.Session.prototype.add;
  core.Session.prototype.add = function (...parameters) {
    describe(`file ${results + 1} is in the engine, before it is read`);
    const answer = add.apply(this, parameters);
    describe(`file ${results + 1} has been read`);
    return answer;
  };
}

const files = sizes.map((size, index) => ({ blob: syntheticPdf(size, index + 1), name: `file-${index + 1}.pdf` }));
const host = {
  core: async () => ({ bindings: core, memory: instance }),
  images: async () => Promise.reject(new Error("not part of this experiment")),
  fonts: async () => Promise.reject(new Error("not part of this experiment")),
  brotli: async () => Promise.reject(new Error("not part of this experiment")),
  saslprep: async () => Promise.reject(new Error("not part of this experiment")),
  fontFile: async () => Promise.reject(new Error("not part of this experiment")),
  progress: () => undefined,
  alive: () => undefined,
  memoryBytes,
  modules: () => ["core"],
  loadLog: () => ({ milliseconds: 0, loaded: [], transferBytes: [] }),
};
describe("before the first file");
const cipher = process.argv.includes("--platform") ? "platform" : "engine";
const result = await runJob({ tool, files, options: OPTIONS[tool] ?? {}, memoryLimit: 0, seed: "trace", cipher, bulkThreshold: 65536 }, host);
console.log(`\n${result.outputs.length} results, memory ${megabytes(result.metrics.memoryBytes)}, the most that was counted ${megabytes(result.metrics.enginePeakBytes)} (${cipher} cipher)`);
