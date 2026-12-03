// Times the drawing and text tools of a browser build of the engine in Node.
//
//   node scripts/experiments/time-render-module.mjs <folder with render.js and render_bg.wasm> [samples folder]
//
// PAPERLOOM_TIME_ONLY=<words> runs only the jobs whose description holds one of the words
// (separated by commas), PAPERLOOM_TIME_ROUNDS=<number> more or fewer rounds than three.
//
// For comparing how the module is built (local-engine/Cargo.toml, profile "wasm-render"): the
// folder is what wasm-bindgen writes for one build. Each job is run three times; the best time counts.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const folder = process.argv[2];
const samples = process.argv[3] ?? join(projectRoot, "tests", ".tmp", "render-samples");
const reference = join(projectRoot, "tests", "engine", "reference", "files");
const large = join(projectRoot, "tests", ".tmp", "large-render");

globalThis.__paperloomHost = {
  outOfMemory() {},
  panicked(message) {
    console.error("the engine stopped:", message);
  },
};
const glue = await import(pathToFileURL(join(folder, "render.js")).href);
const memory = glue.initSync({ module: readFileSync(join(folder, "render_bg.wasm")) });

function run(tool, given, options) {
  const paths = Array.isArray(given) ? given : [given];
  const session = new glue.Session(tool, options, paths.length, undefined, () => {});
  let files = 0;
  let size = 0;
  const writeWhatIsDue = () => {
    while (session.next()) {
      session.write(
        (piece) => {
          size += piece.length;
        },
        () => {},
      );
      files += 1;
    }
  };
  for (const [index, path] of paths.entries()) {
    const bytes = readFileSync(path);
    const buffer = new glue.InputBuffer(bytes.length);
    for (let offset = 0; offset < bytes.length; offset += 1 << 20) {
      buffer.append(bytes.subarray(offset, offset + (1 << 20)));
    }
    session.add(`file-${index + 1}.pdf`, buffer, undefined);
    writeWhatIsDue();
  }
  session.complete();
  writeWhatIsDue();
  session.finish();
  return { files, size };
}

/** A box over the middle of each of the first `pages` pages. */
function boxes(pages) {
  return Array.from({ length: pages }, (_, index) => ({ type: "redact", page: index + 1, x: 0.2, y: 0.3, w: 0.5, h: 0.2 }));
}

const jobs = [
  ["text pages to PNG, 150 dpi", "pdf-to-png", join(reference, "report.pdf"), { quality: "normal" }],
  ["dense text pages to JPG, 150 dpi", "pdf-to-jpg", join(samples, "mupdf-long.pdf"), { quality: "normal", pages: "1-10" }],
  ["photo pages to JPG, 150 dpi", "pdf-to-jpg", join(reference, "photos.pdf"), { quality: "normal" }],
  ["photo pages to PNG, 150 dpi", "pdf-to-png", join(reference, "photos.pdf"), { quality: "normal" }],
  ["scanned pages to JPG, 150 dpi", "pdf-to-jpg", join(reference, "scanned.pdf"), { quality: "normal" }],
  ["line drawing to PNG, 300 dpi", "pdf-to-png", join(samples, "gs-tiger.pdf"), { quality: "high" }],
  ["web page with gradients to PNG, 150 dpi", "pdf-to-png", join(samples, "chrome-graphics.pdf"), { quality: "normal" }],
  ["60 pages to JPG, 96 dpi", "pdf-to-jpg", join(reference, "large-600-pages.pdf"), { quality: "screen", pages: "1-60" }],
  ["text of 600 pages", "pdf-to-txt", join(reference, "large-600-pages.pdf"), {}],
  ["embedded pictures to PNG", "pdf-to-png", join(reference, "photos.pdf"), { mode: "extract" }],
  // The tools of step 3c.
  ["photographs compressed, recommended", "compress-pdf", join(large, "album-16.pdf"), { level: "recommended" }],
  ["scans compressed, extreme", "compress-pdf", join(reference, "scanned.pdf"), { level: "extreme" }],
  ["600 pages optimised", "optimize-pdf", join(reference, "large-600-pages.pdf"), {}],
  ["a box on each of 7 photographs redacted", "redact-pdf", join(large, "album-16.pdf"), { elements: boxes(7) }],
  ["a word redacted on 600 pages", "redact-pdf", join(reference, "large-600-pages.pdf"), { terms: ["document"] }],
  ["a word looked for on 600 pages", "find-text", join(reference, "large-600-pages.pdf"), { terms: ["document"] }],
  ["two documents compared by their text", "compare-pdf", [join(reference, "report.pdf"), join(reference, "appendix.pdf")], { mode: "text" }],
  ["two documents compared by their look", "compare-pdf", [join(reference, "report.pdf"), join(reference, "appendix.pdf")], { mode: "overlay" }],
  ["600 pages as a web page", "pdf-to-html", join(reference, "large-600-pages.pdf"), { mode: "flow" }],
];

const only = (process.env.PAPERLOOM_TIME_ONLY ?? "").split(",").filter(Boolean);
const rounds = Number(process.env.PAPERLOOM_TIME_ROUNDS) || 3;
const results = [];
for (const [label, tool, file, options] of jobs) {
  if (only.length > 0 && !only.some((word) => label.includes(word))) {
    continue;
  }
  const missing = [file].flat().find((path) => !existsSync(path));
  if (missing) {
    console.log(`${label}: ${missing} is not there`);
    continue;
  }
  let best = Infinity;
  let made = null;
  for (let round = 0; round < rounds; round += 1) {
    glue.resetMemoryPeak();
    const started = performance.now();
    made = run(tool, file, options);
    best = Math.min(best, performance.now() - started);
  }
  const record = { label, milliseconds: Math.round(best * 10) / 10, files: made.files, bytes: made.size, enginePeakMB: Math.round(glue.memoryPeak() / 104857.6) / 10 };
  results.push(record);
  console.log(`${label}: ${record.milliseconds} ms, ${made.files} files, ${made.size} bytes, peak ${record.enginePeakMB} MB`);
}
console.log(JSON.stringify({ folder, memoryMB: Math.round(memory.memory.buffer.byteLength / 1048576), results }));
