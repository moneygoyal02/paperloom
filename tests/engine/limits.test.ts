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
  pictureKind,
  takeInterruptedTask,
  TASK_NOTE_KEY,
  type PictureFact,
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

test("the tools that put something on pages are judged like the tools that change one file", () => {
  const file = [40 * MB];
  const plain = estimatePeakBytes("rotate-pdf", file);
  for (const tool of ["edit-pdf", "add-text", "add-images", "add-shapes", "add-signatures", "highlight-text", "draw-on-pdf", "add-annotations", "fill-pdf-forms", "flatten-pdf"] as const) {
    assert.equal(estimatePeakBytes(tool, file), plain, tool);
    assert.equal(inputLimits(tool, 1024 * MB).basis, "largest", tool);
    assert.deepEqual(inputLimits(tool, 1024 * MB), inputLimits("rotate-pdf", 1024 * MB), tool);
  }
  // Marks that follow the text keep the file open to be read, which costs no more: text is read without unpacking a picture.
  assert.equal(estimatePeakBytes("highlight-text", file, { searches: ["invoice"] }), plain);
  assert.equal(estimatePeakBytes("add-annotations", file, { elements: [{ type: "underline", page: 1 }] }), plain);
  assert.equal(estimatePeakBytes("edit-pdf", file, { elements: [{ type: "highlight", page: 1 }, { type: "text", page: 1 }] }), plain);
  // The question about a form reads the file and writes nothing.
  assert.equal(estimatePeakBytes("form-fields", file), estimatePeakBytes("describe-pdf", file));
});

