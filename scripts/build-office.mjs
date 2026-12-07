// Builds the Office module: the converter office2pdf behind Paperloom's interface, compiled to
// WebAssembly, and publishes it for the application (docs/17-phase-4-plan.md, sections 4 and 12).
//
//   node scripts/build-office.mjs              prepare the crates that carry corrections, build, run
//                                              wasm-bindgen, publish
//   node scripts/build-office.mjs --prepare    only prepare the crates (for cargo commands by hand)
//   node scripts/build-office.mjs --test       prepare, and run the tests of the corrected number formats
//   node scripts/build-office.mjs --offline    do not let cargo use the network
//   node scripts/build-office.mjs --publish    publish what was built last, without building
//   node scripts/build-office.mjs --no-publish build, and leave what is published as it is
//   node scripts/build-office.mjs --inspect    build a second module for looking into a conversion: it can
//                                              hand out the typesetter's source, and is never published
//   node scripts/build-office.mjs --fonts <folder>   where the 20 font files are, when they have to be
//                                              packed anew: the Fonts folder of LibreOffice 26.8, which
//                                              is no part of the project (the packed file is committed)
//
// The module is a workspace of its own, local-engine/office. Two crates of other authors are
// built with corrections of ours (local-engine/office/patches/patches.json says which and why).
// A crate is not copied into the repository for that: its published archive is taken from
// cargo's cache or from crates.io, compared with its checksum, unpacked into the build folder,
// and the corrections are applied there: exact pieces of text, each replaced by another
// (`<file>.swaps`), and whole files that the crate does not have (`<file>.added`).
//
// Published, and committed like the engine's other files (scripts/office-files.mjs says what
// they are):
//   public/engine/office-<checksum>.bin         the module, compressed in parts
//   public/engine/office-fonts-<checksum>.bin   the fonts it is given, kept as they are while they
//                                               are the 20 files this build knows
//   src/engine/generated/office.js|.d.ts        the JavaScript side of the module
//   local-engine/office/published.json          the record of the above
//   public/engine/OFFICE-LICENSES.txt           the licences of what is in the module
//                                               (scripts/make-office-notices.mjs)
// and then the manifest of the build is written again (scripts/build-engine.mjs --helpers).
//
// Needs a Rust toolchain with the wasm32-unknown-unknown target and wasm-bindgen 0.2.130, like
// scripts/build-engine.mjs. `npm install`, `npm run dev`, `npm run build` and the checks of what
// is committed need none of this.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import { withoutLoader, withoutLoaderTypes } from "./bindgen-glue.mjs";
import { MODULE_BUDGET, OFFICE_FONTS, OFFICE_RECORD, described, inParts, packParts, readOfficeRecord, unpackParts } from "./office-files.mjs";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const workspace = join(projectRoot, "local-engine", "office");
const patchFolder = join(workspace, "patches");
const patchedFolder = join(workspace, "target", "patched");
const PROFILE = "wasm-office";
const TARGET = "wasm32-unknown-unknown";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// --------------------------------------------------------------------------- the crates that carry corrections

/** The published archive of a crate: from cargo's cache, or from crates.io. */
async function crateArchive(name, version) {
  const file = `${name}-${version}.crate`;
  const cargoHome = process.env.CARGO_HOME || join(homedir(), ".cargo");
  const cache = join(cargoHome, "registry", "cache");
  for (const index of existsSync(cache) ? readdirSync(cache) : []) {
    const cached = join(cache, index, file);
    if (existsSync(cached)) {
      return readFileSync(cached);
    }
  }
  const kept = join(workspace, "target", "crates", file);
  if (existsSync(kept)) {
    return readFileSync(kept);
  }
  if (process.argv.includes("--offline")) {
    throw new Error(`${file} is not in cargo's cache, and --offline forbids fetching it.`);
  }
  const address = `https://static.crates.io/crates/${name}/${file}`;
  console.log(`[build-office] fetching ${address}`);
  const answer = await fetch(address);
  if (!answer.ok) {
    throw new Error(`${address} answered ${answer.status}.`);
  }
  const bytes = Buffer.from(await answer.arrayBuffer());
  mkdirSync(dirname(kept), { recursive: true });
  writeFileSync(kept, bytes);
  return bytes;
}

