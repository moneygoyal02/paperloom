// Puts the reference files of the engine check where a page can fetch them.
//
//   npm run check:prepare
//
// The reference - the sample files, and what the NATIVE build of the engine made of every case -
// is committed in tests/engine/reference/, so the tests without a browser need neither a Rust
// toolchain nor the server's engine. The check page (/engine-check) fetches the same files from
// /check-samples/. This script fills that folder: public/check-samples/ is a copy, it is not
// committed, and it is part of a build only when it exists (a build for visitors does not need it).
//
// Needs nothing but Node. Every file is compared with its checksum in the manifest before it is
// copied. To make the reference again after a change to the engine: npm run check:reference
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const referenceFolder = join(projectRoot, "tests", "engine", "reference");
const publicFolder = join(projectRoot, "public", "check-samples");

const manifestFile = join(referenceFolder, "manifest.json");
if (!existsSync(manifestFile)) {
  console.error("[check:prepare] tests/engine/reference/manifest.json is missing. It is part of the repository; `npm run check:reference` writes it again (needs a Rust toolchain).");
  process.exit(1);
}
const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));

const problems = [];
for (const sample of manifest.samples) {
  const file = join(referenceFolder, "files", sample.name);
  if (!existsSync(file)) {
    problems.push(`${sample.name} is missing`);
    continue;
  }
  const bytes = readFileSync(file);
  if (bytes.length !== sample.bytes || createHash("sha256").update(bytes).digest("hex") !== sample.sha256) {
    problems.push(`${sample.name} is not the file the manifest describes (${bytes.length} bytes instead of ${sample.bytes}, or other content)`);
  }
}
if (problems.length > 0) {
  console.error(`[check:prepare] tests/engine/reference/files does not match its manifest:\n  ${problems.join("\n  ")}`);
  console.error("[check:prepare] These files are compared by checksum and must be stored unchanged (.gitattributes marks them as binary).");
  process.exit(1);
}

rmSync(publicFolder, { recursive: true, force: true });
mkdirSync(join(publicFolder, "files"), { recursive: true });
copyFileSync(manifestFile, join(publicFolder, "manifest.json"));
for (const sample of manifest.samples) {
  copyFileSync(join(referenceFolder, "files", sample.name), join(publicFolder, "files", sample.name));
}

const total = manifest.samples.reduce((sum, sample) => sum + sample.bytes, 0);
const mustFail = manifest.cases.filter((entry) => entry.fails).length;
console.log(`[check:prepare] ${manifest.samples.length} sample files (${(total / 1e6).toFixed(1)} MB) and ${manifest.cases.length} cases (${mustFail} of them must fail) copied to public/check-samples`);
