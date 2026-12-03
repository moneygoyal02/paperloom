// Times the drawing and text tools of a browser build of the engine in Node.
//
//   node scripts/experiments/time-render-module.mjs <folder with render.js and render_bg.wasm> [samples folder]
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

globalThis.__paperloomHost = {
  outOfMemory() {},
  panicked(message) {
    console.error("the engine stopped:", message);
  },
};
const glue = await import(pathToFileURL(join(folder, "render.js")).href);
const memory = glue.initSync({ module: readFileSync(join(folder, "render_bg.wasm")) });

function run(tool, file, options) {
  const bytes = readFileSync(file);
  const session = new glue.Session(tool, options, 1, undefined, () => {});
  const buffer = new glue.InputBuffer(bytes.length);
  buffer.append(bytes);
  session.add("file.pdf", buffer, undefined);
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
  writeWhatIsDue();
  session.complete();
  writeWhatIsDue();
  session.finish();
  return { files, size };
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
];

const results = [];
for (const [label, tool, file, options] of jobs) {
  if (!existsSync(file)) {
    console.log(`${label}: ${file} is not there`);
    continue;
  }
  let best = Infinity;
  let made = null;
  for (let round = 0; round < 3; round += 1) {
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