/** The files of a crate archive (a gzipped tar), without the folder they all lie in. */
function unpack(archive) {
  const tar = gunzipSync(archive);
  const files = [];
  let longName = null;
  for (let offset = 0; offset + 512 <= tar.length; ) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) {
      break;
    }
    const text = (from, length) => {
      const part = header.subarray(from, from + length);
      const end = part.indexOf(0);
      return part.subarray(0, end < 0 ? length : end).toString("utf8");
    };
    const size = parseInt(text(124, 12).trim() || "0", 8);
    const kind = String.fromCharCode(header[156] || 48);
    const body = tar.subarray(offset + 512, offset + 512 + size);
    offset += 512 + Math.ceil(size / 512) * 512;
    if (kind === "L") {
      // The GNU way of a name longer than a header holds: it is the content of this entry.
      longName = body.toString("utf8").replace(/\0+$/, "");
      continue;
    }
    if (kind === "x" || kind === "g") {
      // The POSIX way: "length path=name\n" among other records.
      const found = /\d+ path=([^\n]+)\n/.exec(body.toString("utf8"));
      longName = found ? found[1] : longName;
      continue;
    }
    const prefix = text(345, 155);
    const name = longName ?? (prefix ? `${prefix}/${text(0, 100)}` : text(0, 100));
    longName = null;
    if (kind === "0" || kind === "7") {
      const inside = name.slice(name.indexOf("/") + 1);
      if (inside.includes("..") || inside.startsWith("/") || /^[A-Za-z]:/.test(inside)) {
        throw new Error(`The archive holds a file that would leave its folder: ${name}`);
      }
      files.push({ path: inside, bytes: Buffer.from(body) });
    }
  }
  return files;
}

/** The corrections of one file: what it has to be before, what it has to be after, and the pieces. */
function readSwaps(text, name) {
  const lines = text.split("\n");
  const facts = { file: null, replaces: null, gives: null, swaps: [] };
  let current = null;
  let part = null;
  const close = () => {
    if (current) {
      facts.swaps.push({ before: current.before.join("\n"), after: current.after.join("\n"), times: current.times });
    }
  };
  for (const line of lines) {
    const marker = /^@@ (before|after|end)(?: x(\d+))?$/.exec(line);
    if (marker) {
      if (marker[1] === "before") {
        close();
        current = { before: [], after: [], times: Number(marker[2] ?? 1) };
        part = "before";
      } else if (marker[1] === "after") {
        part = "after";
      } else {
        close();
        current = null;
        part = "end";
      }
      continue;
    }
    if (part === null) {
      const fact = /^# (file|replaces|gives): (.+)$/.exec(line);
      if (fact) {
        facts[fact[1]] = fact[2].trim();
      }
    } else if (part !== "end") {
      current[part].push(line);
    }
  }
  if (!facts.file || !facts.replaces || !facts.gives || part !== "end" || facts.swaps.length === 0) {
    throw new Error(`${name} is not a complete list of corrections.`);
  }
  return facts;
}

function filesBelow(folder) {
  const found = [];
  for (const name of readdirSync(folder).sort()) {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) {
      found.push(...filesBelow(path));
    } else {
      found.push(path);
    }
  }
  return found;
}

