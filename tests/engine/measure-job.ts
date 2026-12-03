/**
 * Runs one job in a fresh engine and prints what it cost, as one line of JSON. Used by
 * scripts/measure-engine-memory.mjs: a WebAssembly memory never shrinks, so every measurement
 * needs an engine of its own, like a fresh worker in the browser.
 *
 *   node --import tsx tests/engine/measure-job.ts '{"tool":"merge-pdf","files":[["photos.pdf",8]],"options":{}}'
 *
 * A file name of the form `synthetic:64` stands for a PDF of 64 MB that is made on the spot, each
 * copy different from the others (src/components/engine-check/big-file.ts). `picture:8` stands for
 * a JPEG file of 8 MB: the beginning of a real one, up to where its picture data starts, and then
 * bytes that do not compress. The engine reads the beginning and stores the rest as it is, so for
 * its memory this is a photo of that size. `large:<name>` stands for a large file with real
 * pictures (scripts/make-large-render-samples.py, written to tests/.tmp/large-render),
 * `text:4` for a plain text file of 4 MB - lines of words, with a paragraph now and then -, and
 * `path:<file>` for any file on this computer.
 *
 * `assets` are the pictures a job places, each with the name its elements know it by; they are
 * named the same way: `"assets":[["logo","logo.png"],["photo","picture:8"]]`. A third entry is
 * the number of pixels of the picture, and `pages` the number of pages of the longest file:
 * what the page knows about a task besides the sizes of its files, and counts in its estimate.
 */
import { knownFailure } from "../../src/engine/failures";
import { runJob } from "../../src/engine/jobs";
import { estimatePeakBytes, pictureKind } from "../../src/engine/limits";
import type { EngineTool } from "../../src/engine/protocol";
import { syntheticPdf } from "../../src/components/engine-check/big-file";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { CHECK_FOLDER, nodeEngine, sampleFile } from "./node-host";

/** A JPEG file of about `megabytes` megabytes; two with different seeds differ. */
function syntheticPicture(megabytes: number, seed: number): Blob {
  const real = new Uint8Array(readFileSync(join(CHECK_FOLDER, "files", "landscape.jpg")));
  // Walk the segments up to the one that starts the picture data (FF DA) and keep its header.
  let position = 2;
  while (real[position] === 0xff && real[position + 1] !== 0xda) {
    position += 2 + ((real[position + 2] << 8) | real[position + 3]);
  }
  if (real[position] !== 0xff) {
    throw new Error("landscape.jpg is not built as expected.");
  }
  const head = real.subarray(0, position + 2 + ((real[position + 2] << 8) | real[position + 3]));
  const data = new Uint8Array(megabytes * 1024 * 1024);
  let state = (seed * 2654435761) >>> 0 || 0x9e3779b9;
  for (let index = 0; index < data.length; index += 4) {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    data[index] = state & 0x7f;
    data[index + 1] = (state >>> 8) & 0x7f;
    data[index + 2] = (state >>> 16) & 0x7f;
    data[index + 3] = (state >>> 24) & 0x7f;
  }
  return new Blob([head, data, new Uint8Array([0xff, 0xd9])] as BlobPart[], { type: "image/jpeg" });
}

interface Spec {
  tool: EngineTool;
  /** File names with how often each is used. */
  files: Array<[string, number]>;
  /** The pictures the job places: the name elements know one by, its file and, where the page would know them, its pixels. */
  assets?: Array<[string, string, number?]>;
  /** The pages of the longest file, where the page would know them. */
  pages?: number;
  options: Record<string, unknown>;
  cipher?: "platform" | "engine";
  /** The most the engine may hold, in bytes; without it there is no limit. */
  memoryLimit?: number;
}

