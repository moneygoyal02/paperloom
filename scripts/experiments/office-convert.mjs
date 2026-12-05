// Converts the documents of the Office set with the Office module, in Node, the way a worker of
// the application will: the module is started from its bytes, the fonts are handed in as files,
// and every document comes back as a PDF with what the converter had to remark
// (docs/17-phase-4-plan.md, section 5).
//
//   node scripts/experiments/office-convert.mjs <folder of the built module> <folder of fonts> <folder of documents> <folder for the PDFs>
//       [--sizes] [--last-resort <family>]
//
// The folder of the module is what wasm-bindgen writes for the web: office.js and office_bg.wasm.
// `--sizes` also measures the module compressed. `--last-resort` names the family that stands in
// for a font no rule knows a stand-in for; without it, it is the one the application sets
// (Liberation Serif), and "" leaves such text to the typesetter's own font.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { brotliCompressSync, constants as zlib } from "node:zlib";

import { installOfficeHost } from "./office-host.mjs";

const [moduleFolder, fontFolder, documentFolder, targetFolder] = process.argv.slice(2);
if (!targetFolder) {
  console.error("usage: office-convert.mjs <module folder> <fonts folder> <documents folder> <target folder>");
  process.exit(2);
}
mkdirSync(targetFolder, { recursive: true });
const megabytes = (bytes) => Math.round((bytes / 1_000_000) * 100) / 100;

const host = installOfficeHost();
const moduleBytes = readFileSync(join(moduleFolder, "office_bg.wasm"));
const bindings = await import(pathToFileURL(join(moduleFolder, "office.js")).href);
const started = performance.now();
const exports = bindings.initSync({ module: new WebAssembly.Module(moduleBytes) });
const report = {
  module: { bytes: moduleBytes.length, startMilliseconds: Math.round(performance.now() - started), version: bindings.officeVersion() },
  fonts: [],
  documents: [],
};
if (process.argv.includes("--sizes")) {
  // Brotli at its highest setting takes a minute for a module of this size.
  report.module.brotliBytes = brotliCompressSync(moduleBytes, { params: { [zlib.BROTLI_PARAM_QUALITY]: 11, [zlib.BROTLI_PARAM_SIZE_HINT]: moduleBytes.length } }).length;
}

const office = new bindings.Office();
const lastResortAt = process.argv.indexOf("--last-resort");
const lastResort = lastResortAt > 0 ? (process.argv[lastResortAt + 1] ?? "") : "Liberation Serif";
office.setLastResort(lastResort);
report.lastResort = lastResort;
const fontNames = readdirSync(fontFolder)
  .filter((name) => /^(Liberation(Sans|Serif|Mono)-|Carlito-|Caladea-).*\.ttf$/.test(name))
  .sort();
for (const name of fontNames) {
  const bytes = readFileSync(join(fontFolder, name));
  office.addFont(bytes);
  report.fonts.push({ name, bytes: bytes.length });
}
const memory = () => exports.memory.buffer.byteLength;
report.module.memoryAfterFontsMegabytes = megabytes(memory());

// A template is the package of a document under another name.
const FORMATS = { ".docx": "docx", ".dotx": "docx", ".xlsx": "xlsx", ".xltx": "xlsx", ".pptx": "pptx", ".ppsx": "pptx", ".potx": "pptx" };
for (const name of readdirSync(documentFolder).sort()) {
  const format = FORMATS[extname(name).toLowerCase()];
  if (!format) {
    continue;
  }
  const data = readFileSync(join(documentFolder, name));
  const entry = { file: name, bytes: data.length };
  const before = performance.now();
  try {
    const converted = office.convert(data, format);
    entry.milliseconds = Math.round(performance.now() - before);
    entry.warnings = converted.warnings === "" ? [] : converted.warnings.split("\n");
    const pdf = converted.takePdf();
    converted.free();
    entry.pdfBytes = pdf.length;
    writeFileSync(join(targetFolder, `${name}.pdf`), pdf);
  } catch (error) {
    entry.milliseconds = Math.round(performance.now() - before);
    entry.error = String(host.panic ?? error?.message ?? error).slice(0, 400);
  }
  entry.memoryMegabytes = megabytes(memory());
  report.documents.push(entry);
  console.log(`${entry.error ? "FAILED" : "ok    "} ${name}: ${entry.milliseconds} ms${entry.pdfBytes ? `, ${entry.pdfBytes} bytes` : ""}${entry.warnings?.length ? `, ${entry.warnings.length} remark(s)` : ""}${entry.error ? ` - ${entry.error}` : ""}`);
}
writeFileSync(join(targetFolder, "converted.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(`module ${megabytes(report.module.bytes)} MB${report.module.brotliBytes ? `, ${megabytes(report.module.brotliBytes)} MB compressed` : ""}; ${report.fonts.length} fonts; memory ${megabytes(memory())} MB at the end`);
