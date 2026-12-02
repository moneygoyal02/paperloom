// What the WebAssembly engine needs for jobs of different kinds and sizes, measured in Node with
// the files that ship (public/engine). Every job runs in a process of its own.
//
//   node scripts/measure-engine-memory.mjs [--json file]
//
// "Peak" is what the engine's allocator counted at most; "memory" is the size of the WebAssembly
// memories afterwards, which is what the device really gave. The factors in src/engine/limits.ts
// rest on the second number.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Megabytes of ten files, small and large in turn. */
const MIXED_SIZES = [8, 32, 12, 28, 16, 24, 20, 32, 8, 32];

const JOBS = [
  { label: "merge: 2 small text files", tool: "merge-pdf", files: [["report.pdf", 1], ["appendix.pdf", 1]], options: {} },
  { label: "merge: 600 pages of text x 2", tool: "merge-pdf", files: [["large-600-pages.pdf", 2]], options: {} },
  { label: "merge: 600 pages of text x 8", tool: "merge-pdf", files: [["large-600-pages.pdf", 8]], options: {} },
  { label: "merge: 600 pages of text x 32", tool: "merge-pdf", files: [["large-600-pages.pdf", 32]], options: {} },
  { label: "merge: photos x 2", tool: "merge-pdf", files: [["photos.pdf", 2]], options: {} },
  { label: "merge: photos x 8", tool: "merge-pdf", files: [["photos.pdf", 8]], options: {} },
  { label: "merge: photos x 24", tool: "merge-pdf", files: [["photos.pdf", 24]], options: {} },
  { label: "merge: photos x 48", tool: "merge-pdf", files: [["photos.pdf", 48]], options: {} },
  { label: "merge: scans x 8", tool: "merge-pdf", files: [["scanned.pdf", 8]], options: {} },
  { label: "protect: small text file", tool: "protect-pdf", files: [["report.pdf", 1]], options: { password: "x" } },
  { label: "protect: 600 pages of text", tool: "protect-pdf", files: [["large-600-pages.pdf", 1]], options: { password: "x" } },
  { label: "protect: photos, platform AES", tool: "protect-pdf", files: [["photos.pdf", 1]], options: { password: "x" }, cipher: "platform" },
  { label: "protect: photos, engine AES", tool: "protect-pdf", files: [["photos.pdf", 1]], options: { password: "x" }, cipher: "engine" },
  { label: "protect: scans, platform AES", tool: "protect-pdf", files: [["scanned.pdf", 1]], options: { password: "x" }, cipher: "platform" },
  { label: "protect: 8 x photos in one task", tool: "protect-pdf", files: [["photos.pdf", 8]], options: { password: "x" }, cipher: "platform" },
  { label: "JPEG to PDF: 2 pictures", tool: "jpg-to-pdf", files: [["landscape.jpg", 1], ["phone-photo.jpg", 1]], options: {} },
  { label: "JPEG to PDF: 100 pictures", tool: "jpg-to-pdf", files: [["landscape.jpg", 100]], options: {} },
  { label: "PNG, WebP, GIF to PDF", tool: "png-to-pdf", files: [["logo.png", 1], ["picture.webp", 1], ["banner.gif", 1]], options: {} },
  { label: "TIFF (fax, 1.4 MB) to PDF", tool: "png-to-pdf", files: [["fax.tiff", 1]], options: {} },
  { label: "TIFF (fax) x 8 to PDF", tool: "png-to-pdf", files: [["fax.tiff", 8]], options: {} },
  // The tools of step 2b. One file of photos (8 MB), one of scans (11.6 MB, stored without
  // compression) and one of text (600 pages, 0.5 MB) go through each kind of tool.
  { label: "split: photos, every page", tool: "split-pdf", files: [["photos.pdf", 1]], options: { mode: "each" } },
  { label: "split: photos, by size (4.5 MB)", tool: "split-pdf", files: [["photos.pdf", 1]], options: { mode: "size", maxSize: 4.5, sizeUnit: "MB" } },
  { label: "split: 600 pages, every 50", tool: "split-pdf", files: [["large-600-pages.pdf", 1]], options: { mode: "fixed", every: 50 } },
  { label: "split: 600 pages, every page", tool: "split-pdf", files: [["large-600-pages.pdf", 1]], options: { mode: "each" } },
  { label: "remove pages: photos", tool: "remove-pages", files: [["photos.pdf", 1]], options: { pages: "2" } },
  { label: "remove pages: 600 pages", tool: "remove-pages", files: [["large-600-pages.pdf", 1]], options: { pages: "1-300" } },
  { label: "extract: photos, one file each", tool: "extract-pages", files: [["photos.pdf", 1]], options: { pages: "all", separate: true } },
  { label: "extract: 600 pages, even", tool: "extract-pages", files: [["large-600-pages.pdf", 1]], options: { pages: "even" } },
  { label: "organize: photos + scans", tool: "organize-pdf", files: [["photos.pdf", 1], ["scanned.pdf", 1]], options: { pages: [{ source: 1, page: 1 }, { source: 0, page: 2 }, { blank: true }, { source: 0, page: 1 }] } },
  { label: "rotate: photos", tool: "rotate-pdf", files: [["photos.pdf", 1]], options: { angle: 90 } },
  { label: "rotate: scans", tool: "rotate-pdf", files: [["scanned.pdf", 1]], options: { angle: 90 } },
  { label: "rotate: 600 pages", tool: "rotate-pdf", files: [["large-600-pages.pdf", 1]], options: { angle: 90 } },
  { label: "rotate: 8 x photos in one task", tool: "rotate-pdf", files: [["photos.pdf", 8]], options: { angle: 90 } },
  { label: "page numbers: photos", tool: "add-page-numbers", files: [["photos.pdf", 1]], options: {} },
  { label: "page numbers: 600 pages", tool: "add-page-numbers", files: [["large-600-pages.pdf", 1]], options: {} },
  { label: "page numbers: other alphabets", tool: "add-page-numbers", files: [["photos.pdf", 1]], options: { template: "Страница {n} / 頁" } },
  { label: "watermark: text on scans", tool: "add-watermark", files: [["scanned.pdf", 1]], options: { type: "text", text: "DRAFT", rotation: 45 } },
  { label: "watermark: text on 600 pages", tool: "add-watermark", files: [["large-600-pages.pdf", 1]], options: { type: "text", text: "DRAFT", position: "mosaic" } },
  { label: "crop: photos", tool: "crop-pdf", files: [["photos.pdf", 1]], options: { mode: "margins", left: 10, right: 10 } },
  { label: "repair: photos", tool: "repair-pdf", files: [["photos.pdf", 1]], options: {} },
  { label: "repair: scans", tool: "repair-pdf", files: [["scanned.pdf", 1]], options: {} },
  { label: "repair: 600 pages", tool: "repair-pdf", files: [["large-600-pages.pdf", 1]], options: {} },
  { label: "remove metadata: scans", tool: "remove-metadata", files: [["scanned.pdf", 1]], options: {} },
  { label: "unlock: restricted file", tool: "unlock-pdf", files: [["restricted.pdf", 1]], options: {} },
  { label: "permissions: photos, platform AES", tool: "change-permissions", files: [["photos.pdf", 1]], options: { ownerPassword: "x" }, cipher: "platform" },
  { label: "permissions: photos, engine AES", tool: "change-permissions", files: [["photos.pdf", 1]], options: { ownerPassword: "x" }, cipher: "engine" },
  { label: "permissions: 600 pages", tool: "change-permissions", files: [["large-600-pages.pdf", 1]], options: { ownerPassword: "x" } },
  // Large files. Copies of one file are of no use here: equal objects are stored once, so a merge
  // of 48 copies is as large as one of them. `synthetic:64` is a PDF of 64 MiB that is made on the
  // spot, and every one of them differs from the others (src/components/engine-check/big-file.ts).
  { label: "large: protect 32 MB", tool: "protect-pdf", files: [["synthetic:32", 1]], options: { password: "x" }, cipher: "platform" },
  { label: "large: protect 64 MB", tool: "protect-pdf", files: [["synthetic:64", 1]], options: { password: "x" }, cipher: "platform" },
  { label: "large: protect 128 MB", tool: "protect-pdf", files: [["synthetic:128", 1]], options: { password: "x" }, cipher: "platform" },
  { label: "large: protect 64 MB, engine AES", tool: "protect-pdf", files: [["synthetic:64", 1]], options: { password: "x" }, cipher: "engine" },
  { label: "large: protect 3 x 64 MB", tool: "protect-pdf", files: [["synthetic:64", 3]], options: { password: "x" }, cipher: "platform" },
  // Ten files of different sizes in an order that leaves holes of every size behind: a job that
  // keeps something small from every file needs half as much again for these (local-engine/crates/core/src/kept.rs).
  { label: "large: protect 10 files, 8-32 MB", tool: "protect-pdf", files: MIXED_SIZES.map((size) => [`synthetic:${size}`, 1]), options: { password: "x" }, cipher: "platform" },
  { label: "large: protect 10 files, engine AES", tool: "protect-pdf", files: MIXED_SIZES.map((size) => [`synthetic:${size}`, 1]), options: { password: "x" }, cipher: "engine" },
  { label: "large: rotate 10 files, 8-32 MB", tool: "rotate-pdf", files: MIXED_SIZES.map((size) => [`synthetic:${size}`, 1]), options: { angle: 90 } },
  { label: "large: numbers 10 files, 8-32 MB", tool: "add-page-numbers", files: MIXED_SIZES.map((size) => [`synthetic:${size}`, 1]), options: {} },
  { label: "large: rotate 64 MB", tool: "rotate-pdf", files: [["synthetic:64", 1]], options: { angle: 90 } },
  { label: "large: rotate 6 x 32 MB", tool: "rotate-pdf", files: [["synthetic:32", 6]], options: { angle: 90 } },
  { label: "large: page numbers 64 MB", tool: "add-page-numbers", files: [["synthetic:64", 1]], options: {} },
  { label: "large: watermark 64 MB", tool: "add-watermark", files: [["synthetic:64", 1]], options: { type: "text", text: "DRAFT" } },
  { label: "large: split 64 MB, every page", tool: "split-pdf", files: [["synthetic:64", 1]], options: { mode: "each" } },
  { label: "large: extract 64 MB, half", tool: "extract-pages", files: [["synthetic:64", 1]], options: { pages: "odd" } },
  { label: "large: remove pages 64 MB", tool: "remove-pages", files: [["synthetic:64", 1]], options: { pages: "1" } },
  { label: "large: crop 64 MB", tool: "crop-pdf", files: [["synthetic:64", 1]], options: { mode: "margins", left: 10, right: 10 } },
  { label: "large: repair 64 MB", tool: "repair-pdf", files: [["synthetic:64", 1]], options: {} },
  { label: "large: permissions 64 MB", tool: "change-permissions", files: [["synthetic:64", 1]], options: { ownerPassword: "x" }, cipher: "platform" },
  { label: "large: merge 2 x 64 MB", tool: "merge-pdf", files: [["synthetic:64", 2]], options: {} },
  { label: "large: merge 8 x 32 MB", tool: "merge-pdf", files: [["synthetic:32", 8]], options: {} },
  { label: "large: merge 8 MB + 120 MB", tool: "merge-pdf", files: [["synthetic:8", 1], ["synthetic:120", 1]], options: {} },
  { label: "large: merge 16 x 16 MB", tool: "merge-pdf", files: [["synthetic:16", 16]], options: {} },
  // Photos: `picture:8` is a JPEG file of 8 MiB (tests/engine/measure-job.ts).
  { label: "large: JPEG to PDF, 24 x 8 MB", tool: "jpg-to-pdf", files: [["picture:8", 24]], options: {} },
  { label: "large: JPEG to PDF, 4 x 32 MB", tool: "jpg-to-pdf", files: [["picture:32", 4]], options: {} },
  { label: "large: JPEG to PDF, 1 x 64 MB", tool: "jpg-to-pdf", files: [["picture:64", 1]], options: {} },
  // All 32 pages of both files, taken in turn.
  {
    label: "large: organize 2 x 64 MB",
    tool: "organize-pdf",
    files: [["synthetic:64", 2]],
    options: { pages: Array.from({ length: 64 }, (_, index) => ({ source: index % 2, page: Math.floor(index / 2) + 1 })) },
  },
];

