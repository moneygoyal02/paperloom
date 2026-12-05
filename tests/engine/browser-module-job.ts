/**
 * Runs cases of the engine check with the WebAssembly engine that ships and writes the files they
 * give into a folder. Used by scripts/make-engine-reference.mjs for the cases whose expected files
 * are those of the WebAssembly engine (pictures of pages with photographs or gradients; see
 * scripts/engine-check-cases.mjs), and for the cases of the Office tools, whose files are those
 * of the Office module.
 *
 *   node --import tsx tests/engine/browser-module-job.ts <cases.json> <folder>
 *
 * Prints one line of JSON: for every case its files (name, size, kind, checksum, facts, and the
 * name it has in the folder), statistics and notes - or the code and the words of the error it
 * ended with.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { knownFailure } from "../../src/engine/failures";
import { runJob } from "../../src/engine/jobs";
import type { EngineTool } from "../../src/engine/protocol";
import { CHECK_FOLDER, nodeEngine } from "./node-host";

interface Wanted {
  id: string;
  tool: EngineTool;
  files: Array<{ name: string; password?: string }>;
  options: Record<string, unknown>;
  seed: string;
}

async function main(): Promise<void> {
  const cases = JSON.parse(readFileSync(process.argv[2], "utf8")) as Wanted[];
  const folder = process.argv[3];
  const engine = nodeEngine();
  const answers = [];
  for (const [position, entry] of cases.entries()) {
    // Read as they are: the manifest that would vouch for them is what is being made.
    const files = entry.files.map((file) => ({ blob: new Blob([readFileSync(join(CHECK_FOLDER, "files", file.name))]), name: file.name, password: file.password }));
    try {
      const result = await runJob({ tool: entry.tool, files, options: entry.options, memoryLimit: 0, seed: entry.seed }, engine.host);
      const outputs = [];
      for (const [index, output] of result.outputs.entries()) {
        const bytes = new Uint8Array(await output.blob.arrayBuffer());
        const stored = `${position}-${index}`;
        writeFileSync(join(folder, stored), bytes);
        outputs.push({ name: output.name, size: output.size, mime: output.mime, facts: output.facts, sha256: createHash("sha256").update(bytes).digest("hex"), stored });
      }
      answers.push({ id: entry.id, outputs, stats: result.stats, notes: result.notes });
    } catch (thrown) {
      const failure = knownFailure(thrown);
      answers.push({ id: entry.id, error: failure?.code ?? String(thrown), message: failure?.message });
    }
  }
  console.log(JSON.stringify(answers));
}

void main();