test("the pictures a job places are counted as far as the page knows them", () => {
  const file = [10 * MB];
  const plain = estimatePeakBytes("add-images", file);
  const withPictures = (pictures: PictureFact[]): number => estimatePeakBytes("add-images", file, {}, { pictures }) - plain;
  assert.equal(withPictures([]), 0);
  assert.equal(estimatePeakBytes("add-images", file, {}, {}), plain);
  // A JPEG goes in as it is: its file, and a little. Its pixels do not matter: it is never unpacked.
  assert.equal(withPictures([{ bytes: 8 * MB, kind: "jpeg" }]), Math.ceil(8 * MB * 1.15));
  assert.equal(withPictures([{ bytes: 8 * MB, kind: "jpeg", pixels: 48_000_000 }]), Math.ceil(8 * MB * 1.15));

  // Any other picture is unpacked - four bytes a pixel - and packed again, into three bytes a
  // pixel at most; what it is packed into is held by the decoders and then by the document.
  const megapixels = 12_000_000;
  const [unpacked, packed] = [megapixels * 4, megapixels * 3];
  // A photograph as PNG, 17 MB: its pixels hardly pack.
  assert.equal(withPictures([{ bytes: 17 * MB, kind: "png", pixels: megapixels }]), unpacked + packed + packed);
  // A drawing of as many pixels, 50 kB: a PNG file bounds what its pixels pack into - eight times its size.
  assert.equal(withPictures([{ bytes: 50_000, kind: "png", pixels: megapixels }]), unpacked + 400_000 + 400_000);
  // The file of another kind says nothing about that: a photograph of 1 MB as WebP.
  assert.equal(withPictures([{ bytes: 1 * MB, kind: "other", pixels: megapixels }]), unpacked + packed + packed);
  // A file that is larger than what its pixels pack into is what is held while they are unpacked: a TIFF without compression.
  assert.equal(withPictures([{ bytes: 43 * MB, kind: "other", pixels: megapixels }]), 43 * MB + unpacked + packed);
  // Where the page has not seen the pixels, the file has to do.
  assert.equal(withPictures([{ bytes: 2 * MB, kind: "png" }]), 24 * MB);
  assert.equal(withPictures([{ bytes: 2 * MB, kind: "other", pixels: 0 }]), 24 * MB);

  // Several pictures are handed over one after the other: what each leaves behind adds up,
  // and the most one of them takes while it is handed over comes on top once.
  const screenshot: PictureFact = { bytes: 30_000, kind: "png", pixels: 3840 * 2160 };
  const photograph: PictureFact = { bytes: 17 * MB, kind: "png", pixels: megapixels };
  assert.equal(withPictures([screenshot]), 3840 * 2160 * 4 + 240_000 + 240_000);
  assert.equal(withPictures([screenshot, screenshot, screenshot]), 3840 * 2160 * 4 + 240_000 + 3 * 240_000);
  assert.equal(withPictures([screenshot, photograph, { bytes: 8 * MB, kind: "jpeg" }]), 240_000 + packed + Math.ceil(8 * MB * 1.15) + (unpacked + packed));
  // The same for every tool that places pictures: a signature, the editor.
  for (const tool of ["add-signatures", "edit-pdf"] as const) {
    assert.equal(estimatePeakBytes(tool, file, {}, { pictures: [screenshot] }) - estimatePeakBytes(tool, file), withPictures([screenshot]), tool);
  }
  // A watermark goes on every file of a task: the tool keeps it for the next one while the
  // file it is working on holds a copy, so what a picture leaves behind counts twice.
  const asWatermark = (pictures: PictureFact[]): number => estimatePeakBytes("add-watermark", file, {}, { pictures }) - estimatePeakBytes("add-watermark", file);
  assert.equal(asWatermark([{ bytes: 8 * MB, kind: "jpeg" }]), 2 * Math.ceil(8 * MB * 1.15));
  assert.equal(asWatermark([photograph]), 2 * packed + (unpacked + packed));
  assert.equal(asWatermark([{ bytes: 2 * MB, kind: "png" }]), 24 * MB);

  // What a file says of itself is enough for an estimate; the engine looks at its first bytes.
  assert.equal(pictureKind({ name: "holiday.JPG" }), "jpeg");
  assert.equal(pictureKind({ name: "holiday.jpeg" }), "jpeg");
  assert.equal(pictureKind({ name: "scan.jfif" }), "jpeg");
  assert.equal(pictureKind({ name: "untitled", type: "image/jpeg" }), "jpeg");
  assert.equal(pictureKind({ name: "logo.png", type: "image/png" }), "png");
  assert.equal(pictureKind({ name: "Screenshot 2026-12-03.PNG" }), "png");
  assert.equal(pictureKind({ name: "untitled", type: "image/png" }), "png");
  assert.equal(pictureKind({ name: "photo.webp", type: "image/webp" }), "other");
  assert.equal(pictureKind({ name: "fax.tiff" }), "other");
  assert.equal(pictureKind({ name: "jpg" }), "other");

  // The sizes shown to a visitor follow: with a large picture a smaller file is taken.
  const budget = 256 * MB;
  const without = inputLimits("add-images", budget);
  const beside = inputLimits("add-images", budget, {}, { pictures: [photograph] });
  assert.ok(beside.largestBytes < without.largestBytes && beside.comfortableBytes < without.comfortableBytes);
  assert.notEqual(assess(estimatePeakBytes("add-images", [beside.largestBytes], {}, { pictures: [photograph] }), budget), "refuse");
  assert.equal(assess(estimatePeakBytes("add-images", [beside.largestBytes + 64 * 1024], {}, { pictures: [photograph] }), budget), "refuse");
  // On the smallest phone a photograph of 12 megapixels that is not a JPEG takes more than half
  // of what the device is given, so the visitor is asked first; the same photograph as a JPEG,
  // or a screenshot, just runs.
  assert.equal(beside.comfortableBytes, 0);
  assert.equal(assess(estimatePeakBytes("add-images", [1 * MB], {}, { pictures: [photograph] }), budget), "warn");
  assert.equal(assess(estimatePeakBytes("add-images", [1 * MB], {}, { pictures: [{ bytes: 3 * MB, kind: "jpeg", pixels: megapixels }] }), budget), "run");
  assert.equal(assess(estimatePeakBytes("add-images", [20 * MB], {}, { pictures: [screenshot, screenshot] }), budget), "run");
});

