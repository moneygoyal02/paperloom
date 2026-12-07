// Makes the reference of the engine check again: what the NATIVE build of the engine makes of
// every case (scripts/engine-check-cases.mjs). The WebAssembly build has to produce the same
// files, byte for byte - in the test process and in every browser.
//
// One kind of case is the exception: those whose files are pictures (`pictures: true`: PDF to
// JPG, PDF to PNG, PDFs whose pages were flattened to pictures - and, since step 3c, files that
// hold pictures the engine made: a photograph made smaller, a picture with a part painted over,
// pages laid over each other, a page read by the recogniser of text). The native engine draws,
// decodes and scales with the widest instructions of its processor and rounds some pixels
// differently: a handful of edge pixels by one level of 255 on a page of text, more on
// photographs and gradients. For these cases the expected files are those of the WebAssembly
// build as it ships (public/engine), which every browser has to reproduce byte for byte; that
// they show what the native files show is checked here, picture by picture - for a PDF page by
// page, as a reader draws them -, and recorded with the case.
//
// The two helpers from other authors - qpdf for fast web view, Tesseract for the text of scans -
// are no part of the engine. The native program is handed scripts/engine-helper.mjs for them,
// which runs the same WebAssembly files a browser fetches.
//
// A second kind of case has no native result at all: the cases of the tools that convert Office
// documents (`office: true`). A converter from another author does their work, in a module of
// its own (local-engine/office) that has no program beside it. What is expected of them is what
// that module gives as it is published (public/engine), run here in the test process; a browser
// has to give the same bytes. The reference records which module that was (`officeModule`).
// That its files show what Microsoft Office prints is checked elsewhere, on a larger set of
// documents (docs/18-phase-4a-verification.md).
//
// The same holds for a third kind: the cases of the tools whose files the worker makes itself
// (`worker: true`) - Linearize PDF, which hands every file to qpdf as it came, and PDF to
// PowerPoint, which puts the pictures of the pages into a presentation. What is expected of
// them is what the worker's code gives here, with the files that are published, run twice.
//
//   npm run check:reference
//
// Only needed after a change to the engine or to the cases, together with `npm run build:engine`.
// Needs a Rust toolchain: the native engine is built first, so that the results are those of the
// sources as they are now. Writes tests/engine/reference/ (committed), then copies it to
// public/check-samples/ like `npm run check:prepare`.
//
// A sample file the reference already holds is kept, so that results stay comparable from one
// commit to the next. A new one is taken from the sample files of the server engine's test suite
// (which needs that engine's Python environment); some are not from that suite and are written
// by scripts of their own (see below). To replace a sample, delete it from
// tests/engine/reference/files first.
//
// If the results are the committed ones, the manifest is left as it is: making the reference again
// is then a check, not a change.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { BOOK_SAMPLES, BULK_THRESHOLD, CASES, EDIT_SAMPLES, OFFICE_SET, OFFICE_WRITTEN, OTHER_WRITERS, RENDER_SAMPLES, SAMPLES, SIGNING_SAMPLES, TEXT_SAMPLES, WEB_VIEW_SAMPLES } from "./engine-check-cases.mjs";
import { BROTLI_SAMPLES, writeBrotliSamples } from "./make-brotli-samples.mjs";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const windows = process.platform === "win32";
const exportedSamples = join(projectRoot, "tests", ".tmp", "samples");
const referenceFolder = join(projectRoot, "tests", "engine", "reference");
const referenceFiles = join(referenceFolder, "files");
const manifestFile = join(referenceFolder, "manifest.json");

// The native engine. Unless a program is named, it is built from the sources as they are: an
// older program would give the results of older sources.
let binary = process.env.PAPERLOOM_ENGINE_BIN;
if (!binary) {
  console.log("[check:reference] building the native engine");
  execFileSync(process.env.CARGO || "cargo", ["build", "--release", "--locked"], { cwd: join(projectRoot, "local-engine"), stdio: "inherit" });
  binary = join(projectRoot, "local-engine", "target", "release", windows ? "paperloom-engine.exe" : "paperloom-engine");
}

