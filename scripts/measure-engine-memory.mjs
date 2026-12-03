// What the WebAssembly engine needs for jobs of different kinds and sizes, measured in Node with
// the files that ship (public/engine). Every job runs in a process of its own.
//
//   node scripts/measure-engine-memory.mjs [--json file] [--only "to JPG|to PNG"] [--step 3c]
//
// `--step 3b` takes the jobs of the tools that step 3b made local, and those of other tools
// that it had reason to measure again; `--step 3c` those of step 3c.
//
// The two helpers from other authors are not the engine and are counted where they can be: the
// memory of the reader of scanned pages (Tesseract) is part of "memory"; what qpdf holds while it
// arranges a file for fast web view is not, because most of it is files held in memory outside
// any WebAssembly memory (docs/15-phase-3c-verification.md says how that was measured).
//
// "Peak" is what the engine's allocator counted at most; "memory" is the size of the WebAssembly
// memories afterwards, which is what the device really gave. The factors in src/engine/limits.ts
// rest on the second number.
//
// The jobs that draw pages need large files with real pictures (`large:album-64.pdf`). They are
// written by scripts/make-large-render-samples.py, which needs the Python environment of the
// server engine, into tests/.tmp/large-render the first time they are asked for.
//
// A job may say what the page would know about it besides the sizes of its files, because the
// estimate counts it: `pages`, the pages of its longest file, and the pixels of a picture it
// places (the third entry of an asset).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const largeFiles = join(projectRoot, "tests", ".tmp", "large-render");

/** Megabytes of ten files, small and large in turn. */
const MIXED_SIZES = [8, 32, 12, 28, 16, 24, 20, 32, 8, 32];

