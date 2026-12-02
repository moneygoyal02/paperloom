// Builds the local engine for the browser: Rust -> WebAssembly -> files the application loads.
//
//   npm run build:engine            build, check the size budgets, write the files
//   npm run check:engine            only compare the committed files with their manifest (--check)
//
// Needs a Rust toolchain with the wasm32-unknown-unknown target and the wasm-bindgen program of
// exactly the version in local-engine/Cargo.toml. `npm install`, `npm run dev` and `npm run build`
// do not need any of this: the built files are committed.
//
// Written:
//   public/engine/<module>-<checksum>.wasm   the modules, under names that change with their content
//   public/engine/manifest.json              sizes and checksums, for people and for hosts
//   src/engine/generated/<module>.js|.d.ts   the JavaScript side of each module (bundled with the worker)
//   src/engine/generated/manifest.ts         the same manifest for the application
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants as zlib, gzipSync } from "node:zlib";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const workspace = join(projectRoot, "local-engine");
const publicFolder = join(projectRoot, "public", "engine");
const generatedFolder = join(projectRoot, "src", "engine", "generated");
const TARGET = "wasm32-unknown-unknown";

/**
 * The modules. Budgets are bytes after Brotli compression, which is what a visitor downloads.
 * The core is fetched before the first file of any tool is processed, so it has a hard limit
 * (docs/09-phase-2-plan.md, section 8). The limit is never raised to make a build pass.
 */
const MODULES = [
  { name: "core", crate: "paperloom-wasm", artifact: "paperloom_wasm.wasm", profile: "wasm", target: 300_000, limit: 330_000 },
  { name: "images", crate: "paperloom-images", artifact: "paperloom_images.wasm", profile: "wasm-speed", target: 250_000, limit: 270_000 },
];

function run(program, parameters, options = {}) {
  return execFileSync(program, parameters, { cwd: workspace, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...options });
}

function sizes(bytes) {
  return {
    bytes: bytes.length,
    gzipBytes: gzipSync(bytes, { level: 9 }).length,
    brotliBytes: brotliCompressSync(bytes, { params: { [zlib.BROTLI_PARAM_QUALITY]: 11, [zlib.BROTLI_PARAM_SIZE_HINT]: bytes.length } }).length,
  };
}

function megabytes(bytes) {
  return `${(bytes / 1_000_000).toFixed(3)} MB`;
}

/** Compare what is committed with its manifest: the files exist, and their checksums and budgets hold. */
function checkCommitted() {
  const manifest = JSON.parse(readFileSync(join(publicFolder, "manifest.json"), "utf8"));
  let failed = false;
  for (const settings of MODULES) {
    const entry = manifest.modules[settings.name];
    const bytes = readFileSync(join(publicFolder, entry.file));
    const checksum = createHash("sha256").update(bytes).digest("hex");
    const measured = sizes(bytes);
    const problems = [];
    if (checksum !== entry.sha256) {
      problems.push("the checksum differs from the manifest");
    }
    if (!entry.file.includes(checksum.slice(0, 16))) {
      problems.push("the file name does not carry the checksum");
    }
    if (measured.brotliBytes > settings.limit) {
      problems.push(`${megabytes(measured.brotliBytes)} compressed is above the limit of ${megabytes(settings.limit)}`);
    }
    console.log(`[build-engine] ${settings.name}: ${entry.file}, ${megabytes(measured.brotliBytes)} compressed${problems.length ? ` - ${problems.join("; ")}` : ", as recorded"}`);
    failed ||= problems.length > 0;
  }
  const expected = new Set(["manifest.json", ...MODULES.map((settings) => manifest.modules[settings.name].file)]);
  for (const name of readdirSync(publicFolder)) {
    if (!expected.has(name)) {
      console.log(`[build-engine] public/engine/${name} is not in the manifest`);
      failed = true;
    }
  }
  process.exit(failed ? 1 : 0);
}

