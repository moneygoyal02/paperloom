/**
 * The WebAssembly build of the engine has to give what the native build gives.
 *
 * Every case of scripts/engine-check-cases.mjs is run through the job code of the browser worker
 * with the WebAssembly files that ship (public/engine), and each result is compared, byte for
 * byte, with what the native engine produced for the same case (tests/engine/reference/manifest.json,
 * committed; `npm run check:reference` makes it again). The native engine in turn passes the
 * existing engine tests.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { knownFailure } from "../../src/engine/failures";
import { runJob } from "../../src/engine/jobs";
import { ENGINE_TOOLS, type JobRequest, type JobResult } from "../../src/engine/protocol";
import { nodeEngine, readCheckManifest, sampleFile, sha256, type CheckCase } from "./node-host";

const manifest = readCheckManifest();
const engine = nodeEngine();

function request(entry: CheckCase, cipher?: "platform" | "engine"): JobRequest {
  return {
    tool: entry.tool,
    files: entry.files.map((file) => sampleFile(file.name, file.password)),
    assets: (entry.assets ?? []).map((asset) => ({ key: asset.key, name: asset.name, blob: sampleFile(asset.name).blob })),
    options: entry.options,
    memoryLimit: 0,
    seed: entry.seed,
    cipher,
    bulkThreshold: manifest.bulkThreshold,
  };
}

async function compare(entry: CheckCase, result: JobResult): Promise<void> {
  const expected = entry.expected;
  assert.deepEqual(
    await Promise.all(result.outputs.map(async (output) => ({ name: output.name, size: output.size, mime: output.mime, sha256: await sha256(output.blob), facts: output.facts }))),
    expected.outputs,
    "the files differ from those of the native engine",
  );
  assert.deepEqual(result.stats, expected.stats);
  assert.deepEqual(result.notes, expected.notes);
  for (const output of result.outputs) {
    assert.equal(output.blob.size, output.size);
  }
}

/** The modules a case fetched: it must end with all it names, and must not have fetched any other. */
function checkModules(entry: CheckCase, loadedBefore: string[]): void {
  if (!entry.modules) {
    return;
  }
  const modules = (names: string[]): string[] => names.filter((name) => !name.startsWith("font:"));
  const fetched = modules(engine.loaded).filter((name) => !loadedBefore.includes(name));
  assert.deepEqual(
    fetched.filter((name) => !entry.modules?.includes(name)),
    [],
    `the case fetched a module it does not need (it names ${entry.modules.join(", ")})`,
  );
  for (const name of entry.modules) {
    assert.ok(engine.loaded.includes(name), `the case names the module "${name}", which was not fetched`);
  }
}

for (const entry of manifest.cases) {
  test(`${entry.id}: ${entry.fails ? `fails with ${entry.fails}` : "gives the files of the native engine"}`, async () => {
    const loadedBefore = [...engine.loaded];
    engine.reports.reset();
    if (entry.fails) {
      let thrown: unknown = null;
      try {
        await runJob(request(entry), engine.host);
      } catch (error) {
        thrown = error;
      }
      const failure = knownFailure(thrown);
      assert.ok(failure, `expected an error of the engine, got ${String(thrown)}`);
      assert.equal(failure.code, entry.expected.error);
      assert.equal(engine.reports.outOfMemory, null);
      assert.equal(engine.reports.panic, null);
      checkModules(entry, loadedBefore);
      return;
    }

    const result = await runJob(request(entry), engine.host);
    await compare(entry, result);
    assert.equal(result.metrics.inputBytes, entry.inputBytes);
    checkModules(entry, loadedBefore);

    if (entry.tool === "protect-pdf" || entry.tool === "change-permissions") {
      assert.equal(result.metrics.cipher, "platform", "the result of this tool is always protected");
    }
    if (entry.bulk) {
      assert.ok(result.metrics.platformStreams > 0, "no stream was large enough to be left to the platform cipher");
    }
    if (result.metrics.cipher !== "none") {
      // Whatever tool wrote a protected file: the platform's AES (here: Node's) and the engine's
      // own AES have to give the same file.
      assert.equal(result.metrics.cipher, "platform");
      const byEngine = await runJob(request(entry, "engine"), engine.host);
      assert.equal(byEngine.metrics.cipher, "engine");
      assert.equal(byEngine.metrics.platformStreams, 0);
      await compare(entry, byEngine);
    }
  });
}