// What the tools that put something on pages are given (the same shapes as scripts/engine-check-cases.mjs).
const onPages = (pages, make) => Array.from({ length: pages }, (_, index) => make(index + 1)).flat();
const image = (asset, page) => ({ type: "image", page, x: 0.55, y: 0.1, w: 0.35, h: 0.25, asset });
/** logo.png is 500 x 500 pixels. A picture is named with its pixels where the page would know them: the editor reads them when a picture is chosen. */
const LOGO_PIXELS = 500 * 500;
const SCRIBBLE = Array.from({ length: 200 }, (_, index) => [0.1 + index * 0.004, 0.5 + 0.05 * Math.sin(index / 6)]);
const PLACED = [
  { type: "text", page: 1, x: 0.2, y: 0.42, text: "Hello Edit\nSecond line", fontSize: 18, color: "#cc0000", fontFamily: "serif", bold: true },
  { type: "rect", page: 1, x: 0.1, y: 0.6, w: 0.2, h: 0.1, stroke: "#0044cc", fill: "#ddeeff", strokeWidth: 2 },
  { type: "ellipse", page: 1, x: 0.4, y: 0.6, w: 0.2, h: 0.1, stroke: "#008800", strokeWidth: 3, opacity: 0.5 },
  { type: "arrow", page: 1, x1: 0.1, y1: 0.8, x2: 0.5, y2: 0.85, stroke: "#aa00aa", strokeWidth: 2 },
  { type: "ink", page: 1, strokes: [SCRIBBLE], color: "#111111", strokeWidth: 2 },
];
const REMARKS = [
  { type: "note", page: 1, x: 0.85, y: 0.1, text: "Check totals", color: "#ff9800" },
  { type: "comment", page: 1, x: 0.1, y: 0.6, w: 0.4, h: 0.06, text: "A typed comment that is long enough to need a second line in its box", fontSize: 12 },
  { type: "rect", page: 1, x: 0.1, y: 0.7, w: 0.2, h: 0.1, stroke: "#e53935", strokeWidth: 2 },
  { type: "arrow", page: 1, x1: 0.1, y1: 0.9, x2: 0.4, y2: 0.85 },
  { type: "ink", page: 2, strokes: [SCRIBBLE], text: "Signed off" },
];
/** A signature as the editor hands it over: a PNG file of 96 x 32 pixels inside its element. */
const DRAWN_SIGNATURE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAAAgCAYAAADtwH1UAAABWklEQVR42u1ZwQ3EIAyDzNAhOlZH61g3xO3QeyFVqEcJMYSqtnTSPSAtsU1oCIEgCIIgCOKNiC2TlnU/0v/vZ4tMYzvEknzCgYBc+RZClnU/0o8EKNSP2HbypL+VBLFMRrjgiTUE6VrxVH8e6wkuOL8jggiZYVFnIhAkpBhoQvPTH2IHiAj1a9xRGos43l4lw+raPGbp3bXPkpnsjUxUrtBWlf6LWaqHmmdF1N5fM04zRkPInUJbnTVinowqvL3qQY1CW9xg2Q419UFGnx5qFtOifG3cUmJQrZZERIn0iFT/3fESaWNrkq7m1xRbVH2asgjXqhWh0Dx+bbG1uqHKAZa9P59rrSOlrQKVJM/u7rQOKCUErdAUy6MtIh4tB89vhdl6UtJrIcg2gKdChxIws2J58+bYsg28D+C1ZZjpUv4F7t07FfrNlYBeCxuRqOEO6JGskQsjCOIJ+AGWw1JbG0AIuQAAAABJRU5ErkJggg==";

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
  // (`step: "3b"`: measured again in step 3b, which changed how a picture is unpacked.)
  { label: "PNG, WebP, GIF to PDF", tool: "png-to-pdf", files: [["logo.png", 1], ["picture.webp", 1], ["banner.gif", 1]], options: {}, step: "3b" },
  { label: "TIFF (fax, 1.4 MB) to PDF", tool: "png-to-pdf", files: [["fax.tiff", 1]], options: {}, step: "3b" },
  { label: "TIFF (fax) x 8 to PDF", tool: "png-to-pdf", files: [["fax.tiff", 8]], options: {}, step: "3b" },
  { label: "PNG to PDF: 12 MP photo", tool: "png-to-pdf", files: [["large:photo-12mp.png", 1]], options: {}, step: "3b" },
  { label: "PNG to PDF: 12 MP, see-through", tool: "png-to-pdf", files: [["large:photo-12mp-rgba.png", 1]], options: {}, step: "3b" },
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
  // ------------------------------------------------------------------ the tools that draw pages
  // The sample files: four photographs of 4.3 megapixels (8 MB), three sheets stored as raw pixels
  // (11.6 MB), 600 pages of text (0.5 MB).
  { label: "to JPG: report, 150 dpi", tool: "pdf-to-jpg", files: [["report.pdf", 1]], options: { quality: "normal" } },
  { label: "to PNG: report, 300 dpi", tool: "pdf-to-png", files: [["report.pdf", 1]], options: { quality: "high" } },
  { label: "to PNG: report, 600 dpi", tool: "pdf-to-png", files: [["report.pdf", 1]], options: { dpi: 600 } },
  { label: "to JPG: photos, 96 dpi", tool: "pdf-to-jpg", files: [["photos.pdf", 1]], options: { quality: "screen" } },
  { label: "to JPG: photos, 150 dpi", tool: "pdf-to-jpg", files: [["photos.pdf", 1]], options: { quality: "normal" } },
  { label: "to JPG: photos, 300 dpi", tool: "pdf-to-jpg", files: [["photos.pdf", 1]], options: { quality: "high" } },
  { label: "to PNG: photos, 300 dpi", tool: "pdf-to-png", files: [["photos.pdf", 1]], options: { quality: "high" } },
  { label: "to PNG: scans, 150 dpi", tool: "pdf-to-png", files: [["scanned.pdf", 1]], options: { quality: "normal" } },
  { label: "to JPG: scans, 300 dpi", tool: "pdf-to-jpg", files: [["scanned.pdf", 1]], options: { quality: "high" } },
  { label: "to JPG: 600 pages, 96 dpi", tool: "pdf-to-jpg", files: [["large-600-pages.pdf", 1]], options: { quality: "screen" } },
  { label: "to PNG: 600 pages, 150 dpi", tool: "pdf-to-png", files: [["large-600-pages.pdf", 1]], options: { quality: "normal" } },
  { label: "pictures out: photos, JPG", tool: "pdf-to-jpg", files: [["photos.pdf", 1]], options: { mode: "extract" } },
  { label: "pictures out: scans, PNG", tool: "pdf-to-png", files: [["scanned.pdf", 1]], options: { mode: "extract" } },
  { label: "pictures out: every kind, PNG", tool: "pdf-to-png", files: [["pictures.pdf", 1]], options: { mode: "extract" } },
  { label: "to TXT: 600 pages", tool: "pdf-to-txt", files: [["large-600-pages.pdf", 1]], options: {} },
  { label: "to TXT: scripts", tool: "pdf-to-txt", files: [["scripts.pdf", 1]], options: {} },
  { label: "margins: report", tool: "crop-pdf", files: [["report.pdf", 1]], options: { mode: "auto" } },
  { label: "margins: photos", tool: "crop-pdf", files: [["photos.pdf", 1]], options: { mode: "auto" } },
  { label: "margins: scans", tool: "crop-pdf", files: [["scanned.pdf", 1]], options: { mode: "auto" } },
  { label: "margins: 600 pages", tool: "crop-pdf", files: [["large-600-pages.pdf", 1]], options: { mode: "auto" } },
  // Large files with real pictures (scripts/make-large-render-samples.py): an album of
  // photographs of 12 megapixels, one to a page (16 MB: 7 pages; 64 MB: 26 pages), and a scan of
  // 38 sheets, A4 at 300 dpi (64 MB).
  { label: "large: album 16 MB to JPG, 150", tool: "pdf-to-jpg", files: [["large:album-16.pdf", 1]], options: { quality: "normal" } },
  { label: "large: album 64 MB to JPG, 96", tool: "pdf-to-jpg", files: [["large:album-64.pdf", 1]], options: { quality: "screen" } },
  { label: "large: album 64 MB to JPG, 150", tool: "pdf-to-jpg", files: [["large:album-64.pdf", 1]], options: { quality: "normal" } },
  { label: "large: album 64 MB to JPG, 300", tool: "pdf-to-jpg", files: [["large:album-64.pdf", 1]], options: { quality: "high" } },
  { label: "large: album 64 MB to PNG, 300", tool: "pdf-to-png", files: [["large:album-64.pdf", 1]], options: { quality: "high" } },
  { label: "large: album 16 + 64 MB to JPG", tool: "pdf-to-jpg", files: [["large:album-16.pdf", 1], ["large:album-64.pdf", 1]], options: { quality: "normal" } },
  { label: "large: scan 64 MB to JPG, 150", tool: "pdf-to-jpg", files: [["large:scan-64.pdf", 1]], options: { quality: "normal" } },
  { label: "large: scan 64 MB to PNG, 300", tool: "pdf-to-png", files: [["large:scan-64.pdf", 1]], options: { quality: "high" } },
  { label: "large: pictures out of album 64", tool: "pdf-to-jpg", files: [["large:album-64.pdf", 1]], options: { mode: "extract" } },
  { label: "large: pictures out of scan, PNG", tool: "pdf-to-png", files: [["large:scan-64.pdf", 1]], options: { mode: "extract" } },
  { label: "large: album 64 MB to TXT", tool: "pdf-to-txt", files: [["large:album-64.pdf", 1]], options: {} },
  { label: "large: 5000 pages to TXT", tool: "pdf-to-txt", files: [["large:text-5000.pdf", 1]], options: {} },
  { label: "large: margins of album 64 MB", tool: "crop-pdf", files: [["large:album-64.pdf", 1]], options: { mode: "auto" } },
  { label: "large: margins of scan 64 MB", tool: "crop-pdf", files: [["large:scan-64.pdf", 1]], options: { mode: "auto" } },
  { label: "large: margins of 5000 pages", tool: "crop-pdf", files: [["large:text-5000.pdf", 1]], options: { mode: "auto" } },
  // One sheet of A0, eight times the page the estimate assumes.
  { label: "sheet of A0 to PNG, 150 dpi", tool: "pdf-to-png", files: [["large:plan-a0.pdf", 1]], options: { quality: "normal" } },
  { label: "sheet of A0 to JPG, 300 dpi", tool: "pdf-to-jpg", files: [["large:plan-a0.pdf", 1]], options: { quality: "high" } },
  // ------------------------------------------------------------------ the tools that put something on pages
  // Small files first: what the tools need at least.
  { label: "edit: text, shapes, a drawing", tool: "edit-pdf", files: [["report.pdf", 1]], options: { elements: PLACED } },
  { label: "edit: a logo and a photo on photos", tool: "edit-pdf", files: [["photos.pdf", 1]], assets: [["logo", "logo.png", LOGO_PIXELS], ["photo", "landscape.jpg"]], options: { elements: [...PLACED, image("logo", 1), image("photo", 2)] } },
  { label: "add text: on each of 600 pages", tool: "add-text", files: [["large-600-pages.pdf", 1]], options: { elements: onPages(600, (page) => ({ type: "text", page, x: 0.1, y: 0.05, text: `Checked, page ${page}`, fontSize: 12 })) } },
  { label: "add text: other alphabets", tool: "add-text", files: [["photos.pdf", 1]], options: { elements: [{ type: "text", page: 1, x: 0.1, y: 0.1, text: "Проверено - 確認済み - Ελέγχθηκε", fontSize: 16 }] } },
  { label: "add images: logo on scans", tool: "add-images", files: [["scanned.pdf", 1]], assets: [["logo", "logo.png", LOGO_PIXELS]], options: { elements: onPages(3, (page) => image("logo", page)) } },
  { label: "add images: 12 MP photo (JPEG)", tool: "add-images", files: [["photos.pdf", 1]], assets: [["photo", "large:photo-12mp.jpg"]], options: { elements: [image("photo", 1)] } },
  { label: "add images: 12 MP photo (PNG)", tool: "add-images", files: [["photos.pdf", 1]], assets: [["photo", "large:photo-12mp.png", 12_000_000]], options: { elements: [image("photo", 1)] } },
  { label: "add images: 12 MP PNG on 4 pages", tool: "add-images", files: [["photos.pdf", 1]], assets: [["photo", "large:photo-12mp.png", 12_000_000]], options: { elements: onPages(4, (page) => image("photo", page)) } },
  { label: "add images: JPEG of 8 MB", tool: "add-images", files: [["photos.pdf", 1]], assets: [["photo", "picture:8"]], options: { elements: [image("photo", 1)] } },
  // One picture of each kind on a small file: what a picture costs. A photograph kept pixel for
  // pixel is the dearest; a drawing or a screenshot of as many pixels packs to almost nothing.
  { label: "picture: 12 MP photo, see-through", tool: "add-images", files: [["report.pdf", 1]], assets: [["photo", "large:photo-12mp-rgba.png", 12_000_000]], options: { elements: [image("photo", 1)] } },
  { label: "picture: 12 MP photo, WebP", tool: "add-images", files: [["report.pdf", 1]], assets: [["photo", "large:photo-12mp.webp", 12_000_000]], options: { elements: [image("photo", 1)] } },
  { label: "picture: 12 MP drawing", tool: "add-images", files: [["report.pdf", 1]], assets: [["photo", "large:drawing-12mp.png", 12_000_000]], options: { elements: [image("photo", 1)] } },
  { label: "picture: screenshot of 8 MP", tool: "add-images", files: [["report.pdf", 1]], assets: [["photo", "large:screenshot-4k.png", 3840 * 2160]], options: { elements: [image("photo", 1)] } },
  // The same without what the page knows of it: only the size of the file is left to go by.
  { label: "picture: 12 MP photo, pixels unknown", tool: "add-images", files: [["report.pdf", 1]], assets: [["photo", "large:photo-12mp.png"]], options: { elements: [image("photo", 1)] } },
  { label: "picture: drawing, pixels unknown", tool: "add-images", files: [["report.pdf", 1]], assets: [["photo", "large:drawing-12mp.png"]], options: { elements: [image("photo", 1)] } },
  { label: "watermark: 12 MP photo (PNG)", tool: "add-watermark", files: [["photos.pdf", 1]], assets: [["watermark", "large:photo-12mp.png"]], options: { type: "image" }, step: "3b" },
  { label: "add shapes: on each of 600 pages", tool: "add-shapes", files: [["large-600-pages.pdf", 1]], options: { elements: onPages(600, (page) => ({ type: "rect", page, x: 0.1, y: 0.1, w: 0.3, h: 0.1, stroke: "#0044cc", fill: "#ddeeff" })) } },
  { label: "signatures: drawn, with a date", tool: "add-signatures", files: [["report.pdf", 1]], options: { elements: [{ type: "image", page: 1, x: 0.5, y: 0.8, w: 0.3, h: 0.1, dataUrl: DRAWN_SIGNATURE }, { type: "text", page: 1, x: 0.5, y: 0.92, text: "3 December 2026" }] } },
  { label: "signatures: a photo of one (PNG)", tool: "add-signatures", files: [["photos.pdf", 1]], assets: [["mine", "large:photo-12mp.png", 12_000_000]], options: { elements: [{ type: "image", page: 1, x: 0.5, y: 0.8, w: 0.3, h: 0.1, asset: "mine" }] } },
  { label: "highlight: a phrase in the report", tool: "highlight-text", files: [["report.pdf", 1]], options: { searches: ["committee"] } },
  { label: "highlight: a phrase in 600 pages", tool: "highlight-text", files: [["large-600-pages.pdf", 1]], options: { searches: ["stayed flat"] } },
  { label: "highlight: drawn marks, 600 pages", tool: "highlight-text", files: [["large-600-pages.pdf", 1]], options: { elements: onPages(600, (page) => ({ type: "highlight", page, x: 0.08, y: 0.08, w: 0.6, h: 0.03 })) } },
  { label: "draw: on scans", tool: "draw-on-pdf", files: [["scanned.pdf", 1]], options: { elements: onPages(3, (page) => ({ type: "ink", page, strokes: [SCRIBBLE], color: "#cc0000", strokeWidth: 3 })) } },
  { label: "remarks: notes, comments, shapes", tool: "add-annotations", files: [["report.pdf", 1]], options: { elements: REMARKS, author: "Reviewer One" } },
  { label: "remarks: with marks on the text", tool: "add-annotations", files: [["report.pdf", 1]], options: { elements: [...REMARKS, { type: "underline", page: 1, x: 0.1, y: 0.2, w: 0.5, h: 0.03 }] } },
  { label: "fill: the sample form", tool: "fill-pdf-forms", files: [["form.pdf", 1]], options: { values: { full_name: "Ada Lovelace", notes: "First line\nSecond line", subscribe: true } } },
  { label: "fill: every kind of field", tool: "fill-pdf-forms", files: [["form-kinds.pdf", 1]], options: { values: { "person.first": "Ada", remarks: "A remark that is long enough to be broken into lines.", agree: true, size: "L", city: "Reykjavík" }, flatten: true } },
  { label: "fields of a form", tool: "form-fields", files: [["form-kinds.pdf", 1]], options: {} },
  { label: "flatten: remarks", tool: "flatten-pdf", files: [["annotated.pdf", 1]], options: {} },
  { label: "flatten: a form", tool: "flatten-pdf", files: [["form-kinds.pdf", 1]], options: {} },
  { label: "flatten to pictures: report", tool: "flatten-pdf", files: [["report.pdf", 1]], pages: 3, options: { rasterize: true } },
  { label: "flatten to pictures: photos, 200", tool: "flatten-pdf", files: [["photos.pdf", 1]], pages: 4, options: { rasterize: true } },
  { label: "flatten to pictures: scans, 300", tool: "flatten-pdf", files: [["scanned.pdf", 1]], pages: 3, options: { rasterize: true, dpi: 300 } },
  { label: "flatten to pictures: 600 pages, 96", tool: "flatten-pdf", files: [["large-600-pages.pdf", 1]], pages: 600, options: { rasterize: true, dpi: 96 } },
  // Large files. `synthetic:64` is enough where the pages are not looked at; where they are, the
  // album of photographs is used (64 MB, 26 pages), and the same album after a review, with a
  // form on it (`large:reviewed-64.pdf`: 130 remarks, 52 fields).
  { label: "large: edit 64 MB, no pictures", tool: "edit-pdf", files: [["synthetic:64", 1]], options: { elements: PLACED } },
  { label: "large: edit 64 MB, 12 MP PNG", tool: "edit-pdf", files: [["synthetic:64", 1]], assets: [["photo", "large:photo-12mp.png", 12_000_000]], options: { elements: [...PLACED, image("photo", 2)] } },
  { label: "large: add text to 64 MB", tool: "add-text", files: [["synthetic:64", 1]], options: { elements: onPages(32, (page) => ({ type: "text", page, x: 0.1, y: 0.05, text: `Checked, page ${page}` })) } },
  { label: "large: add text to 128 MB", tool: "add-text", files: [["synthetic:128", 1]], options: { elements: [{ type: "text", page: 1, x: 0.1, y: 0.05, text: "Checked" }] } },
  { label: "large: 12 MP JPEG on 64 MB", tool: "add-images", files: [["synthetic:64", 1]], assets: [["photo", "large:photo-12mp.jpg"]], options: { elements: [image("photo", 1)] } },
  { label: "large: 12 MP PNG on 64 MB", tool: "add-images", files: [["synthetic:64", 1]], assets: [["photo", "large:photo-12mp.png", 12_000_000]], options: { elements: [image("photo", 1)] } },
  { label: "large: JPEG of 32 MB on 64 MB", tool: "add-images", files: [["synthetic:64", 1]], assets: [["photo", "picture:32"]], options: { elements: [image("photo", 1)] } },
  { label: "large: shapes on 64 MB", tool: "add-shapes", files: [["synthetic:64", 1]], options: { elements: onPages(32, (page) => ({ type: "ellipse", page, x: 0.2, y: 0.2, w: 0.3, h: 0.2 })) } },
  { label: "large: signature on 64 MB", tool: "add-signatures", files: [["synthetic:64", 1]], options: { elements: [{ type: "image", page: 32, x: 0.5, y: 0.8, w: 0.3, h: 0.1, dataUrl: DRAWN_SIGNATURE }] } },
  { label: "large: drawing on 64 MB", tool: "draw-on-pdf", files: [["synthetic:64", 1]], options: { elements: onPages(32, (page) => ({ type: "ink", page, strokes: [SCRIBBLE] })) } },
  { label: "large: remarks on 64 MB", tool: "add-annotations", files: [["synthetic:64", 1]], options: { elements: onPages(32, (page) => [{ type: "note", page, x: 0.8, y: 0.1, text: `Remark ${page}` }, { type: "comment", page, x: 0.1, y: 0.5, w: 0.4, h: 0.06, text: "A typed comment" }]) } },
  { label: "large: drawn marks, album 64 MB", tool: "highlight-text", files: [["large:album-64.pdf", 1]], options: { elements: onPages(26, (page) => ({ type: "highlight", page, x: 0.03, y: 0.93, w: 0.5, h: 0.04 })) } },
  { label: "large: a phrase in album 64 MB", tool: "highlight-text", files: [["large:album-64.pdf", 1]], options: { searches: ["Photograph"] } },
  { label: "large: a phrase in scan 64 MB", tool: "highlight-text", files: [["large:scan-64.pdf", 1]], options: { searches: ["Photograph"] } },
  { label: "large: a phrase in 5000 pages", tool: "highlight-text", files: [["large:text-5000.pdf", 1]], options: { searches: ["Page"] } },
  { label: "large: marks as remarks, album", tool: "add-annotations", files: [["large:album-64.pdf", 1]], options: { elements: onPages(26, (page) => ({ type: "underline", page, x: 0.03, y: 0.93, w: 0.5, h: 0.04 })) } },
  { label: "large: fill the form of 64 MB", tool: "fill-pdf-forms", files: [["large:reviewed-64.pdf", 1]], options: { values: Object.fromEntries(onPages(26, (page) => [[`caption-${page}`, `Picture ${page}, kept`], [`keep-${page}`, true]])) } },
  { label: "large: fill and lock 64 MB", tool: "fill-pdf-forms", files: [["large:reviewed-64.pdf", 1]], options: { values: { "caption-1": "The first one" }, flatten: true } },
  { label: "large: fields of 64 MB", tool: "form-fields", files: [["large:reviewed-64.pdf", 1]], options: {} },
  { label: "large: flatten 64 MB", tool: "flatten-pdf", files: [["large:reviewed-64.pdf", 1]], options: {} },
  { label: "large: flatten 3 x 64 MB", tool: "flatten-pdf", files: [["large:reviewed-64.pdf", 3]], options: {} },
  { label: "large: album to pictures, 200", tool: "flatten-pdf", files: [["large:reviewed-64.pdf", 1]], pages: 26, options: { rasterize: true } },
  { label: "large: album to pictures, 300", tool: "flatten-pdf", files: [["large:album-64.pdf", 1]], pages: 26, options: { rasterize: true, dpi: 300 } },
  { label: "large: scan to pictures, 200", tool: "flatten-pdf", files: [["large:scan-64.pdf", 1]], pages: 38, options: { rasterize: true } },
  { label: "large: scan to pictures, 600", tool: "flatten-pdf", files: [["large:scan-64.pdf", 1]], pages: 38, options: { rasterize: true, dpi: 600 } },
  { label: "large: 5000 pages to pictures, 72", tool: "flatten-pdf", files: [["large:text-5000.pdf", 1]], pages: 5000, options: { rasterize: true, dpi: 72 } },
  { label: "sheet of A0 to pictures, 200", tool: "flatten-pdf", files: [["large:plan-a0.pdf", 1]], pages: 1, options: { rasterize: true } },
  // The tools of step 3c. `text:4` is a plain text file of 4 MB, made on the spot.
  { label: "text to PDF: 1 MB", tool: "txt-to-pdf", files: [["text:1", 1]], options: {} },
  { label: "text to PDF: 4 MB", tool: "txt-to-pdf", files: [["text:4", 1]], options: {} },
  { label: "text to PDF: 4 x 1 MB", tool: "txt-to-pdf", files: [["text:1", 4]], options: {} },
  { label: "web page: report", tool: "pdf-to-html", files: [["report.pdf", 1]], options: { mode: "flow" } },
  { label: "web page: 600 pages", tool: "pdf-to-html", files: [["large-600-pages.pdf", 1]], options: { mode: "flow" } },
  { label: "web page: photos, layout", tool: "pdf-to-html", files: [["photos.pdf", 1]], options: { mode: "layout" } },
  { label: "web page: scans, layout", tool: "pdf-to-html", files: [["scanned.pdf", 1]], options: { mode: "layout" } },
  { label: "large: web page of album 64 MB", tool: "pdf-to-html", files: [["large:album-64.pdf", 1]], options: { mode: "flow" } },
  { label: "large: web page of scan 64 MB", tool: "pdf-to-html", files: [["large:scan-64.pdf", 1]], options: { mode: "layout" } },
  { label: "large: web page, no pictures", tool: "pdf-to-html", files: [["large:album-64.pdf", 1]], options: { mode: "flow", images: false } },
  { label: "large: web page of 5000 pages", tool: "pdf-to-html", files: [["large:text-5000.pdf", 1]], options: { mode: "flow" } },
  { label: "large: web page of album 128 MB", tool: "pdf-to-html", files: [["large:album-128.pdf", 1]], options: { mode: "layout" } },
  { label: "large: web page of a fax", tool: "pdf-to-html", files: [["large:fax-400.pdf", 1]], options: { mode: "layout" } },
  { label: "compress: photos", tool: "compress-pdf", files: [["photos.pdf", 1]], options: { level: "recommended" } },
  { label: "compress: scans, extreme", tool: "compress-pdf", files: [["scanned.pdf", 1]], options: { level: "extreme" } },
  { label: "compress: 600 pages", tool: "compress-pdf", files: [["large-600-pages.pdf", 1]], options: { level: "recommended" } },
  { label: "large: compress album 64 MB", tool: "compress-pdf", files: [["large:album-64.pdf", 1]], options: { level: "recommended" } },
  { label: "large: compress album, low", tool: "compress-pdf", files: [["large:album-64.pdf", 1]], options: { level: "low" } },
  { label: "large: compress scan, extreme", tool: "compress-pdf", files: [["large:scan-64.pdf", 1]], options: { level: "extreme" } },
  { label: "large: compress 3 x album 64 MB", tool: "compress-pdf", files: [["large:album-64.pdf", 3]], options: { level: "recommended" } },
  { label: "large: compress 5000 pages", tool: "compress-pdf", files: [["large:text-5000.pdf", 1]], options: { level: "recommended" } },
  { label: "large: compress album 128 MB", tool: "compress-pdf", files: [["large:album-128.pdf", 1]], options: { level: "recommended" } },
  { label: "large: compress a fax", tool: "compress-pdf", files: [["large:fax-400.pdf", 1]], options: { level: "recommended" } },
  { label: "optimize: photos", tool: "optimize-pdf", files: [["photos.pdf", 1]], options: {} },
  { label: "optimize: photos, fast web view", tool: "optimize-pdf", files: [["photos.pdf", 1]], options: { linearize: true } },
  { label: "large: optimize album 64 MB", tool: "optimize-pdf", files: [["large:album-64.pdf", 1]], options: {} },
  { label: "large: optimize, pictures kept", tool: "optimize-pdf", files: [["large:album-64.pdf", 1]], options: { imageDpi: 0 } },
  { label: "large: optimize, fast web view", tool: "optimize-pdf", files: [["large:album-64.pdf", 1]], options: { imageDpi: 0, linearize: true } },
  { label: "compare: report and appendix", tool: "compare-pdf", files: [["report.pdf", 1], ["appendix.pdf", 1]], options: { mode: "text" } },
  { label: "compare: scans by their look", tool: "compare-pdf", files: [["scanned.pdf", 2]], options: { mode: "overlay" } },
  { label: "large: compare 2 x 64 MB, text", tool: "compare-pdf", files: [["large:album-64.pdf", 1], ["large:reviewed-64.pdf", 1]], options: { mode: "text" } },
  { label: "large: compare 2 x 64 MB, look", tool: "compare-pdf", files: [["large:album-64.pdf", 1], ["large:reviewed-64.pdf", 1]], options: { mode: "overlay" } },
  { label: "large: compare 128 MB and 64 MB, text", tool: "compare-pdf", files: [["large:album-128.pdf", 1], ["large:album-64.pdf", 1]], options: { mode: "text" } },
  { label: "redact: a word in the report", tool: "redact-pdf", files: [["report.pdf", 1]], options: { terms: ["revenue"] } },
  { label: "redact: a word in 600 pages", tool: "redact-pdf", files: [["large-600-pages.pdf", 1]], options: { terms: ["document"] } },
  { label: "redact: boxes on photos", tool: "redact-pdf", files: [["photos.pdf", 1]], options: { elements: onPages(4, (page) => ({ type: "redact", page, x: 0.2, y: 0.3, w: 0.5, h: 0.2 })) } },
  { label: "redact: boxes on scans", tool: "redact-pdf", files: [["scanned.pdf", 1]], options: { elements: onPages(3, (page) => ({ type: "redact", page, x: 0.2, y: 0.3, w: 0.5, h: 0.2 })) } },
  { label: "large: redact boxes, album 64 MB", tool: "redact-pdf", files: [["large:album-64.pdf", 1]], options: { elements: onPages(26, (page) => ({ type: "redact", page, x: 0.2, y: 0.3, w: 0.5, h: 0.2 })) } },
  { label: "large: redact one box, album", tool: "redact-pdf", files: [["large:album-64.pdf", 1]], options: { elements: [{ type: "redact", page: 3, x: 0.2, y: 0.3, w: 0.5, h: 0.2 }] } },
  { label: "large: redact a word, album", tool: "redact-pdf", files: [["large:album-64.pdf", 1]], options: { terms: ["Photograph"] } },
  { label: "large: redact boxes, scan 64 MB", tool: "redact-pdf", files: [["large:scan-64.pdf", 1]], options: { elements: onPages(38, (page) => ({ type: "redact", page, x: 0.2, y: 0.3, w: 0.5, h: 0.2 })) } },
  { label: "large: redact boxes, reviewed", tool: "redact-pdf", files: [["large:reviewed-64.pdf", 1]], options: { elements: onPages(26, (page) => ({ type: "redact", page, x: 0.03, y: 0.9, w: 0.6, h: 0.08 })) } },
  { label: "large: redact a word, 5000 pages", tool: "redact-pdf", files: [["large:text-5000.pdf", 1]], options: { terms: ["quarterly"] } },
  { label: "large: redact boxes, album 128 MB", tool: "redact-pdf", files: [["large:album-128.pdf", 1]], options: { elements: onPages(52, (page) => ({ type: "redact", page, x: 0.2, y: 0.3, w: 0.5, h: 0.2 })) } },
  { label: "large: redact boxes on a fax", tool: "redact-pdf", files: [["large:fax-400.pdf", 1]], options: { elements: onPages(400, (page) => ({ type: "redact", page, x: 0.2, y: 0.3, w: 0.5, h: 0.2 })) } },
  { label: "find: a word in 600 pages", tool: "find-text", files: [["large-600-pages.pdf", 1]], options: { terms: ["document"] } },
  { label: "large: find a word, album 64 MB", tool: "find-text", files: [["large:album-64.pdf", 1]], options: { terms: ["Photograph"] } },
  { label: "erase: a box in the report", tool: "edit-pdf", files: [["report.pdf", 1]], options: { elements: [{ type: "erase", page: 1, x: 0.1, y: 0.1, w: 0.5, h: 0.1 }] } },
  { label: "large: erase boxes, album 64 MB", tool: "edit-pdf", files: [["large:album-64.pdf", 1]], options: { elements: onPages(26, (page) => ({ type: "erase", page, x: 0.2, y: 0.3, w: 0.5, h: 0.2 })) } },
  { label: "recognise: scans, 3 pages", tool: "pdf-to-txt", files: [["scanned.pdf", 1]], options: { ocr: true } },
  { label: "recognise: asked for, not needed", tool: "pdf-to-txt", files: [["report.pdf", 1]], options: { ocr: true } },
  { label: "recognise: 2 x scans", tool: "pdf-to-txt", files: [["scanned.pdf", 2]], options: { ocr: true } },
];