if (process.argv.includes("--check")) {
  checkCommitted();
}

// --------------------------------------------------------------------------- tools

const cargo = process.env.CARGO || "cargo";
const bindgen = process.env.WASM_BINDGEN || "wasm-bindgen";

let rustVersion;
let bindgenVersion;
try {
  rustVersion = run("rustc", ["--version"]).trim();
  bindgenVersion = run(bindgen, ["--version"]).trim();
} catch (error) {
  console.error(`[build-engine] A Rust toolchain and wasm-bindgen are needed (set CARGO and WASM_BINDGEN if they are not on the PATH): ${error.message}`);
  process.exit(1);
}
const pinned = /^wasm-bindgen\s*=\s*"=([^"]+)"/m.exec(readFileSync(join(workspace, "Cargo.toml"), "utf8"))?.[1];
if (!pinned || !bindgenVersion.endsWith(` ${pinned}`)) {
  console.error(`[build-engine] wasm-bindgen ${pinned} is required (the version in local-engine/Cargo.toml); found "${bindgenVersion}".`);
  process.exit(1);
}

// The folders of the build computer must not end up inside the modules: Rust records the path of
// every source file that can report an error. They are replaced by neutral names.
const cargoHome = process.env.CARGO_HOME || join(homedir(), ".cargo");
const registry = join(cargoHome, "registry", "src");
const remaps = [`--remap-path-prefix=${workspace}=paperloom`];
for (const index of existsSync(registry) ? readdirSync(registry) : []) {
  remaps.push(`--remap-path-prefix=${join(registry, index)}=crates.io`);
}
// CARGO_ENCODED_RUSTFLAGS replaces the flags of local-engine/.cargo/config.toml, so the random
// source for browsers is named here as well.
const rustFlags = ["--cfg", 'getrandom_backend="wasm_js"', ...remaps].join("\x1f");

// --------------------------------------------------------------------------- build

/** The JavaScript wasm-bindgen writes can fetch its module itself. That part is cut out: one place
 *  in the application fetches engine files (src/engine/assets.ts), and nothing else may. */
function withoutLoader(script, name) {
  const loaderStart = script.indexOf("async function __wbg_load(");
  const syncStart = script.indexOf("function initSync(");
  const asyncStart = script.indexOf("let __wbg_init_promise;");
  const exportLine = "export { initSync, __wbg_init as default };";
  if (loaderStart < 0 || syncStart < loaderStart || asyncStart < syncStart || !script.includes(exportLine)) {
    throw new Error(`The script written by wasm-bindgen for "${name}" does not have the expected layout.`);
  }
  const result = `${script.slice(0, loaderStart)}${script.slice(syncStart, asyncStart)}export { initSync };\n`;
  for (const forbidden of ["fetch(", "import.meta", "new URL(", "XMLHttpRequest", "importScripts"]) {
    if (result.includes(forbidden)) {
      throw new Error(`The script for "${name}" still contains "${forbidden}".`);
    }
  }
  return `// Generated by scripts/build-engine.mjs from local-engine with ${bindgenVersion}. Do not edit.\n${result}`;
}

function withoutLoaderTypes(declarations, name) {
  const start = declarations.indexOf("export type InitInput");
  const output = declarations.indexOf("export interface InitOutput");
  const asyncStart = declarations.lastIndexOf("/**", declarations.indexOf("export default function __wbg_init"));
  if (start < 0 || output < start || asyncStart < output) {
    throw new Error(`The type declarations written by wasm-bindgen for "${name}" do not have the expected layout.`);
  }
  return `// Generated by scripts/build-engine.mjs. Do not edit.\n${declarations.slice(0, start)}${declarations.slice(output, asyncStart).trimEnd()}\n`;
}

mkdirSync(publicFolder, { recursive: true });
mkdirSync(generatedFolder, { recursive: true });