async function prepareCrates() {
  const list = JSON.parse(readFileSync(join(patchFolder, "patches.json"), "utf8"));
  for (const [name, crate] of Object.entries(list.crates)) {
    const folder = join(patchFolder, `${name}-${crate.version}`);
    const corrections = filesBelow(folder).filter((path) => path.endsWith(".swaps"));
    const additions = filesBelow(folder).filter((path) => path.endsWith(".added"));
    const state = sha256(Buffer.concat([Buffer.from(crate.crate), ...[...corrections, ...additions].flatMap((path) => [Buffer.from(relative(folder, path)), readFileSync(path)])]));
    const target = join(patchedFolder, name);
    const mark = join(target, ".paperloom-corrections");
    if (existsSync(mark) && readFileSync(mark, "utf8").trim() === state) {
      console.log(`[build-office] ${name} ${crate.version}: prepared already, ${corrections.length} corrected files, ${additions.length} added`);
      continue;
    }
    const archive = await crateArchive(name, crate.version);
    if (sha256(archive) !== crate.crate) {
      throw new Error(`${name}-${crate.version}.crate is not the archive that was looked at: its checksum is ${sha256(archive)}.`);
    }
    rmSync(target, { recursive: true, force: true });
    const files = unpack(archive);
    const byPath = new Map(files.map((file) => [file.path, file]));
    for (const path of corrections) {
      const facts = readSwaps(readFileSync(path, "utf8").replaceAll("\r\n", "\n"), path);
      const file = byPath.get(facts.file);
      if (!file) {
        throw new Error(`${name} ${crate.version} has no file ${facts.file}.`);
      }
      if (sha256(file.bytes) !== facts.replaces) {
        throw new Error(`${facts.file} of ${name} ${crate.version} is not the file the correction was written for.`);
      }
      let text = file.bytes.toString("utf8");
      for (const swap of facts.swaps) {
        const found = text.split(swap.before).length - 1;
        if (found !== swap.times) {
          throw new Error(`${facts.file}: a piece that should stand there ${swap.times} time(s) stands there ${found} time(s): ${swap.before.slice(0, 80)}`);
        }
        text = text.replaceAll(swap.before, () => swap.after);
      }
      file.bytes = Buffer.from(text, "utf8");
      if (sha256(file.bytes) !== facts.gives) {
        throw new Error(`${facts.file}: the corrected file is not the one that was looked at.`);
      }
    }
    for (const path of additions) {
      // A whole file of ours, at the place its name says; never in the place of a file of the crate.
      const inside = relative(folder, path).replaceAll("\\", "/").slice(0, -".added".length);
      if (byPath.has(inside)) {
        throw new Error(`${name} ${crate.version} has a file ${inside} already: it cannot be added.`);
      }
      files.push({ path: inside, bytes: Buffer.from(readFileSync(path, "utf8").replaceAll("\r\n", "\n"), "utf8") });
    }
    for (const file of files) {
      const path = join(target, file.path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, file.bytes);
    }
    writeFileSync(mark, `${state}\n`);
    console.log(`[build-office] ${name} ${crate.version}: ${files.length} files unpacked, ${corrections.length} corrected, ${additions.length} added`);
  }
}

// --------------------------------------------------------------------------- build

await prepareCrates();
if (process.argv.includes("--prepare")) {
  process.exit(0);
}

const cargo = process.env.CARGO || "cargo";
const bindgen = process.env.WASM_BINDGEN || "wasm-bindgen";

/**
 * The tests of the corrected number formats, natively. The converter and the reader of
 * workbooks are built for WebAssembly only - on Windows with the GNU toolchain they do not
 * build natively at all - but the files that write a number are plain code: they are put
 * into a small crate of their own, with the tests they bring and those the corrections added.
 * The file that sets a photograph's orientation to "as stored" is plain code too, and goes with them.
 */
function testNumberFormats() {
  const crate = join(workspace, "target", "corrections-test");
  const formats = join(patchedFolder, "office2pdf-umya-spreadsheet", "src", "helper", "number_format");
  const parser = join(patchedFolder, "office2pdf", "src", "parser");
  rmSync(join(crate, "src"), { recursive: true, force: true });
  mkdirSync(join(crate, "src"), { recursive: true });
  writeFileSync(
    join(crate, "Cargo.toml"),
    '[workspace]\n\n[package]\nname = "paperloom-office-corrections-test"\nversion = "0.1.0"\nedition = "2021"\npublish = false\n\n[dependencies]\nfancy-regex = "0.14.0"\nlazy_static = "1"\nthousands = "0.2"\n',
  );
  writeFileSync(
    join(crate, "src", "lib.rs"),
    "#![allow(dead_code, unused_imports)]\n#[macro_use]\nextern crate lazy_static;\n\nmod fraction_formater;\nmod number_formater;\nmod paperloom_formats;\nmod paperloom_jpeg;\nmod percentage_formater;\nmod xlsx_general;\n",
  );
  for (const name of ["number_formater.rs", "paperloom_formats.rs", "percentage_formater.rs"]) {
    writeFileSync(join(crate, "src", name), readFileSync(join(formats, name)));
  }
  writeFileSync(join(crate, "src", "xlsx_general.rs"), readFileSync(join(parser, "xlsx_general.rs")));
  writeFileSync(join(crate, "src", "paperloom_jpeg.rs"), readFileSync(join(patchedFolder, "office2pdf", "src", "render", "paperloom_jpeg.rs")));
  // The file of fractions names other parts of its crate that it does not use.
  const fractions = readFileSync(join(formats, "fraction_formater.rs"), "utf8")
    .split("\n")
    .filter((line) => !line.startsWith("use crate::"))
    .join("\n");
  writeFileSync(join(crate, "src", "fraction_formater.rs"), fractions);
  // The versions the module itself is built with.
  writeFileSync(join(crate, "Cargo.lock"), readFileSync(join(workspace, "Cargo.lock")));
  const parameters = ["test", ...(process.argv.includes("--offline") ? ["--offline"] : [])];
  console.log(`[build-office] cargo ${parameters.join(" ")} (the corrected number formats)`);
  execFileSync(cargo, parameters, { cwd: crate, stdio: "inherit" });
}