// What the page would assume for a job (src/engine/limits.ts) does not cover files of text and
// structure, as said there, nor a sheet that is larger than A3, nor a web page made of sheets
// that are stored far smaller than a web page can hold them (a fax): the engine's own limit
// guards those. Every other row has to stay within its estimate, and the script ends with an
// error if one does not.
const NOT_COVERED = /600 pages|5000 pages(?! to pictures)|small text|sheet of A0|drawing, pixels unknown|web page of a fax/;

/** The tools that step 3c made local, the question that goes with them, and the two parts of older tools it brought to the device. */
const STEP_3C = new Set(["txt-to-pdf", "pdf-to-html", "compress-pdf", "optimize-pdf", "compare-pdf", "redact-pdf", "find-text"]);
const OF_STEP_3C = (job) => STEP_3C.has(job.tool) || (job.tool === "pdf-to-txt" && job.options.ocr) || (job.tool === "edit-pdf" && (job.options.elements ?? []).some((element) => element.type === "erase"));

/** The tools that step 3b made local, and the question that goes with them. */
const STEP_3B = new Set(["edit-pdf", "add-text", "add-images", "add-shapes", "add-signatures", "highlight-text", "draw-on-pdf", "add-annotations", "fill-pdf-forms", "flatten-pdf", "form-fields"]);