test("pages that are turned into pictures are held until the last one: the result counts", () => {
  const file = [10 * MB];
  // One page of A4 at 200 dots per inch: 1700 x 2339 pixels.
  const page = 1700 * 2339;
  const base = Math.ceil(10 * MB * 2.25) + 16 * MB + Math.ceil(page * 4 * 1.15) + 48 * MB;
  assert.equal(estimatePeakBytes("flatten-pdf", file, { rasterize: true }), base);
  assert.equal(estimatePeakBytes("flatten-pdf", file, { rasterize: true }, { pages: 0 }), base);
  // Every page adds a quarter of a byte for each of its pixels.
  assert.equal(estimatePeakBytes("flatten-pdf", file, { rasterize: true }, { pages: 1 }), base + Math.ceil(page * 0.25));
  assert.equal(estimatePeakBytes("flatten-pdf", file, { rasterize: true }, { pages: 400 }), base + Math.ceil(400 * page * 0.25));
  // The finer the pages, the more: 300 dots per inch is 2550 x 3509 pixels.
  const fine = 2550 * 3509;
  assert.equal(
    estimatePeakBytes("flatten-pdf", file, { rasterize: true, dpi: 300 }, { pages: 100 }),
    Math.ceil(10 * MB * 2.25) + 16 * MB + Math.ceil(fine * 4 * 1.15) + 48 * MB + Math.ceil(100 * fine * 0.25),
  );
  // A resolution outside what the engine takes is what the engine makes of it.
  assert.equal(estimatePeakBytes("flatten-pdf", file, { rasterize: true, dpi: 5000 }, { pages: 10 }), estimatePeakBytes("flatten-pdf", file, { rasterize: true, dpi: 600 }, { pages: 10 }));
  assert.equal(estimatePeakBytes("flatten-pdf", file, { rasterize: true, dpi: "none" }, { pages: 10 }), estimatePeakBytes("flatten-pdf", file, { rasterize: true }, { pages: 10 }));
  // Without turning pages into pictures the pages do not count; nor do they for any other tool.
  assert.equal(estimatePeakBytes("flatten-pdf", file, {}, { pages: 400 }), estimatePeakBytes("rotate-pdf", file));
  assert.equal(estimatePeakBytes("flatten-pdf", file, { rasterize: false, dpi: 600 }, { pages: 400 }), estimatePeakBytes("rotate-pdf", file));
  assert.equal(estimatePeakBytes("pdf-to-jpg", file, { quality: "high" }, { pages: 400 }), estimatePeakBytes("pdf-to-jpg", file, { quality: "high" }));
  assert.equal(estimatePeakBytes("highlight-text", file, { searches: ["a"] }, { pages: 400 }), estimatePeakBytes("rotate-pdf", file));

  // 2,000 pages are more than the smallest phone is given, whatever the file; 100 pages are asked about; 20 run.
  const budget = 256 * MB;
  assert.equal(assess(estimatePeakBytes("flatten-pdf", [1 * MB], { rasterize: true }, { pages: 2000 }), budget), "refuse");
  assert.equal(inputLimits("flatten-pdf", budget, { rasterize: true }, { pages: 2000 }).largestBytes, 0);
  assert.equal(assess(estimatePeakBytes("flatten-pdf", [1 * MB], { rasterize: true }, { pages: 100 }), budget), "warn");
  assert.equal(assess(estimatePeakBytes("flatten-pdf", [1 * MB], { rasterize: true }, { pages: 20 }), budget), "run");
});

