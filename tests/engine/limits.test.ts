/**
 * Device classes, the three verdicts, and the two notes the local path keeps
 * (docs/09-phase-2-plan.md, sections 5.5 and 6).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  applyLearnedLimit,
  assess,
  classifyDevice,
  estimatePeakBytes,
  inputLimits,
  LEARNED_LIMIT_KEY,
  noteTaskEnd,
  noteTaskStart,
  readDeviceHints,
  readLearnedLimit,
  takeInterruptedTask,
  TASK_NOTE_KEY,
  type StorageLike,
} from "../../src/engine/limits";

const MB = 1024 * 1024;

class MemoryStorage implements StorageLike {
  readonly items = new Map<string, string>();

  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }

  removeItem(key: string): void {
    this.items.delete(key);
  }
}

test("the device classes of the plan", () => {
  const rows: Array<[{ mobile: boolean; deviceMemory?: number; hardwareConcurrency?: number }, string, number, number]> = [
    // phones: one worker, whatever the processor count
    [{ mobile: true, hardwareConcurrency: 8 }, "Phone, small (assumed)", 256, 1],
    [{ mobile: true, deviceMemory: 2, hardwareConcurrency: 8 }, "Phone, small", 256, 1],
    [{ mobile: true, deviceMemory: 4, hardwareConcurrency: 8 }, "Phone, medium", 384, 1],
    [{ mobile: true, deviceMemory: 8, hardwareConcurrency: 8 }, "Phone, large", 512, 1],
    // computers
    [{ mobile: false, deviceMemory: 2, hardwareConcurrency: 8 }, "Computer, small", 384, 1],
    [{ mobile: false, deviceMemory: 4, hardwareConcurrency: 8 }, "Computer, medium", 1024, 2],
    [{ mobile: false, hardwareConcurrency: 16 }, "Computer, medium (assumed)", 1024, 2],
    [{ mobile: false, deviceMemory: 8, hardwareConcurrency: 16 }, "Computer, large", 2048, 4],
    [{ mobile: false, deviceMemory: 32, hardwareConcurrency: 16 }, "Computer, large", 2048, 4],
    // the processor count only lowers the number of workers: half of what is reported, at least one
    [{ mobile: false, deviceMemory: 8, hardwareConcurrency: 4 }, "Computer, large", 2048, 2],
    [{ mobile: false, deviceMemory: 8, hardwareConcurrency: 2 }, "Computer, large", 2048, 1],
    [{ mobile: false, deviceMemory: 8 }, "Computer, large", 2048, 1],
  ];
  for (const [hints, label, megabytes, workers] of rows) {
    const profile = classifyDevice(hints);
    assert.equal(profile.label, label);
    assert.equal(profile.budgetBytes, megabytes * MB, label);
    assert.equal(profile.maxWorkers, workers, label);
    assert.equal(profile.keepWarm, !hints.mobile, "no worker is kept warm on a phone");
    assert.equal(profile.provisional, hints.mobile, "the phone classes are provisional until they have been tried on phones");
  }
});

test("what a browser tells about the device", () => {
  assert.deepEqual(readDeviceHints({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/139.0.0.0", deviceMemory: 8, hardwareConcurrency: 16 }), {
    mobile: false,
    deviceMemory: 8,
    hardwareConcurrency: 16,
  });
  assert.equal(readDeviceHints({ userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/139 Mobile Safari/537.36" }).mobile, true);
  assert.equal(readDeviceHints({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Version/18.1 Mobile/15E148 Safari/604.1" }).mobile, true);
  // An iPad that asks for desktop pages presents itself as a Mac; a Mac has no touch screen.
  assert.equal(readDeviceHints({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.1 Safari/605.1.15", platform: "MacIntel", maxTouchPoints: 5 }).mobile, true);
  assert.equal(readDeviceHints({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.1 Safari/605.1.15", platform: "MacIntel", maxTouchPoints: 0 }).mobile, false);
  assert.equal(readDeviceHints({ userAgent: "x", userAgentData: { mobile: true } }).mobile, true);
  // Safari and Firefox do not report memory; a page without HTTPS does not either.
  assert.equal(readDeviceHints({ userAgent: "Mozilla/5.0 (Windows NT 10.0; rv:140.0) Gecko/20100101 Firefox/140.0", hardwareConcurrency: 16 }).deviceMemory, undefined);
  // Values that make no sense are treated as missing.
  assert.deepEqual(readDeviceHints({ userAgent: "x", deviceMemory: 0, hardwareConcurrency: -1 }), { mobile: false, deviceMemory: undefined, hardwareConcurrency: undefined });
});

test("run up to half the budget, warn up to the whole budget, refuse above it", () => {
  const budget = 1024 * MB;
  assert.equal(assess(0, budget), "run");
  assert.equal(assess(512 * MB, budget), "run");
  assert.equal(assess(512 * MB + 1, budget), "warn");
  assert.equal(assess(1024 * MB, budget), "warn");
  assert.equal(assess(1024 * MB + 1, budget), "refuse");
});

test("the size limits shown to a visitor follow from the same numbers", () => {
  const budget = 1024 * MB;
  for (const tool of ["merge-pdf", "protect-pdf", "jpg-to-pdf", "png-to-pdf"] as const) {
    const { comfortableBytes, largestBytes } = inputLimits(tool, budget);
    assert.ok(comfortableBytes > 0 && largestBytes > comfortableBytes);
    assert.equal(assess(estimatePeakBytes(tool, [comfortableBytes]), budget), "run");
    assert.equal(assess(estimatePeakBytes(tool, [comfortableBytes + 64 * 1024]), budget), "warn");
    assert.equal(assess(estimatePeakBytes(tool, [largestBytes]), budget), "warn");
    assert.equal(assess(estimatePeakBytes(tool, [largestBytes + 64 * 1024]), budget), "refuse");
  }
});

test("a tool that works on one file at a time is judged by its largest file", () => {
  const one = estimatePeakBytes("protect-pdf", [50 * MB]);
  assert.equal(estimatePeakBytes("protect-pdf", [50 * MB, 50 * MB, 10 * MB, 50 * MB]), one, "twenty files need what the largest one needs");
  assert.equal(inputLimits("protect-pdf", 1024 * MB).basis, "largest");
  // A merge holds all its files together, and the one that is being read a second time.
  const single = estimatePeakBytes("merge-pdf", [50 * MB]);
  const pair = estimatePeakBytes("merge-pdf", [50 * MB, 50 * MB]);
  assert.ok(pair > single + 50 * MB, "a second file adds at least its own size");
  assert.ok(pair < 2 * single, "but not a second copy in transit");
  assert.ok(estimatePeakBytes("merge-pdf", [100 * MB]) > pair, "one file of the same size in all needs more than two halves");
  assert.equal(inputLimits("merge-pdf", 1024 * MB).basis, "sum");
  assert.equal(estimatePeakBytes("merge-pdf", []), 16 * MB);
});

test("what the limit promises for several files is kept", () => {
  const budget = 1024 * MB;
  for (const tool of ["merge-pdf", "organize-pdf", "jpg-to-pdf", "png-to-pdf"] as const) {
    const { comfortableBytes, largestBytes, basis } = inputLimits(tool, budget);
    assert.equal(basis, "sum");
    // However the promised size is spread over files, the task is taken.
    for (const parts of [1, 2, 3, 12]) {
      const each = Math.floor(largestBytes / parts);
      assert.notEqual(assess(estimatePeakBytes(tool, Array.from({ length: parts }, () => each)), budget), "refuse", `${tool}: ${parts} files`);
      const calm = Math.floor(comfortableBytes / parts);
      assert.equal(assess(estimatePeakBytes(tool, Array.from({ length: parts }, () => calm)), budget), "run", `${tool}: ${parts} files`);
    }
  }
});

test("the measured jobs of step 2b stay within their estimates", () => {
  // docs/11-phase-2b-verification.md, "Memory" (node scripts/measure-engine-memory.mjs): the sizes
  // of the files and what the engine took, both in units of 1024 x 1024 bytes.
  const measured: Array<[tool: "merge-pdf" | "organize-pdf" | "protect-pdf" | "rotate-pdf" | "split-pdf" | "jpg-to-pdf", megabytes: number[], took: number]> = [
    ["merge-pdf", [64, 64], 196.4],
    ["merge-pdf", [32, 32, 32, 32, 32, 32, 32, 32], 293.2],
    ["merge-pdf", [8, 120], 252.1],
    ["merge-pdf", Array.from({ length: 16 }, () => 16), 275.2],
    ["organize-pdf", [64, 64], 196.4],
    ["protect-pdf", [64], 130.2],
    ["protect-pdf", [128], 258.2],
    // Several files, one after the other: what the largest of them needs, whatever their order.
    ["protect-pdf", [64, 64, 64], 130.3],
    ["protect-pdf", [8, 32, 12, 28, 16, 24, 20, 32, 8, 32], 67.1],
    ["rotate-pdf", [8, 32, 12, 28, 16, 24, 20, 32, 8, 32], 67.1],
    ["rotate-pdf", [32, 32, 32, 32, 32, 32], 65.2],
    ["split-pdf", [64], 130.2],
    ["jpg-to-pdf", Array.from({ length: 24 }, () => 8), 195.8],
    ["jpg-to-pdf", [64], 66.3],
  ];
  for (const [tool, megabytes, took] of measured) {
    const estimate = estimatePeakBytes(
      tool,
      megabytes.map((size) => size * MB),
    );
    assert.ok(estimate >= took * MB, `${tool} ${megabytes.join("+")} MB took ${took} MB, estimated ${(estimate / MB).toFixed(1)} MB`);
    // Not far above either: an estimate that is much too high turns away files the device could take.
    assert.ok(estimate <= took * MB * 1.4, `${tool} ${megabytes.join("+")} MB: the estimate (${(estimate / MB).toFixed(1)} MB) is far above what it took (${took} MB)`);
  }
});

test("a job that draws pages is judged by what it is asked to draw as well", () => {
  const file = [10 * MB];
  const toJpg = (options: Record<string, unknown>): number => estimatePeakBytes("pdf-to-jpg", file, options);
  const toPng = (options: Record<string, unknown>): number => estimatePeakBytes("pdf-to-png", file, options);
  // The finer the pages are drawn, the more a job needs; without a choice it is 150 dots per inch.
  assert.ok(toJpg({ quality: "screen" }) < toJpg({ quality: "normal" }) && toJpg({ quality: "normal" }) < toJpg({ quality: "high" }));
  assert.equal(toJpg({}), toJpg({ quality: "normal" }));
  // A resolution given as a number goes before the three that have names, as in the engine.
  assert.equal(toJpg({ quality: "screen", dpi: 300 }), toJpg({ quality: "high" }));
  assert.equal(toJpg({ dpi: 0, quality: "high" }), toJpg({ quality: "high" }));
  assert.equal(toJpg({ dpi: 5000 }), toJpg({ dpi: 600 }));
  // A page at 300 dots per inch has 35.8 MB of pixels: 2550 x 3509, four bytes each.
  const page = 2550 * 3509 * 4;
  assert.equal(toJpg({ quality: "high" }), Math.ceil(10 * MB * 2.25) + 16 * MB + Math.ceil(page * 1.15) + 48 * MB);
  // The PNG file of a page waits next to its pixels and can be half their size.
  assert.equal(toPng({ quality: "high" }), Math.ceil(10 * MB * 2.25) + 16 * MB + Math.ceil(page * 1.75) + 48 * MB);
  // Taking the pictures out of a file does not depend on a resolution.
  assert.equal(toJpg({ mode: "extract", quality: "high" }), toJpg({ mode: "extract", quality: "screen" }));
  assert.equal(toJpg({ mode: "extract" }), Math.ceil(10 * MB * 2.25) + 16 * MB + 128 * MB);
  // Reading text draws nothing.
  assert.equal(estimatePeakBytes("pdf-to-txt", file, { quality: "high" }), Math.ceil(10 * MB * 2.25) + 16 * MB);
  // Cropping looks at the pages only when it is asked to find the margins itself.
  assert.equal(estimatePeakBytes("crop-pdf", file, { mode: "margins" }), estimatePeakBytes("rotate-pdf", file));
  assert.equal(estimatePeakBytes("crop-pdf", file, {}), estimatePeakBytes("rotate-pdf", file));
  assert.equal(estimatePeakBytes("crop-pdf", file, { mode: "auto" }), Math.ceil(10 * MB * 2.9) + 64 * MB);
  // `mode` means something else to the other tools.
  assert.equal(estimatePeakBytes("rotate-pdf", file, { mode: "auto" }), estimatePeakBytes("rotate-pdf", file));

  // The sizes shown to a visitor follow: the finer the pages, the smaller the file that is taken.
  const budget = 256 * MB;
  const coarse = inputLimits("pdf-to-jpg", budget, { quality: "screen" });
  const fine = inputLimits("pdf-to-jpg", budget, { quality: "high" });
  assert.equal(coarse.basis, "largest");
  assert.ok(fine.largestBytes < coarse.largestBytes && fine.comfortableBytes < coarse.comfortableBytes);
  for (const options of [{ quality: "screen" }, { quality: "high" }, { mode: "extract" }]) {
    const { comfortableBytes, largestBytes } = inputLimits("pdf-to-png", budget, options);
    // Where the pictures alone take more than half of what the device is given, no file runs without a question.
    assert.equal(assess(estimatePeakBytes("pdf-to-png", [comfortableBytes], options), budget), comfortableBytes > 0 ? "run" : "warn");
    assert.ok(largestBytes > 0);
    assert.notEqual(assess(estimatePeakBytes("pdf-to-png", [largestBytes], options), budget), "refuse");
    assert.equal(assess(estimatePeakBytes("pdf-to-png", [largestBytes + 64 * 1024], options), budget), "refuse");
  }
  // On the smallest phone a page at 600 dots per inch as PNG is more than the device is given, whatever the file.
  assert.equal(inputLimits("pdf-to-png", budget, { dpi: 600 }).largestBytes, 0);
  assert.equal(assess(estimatePeakBytes("pdf-to-png", [1], { dpi: 600 }), budget), "refuse");
});

test("the measured jobs of step 3a stay within their estimates", () => {
  // docs/13-phase-3a-verification.md, "Memory" (node scripts/measure-engine-memory.mjs): the size
  // of the file and what the engine took, both in units of 1024 x 1024 bytes. The files: four
  // photographs of 4.3 megapixels (7.7 MB), three sheets as raw pixels (11.1 MB), an album of
  // photographs of 12 megapixels (16 and 61 MB), a scan of 38 sheets at 300 dots per inch (61 MB).
  const measured: Array<[tool: "pdf-to-jpg" | "pdf-to-png" | "pdf-to-txt" | "crop-pdf", options: Record<string, unknown>, megabytes: number, took: number]> = [
    ["pdf-to-jpg", { quality: "normal" }, 7.7, 39.1],
    ["pdf-to-jpg", { quality: "high" }, 7.7, 71.7],
    ["pdf-to-png", { quality: "high" }, 7.7, 84.1],
    ["pdf-to-jpg", { quality: "high" }, 11.1, 73.4],
    // One page of A4 at 600 dots per inch: 139 MB of pixels.
    ["pdf-to-png", { dpi: 600 }, 0.1, 144.4],
    ["pdf-to-jpg", { mode: "extract" }, 7.7, 30.8],
    ["crop-pdf", { mode: "auto" }, 7.7, 32.8],
    ["pdf-to-jpg", { quality: "normal" }, 16.4, 74.9],
    ["pdf-to-jpg", { quality: "screen" }, 61.1, 160.2],
    ["pdf-to-jpg", { quality: "normal" }, 61.1, 160.2],
    ["pdf-to-jpg", { quality: "high" }, 61.1, 193.4],
    ["pdf-to-png", { quality: "high" }, 61.1, 193.4],
    ["pdf-to-jpg", { quality: "normal" }, 60.7, 123.9],
    ["pdf-to-png", { quality: "high" }, 60.7, 190.2],
    ["pdf-to-jpg", { mode: "extract" }, 61.1, 160.2],
    ["pdf-to-png", { mode: "extract" }, 60.7, 123.9],
    ["pdf-to-txt", {}, 61.1, 125.8],
    ["crop-pdf", { mode: "auto" }, 61.1, 162.1],
    ["crop-pdf", { mode: "auto" }, 60.7, 142.9],
  ];
  for (const [tool, options, megabytes, took] of measured) {
    const estimate = estimatePeakBytes(tool, [megabytes * MB], options);
    const what = `${tool} ${JSON.stringify(options)} of ${megabytes} MB`;
    assert.ok(estimate >= took * MB, `${what} took ${took} MB, estimated ${(estimate / MB).toFixed(1)} MB`);
    // Not far above for a large file. (A small one is judged by the room that is kept for a large
    // photograph on a page, and a job that takes pictures out by the largest picture foreseen:
    // those estimates are meant to be above what an ordinary file takes.)
    if (megabytes > 50 && options.mode !== "extract") {
      assert.ok(estimate <= took * MB * 1.8, `${what}: the estimate (${(estimate / MB).toFixed(1)} MB) is far above what it took (${took} MB)`);
    }
  }
});

test("a task that ends normally leaves nothing behind", () => {
  const session = new MemoryStorage();
  const local = new MemoryStorage();
  noteTaskStart("merge-pdf", 300 * MB, session, 1_000);
  assert.deepEqual(JSON.parse(session.getItem(TASK_NOTE_KEY) as string), { tool: "merge-pdf", bytes: 300 * MB, started: 1_000 });
  noteTaskEnd(session);
  assert.equal(session.items.size, 0);
  assert.equal(takeInterruptedTask(session, local, 2_000), null);
  assert.equal(local.items.size, 0);
});

test("a task that ended with the page is noticed once and lowers the limit of this device", () => {
  const session = new MemoryStorage();
  const local = new MemoryStorage();
  const day = Date.parse("2026-12-02T10:00:00Z");
  noteTaskStart("merge-pdf", 900 * MB, session, day);
  // The page is gone and comes back: the note is still there.
  const interrupted = takeInterruptedTask(session, local, day + 5_000);
  assert.deepEqual(interrupted, { tool: "merge-pdf", bytes: 900 * MB, started: day });
  assert.equal(session.items.size, 0, "the note is taken once");
  assert.equal(takeInterruptedTask(session, local, day + 6_000), null);

  // What is kept: a size and a date. No file name, no tool, no time of day.
  assert.deepEqual(JSON.parse(local.getItem(LEARNED_LIMIT_KEY) as string), { bytes: 900 * MB, date: "2026-12-02" });
  assert.deepEqual([...local.items.keys()], [LEARNED_LIMIT_KEY]);

  const profile = classifyDevice({ mobile: false, deviceMemory: 8, hardwareConcurrency: 16 });
  const lowered = applyLearnedLimit(profile, readLearnedLimit(local, day + 86_400_000));
  assert.equal(lowered.budgetBytes, Math.floor(900 * MB * 0.9));
  assert.equal(assess(900 * MB, lowered.budgetBytes), "refuse", "the task that failed is refused next time");
  assert.match(lowered.label, /lowered after a failed task on 2026-12-02/);

  // A smaller failure later is the stricter lesson; a larger one changes nothing.
  noteTaskStart("protect-pdf", 2000 * MB, session, day + 1);
  takeInterruptedTask(session, local, day + 2);
  assert.equal(readLearnedLimit(local, day + 3)?.bytes, 900 * MB);
  noteTaskStart("protect-pdf", 400 * MB, session, day + 4);
  takeInterruptedTask(session, local, day + 5);
  assert.equal(readLearnedLimit(local, day + 6)?.bytes, 400 * MB);
});

test("a learned limit never raises a budget and is forgotten after 90 days", () => {
  const local = new MemoryStorage();
  const day = Date.parse("2026-12-02T10:00:00Z");
  local.setItem(LEARNED_LIMIT_KEY, JSON.stringify({ bytes: 5000 * MB, date: "2026-12-02" }));
  const profile = classifyDevice({ mobile: true });
  assert.equal(applyLearnedLimit(profile, readLearnedLimit(local, day)).budgetBytes, profile.budgetBytes);

  assert.ok(readLearnedLimit(local, day + 89 * 86_400_000));
  assert.equal(readLearnedLimit(local, day + 91 * 86_400_000), null);
  assert.equal(local.items.size, 0, "the old note is removed");
});

test("damaged or missing notes are ignored", () => {
  const session = new MemoryStorage();
  const local = new MemoryStorage();
  session.setItem(TASK_NOTE_KEY, "{not json");
  local.setItem(LEARNED_LIMIT_KEY, JSON.stringify({ bytes: "many", date: "yesterday" }));
  assert.equal(takeInterruptedTask(session, local, 0), null);
  assert.equal(readLearnedLimit(local, 0), null);
  // Storage that is not there at all (blocked by the browser) must not stop anything.
  noteTaskStart("merge-pdf", 1, null);
  noteTaskEnd(null);
  assert.equal(takeInterruptedTask(null, null), null);
  assert.equal(readLearnedLimit(null), null);
});
