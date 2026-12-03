// Writes public/engine/THIRD-PARTY-LICENSES.txt: every package from other authors that is compiled
// into a module of the engine, with its licence and the licence texts the package itself ships.
// Most of these licences ask that their text and the copyright notice travel with every copy of
// the software, so the file lies next to the modules and is part of every build.
//
//   node scripts/make-engine-notices.mjs            (also the last step of `npm run build:engine`)
//   node scripts/make-engine-notices.mjs --check    fails if the file is not what would be written
//
// Needs cargo, and the packages of local-engine/Cargo.lock in cargo's registry (a build has put
// them there). The file holds no date: it changes when the packages do, and only then.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { COPIES, enginePackages, packageFolders, projectRoot } from "./engine-packages.mjs";

const TARGET = join(projectRoot, "public", "engine", "THIRD-PARTY-LICENSES.txt");
const LICENCE_FILE = /^(licen[cs]e|copying|unlicense|notice|copyright)/i;
/** Below the top folder of a package a licence text can have any name that says so, such as CGATS_LICENSE.txt. */
const LICENCE_FILE_BELOW = /(licen[cs]e|copying|notice|copyright)/i;
const SOURCE_FILE = /\.(rs|toml|json|lock|ya?ml|sh|py|js|c|h)$/i;

/**
 * Packages that ship no licence file of their own. Each one is looked at by a person and listed
 * here with the text that holds for it; any other package without a licence file stops the script.
 */
const WITHOUT_A_FILE = {
  "alloc-stdlib": { textOf: "alloc-no-stdlib", why: "it comes from the same repository, by the same author and under the same licence" },
};

/**
 * Licence texts that a package keeps below its top folder: for files it carries along that are
 * not its own code - fonts, colour profiles, tables. Each one is looked at by a person and listed
 * here: with what it covers if that is compiled into a module, or with the reason why it is not.
 * Any other such file stops the script, so that a new one is looked at as well.
 */
const BELOW_THE_TOP = {
  "hayro-font": {
    "assets/LICENSE_FOXIT": { covers: "the 14 fonts that stand in for the fonts every PDF reader has to bring (from PDFium), which are part of the module" },
  },
  "hayro-interpret": {
    "assets/CGATS_LICENSE.txt": { covers: "the colour profiles for CMYK and Lab colours (Compact ICC Profiles), which are part of the module" },
  },
  "hayro-jpeg2000": {
    "assets/LICENSE.txt": { covers: "the colour profiles for the colours of JPEG 2000 pictures (Compact ICC Profiles), which are part of the module" },
  },
  "hayro-cmap": {
    "assets/LICENSE.txt": { notShipped: "the character tables for Chinese, Japanese and Korean text it belongs to are only compiled with the feature embed-cmaps, which this project does not use" },
  },
  tiff: {
    "tests/COPYRIGHT": { notShipped: "it names where the pictures for the package's own tests come from; tests are not compiled into a module" },
  },
};

/** The licence-like files of a package that lie below its top folder, as paths with forward slashes. */
function belowTheTop(folder, inside = "") {
  const found = [];
  for (const name of readdirSync(join(folder, inside)).sort()) {
    const path = inside ? `${inside}/${name}` : name;
    const stats = statSync(join(folder, path));
    if (stats.isDirectory()) {
      if (name !== "target" && !name.startsWith(".")) {
        found.push(...belowTheTop(folder, path));
      }
    } else if (inside && LICENCE_FILE_BELOW.test(name) && !SOURCE_FILE.test(name)) {
      found.push(path);
    }
  }
  return found;
}

const tidy = (text) =>
  text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n")
    .replace(/^\n+|\n+$/g, "");

const engine = enginePackages();
const folders = packageFolders();

/** The distinct texts, numbered in the order they are first used. */
const texts = [];
const numberOf = new Map();
function numbered(text, firstSeen) {
  const key = createHash("sha256").update(text).digest("hex");
  if (!numberOf.has(key)) {
    texts.push({ text, firstSeen });
    numberOf.set(key, texts.length);
  }
  return numberOf.get(key);
}

function filesOf(folder, label) {
  return readdirSync(folder)
    .filter((name) => LICENCE_FILE.test(name) && statSync(join(folder, name)).isFile())
    .sort()
    .map((name) => ({ name, number: numbered(tidy(readFileSync(join(folder, name), "utf8")), `${label}, ${name}`) }));
}