test("the measured jobs of step 3b stay within their estimates", () => {
  // docs/14-phase-3b-verification.md, "Memory" (node scripts/measure-engine-memory.mjs --step 3b):
  // the size of the file, what the page knows besides it, and what the engine took, in units of
  // 1024 x 1024 bytes. The files: 64 and 128 MB whose pages show pictures that are never looked
  // at; an album of 26 photographs of 12 megapixels (61 MB), the same after a review, with a
  // form on it; a scan of 38 sheets at 300 dots per inch (61 MB); 5,000 pages of text (3 MB).
  // The pictures: one photograph of 12 megapixels as JPEG (2.3 MB), as PNG (16.7 MB, and 19.4 MB
  // where it fades out), as WebP (1.1 MB); a drawing of as many pixels (0.05 MB); a screenshot.
  const photograph = (megabytes: number, kind: "jpeg" | "png" | "other", pixels: number | null = 12_000_000): PictureFact => ({ bytes: megabytes * MB, kind, pixels: pixels ?? undefined });
  const marks = { elements: [{ type: "highlight", page: 1 }] };
  const measured: Array<[tool: Parameters<typeof estimatePeakBytes>[0], options: Record<string, unknown>, megabytes: number[], facts: { pages?: number; pictures?: PictureFact[] }, took: number]> = [
    ["edit-pdf", {}, [64.02], {}, 130.2],
    ["edit-pdf", {}, [64.02], { pictures: [photograph(16.75, "png")] }, 230.6],
    ["add-text", {}, [64.02], {}, 130.2],
    ["add-text", {}, [128.04], {}, 258.2],
    ["add-images", {}, [64.02], { pictures: [photograph(2.35, "jpeg")] }, 132.6],
    ["add-images", {}, [64.02], { pictures: [photograph(16.75, "png")] }, 230.6],
    ["add-images", {}, [64.02], { pictures: [{ bytes: 32 * MB, kind: "jpeg" }] }, 162.3],
    ["add-shapes", {}, [64.02], {}, 130.2],
    ["add-signatures", {}, [64.02], { pictures: [{ bytes: 500, kind: "png" }] }, 131.9],
    ["draw-on-pdf", {}, [64.02], {}, 131.1],
    ["add-annotations", {}, [64.02], {}, 130.2],
    // Marks that follow the text: the file is open a second time, to be read.
    ["highlight-text", marks, [61.06], {}, 125.8],
    ["highlight-text", { searches: ["Photograph"] }, [61.06], {}, 125.8],
    ["highlight-text", { searches: ["Photograph"] }, [60.74], {}, 123.9],
    ["add-annotations", marks, [61.06], {}, 125.8],
    ["fill-pdf-forms", {}, [61.15], {}, 125.2],
    ["fill-pdf-forms", { flatten: true }, [61.15], {}, 125.2],
    ["form-fields", {}, [61.15], {}, 125.1],
    ["flatten-pdf", {}, [61.15], {}, 125.2],
    // Three files, one after the other: what one of them needs.
    ["flatten-pdf", {}, [61.15, 61.15, 61.15], {}, 125.2],
    // Pages as pictures: the album at 200 and at 300 dots per inch, the scan at 200 and at 600.
    ["flatten-pdf", { rasterize: true }, [61.15], { pages: 26 }, 168.1],
    ["flatten-pdf", { rasterize: true, dpi: 300 }, [61.06], { pages: 26 }, 193.4],
    ["flatten-pdf", { rasterize: true }, [60.74], { pages: 38 }, 138.6],
    ["flatten-pdf", { rasterize: true, dpi: 600 }, [60.74], { pages: 38 }, 488.9],
    // 5,000 pages of text at 72 dots per inch: a result of 610 MB, held until the last page.
    ["flatten-pdf", { rasterize: true, dpi: 72 }, [3.09], { pages: 5000 }, 634.1],
    ["flatten-pdf", { rasterize: true }, [7.67], { pages: 4 }, 45.6],
    ["flatten-pdf", { rasterize: true, dpi: 300 }, [11.07], { pages: 3 }, 73.4],
    ["flatten-pdf", { rasterize: true, dpi: 96 }, [0.48], { pages: 600 }, 43.9],
    // One picture of each kind on a small file.
    ["add-images", {}, [7.67], { pictures: [photograph(16.75, "png")] }, 118.0],
    ["add-images", {}, [7.67], { pictures: [{ bytes: 8 * MB, kind: "jpeg" }] }, 25.8],
    ["add-images", {}, [0.01], { pictures: [photograph(19.41, "png")] }, 113.3],
    ["add-images", {}, [0.01], { pictures: [photograph(1.09, "other")] }, 95.8],
    ["add-images", {}, [0.01], { pictures: [photograph(0.05, "png")] }, 49.7],
    ["add-images", {}, [0.01], { pictures: [photograph(0.03, "png", 3840 * 2160)] }, 26.9],
    // The same photograph where the page has not seen its pixels: the size of its file has to do.
    ["add-images", {}, [0.01], { pictures: [photograph(16.75, "png", null)] }, 101.6],
    // A watermark is kept for the next file of the task, so its picture is held twice.
    ["add-watermark", { type: "image" }, [7.67], { pictures: [photograph(16.75, "png", null)] }, 149.5],
    ["add-watermark", { type: "image" }, [7.67], { pictures: [photograph(16.75, "png")] }, 149.5],
    ["add-watermark", { type: "image" }, [7.67], { pictures: [{ bytes: 8 * MB, kind: "jpeg" }] }, 33.8],
    ["add-signatures", {}, [7.67], { pictures: [photograph(16.75, "png")] }, 118.0],
    // Pictures as the files of a task, which became cheaper with the same change.
    ["png-to-pdf", {}, [16.75], {}, 101.6],
    ["png-to-pdf", {}, [19.41], {}, 113.3],
  ];
  for (const [tool, options, megabytes, facts, took] of measured) {
    const sizes = megabytes.map((size) => size * MB);
    const estimate = estimatePeakBytes(tool, sizes, options, facts);
    const what = `${tool} ${JSON.stringify(options)} of ${megabytes.join("+")} MB with ${JSON.stringify(facts)}`;
    assert.ok(estimate >= took * MB, `${what} took ${took} MB, estimated ${(estimate / MB).toFixed(1)} MB`);
    // Not far above for a large file whose task draws nothing: an estimate that is much too
    // high turns away files the device could take. (Where pages become pictures the estimate
    // keeps room for a photograph on a page and assumes pages that pack badly; and where a
    // picture is known by its file alone, it is meant to be above what a photograph takes.)
    if (megabytes[0] > 50 && !options.rasterize) {
      assert.ok(estimate <= took * MB * 1.3, `${what}: the estimate (${(estimate / MB).toFixed(1)} MB) is far above what it took (${took} MB)`);
    }
  }
});