const only = process.argv.indexOf("--only");
const step = process.argv.indexOf("--step");
const wanted = step > 0 ? process.argv[step + 1] : "";
const ofStep = wanted === "3b" ? JOBS.filter((job) => (STEP_3B.has(job.tool) && !OF_STEP_3C(job)) || job.step === "3b") : wanted === "3c" ? JOBS.filter(OF_STEP_3C) : JOBS;
const chosen = only > 0 && process.argv[only + 1] ? ofStep.filter((job) => new RegExp(process.argv[only + 1]).test(job.label)) : ofStep;
const namedBy = (job) => [...job.files.map(([name]) => name), ...(job.assets ?? []).map(([, name]) => name)];
if (chosen.some((job) => namedBy(job).some((name) => name.startsWith("large:") && !existsSync(join(largeFiles, name.slice("large:".length)))))) {
  const windows = process.platform === "win32";
  const python = join(projectRoot, "engine", ".venv", windows ? "Scripts" : "bin", windows ? "python.exe" : "python");
  console.log("writing the large files for the jobs that draw pages (about a minute)");
  execFileSync(python, ["-W", "ignore", join(projectRoot, "scripts", "make-large-render-samples.py"), largeFiles], { stdio: "inherit" });
}

const megabytes = (bytes) => (bytes / 1_000_000).toFixed(1).padStart(7);
const rows = [];
// With an estimate from src/engine/limits.ts: what the page would assume for the job, and whether
// what was measured stays within it.
console.log(`${"job".padEnd(34)} ${"input".padStart(7)} ${"output".padStart(7)} ${"peak".padStart(7)} ${"memory".padStart(7)}  factor      ms  ${"estimate".padStart(8)}`);
for (const job of chosen) {
  // The job goes in by standard input: one with an element on each of 600 pages is longer than a command line may be.
  const completed = spawnSync(process.execPath, ["--import", "tsx", join(projectRoot, "tests", "engine", "measure-job.ts"), "-"], { cwd: projectRoot, encoding: "utf8", input: JSON.stringify(job), maxBuffer: 64 * 1024 * 1024 });
  const line = (completed.stdout ?? "").trim().split("\n").pop() ?? "";
  if (!line.startsWith("{")) {
    console.log(`${job.label.padEnd(34)} failed: ${(completed.stderr || completed.stdout || String(completed.error ?? "")).trim().split("\n").slice(-2).join(" ")}`);
    rows.push({ label: job.label, failed: true });
    continue;
  }
  const result = JSON.parse(line);
  const factor = result.memoryBytes / result.inputBytes;
  const above = result.memoryBytes > result.estimateBytes;
  const covered = !NOT_COVERED.test(job.label);
  rows.push({ label: job.label, tool: job.tool, ...result, factor, aboveEstimate: above, coveredByEstimate: covered });
  console.log(
    `${job.label.padEnd(34)} ${megabytes(result.inputBytes)} ${megabytes(result.outputBytes)} ${megabytes(result.enginePeakBytes)} ${megabytes(result.memoryBytes)} ${factor.toFixed(2).padStart(7)} ${result.milliseconds.toFixed(0).padStart(7)}  ${megabytes(result.estimateBytes)}${above ? (covered ? "  ABOVE THE ESTIMATE" : "  above the estimate (not covered by it: guarded by the engine's limit)") : ""}${result.answer ? `  (answer: ${result.answer})` : ""}`,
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
