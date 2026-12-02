// Lists every Rust package that ends up in the engine, with its version and licence, and fails if
// one has a licence that is not on the list below.
//
//   npm run check:licences            (needs cargo; reads local-engine/Cargo.lock, changes nothing)
//   node scripts/check-engine-licences.mjs --write docs/verification/phase-2a/rust-dependencies.json
//
// Two sets are told apart: what is compiled into the modules a browser fetches, and what only the
// native test runner uses in addition.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const workspace = join(projectRoot, "local-engine");

/** Licences that allow the engine to be shipped inside an AGPL-licensed application, with what they ask for. */
const ACCEPTED = new Set(["MIT", "Apache-2.0", "Apache-2.0 WITH LLVM-exception", "BSD-2-Clause", "BSD-3-Clause", "ISC", "Zlib", "Unicode-3.0", "Unicode-DFS-2016", "Unlicense", "0BSD", "CC0-1.0", "BSL-1.0"]);

function accepted(expression) {
  // Stricter than necessary on purpose: every licence a package names has to be on the list, also
  // where the package offers a choice. A package that offers "GPL-3.0 OR MIT" then fails and is
  // looked at by a person.
  return expression
    .replace(/[()]/g, "")
    .split(/\s+OR\s+|\s+AND\s+|\s*\/\s*/)
    .every((licence) => ACCEPTED.has(licence.trim()));
}

function graph(platform, roots) {
  const metadata = JSON.parse(execFileSync(process.env.CARGO || "cargo", ["metadata", "--format-version", "1", "--locked", "--filter-platform", platform], { cwd: workspace, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }));
  const packages = new Map(metadata.packages.map((entry) => [entry.id, entry]));
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
  const reached = new Set();
  const queue = metadata.packages.filter((entry) => roots.includes(entry.name)).map((entry) => entry.id);
  while (queue.length > 0) {
    const id = queue.pop();
    if (reached.has(id)) {
      continue;
    }
    reached.add(id);
    for (const dependency of nodes.get(id)?.deps ?? []) {
      // What is only needed to build or to test a package is not part of what is shipped.
      if (dependency.dep_kinds.some((kind) => kind.kind === null)) {
        queue.push(dependency.pkg);
      }
    }
  }
  return [...reached]
    .map((id) => packages.get(id))
    .filter((entry) => entry.source !== null)
    .map((entry) => ({ name: entry.name, version: entry.version, licence: entry.license ?? "none given", repository: entry.repository ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

const shipped = graph("wasm32-unknown-unknown", ["paperloom-wasm", "paperloom-images"]);
const shippedNames = new Set(shipped.map((entry) => `${entry.name}@${entry.version}`));
const native = graph(process.platform === "win32" ? "x86_64-pc-windows-gnu" : process.platform === "darwin" ? "aarch64-apple-darwin" : "x86_64-unknown-linux-gnu", ["paperloom-cli"]).filter((entry) => !shippedNames.has(`${entry.name}@${entry.version}`));

let failed = false;
for (const [label, list] of [
  ["in the modules a browser fetches", shipped],
  ["only in the native test runner", native],
]) {
  const licences = new Map();
  for (const entry of list) {
    licences.set(entry.licence, (licences.get(entry.licence) ?? 0) + 1);
    if (!accepted(entry.licence)) {
      console.error(`[check:licences] NOT ACCEPTED: ${entry.name} ${entry.version} (${entry.licence})`);
      failed = true;
    }
  }
  console.log(`[check:licences] ${list.length} packages ${label}: ${[...licences.entries()].map(([licence, count]) => `${count} x ${licence}`).join(", ")}`);
}

const target = process.argv.indexOf("--write");
if (target > 0 && process.argv[target + 1]) {
  writeFileSync(join(projectRoot, process.argv[target + 1]), `${JSON.stringify({ checked: new Date().toISOString(), accepted: [...ACCEPTED], shippedInTheBrowserModules: shipped, onlyInTheNativeTestRunner: native }, null, 2)}\n`);
}
process.exit(failed ? 1 : 0);