test("the measured jobs of step 3c stay within their estimates", () => {
  // docs/15-phase-3c-verification.md, "Memory" (node scripts/measure-engine-memory.mjs --step 3c):
  // the sizes of the files and what the job took, in units of 1024 x 1024 bytes. The files: four
  // photographs (7.7 MB), three scanned sheets (11.1 MB), an album of 26 photographs of 12
  // megapixels (61 MB), the same after a review, a scan of 38 sheets (61 MB), an album of 52
  // photographs (122 MB) and a fax of 400 sheets (21.5 MB). What the reader of scanned pages
  // takes is part of the number; what qpdf takes is not (see below).
  const measured: Array<[tool: Parameters<typeof estimatePeakBytes>[0], options: Record<string, unknown>, megabytes: number[], took: number]> = [
    // Plain text of 1 and of 4 MB; four files of 1 MB take what one takes.
    ["txt-to-pdf", {}, [1.0], 9.2],
    ["txt-to-pdf", {}, [4.0], 32.7],
    ["txt-to-pdf", {}, [1.0, 1.0, 1.0, 1.0], 9.2],
    // A web page holds the pictures of the file as text, a third larger than they are: once in
    // its pages as they are made, and once more when it is put together. (Until the pages were
    // kept apart, the same files took 67.2, 329.7 and 403.0.)
    ["pdf-to-html", { mode: "layout" }, [7.67], 41.5],
    ["pdf-to-html", { mode: "layout" }, [11.07], 29.2],
    ["pdf-to-html", { mode: "flow" }, [61.06], 293.4],
    ["pdf-to-html", { mode: "layout" }, [60.74], 290.2],
    ["pdf-to-html", { mode: "layout" }, [122.12], 583.6],
    ["pdf-to-html", { mode: "flow", images: false }, [61.06], 125.9],
    // Making pictures smaller: the file is open twice, and the new pictures are kept until it is written.
    ["compress-pdf", { level: "recommended" }, [7.67], 37.7],
    ["compress-pdf", { level: "extreme" }, [11.07], 25.4],
    ["compress-pdf", { level: "recommended" }, [61.06], 176.8],
    ["compress-pdf", { level: "low" }, [61.06], 196.7],
    ["compress-pdf", { level: "extreme" }, [60.74], 135.8],
    ["compress-pdf", { level: "recommended" }, [122.12], 299.6],
    // Sheets in black and white are left as they are.
    ["compress-pdf", { level: "recommended" }, [21.5], 48.4],
    // Three files, one after the other: what one of them needs.
    ["compress-pdf", { level: "recommended" }, [61.06, 61.06, 61.06], 176.8],
    ["optimize-pdf", {}, [7.67], 37.7],
    ["optimize-pdf", {}, [61.06], 176.8],
    ["optimize-pdf", { imageDpi: 0 }, [61.06], 125.9],
    // Two files, both open twice.
    ["compare-pdf", { mode: "overlay" }, [11.07, 11.07], 44.8],
    ["compare-pdf", { mode: "text" }, [61.06, 61.15], 248.8],
    ["compare-pdf", { mode: "overlay" }, [61.06, 61.15], 223.8],
    ["compare-pdf", { mode: "text" }, [122.12, 61.06], 369.5],
    // Blacking out: pictures under a mark are made again, and every page that changed is drawn before and after.
    ["redact-pdf", { elements: [{ type: "redact", page: 1 }] }, [7.67], 52.5],
    ["redact-pdf", { elements: [{ type: "redact", page: 1 }] }, [11.07], 29.5],
    ["redact-pdf", { elements: [{ type: "redact", page: 1 }] }, [61.06], 301.0],
    ["redact-pdf", { elements: [{ type: "redact", page: 1 }] }, [61.06], 204.1],
    ["redact-pdf", { terms: ["Photograph"] }, [61.06], 261.7],
    ["redact-pdf", { elements: [{ type: "redact", page: 1 }] }, [60.74], 219.9],
    ["redact-pdf", { elements: [{ type: "redact", page: 1 }] }, [61.15], 329.0],
    ["redact-pdf", { elements: [{ type: "redact", page: 1 }] }, [122.12], 492.2],
    ["redact-pdf", { elements: [{ type: "redact", page: 1 }] }, [21.5], 119.5],
    // The question where a text stands reads the file like PDF to TXT.
    ["find-text", { terms: ["Photograph"] }, [61.06], 125.9],
    // The eraser of the editor is the work of Redact PDF.
    ["edit-pdf", { elements: [{ type: "erase", page: 1 }] }, [61.06], 269.1],
    // Recognising text: the engine and the reader of scanned pages, each with a memory of its own.
    ["pdf-to-txt", { ocr: true }, [11.07], 163.1],
    ["pdf-to-txt", { ocr: true }, [11.07, 11.07], 163.1],
  ];
  for (const [tool, options, megabytes, took] of measured) {
    const estimate = estimatePeakBytes(
      tool,
      megabytes.map((size) => size * MB),
      options,
    );
    const what = `${tool} ${JSON.stringify(options)} of ${megabytes.join("+")} MB`;
    assert.ok(estimate >= took * MB, `${what} took ${took} MB, estimated ${(estimate / MB).toFixed(1)} MB`);
  }
  // Not far above where a large file is made smaller, compared or blacked out as much as it can
  // be: an estimate that is much too high turns away files the device could take.
  const close: Array<[tool: Parameters<typeof estimatePeakBytes>[0], options: Record<string, unknown>, megabytes: number[], took: number]> = [
    ["pdf-to-html", { mode: "layout" }, [60.74], 290.2],
    ["pdf-to-html", { mode: "layout" }, [122.12], 583.6],
    ["compress-pdf", { level: "low" }, [61.06], 196.7],
    ["compare-pdf", { mode: "text" }, [61.06, 61.15], 248.8],
    ["redact-pdf", { elements: [{ type: "redact", page: 1 }] }, [61.15], 329.0],
  ];
  for (const [tool, options, megabytes, took] of close) {
    const estimate = estimatePeakBytes(
      tool,
      megabytes.map((size) => size * MB),
      options,
    );
    assert.ok(estimate <= took * MB * 1.35, `${tool} of ${megabytes.join("+")} MB: the estimate (${(estimate / MB).toFixed(1)} MB) is far above what it took (${took} MB)`);
  }
});

