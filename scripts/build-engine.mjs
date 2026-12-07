// Builds the local engine for the browser: Rust -> WebAssembly -> files the application loads.
//
//   npm run build:engine            build, check the size budgets, write the files
//   npm run check:engine            only compare the committed files with their manifest (--check)
//   npm run build:helpers           ends with `--helpers`: record the helpers and the Office
//                                   module again and leave the modules as they are committed -
//                                   after a language was added to the reader of scanned pages,
//                                   say, or after scripts/build-office.mjs published a module
//
// A build needs a Rust toolchain with the wasm32-unknown-unknown target and the wasm-bindgen
// program of exactly the version in local-engine/Cargo.toml. `npm install`, `npm run dev`,
// `npm run build`, the comparison and recording the helpers do not need any of this: the built
// files are committed.
//
// Written:
//   public/engine/<module>-<checksum>.wasm   the modules, under names that change with their content
//   public/engine/manifest.json              sizes and checksums, for people and for hosts
//   src/engine/generated/<module>.js|.d.ts   the JavaScript side of each module (bundled with the worker)
//   src/engine/generated/manifest.ts         the same manifest for the application
//   public/engine/THIRD-PARTY-LICENSES.txt   the packages from other authors in the modules, with
//                                            their licence texts (scripts/make-engine-notices.mjs)
//
// Checked and recorded, not written:
//   public/engine/<font>-<checksum>.ttf      the font files for text outside the Latin alphabet
//                                            (written by scripts/extract-engine-fonts.py, committed)
//   public/engine/FONT-LICENSES.txt          their licences, which have to travel with them
//   public/engine/<helper>-<checksum>.*      the two helpers from other authors - Tesseract with its
//                                            language data, and qpdf (written by
//                                            scripts/vendor-helpers.mjs, committed)
//   public/engine/HELPER-LICENSES.txt        their licences
//   public/engine/office-<checksum>.bin      the Office module and
//   public/engine/office-fonts-<checksum>.bin  its fonts, compressed (written by
//                                            scripts/build-office.mjs, committed; what they are is in
//                                            local-engine/office/published.json)
//   public/engine/OFFICE-LICENSES.txt        the licences of what is in that module
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants as zlib, gzipSync } from "node:zlib";

import { withoutLoader, withoutLoaderTypes } from "./bindgen-glue.mjs";
import { HELPER_FILES, HELPER_LICENCES, helperFileName } from "./engine-helpers.mjs";
import { MODULE_BUDGET, OFFICE_LICENCES, OFFICE_RECORD, checkOfficeFiles, readOfficeRecord } from "./office-files.mjs";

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
  // The target was 0.250 MB until step 3a, when the decoders for four more formats took the module
  // 162 bytes above it. It was raised once, on a decision (docs/12-phase-3-plan.md, section 8);
  // the limit stays where it was.
  { name: "images", crate: "paperloom-images", artifact: "paperloom_images.wasm", profile: "wasm-speed", target: 255_000, limit: 270_000 },
  // Fetched only for text outside the Latin alphabet, together with one of the font files below.
  { name: "fonts", crate: "paperloom-fonts", artifact: "paperloom_fonts.wasm", profile: "wasm", target: 60_000, limit: 80_000 },
  // Fetched only for a PDF whose streams are compressed with Brotli.
  { name: "brotli", crate: "paperloom-brotli", artifact: "paperloom_brotli.wasm", profile: "wasm", target: 90_000, limit: 110_000 },
  // Fetched only for a password that has characters beyond plain ASCII.
  { name: "saslprep", crate: "paperloom-saslprep", artifact: "paperloom_saslprep.wasm", profile: "wasm", target: 90_000, limit: 110_000 },
  // The tools that put something on pages: the editor, the form filler, Flatten PDF
  // (docs/12-phase-3-plan.md, step 3b). The module holds the core as well, so a job of these
  // tools fetches it instead of the core, never both - and the core does not grow by them.
  { name: "edit", crate: "paperloom-wasm-edit", artifact: "paperloom_wasm_edit.wasm", profile: "wasm", target: 360_000, limit: 396_000 },
  // The tools that draw pages and read their text (docs/12-phase-3-plan.md). The module holds
  // the core as well, so a job of these tools fetches it instead of the core, never both. It is
  // fetched by the first such job and by nothing else: the build of the pages checks that
  // (scripts/harden-static.ts), and the plan gives it 1.6 MB.
  { name: "render", crate: "paperloom-wasm-render", artifact: "paperloom_wasm_render.wasm", profile: "wasm-render", target: 1_600_000, limit: 1_760_000 },
  // The digital signature of Sign PDF (docs/17-phase-4-plan.md, section 6.4): the certificate
  // with its key is read, and the signature made - RSA, or ECDSA on two curves. The module
  // holds the tools that put something on pages and the core as well, so a task that brings a
  // certificate fetches it instead of them, never besides them; no other task fetches it. Its
  // target is what it measured when it was built first, rounded up
  // (docs/19-phase-4b-verification.md).
  { name: "sign", crate: "paperloom-wasm-sign", artifact: "paperloom_wasm_sign.wasm", profile: "wasm-sign", target: 460_000, limit: 506_000 },
];