async function main(): Promise<void> {
  // A job with an element on each of hundreds of pages is longer than a command line may be: `-` reads it from standard input.
  const spec = JSON.parse(process.argv[2] === "-" ? readFileSync(0, "utf8") : process.argv[2]) as Spec;
  const engine = nodeEngine();
  let made = 0;
  const named = (name: string, count: number): Array<{ blob: Blob; name: string }> => {
    if (name.startsWith("synthetic:")) {
      const megabytes = Number(name.slice("synthetic:".length));
      return Array.from({ length: count }, () => {
        made += 1;
        return { blob: syntheticPdf(megabytes, made), name: `synthetic-${megabytes}-${made}.pdf` };
      });
    }
    if (name.startsWith("picture:")) {
      const megabytes = Number(name.slice("picture:".length));
      return Array.from({ length: count }, () => {
        made += 1;
        return { blob: syntheticPicture(megabytes, made), name: `picture-${megabytes}-${made}.jpg` };
      });
    }
    if (name.startsWith("text:")) {
      const megabytes = Number(name.slice("text:".length));
      const words = ["quarterly", "figures", "follow", "the", "plan", "closely", "and", "every", "department", "reports", "its", "own", "numbers", "in", "table", "below"];
      const lines: string[] = [];
      let length = 0;
      for (let line = 0; length < megabytes * 1024 * 1024; line += 1) {
        const text = line % 40 === 39 ? "" : Array.from({ length: 12 }, (_, word) => words[(line * 7 + word * 3) % words.length]).join(" ");
        lines.push(text);
        length += text.length + 1;
      }
      const file = { blob: new Blob([lines.join("\n")], { type: "text/plain" }), name: `text-${megabytes}.txt` };
      return Array.from({ length: count }, () => file);
    }
    if (name.startsWith("path:") || name.startsWith("large:")) {
      const location = name.startsWith("path:") ? name.slice("path:".length) : join(CHECK_FOLDER, "..", "..", ".tmp", "large-render", name.slice("large:".length));
      const file = { blob: new Blob([readFileSync(location)]), name: basename(location) };
      return Array.from({ length: count }, () => file);
    }
    const file = sampleFile(name);
    return Array.from({ length: count }, () => file);
  };
  const files = spec.files.flatMap(([name, count]) => named(name, count));
  const assets = (spec.assets ?? []).map(([key, name]) => ({ key, ...named(name, 1)[0] }));
  const started = performance.now();
  // What the page would assume for this job before it starts.
  const estimateBytes = estimatePeakBytes(
    spec.tool,
    files.map((file) => file.blob.size),
    spec.options,
    { pages: spec.pages, pictures: assets.map((asset, index) => ({ bytes: asset.blob.size, kind: pictureKind(asset), pixels: spec.assets?.[index][2] })) },
  );
  try {
    const result = await runJob({ tool: spec.tool, files, assets, options: spec.options, memoryLimit: spec.memoryLimit ?? 0, seed: "measure", cipher: spec.cipher, bulkThreshold: 65536 }, engine.host);
    console.log(
      JSON.stringify({
        inputBytes: result.metrics.inputBytes,
        outputBytes: result.metrics.outputBytes,
        outputs: result.outputs.length,
        enginePeakBytes: result.metrics.enginePeakBytes,
        memoryBytes: result.metrics.memoryBytes,
        memoryByModule: engine.memoryByModule(),
        estimateBytes,
        milliseconds: performance.now() - started,
        cipher: result.metrics.cipher,
        modules: engine.loaded,
        notes: result.notes,
      }),
    );
  } catch (thrown) {
    // An answer of the engine instead of a result ("there is nothing to crop") has cost what it
    // cost all the same; anything else is a failure of the measurement.
    const failure = engine.reports.outOfMemory || engine.reports.panic ? null : knownFailure(thrown);
    if (!failure) {
      throw thrown;
    }
    console.log(
      JSON.stringify({
        inputBytes: [...files, ...assets].reduce((sum, file) => sum + file.blob.size, 0),
        outputBytes: 0,
        outputs: 0,
        enginePeakBytes: 0,
        memoryBytes: engine.host.memoryBytes(),
        memoryByModule: engine.memoryByModule(),
        estimateBytes,
        milliseconds: performance.now() - started,
        modules: engine.loaded,
        answer: failure.code,
      }),
    );
  }
}

void main();