test("each tool of step 3c is judged by what it does with its files", () => {
  const file = 64 * MB;
  const plain = estimatePeakBytes("rotate-pdf", [file]);
  // Text that becomes pages, and a web page with the pictures of the file in it, take several times the file.
  assert.ok(estimatePeakBytes("txt-to-pdf", [4 * MB]) > 9 * 4 * MB);
  assert.ok(estimatePeakBytes("pdf-to-html", [file]) > 2 * plain);
  // Without the pictures, a web page costs what reading the text costs.
  assert.equal(estimatePeakBytes("pdf-to-html", [file], { images: false }), estimatePeakBytes("pdf-to-txt", [file]));
  assert.equal(estimatePeakBytes("pdf-to-html", [file], { images: true }), estimatePeakBytes("pdf-to-html", [file]));
  // Compress and Optimize work on one file at a time; Compare holds both.
  assert.equal(estimatePeakBytes("compress-pdf", [file, file, file]), estimatePeakBytes("compress-pdf", [file]));
  assert.equal(inputLimits("compress-pdf", 1024 * MB).basis, "largest");
  assert.equal(inputLimits("compare-pdf", 1024 * MB).basis, "sum");
  assert.ok(estimatePeakBytes("compare-pdf", [file, file]) > estimatePeakBytes("compare-pdf", [file, 1 * MB]));
  // Blacking out costs more than changing a file - and the eraser of an editor is the same work,
  // whichever of the editors it is used in and whatever else is put on the pages.
  const erasing = { elements: [{ type: "text", page: 1 }, { type: "erase", page: 2 }] };
  assert.ok(estimatePeakBytes("redact-pdf", [file]) > 1.5 * plain);
  for (const editor of ["edit-pdf", "add-text", "add-annotations"] as const) {
    assert.equal(estimatePeakBytes(editor, [file], erasing), estimatePeakBytes("redact-pdf", [file]), editor);
    assert.equal(estimatePeakBytes(editor, [file], { elements: [{ type: "text", page: 1 }] }), estimatePeakBytes("add-text", [file]), editor);
  }
  // A tool that is no editor takes no elements: what looks like an eraser there changes nothing.
  assert.equal(estimatePeakBytes("rotate-pdf", [file], erasing), plain);
});

