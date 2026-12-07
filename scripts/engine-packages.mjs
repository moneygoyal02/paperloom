// Which Rust packages are in which module of the engine. Shared by the licence check
// (scripts/check-engine-licences.mjs) and by the list of licences that travels with the modules
// (scripts/make-engine-notices.mjs). Needs cargo; reads local-engine/Cargo.lock, changes nothing.
//
// The list is made per module, the way each module is built (scripts/build-engine.mjs): one
// package by name, for the browser. That matters, because two packages of the workspace exist in
// two forms: the core is built WITHOUT the Unicode tables for passwords, the module `saslprep`
// with them.
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
export const workspace = join(projectRoot, "local-engine");
const cargo = process.env.CARGO || "cargo";

/** The modules a browser fetches, and the package each one is built from. */
export const MODULES = {
  core: "paperloom-wasm",
  images: "paperloom-images",
  fonts: "paperloom-fonts",
  brotli: "paperloom-brotli",
  saslprep: "paperloom-saslprep",
  edit: "paperloom-wasm-edit",
  render: "paperloom-wasm-render",
  sign: "paperloom-wasm-sign",
};

export const BROWSER = "wasm32-unknown-unknown";
export const NATIVE = process.platform === "win32" ? "x86_64-pc-windows-gnu" : process.platform === "darwin" ? "aarch64-apple-darwin" : "x86_64-unknown-linux-gnu";

/**
 * Packages of this workspace that hold code written elsewhere, or code that follows the code of
 * others closely enough to come under their conditions. The rest of such a package is the
 * project's; that part keeps the licence it came with, and the text of that licence lies next
 * to it.
 */
export const COPIES = [
  {
    package: "paperloom-pixels",
    folder: "local-engine/crates/pixels/src/jpeg.rs",
    holds:
      "the writer of JPEG files. Its transform has the arithmetic of jfdctint.c, and its code tables are made the way jchuff.c makes them - both files of the Independent JPEG Group's software. This software is based in part on the work of the Independent JPEG Group",
    from: "https://www.ijg.org/",
    licence: "IJG",
    texts: ["local-engine/crates/pixels/LICENSE-IJG"],
    // Compiled where the renderer is.
    compiledWith: "hayro",
  },
  {
    package: "stringprep",
    folder: "local-engine/crates/stringprep-shim",
    holds: 'a copy of the crate stringprep 0.1.5 in src/real, compiled only with the feature "full" (the native program and the module saslprep)',
    from: "https://github.com/sfackler/rust-stringprep",
    licence: "MIT OR Apache-2.0",
    texts: ["local-engine/crates/stringprep-shim/src/real/LICENSE-MIT", "local-engine/crates/stringprep-shim/src/real/LICENSE-APACHE"],
    // The copy is compiled where the tables it needs are compiled.
    compiledWith: "unicode-normalization",
  },
];

/**
 * What `cargo tree` lists for one package, built by name for one platform: the packages that are
 * compiled into it, and those that only run during the build (procedural macros and what they
 * need). Dependencies for build scripts and for tests are left out by cargo (`-e normal`).
 */
export function tree(root, platform) {
  const output = execFileSync(cargo, ["tree", "--locked", "-p", root, "--target", platform, "-e", "normal", "--no-dedupe", "--prefix", "depth", "--format", "|{p}|{l}|{r}"], {
    cwd: workspace,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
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
    // A package with a folder behind its version is one of this workspace.
    const own = notes.replace("(proc-macro)", "").trim() !== "";
    const entry = { name, version, licence: licence || (own ? "this project's" : "none given"), repository: repository || null, own };
    (macroDepth === null ? compiled : building).set(`${name}@${version}`, entry);
  }
  return { compiled, building };
}

export const byName = (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version);

/** Every module with its packages, and the three sets the checks tell apart. */
export function enginePackages() {
  const shipped = new Map();
  const building = new Map();
  const modules = {};
  for (const [module, root] of Object.entries(MODULES)) {
    const listed = tree(root, BROWSER);
    for (const [key, entry] of listed.compiled) {
      shipped.set(key, { ...entry, modules: [...(shipped.get(key)?.modules ?? []), module] });
    }
    for (const [key, entry] of listed.building) {
      building.set(key, { ...entry, modules: [...(building.get(key)?.modules ?? []), module] });
    }
    modules[module] = { builtFrom: root, packages: [...listed.compiled.values()].sort(byName).map((entry) => `${entry.name} ${entry.version}`) };
  }
  for (const key of shipped.keys()) {
    building.delete(key);
  }
  const runner = tree("paperloom-cli", NATIVE);
  const onlyNative = [...runner.compiled, ...runner.building].filter(([key]) => !shipped.has(key) && !building.has(key)).map(([, entry]) => entry);
  return { modules, shipped: [...shipped.values()].sort(byName), building: [...building.values()].sort(byName), onlyNative: onlyNative.sort(byName) };
}

/** Where the packages of the lock file lie on this computer, and who wrote them (`cargo metadata`). */
export function packageFolders() {
  const metadata = JSON.parse(execFileSync(cargo, ["metadata", "--format-version", "1", "--locked"], { cwd: workspace, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }));
  return new Map(metadata.packages.map((entry) => [`${entry.name}@${entry.version}`, { folder: dirname(entry.manifest_path), authors: entry.authors ?? [] }]));
}