// The sample files: kept where the reference has them, taken from the test suite where it has not.
mkdirSync(referenceFiles, { recursive: true });
const python = join(projectRoot, "engine", ".venv", windows ? "Scripts" : "bin", windows ? "python.exe" : "python");
const UNICODE_SAMPLE = "locked-unicode.pdf";
const ownScripts = new Set([...Object.keys(BROTLI_SAMPLES), UNICODE_SAMPLE, ...OTHER_WRITERS, ...Object.keys(RENDER_SAMPLES), ...EDIT_SAMPLES, ...Object.keys(TEXT_SAMPLES), ...OFFICE_SET, ...Object.keys(OFFICE_WRITTEN), ...WEB_VIEW_SAMPLES, ...SIGNING_SAMPLES, ...BOOK_SAMPLES]);
const missing = SAMPLES.filter((name) => !existsSync(join(referenceFiles, name)));
if (missing.length > 0) {
  const fromSuite = missing.filter((name) => !ownScripts.has(name));
  if (fromSuite.some((name) => !existsSync(join(exportedSamples, name)))) {
    console.log("[check:reference] writing sample files with the server engine's test suite");
    execFileSync(python, ["-m", "pytest", "tests/export_samples.py", "-q"], { cwd: join(projectRoot, "engine"), stdio: "inherit", env: { ...process.env, SAMPLES_DIR: exportedSamples } });
  }
  for (const name of fromSuite) {
    copyFileSync(join(exportedSamples, name), join(referenceFiles, name));
  }
  // Streams compressed with Brotli: no program at hand writes them, so the files are put together by hand.
  writeBrotliSamples(referenceFiles, missing.filter((name) => name in BROTLI_SAMPLES));
  // A password beyond plain ASCII, set by another program (qpdf) than the engine that has to open it.
  if (missing.includes(UNICODE_SAMPLE)) {
    execFileSync(python, [join(projectRoot, "scripts", "make-unicode-password-sample.py"), join(referenceFiles, "report.pdf"), referenceFiles], { stdio: "inherit" });
  }
  // Files that other programs protected: MuPDF (in the server engine's Python environment), and
  // Ghostscript and LibreOffice, taken from tools/ or from the PATH. They are only needed here,
  // once: the samples are kept.
  const fromOthers = missing.filter((name) => OTHER_WRITERS.includes(name));
  if (fromOthers.length > 0) {
    const tool = (inTools, onPath) => (existsSync(join(projectRoot, "tools", ...inTools)) ? join(projectRoot, "tools", ...inTools) : onPath);
    execFileSync(
      python,
      [
        join(projectRoot, "scripts", "make-other-writers-samples.py"),
        join(referenceFiles, "report.pdf"),
        referenceFiles,
        "--ghostscript",
        tool(["ghostscript", "bin", "gswin64c.exe"], "gs"),
        "--libreoffice",
        tool(["libreoffice", "program", "soffice.com"], "soffice"),
        "--only",
        ...fromOthers,
      ],
      { stdio: "inherit" },
    );
  }
  // For the tools that draw pages: written with PyMuPDF and Chromium, together with the larger
  // set the renderer is compared with MuPDF on.
  const forDrawing = missing.filter((name) => name in RENDER_SAMPLES);
  if (forDrawing.length > 0) {
    const written = join(projectRoot, "tests", ".tmp", "render-samples");
    if (forDrawing.some((name) => !existsSync(join(written, RENDER_SAMPLES[name])))) {
      execFileSync(python, ["-W", "ignore", join(projectRoot, "scripts", "make-render-samples.py"), written], { stdio: "inherit" });
    }
    for (const name of forDrawing) {
      copyFileSync(join(written, RENDER_SAMPLES[name]), join(referenceFiles, name));
    }
  }
  // For the tools that put something on pages: forms and annotations as other programs write
  // them, put together object by object.
  const forEditing = missing.filter((name) => EDIT_SAMPLES.includes(name));
  if (forEditing.length > 0) {
    execFileSync(python, [join(projectRoot, "scripts", "make-edit-samples.py"), referenceFiles, "--only", ...forEditing], { stdio: "inherit" });
  }
  // Plain text in the encodings it comes in besides UTF-8: the bytes are written down with the cases.
  for (const name of missing.filter((candidate) => candidate in TEXT_SAMPLES)) {
    writeFileSync(join(referenceFiles, name), TEXT_SAMPLES[name]());
  }
  // Office documents: those that are written out byte for byte (scripts/office-check-samples.mjs) ...
  for (const name of missing.filter((candidate) => candidate in OFFICE_WRITTEN)) {
    writeFileSync(join(referenceFiles, name), OFFICE_WRITTEN[name]());
  }
  // ... and those of the set the converter was measured with, written by python-docx, openpyxl,
  // python-pptx and LibreOffice (scripts/make-office-samples.py; the server engine's Python
  // environment has those libraries).
  const fromOfficeSet = missing.filter((name) => OFFICE_SET.includes(name));
  if (fromOfficeSet.length > 0) {
    const written = join(projectRoot, "tests", ".tmp", "office", "samples");
    if (fromOfficeSet.some((name) => !existsSync(join(written, name)))) {
      execFileSync(python, ["-W", "ignore", join(projectRoot, "scripts", "make-office-samples.py"), written], { stdio: "inherit" });
    }
    for (const name of fromOfficeSet) {
      copyFileSync(join(written, name), join(referenceFiles, name));
    }
  }
  // For Linearize PDF: the report as qpdf itself arranges it (through pikepdf, in the server
  // engine's Python environment), and two files that follow from it and from the report.
  const forWebView = missing.filter((name) => WEB_VIEW_SAMPLES.includes(name));
  if (forWebView.length > 0) {
    execFileSync(python, [join(projectRoot, "scripts", "make-web-view-samples.py"), join(referenceFiles, "report.pdf"), referenceFiles, "--only", ...forWebView], { stdio: "inherit" });
  }
  // For Sign PDF: certificates with their keys, and PDFs that another program (pyHanko) signed
  // with one of them. The keys are made anew on every run, so all of these samples are written
  // again when one is missing - and the reference of every case that uses one changes with them.
  if (missing.some((name) => SIGNING_SAMPLES.includes(name))) {
    execFileSync(python, [join(projectRoot, "scripts", "make-signing-samples.py"), referenceFiles], { stdio: "inherit" });
  }
  // For EPUB to PDF: e-books written for what they have to show.
  const books = missing.filter((name) => BOOK_SAMPLES.includes(name));
  if (books.length > 0) {
    execFileSync(python, [join(projectRoot, "scripts", "make-book-samples.py"), referenceFiles, "--only", ...books], { stdio: "inherit" });
  }
  console.log(`[check:reference] new sample files: ${missing.join(", ")}`);
}
for (const name of readdirSync(referenceFiles)) {
  if (!SAMPLES.includes(name)) {
    rmSync(join(referenceFiles, name));
    console.log(`[check:reference] removed ${name}: no case uses it any more`);
  }
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const samples = SAMPLES.map((name) => {
  const file = join(referenceFiles, name);
  return { name, bytes: statSync(file).size, sha256: sha256(readFileSync(file)) };
});

const helperScript = join(projectRoot, "scripts", "engine-helper.mjs");

/** The files of the native engine for the cases whose expected files are those of the WebAssembly engine. */
const nativePictures = mkdtempSync(join(tmpdir(), "paperloom-native-"));

const cases = CASES.map((entry) => {
  const seed = `check:${entry.id}`;
  if (entry.office || entry.worker) {
    // No native program does this work: what is expected is filled in below, from the module or from the worker's own code.
    const inputBytes = entry.files.reduce((sum, input) => sum + statSync(join(referenceFiles, input.name)).size, 0);
    return { ...entry, seed, inputBytes, expected: null };
  }
  const outputDir = mkdtempSync(join(tmpdir(), "paperloom-check-"));
  const request = {
    tool: entry.tool,
    options: entry.options,
    outputDir,
    seed,
    ...(entry.bulk ? { bulkThreshold: BULK_THRESHOLD } : {}),
    inputs: [
      ...entry.files.map((input) => ({ path: join(referenceFiles, input.name), name: input.name, password: input.password ?? null })),
      ...(entry.assets ?? []).map((asset) => ({ path: join(referenceFiles, asset.name), name: asset.name, role: "asset", key: asset.key })),
    ],
    // The two helpers, for the cases that need one: the same WebAssembly files a browser fetches.
    linearizer: [process.execPath, helperScript, "linearize"],
    recogniser: [process.execPath, helperScript, "recognise"],
  };
  const completed = spawnSync(binary, [], { input: JSON.stringify(request), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const answer = JSON.parse(completed.stdout.trim().split("\n").pop());
  let expected;
  if (answer.event === "error") {
    expected = { error: answer.code, message: answer.message };
  } else {
    expected = {
      outputs: answer.outputs.map(({ file, name, size, mime, ...facts }) => ({ name, size, mime, facts, sha256: sha256(readFileSync(join(outputDir, file))) })),
      stats: answer.stats,
      notes: answer.notes,
      nativePeakBytes: answer.peakMemory,
    };
    const written = readdirSync(outputDir).length;
    if (written !== answer.outputs.length) {
      throw new Error(`${entry.id}: ${written} files were written for ${answer.outputs.length} results.`);
    }
    if (entry.pictures) {
      // Kept until they have been compared with the files of the WebAssembly engine.
      answer.outputs.forEach(({ file }, index) => copyFileSync(join(outputDir, file), join(nativePictures, `${entry.id}-${index}`)));
    }
  }
  rmSync(outputDir, { recursive: true, force: true });

  const wanted = entry.fails ? `error ${entry.fails}` : "files";
  const got = expected.error ? `error ${expected.error}` : "files";
  if (wanted !== got) {
    throw new Error(`${entry.id}: the native engine gave ${got}${expected.message ? ` (${expected.message})` : ""}, the case expects ${wanted}.`);
  }
  const inputBytes = entry.files.reduce((sum, input) => sum + statSync(join(referenceFiles, input.name)).size, 0);
  return { ...entry, seed, inputBytes, expected };
});

// The cases whose expected files are those of the WebAssembly engine: run with the modules that
// ship, compared with the native files picture by picture.
/** The largest difference of a colour of a pixel, of 255, between the two engines: PNG files hold the pixels themselves. */
const LARGEST_DIFFERENCE = 3;
/**
 * JPEG files are compared by their mean: the format spreads a difference of one level over its
 * neighbours. So are PDFs - whose pages are pictures, or hold pictures the engine made - and web
 * pages with pictures in them. A text file has to be the same text.
 */
const MEAN_DIFFERENCE = 0.5;
const pictureCases = cases.filter((entry) => entry.pictures);
if (pictureCases.length > 0) {
  const fromModule = mkdtempSync(join(tmpdir(), "paperloom-module-"));
  const wanted = join(fromModule, "cases.json");
  writeFileSync(wanted, JSON.stringify(pictureCases.map(({ id, tool, files, options, seed }) => ({ id, tool, files, options, seed }))));
  if (pictureCases.some((entry) => entry.assets?.length)) {
    throw new Error("A case whose files are pictures has files that are used, not worked on: tests/engine/browser-module-job.ts does not hand those in.");
  }
  const ran = spawnSync(process.execPath, ["--import", "tsx", join(projectRoot, "tests", "engine", "browser-module-job.ts"), wanted, fromModule], { cwd: projectRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const line = ran.stdout.trim().split("\n").pop() ?? "";
  if (!line.startsWith("[")) {
    throw new Error(`The WebAssembly engine did not run the picture cases (was it built? npm run build:engine): ${(ran.stderr || ran.stdout).trim().split("\n").slice(-3).join(" ")}`);
  }
  const answers = JSON.parse(line);
  const pairs = [];
  /**
   * What a job says about its result, without what follows from the size of a file: two files
   * with pictures that differ in a few pixels differ in a few bytes, and in what was saved.
   */
  const withoutSizes = (value) =>
    JSON.stringify(value, (key, inner) => (key === "outputSize" || key === "savedPercent" || key === "reduced" ? undefined : typeof inner === "number" && !Number.isInteger(inner) ? Math.round(inner * 1e6) / 1e6 : inner));
  for (const [position, entry] of pictureCases.entries()) {
    const answer = answers[position];
    const native = entry.expected.outputs;
    if (answer.error || answer.outputs.length !== native.length) {
      throw new Error(`${entry.id}: the WebAssembly engine gave ${answer.error ?? `${answer.outputs.length} files`}, the native engine ${native.length} files.`);
    }
    for (const [index, output] of answer.outputs.entries()) {
      if (output.name !== native[index].name || output.mime !== native[index].mime || withoutSizes(output.facts) !== withoutSizes(native[index].facts)) {
        throw new Error(`${entry.id}: file ${index + 1} of the WebAssembly engine is not the file of the native engine (${output.name}, ${JSON.stringify(output.facts)} against ${JSON.stringify(native[index].facts)}).`);
      }
      pairs.push([join(nativePictures, `${entry.id}-${index}`), join(fromModule, output.stored)]);
    }
    if (withoutSizes(answer.stats) !== withoutSizes(entry.expected.stats) || JSON.stringify(answer.notes) !== JSON.stringify(entry.expected.notes)) {
      throw new Error(`${entry.id}: the WebAssembly engine reports other statistics or notes than the native engine (${JSON.stringify(answer.stats)} and ${JSON.stringify(answer.notes)} against ${JSON.stringify(entry.expected.stats)} and ${JSON.stringify(entry.expected.notes)}).`);
    }
    // What is expected of a browser is what the WebAssembly engine said, sizes included.
    entry.expected.stats = answer.stats;
  }
  const listed = join(fromModule, "pairs.json");
  writeFileSync(listed, JSON.stringify(pairs));
  const compared = JSON.parse(execFileSync(python, [join(projectRoot, "scripts", "compare-pictures.py"), listed], { encoding: "utf8" }).trim().split("\n").pop());
  let pair = 0;
  for (const [position, entry] of pictureCases.entries()) {
    const native = entry.expected.outputs;
    entry.expected.native = native.map((output) => ({ size: output.size, sha256: output.sha256 }));
    entry.expected.outputs = answers[position].outputs.map((output, index) => {
      const difference = compared[pair];
      pair += 1;
      const within = difference.same && (output.mime === "image/png" ? difference.largest <= LARGEST_DIFFERENCE : difference.mean <= MEAN_DIFFERENCE);
      if (!within) {
        throw new Error(`${entry.id}: file ${index + 1} of the WebAssembly engine does not show what the file of the native engine shows (${JSON.stringify(difference)}).`);
      }
      entry.expected.native[index].largestDifference = difference.largest;
      entry.expected.native[index].meanDifference = difference.mean;
      return { name: output.name, size: output.size, mime: output.mime, facts: output.facts, sha256: output.sha256 };
    });
  }
  rmSync(fromModule, { recursive: true, force: true });
  const same = pictureCases.flatMap((entry) => entry.expected.native.map((file, index) => file.sha256 === entry.expected.outputs[index].sha256)).filter(Boolean).length;
  console.log(`[check:reference] ${pictureCases.length} cases with ${pairs.length} pictures take their files from the WebAssembly engine; ${same} of the pictures are the native ones byte for byte, the others differ from them by at most ${Math.max(...pictureCases.flatMap((entry) => entry.expected.native.map((file) => file.largestDifference)))} of 255 in a pixel`);
}
rmSync(nativePictures, { recursive: true, force: true });

// The cases without a native result - those of the Office tools, and those of the tools whose
// files the worker makes itself: run with what is published, twice - what comes out has to be
// the same file both times, or it could not be expected of a browser.
/** Run cases with the job code of the worker and the files in public/engine; one answer for each. */
const runAsPublished = (wantedCases, what) => {
  const fromModule = mkdtempSync(join(tmpdir(), "paperloom-published-"));
  const wanted = join(fromModule, "cases.json");
  writeFileSync(wanted, JSON.stringify(wantedCases.map(({ id, tool, files, options, seed }) => ({ id, tool, files, options, seed }))));
  const ran = spawnSync(process.execPath, ["--import", "tsx", join(projectRoot, "tests", "engine", "browser-module-job.ts"), wanted, fromModule], { cwd: projectRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  rmSync(fromModule, { recursive: true, force: true });
  const line = ran.stdout.trim().split("\n").pop() ?? "";
  if (!line.startsWith("[")) {
    throw new Error(`${what} did not run its cases: ${(ran.stderr || ran.stdout).trim().split("\n").slice(-3).join(" ")}`);
  }
  return JSON.parse(line);
};
/** Fill in what is expected of such cases: what they give, which has to be the same on a second run. */
const expectAsPublished = (wantedCases, what) => {
  const answers = runAsPublished(wantedCases, what);
  const again = runAsPublished(wantedCases, what);
  for (const [position, entry] of wantedCases.entries()) {
    const answer = answers[position];
    const wanted = entry.fails ? `error ${entry.fails}` : "files";
    const got = answer.error ? `error ${answer.error}` : "files";
    if (wanted !== got) {
      throw new Error(`${entry.id}: ${what} gave ${got}${answer.message ? ` (${answer.message})` : ""}, the case expects ${wanted}.`);
    }
    // What is compared is what is recorded: the name, the size and the checksum of every file, and what is said of it.
    const said = (value) =>
      JSON.stringify(value.error ? { error: value.error, message: value.message } : { outputs: value.outputs.map(({ name, size, mime, facts, sha256: checksum }) => ({ name, size, mime, facts, checksum })), stats: value.stats, notes: value.notes });
    if (said(answer) !== said(again[position])) {
      throw new Error(`${entry.id}: ${what} gave another result the second time it was run.`);
    }
    entry.expected = answer.error
      ? { error: answer.error, message: answer.message }
      : { outputs: answer.outputs.map(({ name, size, mime, facts, sha256: checksum }) => ({ name, size, mime, facts, sha256: checksum })), stats: answer.stats, notes: answer.notes };
  }
};

const engineManifest = JSON.parse(readFileSync(join(projectRoot, "public", "engine", "manifest.json"), "utf8"));
const officeCases = cases.filter((entry) => entry.office);
let officeModule = null;
if (officeCases.length > 0) {
  if (!engineManifest.office) {
    throw new Error("public/engine/manifest.json records no Office module (node scripts/build-office.mjs publishes one).");
  }
  officeModule = { version: engineManifest.office.version, file: engineManifest.office.module.file, sha256: engineManifest.office.module.sha256, fonts: engineManifest.office.fonts.file };
  expectAsPublished(officeCases, "The Office module");
  console.log(`[check:reference] ${officeCases.length} cases of the Office tools take their files from ${officeModule.version}, ${officeModule.file}; run twice, with the same result`);
}

// The tools whose files the worker makes itself, out of what a helper from other authors or a module of the engine gives it.
const workerCases = cases.filter((entry) => entry.worker);
let workerHelpers = null;
if (workerCases.length > 0) {
  const used = [...new Set(workerCases.flatMap((entry) => entry.helpers ?? []))].sort();
  workerHelpers = Object.fromEntries(used.map((name) => [name, { file: engineManifest.helpers[name].file, sha256: engineManifest.helpers[name].sha256 }]));
  expectAsPublished(workerCases, "The worker");
  console.log(`[check:reference] ${workerCases.length} cases of the tools whose files the worker makes itself take them from its own code and from ${used.join(", ") || "no helper"}; run twice, with the same result`);
}

const manifest = {
  generated: new Date().toISOString(),
  nativeEngine: execFileSync(binary, ["--version"], { encoding: "utf8" }).trim(),
  // The module that gave the files of the cases marked `office`.
  officeModule,
  // The helpers from other authors that gave the files of the cases marked `worker`.
  workerHelpers,
  bulkThreshold: BULK_THRESHOLD,
  samples,
  cases,
};

// A reference that says the same as the committed one is kept as it is. Two values are left out of
// that comparison, because they are no results: the date, and the memory the native runner counted,
// which includes the names of the input files and so changes with the folder the project is in.
const results = (value) =>
  JSON.stringify({
    ...value,
    generated: null,
    cases: value.cases.map((entry) => ({ ...entry, expected: { ...entry.expected, nativePeakBytes: undefined } })),
  });
const previous = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, "utf8")) : null;
const total = samples.reduce((sum, sample) => sum + sample.bytes, 0);
const summary = `${samples.length} sample files (${(total / 1e6).toFixed(1)} MB) and ${cases.length} cases (${cases.filter((entry) => entry.fails).length} of them must fail)`;
if (previous && results(previous) === results(manifest)) {
  console.log(`[check:reference] unchanged: the native engine gives what tests/engine/reference records - ${summary}`);
} else {
  writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`[check:reference] ${summary} written to tests/engine/reference`);
}

execFileSync(process.execPath, [join(projectRoot, "scripts", "prepare-engine-check.mjs")], { stdio: "inherit" });
