// Asks the OSV database (osv.dev, which includes the RustSec advisories) whether any Rust package
// of the engine, in the exact version of local-engine/Cargo.lock, has a known vulnerability - the
// same for the packages of the Office module (local-engine/office/Cargo.lock, a workspace of its
// own, with the two crates that are built from their published source with corrections of ours),
// and for the two npm packages the helpers from other authors are taken from
// (scripts/engine-helpers.mjs).
//
//   npm run check:advisories
//   node scripts/check-engine-advisories.mjs --write docs/verification/phase-3c/rust-advisories.json
//                                     (the folder of the step that is being verified)
//
// A development-time check: it sends the names and versions of open-source packages to
// api.osv.dev and nothing else. It needs no Rust toolchain. (`cargo audit` does the same from a
// local copy of the RustSec database, where it can be installed.)
//
// What this check does not see: the programs in C and C++ that are compiled into the two helper
// packages - Tesseract, Leptonica, qpdf, zlib, libjpeg-turbo. No database lists them by the
// version a package was built from. They were looked up by hand when the helpers were added, and
// the record is docs/verification/phase-3c/helper-advisories.json.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { HELPER_PACKAGES } from "./engine-helpers.mjs";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The packages of other authors a lock file names, each in its exact version. */
function lockedPackages(...path) {
  const found = [];
  for (const block of readFileSync(join(projectRoot, ...path), "utf8").split("[[package]]").slice(1)) {
    const name = /^name = "([^"]+)"/m.exec(block)?.[1];
    const version = /^version = "([^"]+)"/m.exec(block)?.[1];
    // Packages without a source are this project's own.
    if (name && version && /^source = /m.test(block)) {
      found.push({ name, version, ecosystem: "crates.io" });
    }
  }
  return found;
}

const packages = lockedPackages("local-engine", "Cargo.lock");
const enginePackages = packages.length;
// The Office module: every package its lock file names - more than is compiled into the module,
// which is the safe side - and the two crates that are built with corrections. Cargo sees those
// two as folders of the workspace, without a source; they are packages of other authors all the same.
const corrected = Object.entries(JSON.parse(readFileSync(join(projectRoot, "local-engine", "office", "patches", "patches.json"), "utf8")).crates).map(([name, crate]) => ({
  name,
  version: crate.version,
  ecosystem: "crates.io",
}));
for (const entry of [...lockedPackages("local-engine", "office", "Cargo.lock"), ...corrected]) {
  if (!packages.some((known) => known.name === entry.name && known.version === entry.version)) {
    packages.push(entry);
  }
}
const rustPackages = packages.length;
for (const [name, helper] of Object.entries(HELPER_PACKAGES)) {
  packages.push({ name, version: helper.version, ecosystem: "npm" });
}

const response = await fetch("https://api.osv.dev/v1/querybatch", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ queries: packages.map((entry) => ({ package: { ecosystem: entry.ecosystem, name: entry.name }, version: entry.version })) }),
});
if (!response.ok) {
  console.error(`[check:advisories] osv.dev answered ${response.status}; nothing was checked.`);
  process.exit(2);
}
const answer = await response.json();
const findings = [];
answer.results.forEach((result, index) => {
  for (const vulnerability of result.vulns ?? []) {
    findings.push({ package: packages[index].name, version: packages[index].version, id: vulnerability.id });
  }
});

// What each finding is about. The database also holds notices that are no vulnerability - a
// package that is no longer maintained, for example. They fail this check all the same, so that a
// person looks at each one; the kind is printed so that it is clear what is being looked at.
for (const finding of findings) {
  try {
    const details = await (await fetch(`https://api.osv.dev/v1/vulns/${finding.id}`)).json();
    finding.summary = details.summary ?? null;
    finding.kind = details.affected?.find((entry) => entry.database_specific?.informational)?.database_specific.informational ?? "vulnerability";
  } catch {
    finding.kind = "unknown (the details could not be fetched)";
  }
}

// What was looked at already: local-engine/office/advisories.json says of every finding in the
// packages of the Office module what it means here, and whether the owner has accepted it. A
// finding that is not listed there fails the check, and so does one whose decision is open.
const assessed = JSON.parse(readFileSync(join(projectRoot, "local-engine", "office", "advisories.json"), "utf8")).assessed;
for (const finding of findings) {
  const entry = assessed.find((candidate) => candidate.id === finding.id && candidate.package === finding.package && candidate.version === finding.version);
  finding.decision = entry ? entry.decision : "not looked at";
}
const failing = findings.filter((finding) => finding.decision !== "accepted");
const stale = assessed.filter((entry) => !findings.some((finding) => finding.id === entry.id && finding.package === entry.package && finding.version === entry.version));

console.log(
  `[check:advisories] ${enginePackages} packages of local-engine/Cargo.lock, ${rustPackages - enginePackages} more of local-engine/office/Cargo.lock and the ${packages.length - rustPackages} npm packages of the helpers checked against osv.dev: ${findings.length === 0 ? "no known vulnerability, no notice" : `${findings.length} findings, ${findings.length - failing.length} of them accepted`}`,
);
for (const finding of findings) {
  const line = `[check:advisories] ${finding.package} ${finding.version}: ${finding.id}, ${finding.kind}, ${finding.decision}${finding.summary ? ` - ${finding.summary}` : ""} (https://osv.dev/vulnerability/${finding.id})`;
  if (finding.decision === "accepted") {
    console.log(line);
  } else {
    console.error(line);
  }
}
if (failing.some((finding) => finding.decision === "open")) {
  console.error("[check:advisories] the findings marked open are written down in local-engine/office/advisories.json with what they mean here, and await the owner's decision.");
}
for (const entry of stale) {
  console.log(`[check:advisories] ${entry.package} ${entry.version}: ${entry.id} is listed in local-engine/office/advisories.json and no longer found - take it off the list.`);
}
const target = process.argv.indexOf("--write");
if (target > 0 && process.argv[target + 1]) {
  writeFileSync(
    join(projectRoot, process.argv[target + 1]),
    `${JSON.stringify({ checked: new Date().toISOString(), database: "https://api.osv.dev (includes the RustSec advisory database)", packages: enginePackages, officePackages: rustPackages - enginePackages, helperPackages: packages.slice(rustPackages).map((entry) => `${entry.name} ${entry.version}`), findings }, null, 2)}\n`,
  );
}
process.exit(failing.length > 0 ? 1 : 0);
