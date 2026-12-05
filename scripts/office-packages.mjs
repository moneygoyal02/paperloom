// Which Rust packages are in the Office module. Shared by the licence check
// (scripts/check-engine-licences.mjs), the check for known faults
// (scripts/check-engine-advisories.mjs) and the list of licences that travels with the module
// (scripts/make-office-notices.mjs). Needs cargo; reads local-engine/office/Cargo.lock, changes
// nothing.
//
// The module is a workspace of its own (docs/17-phase-4-plan.md, section 4.1), so its packages
// are listed apart from the engine's (scripts/engine-packages.mjs). Two of them are built from
// their published source with corrections of ours; cargo sees them as folders of this
// workspace, and this script names them for what they are: packages of other authors.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { BROWSER, byName, projectRoot } from "./engine-packages.mjs";

export const officeWorkspace = join(projectRoot, "local-engine", "office");
const cargo = process.env.CARGO || "cargo";
/** The package the module is built from. */
export const OFFICE_ROOT = "paperloom-office";

/** The crates that are built with corrections: their names, versions and licences (patches.json). */
export function correctedCrates() {
  return JSON.parse(readFileSync(join(officeWorkspace, "patches", "patches.json"), "utf8")).crates;
}

function needsPreparedCrates() {
  for (const name of Object.keys(correctedCrates())) {
    if (!existsSync(join(officeWorkspace, "target", "patched", name, "Cargo.toml"))) {
      throw new Error(`The crate ${name} is not unpacked yet: run "node scripts/build-office.mjs --prepare" first.`);
    }
  }
}

/**
 * What `cargo tree` lists for the module, built for the browser: the packages that are compiled
 * into it, and those that only run during the build (procedural macros and what they need).
 * Dependencies for build scripts and for tests are left out by cargo (`-e normal`).
 */
export function officePackages() {
  needsPreparedCrates();
  const corrected = correctedCrates();
  const output = execFileSync(cargo, ["tree", "--locked", "-p", OFFICE_ROOT, "--target", BROWSER, "-e", "normal", "--no-dedupe", "--prefix", "depth", "--format", "|{p}|{l}|{r}"], {
    cwd: officeWorkspace,
    encoding: "utf8",
    maxBuffer: 1024 * 1024 * 1024,
  });
  const compiled = new Map();
  const building = new Map();
  // The depth below which everything belongs to a procedural macro; null outside of one.
  let macroDepth = null;
  for (const line of output.split(/\r?\n/)) {
    const parts = /^(\d+)\|(\S+) v(\S+)((?: \([^|]*\))*)\|([^|]*)\|([^|]*)$/.exec(line);
    if (!parts) {
      if (line.trim() !== "") {
        throw new Error(`cargo tree printed a line this script does not understand: ${line}`);
      }
      continue;
    }
    const depth = Number(parts[1]);
    const [, , name, version, notes, licence, repository] = parts;
    if (macroDepth !== null && depth <= macroDepth) {
      macroDepth = null;
    }
    if (macroDepth === null && notes.includes("(proc-macro)")) {
      macroDepth = depth;
    }
    // A package with a folder behind its version is one of this workspace - or one of the two
    // that are built with corrections, which are packages of other authors all the same.
    const isCorrected = Object.hasOwn(corrected, name) && corrected[name].version === version;
    const own = !isCorrected && notes.replace("(proc-macro)", "").trim() !== "";
    const entry = { name, version, licence: licence || (own ? "this project's" : "none given"), repository: repository || null, own, corrected: isCorrected };
    (macroDepth === null ? compiled : building).set(`${name}@${version}`, entry);
  }
  for (const key of compiled.keys()) {
    building.delete(key);
  }
  return { shipped: [...compiled.values()].sort(byName), building: [...building.values()].sort(byName) };
}

/** Where the packages of the lock file lie on this computer, and who wrote them (`cargo metadata`). */
export function officePackageFolders() {
  needsPreparedCrates();
  const metadata = JSON.parse(execFileSync(cargo, ["metadata", "--format-version", "1", "--locked"], { cwd: officeWorkspace, encoding: "utf8", maxBuffer: 1024 * 1024 * 1024 }));
  return new Map(metadata.packages.map((entry) => [`${entry.name}@${entry.version}`, { folder: dirname(entry.manifest_path), authors: entry.authors ?? [] }]));
}
