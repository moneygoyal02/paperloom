// Asks the OSV database (osv.dev, which includes the RustSec advisories) whether any Rust package
// of the engine, in the exact version of local-engine/Cargo.lock, has a known vulnerability.
//
//   npm run check:advisories
//   node scripts/check-engine-advisories.mjs --write docs/verification/phase-3a/rust-advisories.json
//                                     (the folder of the step that is being verified)
//
// A development-time check: it sends the names and versions of open-source packages to
// api.osv.dev and nothing else. It needs no Rust toolchain. (`cargo audit` does the same from a
// local copy of the RustSec database, where it can be installed.)
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const lock = readFileSync(join(projectRoot, "local-engine", "Cargo.lock"), "utf8");

const packages = [];
for (const block of lock.split("[[package]]").slice(1)) {
  const name = /^name = "([^"]+)"/m.exec(block)?.[1];
  const version = /^version = "([^"]+)"/m.exec(block)?.[1];
  // Packages without a source are this project's own.
  if (name && version && /^source = /m.test(block)) {
    packages.push({ name, version });
  }
}

const response = await fetch("https://api.osv.dev/v1/querybatch", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ queries: packages.map((entry) => ({ package: { ecosystem: "crates.io", name: entry.name }, version: entry.version })) }),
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

console.log(`[check:advisories] ${packages.length} packages of local-engine/Cargo.lock checked against osv.dev: ${findings.length === 0 ? "no known vulnerability, no notice" : `${findings.length} findings`}`);
for (const finding of findings) {
  console.error(`[check:advisories] ${finding.package} ${finding.version}: ${finding.id}, ${finding.kind}${finding.summary ? ` - ${finding.summary}` : ""} (https://osv.dev/vulnerability/${finding.id})`);
}
const target = process.argv.indexOf("--write");
if (target > 0 && process.argv[target + 1]) {
  writeFileSync(join(projectRoot, process.argv[target + 1]), `${JSON.stringify({ checked: new Date().toISOString(), database: "https://api.osv.dev (includes the RustSec advisory database)", packages: packages.length, findings }, null, 2)}\n`);
}
process.exit(findings.length > 0 ? 1 : 0);
