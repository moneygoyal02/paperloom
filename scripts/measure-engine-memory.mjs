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
];

const megabytes = (bytes) => (bytes / 1_000_000).toFixed(1).padStart(7);
const rows = [];
console.log(`${"job".padEnd(34)} ${"input".padStart(7)} ${"output".padStart(7)} ${"peak".padStart(7)} ${"memory".padStart(7)}  factor      ms`);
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
  rows.push({ label: job.label, tool: job.tool, ...result, factor });
  console.log(
    `${job.label.padEnd(34)} ${megabytes(result.inputBytes)} ${megabytes(result.outputBytes)} ${megabytes(result.enginePeakBytes)} ${megabytes(result.memoryBytes)} ${factor.toFixed(2).padStart(7)} ${result.milliseconds.toFixed(0).padStart(7)}`,
  );
}

const target = process.argv.indexOf("--json");
if (target > 0 && process.argv[target + 1]) {
  writeFileSync(process.argv[target + 1], `${JSON.stringify({ measured: new Date().toISOString(), node: process.version, rows }, null, 2)}\n`);
}