/**
 * The font files: unchanged copies of the fonts PyMuPDF and pymupdf-fonts ship (see
 * scripts/extract-engine-fonts.py and public/engine/FONT-LICENSES.txt). A font is fetched only by
 * a job that draws characters the fonts built into PDF readers lack; the job then puts the glyphs
 * it uses into the PDF.
 */
const FONTS = [
  { name: "NotoSans-Regular", sha256: "6b04c8dd65af6b73eb4279472ed1580b29102d6496a377340e80a40cdb3b22c9" },
  { name: "NotoSans-Bold", sha256: "7c15ac396d2ce6bc33a3b4efacdbd322c9e46376599a725c6f790d8036052cab" },
  { name: "NotoSans-Italic", sha256: "35600501daadd3e9030ee6ed8098fd3c7f31bfd898ca58da8edf793a3231c48b" },
  { name: "NotoSans-BoldItalic", sha256: "871c3129a8ba4dcd6b37949c9931f1087ff0434731e6db15798f00fc98808480" },
  { name: "DroidSansFallback", sha256: "ee38813ea00c3e32add4268fff7fff9e39417b4913cb13be2415164a47807cc2" },
];
const FONT_LICENCES = "FONT-LICENSES.txt";
/** The packages from other authors that are compiled into the modules, with their licence texts. */
const PACKAGE_LICENCES = "THIRD-PARTY-LICENSES.txt";

/** A font file as it is committed: read, and compared with the checksum above. */
function readFont(font) {
  const file = `${font.name}-${font.sha256.slice(0, 16)}.ttf`;
  const path = join(publicFolder, file);
  if (!existsSync(path)) {
    throw new Error(`public/engine/${file} is missing. Write the font files again with scripts/extract-engine-fonts.py.`);
  }
  const bytes = readFileSync(path);
  const checksum = createHash("sha256").update(bytes).digest("hex");
  if (checksum !== font.sha256) {
    throw new Error(`public/engine/${file} is not the font this build expects (its checksum is ${checksum}).`);
  }
  return { file, bytes };
}

/** A helper file as it is committed: read, and compared with the checksum it is known by. */
function readHelper(helper) {
  const file = helperFileName(helper);
  const path = join(publicFolder, file);
  if (!existsSync(path)) {
    throw new Error(`public/engine/${file} is missing. Write the helpers again with scripts/vendor-helpers.mjs.`);
  }
  const bytes = readFileSync(path);
  const checksum = createHash("sha256").update(bytes).digest("hex");
  if (checksum !== helper.sha256) {
    throw new Error(`public/engine/${file} is not the helper this build expects (its checksum is ${checksum}).`);
  }
  return { file, bytes };
}

/**
 * Record the helpers in the manifest of a build: each file as it is committed, compared with the
 * checksum scripts/engine-helpers.mjs knows it by.
 */