test("every tool of the local engine has a case that gives files and a case that is refused", () => {
  for (const tool of ENGINE_TOOLS) {
    const cases = manifest.cases.filter((entry) => entry.tool === tool);
    assert.ok(cases.some((entry) => !entry.fails), `${tool} has no case that gives a result`);
    // Pictures become pages whatever the options; every other tool has something it must refuse.
    assert.ok(cases.some((entry) => entry.fails), `${tool} has no case that must fail`);
  }
});

test("the modules that only some jobs need are named by the cases that need them", () => {
  for (const name of ["images", "fonts", "brotli", "saslprep"]) {
    assert.ok(manifest.cases.some((entry) => entry.modules?.includes(name)), `no case needs the module "${name}"`);
    assert.ok(engine.loaded.includes(name), `the module "${name}" was never fetched`);
  }
});

test("the engine reports its progress and ends at 1", async () => {
  engine.progress.length = 0;
  const entry = manifest.cases.find((candidate) => candidate.id === "merge-bookmarks") as CheckCase;
  await runJob(request(entry), engine.host);
  const fractions = engine.progress.map((step) => step.fraction);
  assert.ok(fractions.length >= 3);
  assert.deepEqual(
    fractions,
    [...fractions].sort((a, b) => a - b),
  );
  assert.equal(fractions.at(-1), 1);
});

test("a job that fails leaves the engine usable and takes no memory with it", async () => {
  const { bindings } = await engine.host.core();
  const entry = manifest.cases.find((candidate) => candidate.id === "merge-wrong-password") as CheckCase;
  const before = bindings.memoryUsed();
  for (let round = 0; round < 20; round += 1) {
    await assert.rejects(runJob(request(entry), engine.host));
  }
  assert.ok(bindings.memoryUsed() - before < 4096, `memory in use grew by ${bindings.memoryUsed() - before} bytes over 20 failed jobs`);
  const good = manifest.cases.find((candidate) => candidate.id === "merge-two") as CheckCase;
  await compare(good, await runJob(request(good), engine.host));
});

test("results do not stay in the engine's memory", async () => {
  const { bindings } = await engine.host.core();
  const entry = manifest.cases.find((candidate) => candidate.id === "merge-pictures") as CheckCase;
  const before = bindings.memoryUsed();
  const result = await runJob(request(entry), engine.host);
  assert.ok(result.outputs[0].size > 5_000_000);
  assert.ok(bindings.memoryUsed() - before < 65_536, `${bindings.memoryUsed() - before} bytes are still held after the job`);
});

test("pictures stored without compression come out compressed, and no larger than today's engine makes them", async () => {
  // scanned.pdf holds three page pictures as raw pixels: 11.6 MB that compress to a few kilobytes.
  const scan = manifest.samples.find((sample) => sample.name === "scanned.pdf");
  assert.ok(scan && scan.bytes > 11_000_000);
  const protectedScan = manifest.cases.find((candidate) => candidate.id === "protect-uncompressed-scan") as CheckCase;
  const size = protectedScan.expected.outputs?.[0].size ?? 0;
  // Today's server engine writes 73,777 bytes for this file (measured on 2 December 2026).
  assert.ok(size > 10_000 && size < 80_000, `the protected scan has ${size} bytes`);
  const merged = manifest.cases.find((candidate) => candidate.id === "merge-pictures") as CheckCase;
  const photos = manifest.samples.find((sample) => sample.name === "photos.pdf");
  // The photos are JPEG and stay as they are; the scan shrinks.
  const mergedSize = merged.expected.outputs?.[0].size ?? 0;
  assert.ok(mergedSize > (photos?.bytes ?? 0) && mergedSize < (photos?.bytes ?? 0) + 100_000, `the merged file has ${mergedSize} bytes`);
});
