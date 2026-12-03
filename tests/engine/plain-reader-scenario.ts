/**
 * The scanned pages of a case of the reference, read with the build of Tesseract for browsers
 * without the SIMD instructions of WebAssembly. Run in a process of its own by
 * conformance.test.ts - a process has one reader of scanned pages, and every version of Node
 * this runs on would start the other build - and prints one line of JSON: what came out, and
 * which files of the helper were read.
 *
 *   node --import tsx tests/engine/plain-reader-scenario.ts txt-recognised-from-scans
 */
import { runJob } from "../../src/engine/jobs";
import { nodeEngine, readCheckManifest, sampleFile, sha256 } from "./node-host";

async function main(): Promise<void> {
  const manifest = readCheckManifest();
  const entry = manifest.cases.find((candidate) => candidate.id === process.argv[2]);
  if (!entry) {
    throw new Error(`the reference has no case "${process.argv[2]}"`);
  }
  const engine = nodeEngine({ plainTextReader: true });
  const result = await runJob(
    {
      tool: entry.tool,
      files: entry.files.map((file) => sampleFile(file.name, file.password)),
      assets: [],
      options: entry.options,
      memoryLimit: 0,
      seed: entry.seed,
      bulkThreshold: manifest.bulkThreshold,
    },
    engine.host,
  );
  const outputs = await Promise.all(result.outputs.map(async (output) => ({ name: output.name, size: output.size, mime: output.mime, sha256: await sha256(output.blob), facts: output.facts })));
  console.log(JSON.stringify({ outputs, stats: result.stats, helpers: engine.loaded.filter((name) => name.startsWith("helper:")) }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