if (process.argv.includes("--test")) {
  testNumberFormats();
  process.exit(0);
}
const inspect = process.argv.includes("--inspect");
const bindgenFolder = join(workspace, "target", "bindgen", inspect ? `${PROFILE}-inspect` : PROFILE);

function build() {
  const started = Date.now();
  const parameters = ["build", "--profile", PROFILE, "--target", TARGET];
  if (inspect) {
    parameters.push("--features", "inspect");
  }
  if (process.argv.includes("--offline")) {
    parameters.push("--offline");
  }
  if (process.argv.includes("--locked")) {
    parameters.push("--locked");
  }
  // The folders of the build computer must not end up inside the module.
  const cargoHome = process.env.CARGO_HOME || join(homedir(), ".cargo");
  const registry = join(cargoHome, "registry", "src");
  const remaps = [`--remap-path-prefix=${workspace}=paperloom-office`];
  for (const index of existsSync(registry) ? readdirSync(registry) : []) {
    remaps.push(`--remap-path-prefix=${join(registry, index)}=crates.io`);
  }
  const rustFlags = ["--cfg", 'getrandom_backend="wasm_js"', ...remaps].join("\x1f");
  console.log(`[build-office] cargo ${parameters.join(" ")}`);
  execFileSync(cargo, parameters, { cwd: workspace, stdio: "inherit", env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: rustFlags } });

  rmSync(bindgenFolder, { recursive: true, force: true });
  execFileSync(
    bindgen,
    ["--target", "web", "--remove-name-section", "--remove-producers-section", "--out-dir", bindgenFolder, "--out-name", "office", join(workspace, "target", TARGET, PROFILE, "paperloom_office.wasm")],
    { cwd: workspace, stdio: "inherit" },
  );
  const built = readFileSync(join(bindgenFolder, "office_bg.wasm"));
  const leaked = [homedir(), projectRoot].find((folder) => built.includes(folder) || built.includes(folder.replaceAll("\\", "/")));
  if (leaked) {
    throw new Error(`The module contains a folder of this computer (${leaked}).`);
  }
  console.log(`[build-office] office_bg.wasm: ${built.length} bytes, SHA-256 ${sha256(built)}, built in ${Math.round((Date.now() - started) / 1000)} s`);
}

// --------------------------------------------------------------------------- publish

const megabytes = (bytes) => `${(bytes / 1_000_000).toFixed(3)} MB`;

/**
 * The 20 font files as one file of parts. The file that is committed is kept while it holds
 * exactly the fonts this build knows: it is the one that was verified, and compressing the same
 * fonts again with another version of Node could give other bytes for the same content.
 */
async function fonts(publicFolder, previous) {
  if (previous && existsSync(join(publicFolder, previous.file))) {
    try {
      const pieces = unpackParts(readFileSync(join(publicFolder, previous.file)), previous.parts);
      const same = pieces.length === OFFICE_FONTS.length && OFFICE_FONTS.every((font, index) => previous.parts[index].name === font.name && sha256(pieces[index]) === font.sha256);
      if (same) {
        console.log(`[build-office] fonts: ${previous.file} holds the ${OFFICE_FONTS.length} fonts of this build, and stays`);
        return previous;
      }
    } catch {
      // Not a file of parts any more: it is written anew.
    }
  }
  const at = process.argv.indexOf("--fonts");
  const folder = at > 0 ? process.argv[at + 1] : "";
  if (!folder || !existsSync(folder)) {
    throw new Error("The font files have to be packed, and their folder was not found: name it with --fonts <folder> (the Fonts folder of LibreOffice 26.8 has them).");
  }
  const pieces = OFFICE_FONTS.map((font) => {
    const bytes = readFileSync(join(folder, font.name));
    if (sha256(bytes) !== font.sha256) {
      throw new Error(`${font.name} in ${folder} is not the font this build knows (its checksum is ${sha256(bytes)}).`);
    }
    return bytes;
  });
  const packed = await packParts(pieces);
  const entry = {
    ...described("office-fonts", packed.file),
    unpackedBytes: pieces.reduce((sum, piece) => sum + piece.length, 0),
    parts: packed.parts.map((part, index) => ({ name: OFFICE_FONTS[index].name, ...part, sha256: OFFICE_FONTS[index].sha256 })),
  };
  writeFileSync(join(publicFolder, entry.file), packed.file);
  console.log(`[build-office] fonts: ${entry.file}, ${megabytes(entry.bytes)} (${megabytes(entry.unpackedBytes)} unpacked)`);
  return entry;
}