const manifest = { engine: null, built: { rust: rustVersion, wasmBindgen: bindgenVersion, target: TARGET }, modules: {} };
const kept = new Set(["manifest.json"]);
let failed = false;

for (const settings of MODULES) {
  console.log(`[build-engine] ${settings.name}: cargo build --profile ${settings.profile} -p ${settings.crate}`);
  execFileSync(cargo, ["build", "--profile", settings.profile, "-p", settings.crate, "--target", TARGET, "--locked"], {
    cwd: workspace,
    stdio: "inherit",
    env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: rustFlags },
  });

  const bindgenFolder = join(workspace, "target", "bindgen", settings.name);
  rmSync(bindgenFolder, { recursive: true, force: true });
  run(bindgen, [
    "--target",
    "web",
    "--remove-name-section",
    "--remove-producers-section",
    "--out-dir",
    bindgenFolder,
    "--out-name",
    settings.name,
    join(workspace, "target", TARGET, settings.profile, settings.artifact),
  ]);

  const bytes = readFileSync(join(bindgenFolder, `${settings.name}_bg.wasm`));
  const text = bytes.toString("latin1");
  const leaked = [homedir(), projectRoot].find((folder) => text.includes(folder) || text.includes(folder.replaceAll("\\", "/")));
  if (leaked) {
    throw new Error(`The module "${settings.name}" contains a folder of this computer (${leaked}).`);
  }

  const checksum = createHash("sha256").update(bytes).digest("hex");
  const file = `${settings.name}-${checksum.slice(0, 16)}.wasm`;
  const measured = sizes(bytes);
  writeFileSync(join(publicFolder, file), bytes);
  kept.add(file);
  writeFileSync(join(generatedFolder, `${settings.name}.js`), withoutLoader(readFileSync(join(bindgenFolder, `${settings.name}.js`), "utf8"), settings.name));
  writeFileSync(join(generatedFolder, `${settings.name}.d.ts`), withoutLoaderTypes(readFileSync(join(bindgenFolder, `${settings.name}.d.ts`), "utf8"), settings.name));

  manifest.modules[settings.name] = {
    file,
    ...measured,
    sha256: checksum,
    // For the browser's own check of what it fetched (Subresource Integrity).
    integrity: `sha256-${createHash("sha256").update(bytes).digest("base64")}`,
    budget: { targetBrotliBytes: settings.target, limitBrotliBytes: settings.limit },
  };

  const verdict = measured.brotliBytes > settings.limit ? "ABOVE THE LIMIT" : measured.brotliBytes > settings.target ? "above the target, within the limit" : "within the target";
  console.log(`[build-engine] ${settings.name}: ${measured.bytes} bytes, gzip ${measured.gzipBytes}, Brotli ${measured.brotliBytes} (${megabytes(measured.brotliBytes)}) - ${verdict} (target ${megabytes(settings.target)}, limit ${megabytes(settings.limit)})`);
  failed ||= measured.brotliBytes > settings.limit;
}

manifest.engine = /^version\s*=\s*"([^"]+)"/m.exec(readFileSync(join(workspace, "Cargo.toml"), "utf8"))?.[1] ?? "unknown";

for (const name of readdirSync(publicFolder)) {
  if (!kept.has(name)) {
    rmSync(join(publicFolder, name));
  }
}
writeFileSync(join(publicFolder, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
writeFileSync(
  join(generatedFolder, "manifest.ts"),
  `// Generated by scripts/build-engine.mjs. Do not edit.\n\n/** The engine modules of this build: where they are, how large they are and what they must hash to. */\nexport const ENGINE_MANIFEST = ${JSON.stringify(manifest, null, 2)} as const;\n\nexport type EngineModuleName = keyof typeof ENGINE_MANIFEST.modules;\n`,
);

if (failed) {
  console.error("[build-engine] A module is above its limit. Make it smaller or split it; the limit is not to be raised.");
  process.exit(1);
}
console.log("[build-engine] done");