const foreign = engine.shipped.filter((entry) => !entry.own);
const sections = new Map();
for (const entry of foreign) {
  const place = folders.get(`${entry.name}@${entry.version}`);
  if (!place || !existsSync(place.folder)) {
    throw new Error(`${entry.name} ${entry.version} is not in cargo's registry on this computer; build the engine first (npm run build:engine).`);
  }
  const section = { entry, authors: place.authors, files: filesOf(place.folder, `${entry.name} ${entry.version}`), carried: [] };
  for (const path of belowTheTop(place.folder)) {
    const known = BELOW_THE_TOP[entry.name]?.[path];
    if (!known) {
      throw new Error(`${entry.name} ${entry.version} has a licence text below its top folder: ${path}. Find out what it covers and whether that is compiled into a module, and list it in scripts/make-engine-notices.mjs.`);
    }
    if (known.covers) {
      section.carried.push({ path, covers: known.covers, number: numbered(tidy(readFileSync(join(place.folder, path), "utf8")), `${entry.name} ${entry.version}, ${path}`) });
    }
  }
  sections.set(entry.name + "@" + entry.version, section);
}
for (const section of sections.values()) {
  if (section.files.length > 0) {
    continue;
  }
  const rule = WITHOUT_A_FILE[section.entry.name];
  const source = rule && [...sections.values()].find((other) => other.entry.name === rule.textOf && other.files.length > 0);
  if (!source) {
    throw new Error(`${section.entry.name} ${section.entry.version} ships no licence file. Find out which text holds for it and list it in scripts/make-engine-notices.mjs.`);
  }
  section.borrowed = { from: `${source.entry.name} ${source.entry.version}`, why: rule.why, files: source.files };
}

const lines = [];
const rule = (character, length = 79) => character.repeat(length);
lines.push(
  "Software from other authors in the engine of Paperloom",
  rule("="),
  "",
  "The part of Paperloom that works in the browser - the files with the ending .wasm in this folder -",
  "is compiled from Paperloom's own code and from the packages listed below. Each package is named",
  "with its version, the licence its authors chose, where its source is, the modules it is part of,",
  "and the licence texts it ships, which are printed once each at the end of this file.",
  "",
  "Where a package offers a choice of licences, Paperloom uses it under any one of them that the",
  "choice allows. Packages that are only used while the modules are built (procedural macros) are",
  "not part of the modules and are not listed here.",
  "",
  "The font files in this folder have their own notice: FONT-LICENSES.txt.",
  "",
  "Written by scripts/make-engine-notices.mjs from local-engine/Cargo.lock. Do not edit.",
  "",
  "",
  `Packages (${foreign.length})`,
  rule("-"),
);
for (const { entry, authors, files, borrowed, carried } of sections.values()) {
  lines.push("", `${entry.name} ${entry.version}`, `    Licence:  ${entry.licence}`);
  if (entry.repository) {
    lines.push(`    Source:   ${entry.repository}`);
  }
  if (authors.length > 0) {
    lines.push(`    Authors:  ${authors.join("; ")}`);
  }
  lines.push(`    Part of:  ${entry.modules.join(", ")}`);
  if (borrowed) {
    lines.push(`    Texts:    the package ships no licence file. The text of ${borrowed.from} holds for it as well:`, `              ${borrowed.why}.`, `              ${borrowed.files.map((file) => `[${file.number}] ${file.name}`).join(", ")}`);
  } else {
    lines.push(`    Texts:    ${files.map((file) => `[${file.number}] ${file.name}`).join(", ")}`);
  }
  for (const file of carried) {
    lines.push(`    Carries:  ${file.covers}:`, `              [${file.number}] ${file.path}`);
  }
}

// Code from elsewhere that lies in the project's own packages.
lines.push("", "", `Code from elsewhere inside Paperloom's own packages (${COPIES.length})`, rule("-"));
for (const copy of COPIES) {
  const files = copy.texts.map((path) => ({ name: path.split("/").pop(), number: numbered(tidy(readFileSync(join(projectRoot, path), "utf8")), `${copy.folder} of Paperloom, ${path.split("/").pop()}`) }));
  const compiledInto = Object.entries(engine.modules)
    .filter(([, module]) => module.packages.some((listed) => listed.startsWith(`${copy.compiledWith} `)))
    .map(([name]) => name);
  lines.push(
    "",
    `${copy.package} (in ${copy.folder})`,
    `    Holds:    ${copy.holds}`,
    `    Licence:  ${copy.licence}`,
    `    Source:   ${copy.from}`,
    `    Part of:  ${compiledInto.join(", ") || "no module a browser fetches"}`,
    `    Texts:    ${files.map((file) => `[${file.number}] ${file.name}`).join(", ")}`,
  );
}

lines.push("", "", `Licence texts (${texts.length})`, rule("-"));
texts.forEach((entry, index) => {
  lines.push("", rule("="), `[${index + 1}]  first found in: ${entry.firstSeen}`, rule("="), "", entry.text);
});
const content = `${lines.join("\n")}\n`;

if (process.argv.includes("--check")) {
  // A checkout may have given the file the line ends of the computer it is on.
  const current = existsSync(TARGET) ? readFileSync(TARGET, "utf8").replace(/\r\n/g, "\n") : null;
  if (current !== content) {
    console.error("[engine-notices] public/engine/THIRD-PARTY-LICENSES.txt is not what the packages of local-engine/Cargo.lock give; make it again with npm run build:engine.");
    process.exit(1);
  }
  console.log(`[engine-notices] public/engine/THIRD-PARTY-LICENSES.txt is up to date: ${foreign.length} packages, ${texts.length} licence texts`);
} else {
  writeFileSync(TARGET, content);
  console.log(`[engine-notices] public/engine/THIRD-PARTY-LICENSES.txt: ${foreign.length} packages, ${texts.length} distinct licence texts, ${(Buffer.byteLength(content) / 1000).toFixed(0)} kB`);
}