// What the page would assume for a job (src/engine/limits.ts) does not cover files of text and
// structure, as said there: the engine's own limit guards those. Every other row has to stay
// within its estimate, and the script ends with an error if one does not.
const NOT_COVERED = /600 pages|small text/;

const megabytes = (bytes) => (bytes / 1_000_000).toFixed(1).padStart(7);
const rows = [];
// With an estimate from src/engine/limits.ts: what the page would assume for the job, and whether
// what was measured stays within it.
console.log(`${"job".padEnd(34)} ${"input".padStart(7)} ${"output".padStart(7)} ${"peak".padStart(7)} ${"memory".padStart(7)}  factor      ms  ${"estimate".padStart(8)}`);
for (const job of JOBS) {
  const completed = spawnSync(process.execPath, ["--import", "tsx", join(projectRoot, "tests", "engine", "measure-job.ts"), JSON.stringify(job)], { cwd: projectRoot, encoding: "utf8" });
  const line = completed.stdout.trim().split("\n").pop() ?? "";
  if (!line.startsWith("{")) {
    console.log(`${job.label.padEnd(34)} failed: ${(completed.stderr || completed.stdout).trim().split("\n").slice(-2).join(" ")}`);
    rows.push({ label: job.label, failed: true });
    continue;
  }
  const result = JSON.parse(line);
  const factor = result.memoryBytes / result.inputBytes;
  const above = result.memoryBytes > result.estimateBytes;
  const covered = !NOT_COVERED.test(job.label);
  rows.push({ label: job.label, tool: job.tool, ...result, factor, aboveEstimate: above, coveredByEstimate: covered });
  console.log(
    `${job.label.padEnd(34)} ${megabytes(result.inputBytes)} ${megabytes(result.outputBytes)} ${megabytes(result.enginePeakBytes)} ${megabytes(result.memoryBytes)} ${factor.toFixed(2).padStart(7)} ${result.milliseconds.toFixed(0).padStart(7)}  ${megabytes(result.estimateBytes)}${above ? (covered ? "  ABOVE THE ESTIMATE" : "  above the estimate (text: guarded by the engine's limit)") : ""}`,
  );
}

const target = process.argv.indexOf("--json");
if (target > 0 && process.argv[target + 1]) {
  writeFileSync(process.argv[target + 1], `${JSON.stringify({ measured: new Date().toISOString(), node: process.version, rows }, null, 2)}\n`);
}

const failed = rows.filter((row) => row.failed);
const beyond = rows.filter((row) => row.aboveEstimate && row.coveredByEstimate);
console.log(`\n${rows.length} jobs, ${failed.length} failed, ${beyond.length} above their estimate.`);
if (failed.length || beyond.length) {
  process.exit(1);
}
