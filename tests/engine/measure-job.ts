/**
 * Runs one job in a fresh engine and prints what it cost, as one line of JSON. Used by
 * scripts/measure-engine-memory.mjs: a WebAssembly memory never shrinks, so every measurement
 * needs an engine of its own, like a fresh worker in the browser.
 *
 *   node --import tsx tests/engine/measure-job.ts '{"tool":"merge-pdf","files":[["photos.pdf",8]],"options":{}}'
 */
import { runJob } from "../../src/engine/jobs";
import type { EngineTool } from "../../src/engine/protocol";
import { nodeEngine, sampleFile } from "./node-host";

interface Spec {
  tool: EngineTool;
  /** File names with how often each is used. */
  files: Array<[string, number]>;
  options: Record<string, unknown>;
  cipher?: "platform" | "engine";
}

async function main(): Promise<void> {
  const spec = JSON.parse(process.argv[2]) as Spec;
  const engine = nodeEngine();
  const files = spec.files.flatMap(([name, count]) => {
    const file = sampleFile(name);
    return Array.from({ length: count }, () => file);
  });
  const started = performance.now();
  const result = await runJob({ tool: spec.tool, files, options: spec.options, memoryLimit: 0, seed: "measure", cipher: spec.cipher, bulkThreshold: 65536 }, engine.host);
  console.log(
    JSON.stringify({
      inputBytes: result.metrics.inputBytes,
      outputBytes: result.metrics.outputBytes,
      enginePeakBytes: result.metrics.enginePeakBytes,
      memoryBytes: result.metrics.memoryBytes,
      milliseconds: performance.now() - started,
      cipher: result.metrics.cipher,
      modules: engine.loaded,
    }),
  );
}

void main();