function recordHelpers(manifest, kept) {
  if (!existsSync(join(publicFolder, HELPER_LICENCES))) {
    throw new Error(`public/engine/${HELPER_LICENCES} is missing: the helpers must not be served without their licences.`);
  }
  manifest.helpers = {};
  for (const helper of HELPER_FILES) {
    const { file, bytes } = readHelper(helper);
    kept.add(file);
    manifest.helpers[helper.name] = {
      file,
      ...sizes(bytes),
      sha256: helper.sha256,
      integrity: `sha256-${createHash("sha256").update(bytes).digest("base64")}`,
      // What Tesseract has learned about a language says which language it is.
      ...(helper.language ? { language: helper.language } : {}),
    };
    console.log(`[build-engine] helper ${helper.name}: ${file}, ${megabytes(bytes.length)} (Brotli ${megabytes(manifest.helpers[helper.name].brotliBytes)})`);
  }
}

/**
 * Record the Office module in the manifest of a build: its two files as they are committed,
 * compared with what scripts/build-office.mjs wrote down when it published them.
 */
function recordOffice(manifest, kept) {
  const record = readOfficeRecord(projectRoot);
  if (!record) {
    throw new Error(`${OFFICE_RECORD} is missing. Publish the Office module with scripts/build-office.mjs.`);
  }
  const problems = checkOfficeFiles(projectRoot, record);
  if (problems.length > 0) {
    throw new Error(`The Office module is not what its record says: ${problems.join("; ")}.`);
  }
  if (!existsSync(join(publicFolder, OFFICE_LICENCES))) {
    throw new Error(`public/engine/${OFFICE_LICENCES} is missing: the Office module must not be served without the licences of what is in it.`);
  }
  manifest.office = { version: record.version, built: record.built, module: { ...record.module, budget: MODULE_BUDGET }, fonts: record.fonts };
  kept.add(record.module.file);
  kept.add(record.fonts.file);
  kept.add(OFFICE_LICENCES);
  console.log(`[build-engine] office: ${record.module.file}, ${megabytes(record.module.bytes)} as it is fetched (${megabytes(record.module.unpackedBytes)} unpacked); its fonts ${record.fonts.file}, ${megabytes(record.fonts.bytes)}`);
}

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

/**
 * Write down what a build is: the list for people and for hosts, and the same for the
 * application, with the languages the reader of scanned pages can be given. A file of
 * public/engine that the build does not name is removed.
 */
