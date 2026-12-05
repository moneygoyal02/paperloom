// Measures what the Office module takes for large documents: time, the size its memory has
// grown to - which is what the browser has given it, because a WebAssembly memory never shrinks -
// and the most its allocator counted as held at once, which is what the limit of a task is
// compared with (docs/18-phase-4a-verification.md, "Memory").
//
//   node scripts/experiments/office-memory.mjs <folder of the built module> <folder of fonts> <folder of documents> [--json file] [--limit megabytes]
//
// Every document is converted in a process of its own, with a module started for it: so each
// number is that of one document and of nothing that came before it. The documents are those of
// scripts/experiments/make-office-loads.py, or any others. With `--limit` the module is told to
// hold no more than that, as a task on a device with that budget is: a document that needs more
// has to stop with the report of memory that ran out, and not with anything else.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

import { installOfficeHost } from "./office-host.mjs";

const FORMATS = { ".docx": "docx", ".xlsx": "xlsx", ".pptx": "pptx", ".ppsx": "pptx" };
const megabytes = (bytes) => Math.round((bytes / 1_000_000) * 10) / 10;

async function one(moduleFolder, fontFolder, documentPath, limitMegabytes) {
  const host = installOfficeHost();
  const bindings = await import(pathToFileURL(join(moduleFolder, "office.js")).href);
  const exports = bindings.initSync({ module: new WebAssembly.Module(readFileSync(join(moduleFolder, "office_bg.wasm"))) });
  const office = new bindings.Office();
  office.setLastResort("Liberation Serif");
  for (const name of readdirSync(fontFolder).sort()) {
    if (/^(Liberation(Sans|Serif|Mono)-|Carlito-|Caladea-).*\.ttf$/.test(name)) {
      office.addFont(readFileSync(join(fontFolder, name)));
    }
  }
  const before = exports.memory.buffer.byteLength;
  const data = readFileSync(documentPath);
  const result = { bytes: data.length, memoryBeforeBytes: before, heldBeforeBytes: bindings.memoryUsed() };
  if (limitMegabytes > 0) {
    bindings.setMemoryLimit(limitMegabytes * 1024 * 1024);
    result.limitBytes = limitMegabytes * 1024 * 1024;
  }
  bindings.resetMemoryPeak();
  host.watch();
  const started = performance.now();
  try {
    const converted = office.convert(data, FORMATS[extname(documentPath).toLowerCase()]);
    result.milliseconds = Math.round(performance.now() - started);
    result.pages = converted.pages;
    result.pdfBytes = converted.size;
    converted.free();
  } catch (error) {
    result.milliseconds = Math.round(performance.now() - started);
    result.error = String(error?.message ?? error).slice(0, 300);
    result.outOfMemory = host.outOfMemory;
    result.panic = host.panic;
  }
  host.settle();
  result.peakBytes = bindings.memoryPeak();
  result.signs = host.signs;
  result.longestSilenceMilliseconds = Math.round(host.longestSilenceMilliseconds);
  result.memoryBytes = exports.memory.buffer.byteLength;
  result.processBytes = process.resourceUsage().maxRSS * 1024;
  process.stdout.write(JSON.stringify(result));
}

const parameters = process.argv.slice(2);
if (parameters[0] === "--one") {
  await one(parameters[1], parameters[2], parameters[3], Number(parameters[4] ?? 0));
} else {
  const [moduleFolder, fontFolder, documentFolder] = parameters;
  if (!documentFolder) {
    console.error("usage: office-memory.mjs <module folder> <fonts folder> <documents folder> [--json file]");
    process.exit(2);
  }
  const limitAt = parameters.indexOf("--limit");
  const limit = limitAt > 0 ? String(Number(parameters[limitAt + 1]) || 0) : "0";
  const report = [];
  for (const name of readdirSync(documentFolder).sort()) {
    if (!FORMATS[extname(name).toLowerCase()]) {
      continue;
    }
    let result;
    try {
      // A document that takes more than the process may have ends the process: that is an answer, too.
      const output = execFileSync(process.execPath, [fileURLToPath(import.meta.url), "--one", moduleFolder, fontFolder, join(documentFolder, name), limit], {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        timeout: 8 * 60 * 1000,
        stdio: ["ignore", "pipe", "pipe"],
      });
      result = JSON.parse(output);
    } catch (error) {
      result = { error: `the process ended: ${String(error?.stderr || error?.message || error).trim().split("\n").at(-1).slice(0, 300)}` };
    }
    report.push({ file: name, ...result });
    const taken = result.memoryBytes
      ? `${megabytes(result.memoryBytes)} MB of module memory (${megabytes(result.memoryBytes - result.memoryBeforeBytes)} for the document), ${megabytes(result.peakBytes)} MB held at most, ${result.signs} signs of life (${result.longestSilenceMilliseconds} ms without one at most), ${megabytes(result.processBytes)} MB for the process`
      : "";
    console.log(`${result.error ? "FAILED" : "ok    "} ${name}: ${megabytes(result.bytes ?? 0)} MB${result.pages ? `, ${result.pages} pages` : ""}${result.milliseconds !== undefined ? `, ${result.milliseconds} ms` : ""}${taken ? `, ${taken}` : ""}${result.error ? ` - ${result.error}${result.outOfMemory ? ` (memory ran out: ${JSON.stringify(result.outOfMemory)})` : ""}${result.panic ? ` (${result.panic})` : ""}` : ""}`);
  }
  const at = parameters.indexOf("--json");
  if (at > 0 && parameters[at + 1]) {
    writeFileSync(parameters[at + 1], `${JSON.stringify(report, null, 2)}\n`);
  }
}