async function publish() {
  const publicFolder = join(projectRoot, "public", "engine");
  const generatedFolder = join(projectRoot, "src", "engine", "generated");
  const built = readFileSync(join(bindgenFolder, "office_bg.wasm"));
  const tool = (program) => execFileSync(program, ["--version"], { encoding: "utf8" }).trim();
  const rustVersion = tool("rustc");
  const bindgenVersion = tool(bindgen);
  const version = /^version\s*=\s*"([^"]+)"/m.exec(readFileSync(join(workspace, "Cargo.toml"), "utf8"))?.[1] ?? "unknown";
  const converter = JSON.parse(readFileSync(join(patchFolder, "patches.json"), "utf8")).crates.office2pdf.version;
  const previous = readOfficeRecord(projectRoot);

  console.log("[build-office] compressing the module (a few minutes)");
  const packed = await packParts(inParts(built));
  const published = { ...described("office", packed.file), unpackedBytes: built.length, unpackedSha256: sha256(built), parts: packed.parts };
  if (published.bytes > MODULE_BUDGET.limitBytes) {
    throw new Error(`The module has ${megabytes(published.bytes)} compressed, above its limit of ${megabytes(MODULE_BUDGET.limitBytes)}. Make it smaller; the limit is not to be raised.`);
  }
  writeFileSync(join(publicFolder, published.file), packed.file);
  const verdict = published.bytes > MODULE_BUDGET.targetBytes ? "above the target, within the limit" : "within the target";
  console.log(`[build-office] module: ${published.file}, ${megabytes(published.bytes)} in ${published.parts.length} parts (${megabytes(published.unpackedBytes)} unpacked) - ${verdict}`);

  const record = {
    version: `paperloom-office ${version} (office2pdf ${converter})`,
    built: { rust: rustVersion, wasmBindgen: bindgenVersion, target: TARGET },
    module: published,
    fonts: await fonts(publicFolder, previous?.fonts),
  };
  writeFileSync(join(projectRoot, OFFICE_RECORD), `${JSON.stringify(record, null, 2)}\n`);

  const writtenBy = `// Generated by scripts/build-office.mjs from local-engine/office with ${bindgenVersion}. Do not edit.`;
  writeFileSync(join(generatedFolder, "office.js"), withoutLoader(readFileSync(join(bindgenFolder, "office.js"), "utf8"), "office", writtenBy));
  writeFileSync(join(generatedFolder, "office.d.ts"), withoutLoaderTypes(readFileSync(join(bindgenFolder, "office.d.ts"), "utf8"), "office", "// Generated by scripts/build-office.mjs. Do not edit."));

  // The licences of what is in the module travel with it; then the manifest is written again,
  // which also removes the module that was published before.
  execFileSync(process.execPath, [join(projectRoot, "scripts", "make-office-notices.mjs")], { stdio: "inherit" });
  execFileSync(process.execPath, [join(projectRoot, "scripts", "build-engine.mjs"), "--helpers"], { stdio: "inherit" });
  console.log("[build-office] published");
}

if (!process.argv.includes("--publish")) {
  build();
}
if (inspect) {
  console.log(`[build-office] the module for looking into a conversion is in ${relative(projectRoot, bindgenFolder)}; it is not published`);
} else if (process.argv.includes("--no-publish")) {
  console.log(`[build-office] built, and not published: the module is in ${relative(projectRoot, bindgenFolder)}`);
} else {
  await publish();
}