function writeManifest(manifest, kept) {
  for (const name of readdirSync(publicFolder)) {
    if (!kept.has(name)) {
      rmSync(join(publicFolder, name));
    }
  }
  writeFileSync(join(publicFolder, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  const languages = HELPER_FILES.filter((helper) => helper.language).map((helper) => ({ ...helper.language, helper: helper.name }));
  if (languages.length === 0) {
    throw new Error("scripts/engine-helpers.mjs names no language data for the reader of scanned pages.");
  }
  writeFileSync(
    join(generatedFolder, "manifest.ts"),
    `// Generated by scripts/build-engine.mjs. Do not edit.\n\n/** The engine modules of this build: where they are, how large they are and what they must hash to. */\nexport const ENGINE_MANIFEST = ${JSON.stringify(manifest, null, 2)} as const;\n\nexport type EngineModuleName = keyof typeof ENGINE_MANIFEST.modules;\n\n/** The font files for text outside the Latin alphabet. */\nexport type EngineFontName = keyof typeof ENGINE_MANIFEST.fonts;\n\n/** The files of the helpers from other authors: Tesseract with its language data, and qpdf. */\nexport type EngineHelperName = keyof typeof ENGINE_MANIFEST.helpers;\n\n/** The two files of the Office module: the module itself, and the fonts it is given. */\nexport type OfficeFileName = "module" | "fonts";\n\n/**\n * The languages the reader of scanned pages can be given in this build: one file of language data\n * each, under its name among the helpers. A job that names no language is read in the first.\n * The list is made from scripts/engine-helpers.mjs; a language is added there, and nowhere else.\n */\nexport const OCR_LANGUAGES = ${JSON.stringify(languages, null, 2)} as const;\n`,
  );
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
  for (const font of FONTS) {
    try {
      const { file, bytes } = readFont(font);
      const recorded = manifest.fonts?.[font.name];
      const same = recorded && recorded.file === file && recorded.sha256 === font.sha256 && recorded.bytes === bytes.length;
      console.log(`[build-engine] font ${font.name}: ${file}, ${megabytes(bytes.length)}${same ? ", as recorded" : " - not what the manifest records"}`);
      failed ||= !same;
    } catch (error) {
      console.log(`[build-engine] font ${font.name}: ${error.message}`);
      failed = true;
    }
  }
  if (!existsSync(join(publicFolder, FONT_LICENCES))) {
    console.log(`[build-engine] public/engine/${FONT_LICENCES} is missing: the fonts must not be served without their licences`);
    failed = true;
  }
  for (const helper of HELPER_FILES) {
    try {
      const { file, bytes } = readHelper(helper);
      const recorded = manifest.helpers?.[helper.name];
      const same =
        recorded &&
        recorded.file === file &&
        recorded.sha256 === helper.sha256 &&
        recorded.bytes === bytes.length &&
        JSON.stringify(recorded.language ?? null) === JSON.stringify(helper.language ?? null);
      console.log(`[build-engine] helper ${helper.name}: ${file}, ${megabytes(bytes.length)}${same ? ", as recorded" : " - not what the manifest records"}`);
      failed ||= !same;
    } catch (error) {
      console.log(`[build-engine] helper ${helper.name}: ${error.message}`);
      failed = true;
    }
  }
  if (!existsSync(join(publicFolder, HELPER_LICENCES))) {
    console.log(`[build-engine] public/engine/${HELPER_LICENCES} is missing: the helpers must not be served without their licences`);
    failed = true;
  }
  // The Office module: its two files against their record, and the record against the manifest.
  const record = readOfficeRecord(projectRoot);
  const officeProblems = record ? checkOfficeFiles(projectRoot, record) : [`${OFFICE_RECORD} is missing`];
  if (record && JSON.stringify(manifest.office?.module?.sha256) !== JSON.stringify(record.module.sha256)) {
    officeProblems.push("the manifest names another module than the record");
  }
  if (record && manifest.office?.fonts?.sha256 !== record.fonts.sha256) {
    officeProblems.push("the manifest names other fonts than the record");
  }
  if (!existsSync(join(publicFolder, OFFICE_LICENCES))) {
    officeProblems.push(`public/engine/${OFFICE_LICENCES} is missing: the Office module must not be served without the licences of what is in it`);
  }
  console.log(
    `[build-engine] office: ${record ? `${record.module.file}, ${megabytes(record.module.bytes)} as it is fetched; its fonts ${record.fonts.file}, ${megabytes(record.fonts.bytes)}` : "no record"}${officeProblems.length ? ` - ${officeProblems.join("; ")}` : ", as recorded"}`,
  );
  failed ||= officeProblems.length > 0;
  // The licence texts of the packages in the modules. Whether the list is complete needs cargo
  // (`npm run check:licences`); here: it is there, and it names no package the lock file lacks.
  if (!existsSync(join(publicFolder, PACKAGE_LICENCES))) {
    console.log(`[build-engine] public/engine/${PACKAGE_LICENCES} is missing: the modules must not be served without the licences of what is in them`);
    failed = true;
  } else {
    const lock = readFileSync(join(workspace, "Cargo.lock"), "utf8");
    const locked = new Set([...lock.matchAll(/^name = "([^"]+)"\r?\nversion = "([^"]+)"/gm)].map((match) => `${match[1]} ${match[2]}`));
    const named = [...readFileSync(join(publicFolder, PACKAGE_LICENCES), "utf8").matchAll(/^(\S+ \d\S*)\n {4}Licence:/gm)].map((match) => match[1]);
    const stale = named.filter((entry) => !locked.has(entry));
    console.log(`[build-engine] ${PACKAGE_LICENCES}: ${named.length} packages${stale.length ? ` - not in local-engine/Cargo.lock any more: ${stale.join(", ")}` : ", all in the lock file"}`);
    failed ||= stale.length > 0 || named.length === 0;
  }
  const expected = new Set([
    "manifest.json",
    FONT_LICENCES,
    PACKAGE_LICENCES,
    HELPER_LICENCES,
    ...MODULES.map((settings) => manifest.modules[settings.name].file),
    ...FONTS.map((font) => `${font.name}-${font.sha256.slice(0, 16)}.ttf`),
    ...HELPER_FILES.map(helperFileName),
    OFFICE_LICENCES,
    ...(record ? [record.module.file, record.fonts.file] : []),
  ]);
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

/**
 * Record the helpers again and leave everything else as it is committed (--helpers). This is
 * what adding a language to the reader of scanned pages needs after its file was written by
 * scripts/vendor-helpers.mjs: the manifest names the file, the application learns the language
 * from it, and no module is built - so no Rust is needed, and the engine stays, byte for byte,
 * the one that was verified.
 */
function recordHelpersOnly() {
  const manifest = JSON.parse(readFileSync(join(publicFolder, "manifest.json"), "utf8"));
  const kept = new Set([
    "manifest.json",
    FONT_LICENCES,
    PACKAGE_LICENCES,
    HELPER_LICENCES,
    ...Object.values(manifest.modules).map((entry) => entry.file),
    ...Object.values(manifest.fonts).map((entry) => entry.file),
  ]);
  recordHelpers(manifest, kept);
  recordOffice(manifest, kept);
  writeManifest(manifest, kept);
  console.log("[build-engine] the helpers and the Office module are recorded; the modules and the fonts are as they were");
  process.exit(0);
}

if (process.argv.includes("--helpers")) {
  recordHelpersOnly();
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

mkdirSync(publicFolder, { recursive: true });
mkdirSync(generatedFolder, { recursive: true });

const manifest = { engine: null, built: { rust: rustVersion, wasmBindgen: bindgenVersion, target: TARGET }, modules: {}, fonts: {}, helpers: {} };
const kept = new Set(["manifest.json", FONT_LICENCES, PACKAGE_LICENCES, HELPER_LICENCES]);
let failed = false;

if (!existsSync(join(publicFolder, FONT_LICENCES))) {
  throw new Error(`public/engine/${FONT_LICENCES} is missing: the fonts must not be served without their licences.`);
}
for (const font of FONTS) {
  const { file, bytes } = readFont(font);
  kept.add(file);
  manifest.fonts[font.name] = {
    file,
    ...sizes(bytes),
    sha256: font.sha256,
    integrity: `sha256-${createHash("sha256").update(bytes).digest("base64")}`,
  };
  console.log(`[build-engine] font ${font.name}: ${file}, ${megabytes(bytes.length)} (Brotli ${megabytes(manifest.fonts[font.name].brotliBytes)})`);
}

recordHelpers(manifest, kept);
recordOffice(manifest, kept);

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
  writeFileSync(
    join(generatedFolder, `${settings.name}.js`),
    withoutLoader(readFileSync(join(bindgenFolder, `${settings.name}.js`), "utf8"), settings.name, `// Generated by scripts/build-engine.mjs from local-engine with ${bindgenVersion}. Do not edit.`),
  );
  writeFileSync(
    join(generatedFolder, `${settings.name}.d.ts`),
    withoutLoaderTypes(readFileSync(join(bindgenFolder, `${settings.name}.d.ts`), "utf8"), settings.name, "// Generated by scripts/build-engine.mjs. Do not edit."),
  );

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

writeManifest(manifest, kept);

if (failed) {
  console.error("[build-engine] A module is above its limit. Make it smaller or split it; the limit is not to be raised.");
  process.exit(1);
}
// The licences of what is in the modules travel with them.
execFileSync(process.execPath, [join(projectRoot, "scripts", "make-engine-notices.mjs")], { stdio: "inherit" });
console.log("[build-engine] done");
