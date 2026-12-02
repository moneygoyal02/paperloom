// Makes the reference of the engine check again: what the NATIVE build of the engine makes of
// every case (scripts/engine-check-cases.mjs). The WebAssembly build has to produce the same
// files, byte for byte - in the test process and in every browser.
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
// (which needs that engine's Python environment); three are not from that suite and are written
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

import { BULK_THRESHOLD, CASES, OTHER_WRITERS, SAMPLES } from "./engine-check-cases.mjs";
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
const ownScripts = new Set([...Object.keys(BROTLI_SAMPLES), UNICODE_SAMPLE, ...OTHER_WRITERS]);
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

const cases = CASES.map((entry) => {
  const outputDir = mkdtempSync(join(tmpdir(), "paperloom-check-"));
  const seed = `check:${entry.id}`;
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

const manifest = {
  generated: new Date().toISOString(),
  nativeEngine: execFileSync(binary, ["--version"], { encoding: "utf8" }).trim(),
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