test("the two helpers from other authors are counted with the task that calls them", () => {
  const file = 61 * MB;
  // Fast web view: qpdf holds the file that goes in and the one that comes out, next to the
  // engine, whose memory does not shrink while qpdf works. Measured outside the engine's own
  // memory - 4.3 times the file at most, 3.5 of them at the same time (docs/15-phase-3c-verification.md).
  const optimized = estimatePeakBytes("optimize-pdf", [file], { linearize: false });
  const arranged = estimatePeakBytes("optimize-pdf", [file], { linearize: true });
  assert.equal(optimized, estimatePeakBytes("optimize-pdf", [file]));
  assert.equal(arranged - optimized, Math.ceil(file * 3.5) + 24 * MB);
  // Only Optimize PDF has that switch: the same word in the options of another tool counts nothing.
  assert.equal(estimatePeakBytes("compress-pdf", [file], { linearize: true }), estimatePeakBytes("compress-pdf", [file]));

  // Recognising text: a page of at most 12 million pixels is drawn, and Tesseract with what it
  // has learned about English held 115 MB after the largest page it is given.
  const read = estimatePeakBytes("pdf-to-txt", [file]);
  const recognised = estimatePeakBytes("pdf-to-txt", [file], { ocr: true });
  assert.equal(recognised - read, (48 + 120) * MB);
  assert.equal(estimatePeakBytes("pdf-to-txt", [file], { ocr: false }), read);
  // What that means for the device classes. The reader alone is more than half of what the
  // smallest phone class is given for a task (256 MB, provisional): there, recognising text
  // always asks first, and a scan above 32 MB is refused. A medium phone (384 MB) asks first
  // above 3 MB and refuses above 88 MB; a computer of the medium class reads 128 MB without a question.
  const smallPhone = classifyDevice({ mobile: true }).budgetBytes;
  const recognising = (megabytes: number, budget: number) => assess(estimatePeakBytes("pdf-to-txt", [megabytes * MB], { ocr: true }), budget);
  assert.equal(recognising(1, smallPhone), "warn");
  assert.equal(recognising(32, smallPhone), "warn");
  assert.equal(recognising(33, smallPhone), "refuse");
  assert.equal(assess(estimatePeakBytes("pdf-to-txt", [64 * MB]), smallPhone), "warn");
  const mediumPhone = classifyDevice({ mobile: true, deviceMemory: 4 }).budgetBytes;
  assert.equal(recognising(1, mediumPhone), "run");
  assert.equal(recognising(8, mediumPhone), "warn");
  assert.equal(recognising(88, mediumPhone), "warn");
  assert.equal(recognising(89, mediumPhone), "refuse");
  const computer = classifyDevice({ mobile: false, deviceMemory: 4 }).budgetBytes;
  assert.equal(recognising(128, computer), "run");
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

test("the measured jobs of step 4b stay within their estimates", () => {
  // docs/19-phase-4b-verification.md, "Memory" (tests/engine/measure-job.ts, in Node): the size of
  // the file, what the page knows besides it, and what the task took - the memory of the module
  // and, for a presentation, the result the worker holds until its last slide is written -, in
  // units of 1024 x 1024 bytes.
  const text = { elements: [{ type: "text", page: 1, x: 0.1, y: 0.8, text: "Signed", fontSize: 10 }] };
  const measured: Array<[tool: Parameters<typeof estimatePeakBytes>[0], options: Record<string, unknown>, megabytes: number[], facts: { pages?: number }, took: number]> = [
    // A certificate alone: the file as it came, and the same file with the signature behind it.
    ["sign-pdf", {}, [64.02], {}, 130.3],
    ["sign-pdf", {}, [128.04], {}, 258.3],
    // Something placed on a page as well: the file is written anew, read again and then signed.
    ["sign-pdf", text, [64.02], {}, 198.4],
    // Slides: 600 pages of text (21.9 MB in the module, a presentation of 60.8 MB), four photographs.
    ["pdf-to-powerpoint", {}, [0.48], { pages: 600 }, 82.7],
    ["pdf-to-powerpoint", {}, [7.67], { pages: 4 }, 59.1],
  ];
  for (const [tool, options, megabytes, facts, took] of measured) {
    const estimate = estimatePeakBytes(tool, megabytes.map((size) => size * MB), options, facts);
    const what = `${tool} ${JSON.stringify(options).slice(0, 40)} of ${megabytes.join("+")} MB with ${JSON.stringify(facts)}`;
    assert.ok(estimate >= took * MB, `${what} took ${took} MB, estimated ${(estimate / MB).toFixed(1)} MB`);
    // A signature draws nothing: its estimate is not far above what it takes.
    if (tool === "sign-pdf") {
      assert.ok(estimate <= took * MB * 1.3, `${what}: the estimate (${(estimate / MB).toFixed(1)} MB) is far above what it took (${took} MB)`);
    }
  }
  // With something placed on a page the estimate is the larger one, with or without a
  // certificate: the page judges by what is placed, and a mark alone then takes less than it says.
  assert.equal(estimatePeakBytes("sign-pdf", [64 * MB], text), estimatePeakBytes("sign-pdf", [64 * MB], { ...text, certificatePassword: "x" }));
  assert.ok(estimatePeakBytes("sign-pdf", [64 * MB], {}) < estimatePeakBytes("sign-pdf", [64 * MB], text), "a file that is written anew before it is signed takes more");
  // Fast web view is qpdf's work, three and a half times the largest file (measured in step 3c), whatever else is in the task.
  assert.equal(estimatePeakBytes("linearize-pdf", [64 * MB]), 3.5 * 64 * MB + 24 * MB);
  assert.equal(estimatePeakBytes("linearize-pdf", [64 * MB, 8 * MB, 8 * MB]), estimatePeakBytes("linearize-pdf", [64 * MB]));
});
