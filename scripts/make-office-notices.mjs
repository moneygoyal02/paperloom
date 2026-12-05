// Writes public/engine/OFFICE-LICENSES.txt: every package from other authors that is compiled
// into the Office module, with its licence and the licence texts the package itself ships. Most
// of these licences ask that their text and the copyright notice travel with every copy of the
// software, so the file lies next to the module and is part of every build.
//
//   node scripts/make-office-notices.mjs            (also a step of scripts/build-office.mjs)
//   node scripts/make-office-notices.mjs --check    fails if the file is not what would be written
//
// Needs cargo, the packages of local-engine/office/Cargo.lock in cargo's registry, and the two
// crates that are built with corrections unpacked (`node scripts/build-office.mjs --prepare`).
// The file holds no date: it changes when the packages do, and only then.
//
// The engine's own modules have their list in THIRD-PARTY-LICENSES.txt
// (scripts/make-engine-notices.mjs), which this script follows in what it asks of a package.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { projectRoot } from "./engine-packages.mjs";
import { OFFICE_LICENCES } from "./office-files.mjs";
import { officePackageFolders, officePackages } from "./office-packages.mjs";

const TARGET = join(projectRoot, "public", "engine", OFFICE_LICENCES);
const LICENCE_FILE = /^(licen[cs]e|copying|unlicense|notice|copyright)/i;
/** Below the top folder of a package a licence text can have any name that says so, such as CGATS_LICENSE.txt. */
const LICENCE_FILE_BELOW = /(licen[cs]e|copying|notice|copyright)/i;
const SOURCE_FILE = /\.(rs|toml|json|lock|ya?ml|sh|py|js|c|h)$/i;

/**
 * Licence texts that a package keeps below its top folder: for files it carries along that are
 * not its own code - fonts, colour profiles, tables. Each one was looked at by a person and is
 * listed here: with what it covers if that is compiled into the module, or with the reason why
 * it is not. Any other such file stops the script, so that a new one is looked at as well.
 */
const BELOW_THE_TOP = {
  fontdb: {
    "tests/fonts/LICENSE.txt": { notShipped: "it belongs to the fonts of the package's own tests; tests are not compiled into the module" },
  },
  "hayro-cmap": {
    "assets/LICENSE.txt": { notShipped: "the character tables for Chinese, Japanese and Korean text it belongs to are only compiled with the feature embed-cmaps, which this module is built without" },
  },
  "hayro-interpret": {
    "assets/CGATS_LICENSE.txt": { covers: "the colour profiles for CMYK and Lab colours (Compact ICC Profiles), which are part of the module" },
    "assets/LICENSE_FOXIT": { notShipped: "the 14 fonts it belongs to are only compiled with the feature embed-fonts, which this module is built without" },
  },
  "hayro-jpeg2000": {
    "assets/LICENSE.txt": { covers: "the colour profiles for the colours of JPEG 2000 pictures (Compact ICC Profiles), which are part of the module" },
  },
  krilla: {
    "icc/LICENSE": { covers: "the colour profiles a PDF is written with (sRGB and grey), which are part of the module" },
  },
  office2pdf: {
    "fonts/Selawik-LICENSE.txt": { covers: "the fonts Selawik Regular and Bold 1.01, which are part of the module and stand in for Segoe UI" },
    "src/parser/drawingml_presets/LICENSE": { covers: "the definitions of the preset shapes of DrawingML (presetShapeDefinitions.xml, from the project docxide-pdf), which are part of the module" },
  },
  "regex-syntax": {
    "src/unicode_tables/LICENSE-UNICODE": { covers: "the tables of the Unicode Character Database, which are part of the module" },
  },
  rustybuzz: {
    "scripts/ms-use/COPYING": { covers: "the tables of the Universal Shaping Engine, which are made from data of Microsoft and are part of the module" },
  },
  tiff: {
    "tests/COPYRIGHT": { notShipped: "it names where the pictures for the package's own tests come from; tests are not compiled into the module" },
  },
  "tracing-core": {
    "src/spin/LICENSE": { notShipped: "the lock it belongs to is only compiled without the standard library, and this module is built with it" },
  },
  "ttf-parser": {
    "tests/fonts/colr_1_LICENSE": { notShipped: "it belongs to a font of the package's own tests; tests are not compiled into the module" },
  },
};

/**
 * Licence texts below the top folder of a package whose names do not say what they are, so the
 * search above does not find them. Looked at by a person, like those above.
 */
const ALSO_CARRIED = {
  office2pdf: {
    "fonts/OFL-1.1.txt": { covers: "the fonts Noto Serif Regular and Bold and Noto Sans Regular 2.015, which are part of the module and stand in for fonts that are not embedded in a document" },
  },
};

/**
 * A package that ships no licence file is listed with the licence its manifest names, and the
 * usual text of that licence is printed for it: the text of the Apache License 2.0 where the
 * package offers it - that text names nobody -, and otherwise the usual text of the first
 * licence below that the package names, with the authors its manifest names.
 */
const USUAL_TEXTS = {
  MIT: (holders) =>
    `MIT License

Copyright (c) ${holders}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
  "0BSD": (holders) =>
    `BSD Zero Clause License

Copyright (c) ${holders}

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.`,
};
/** The package whose file is printed as the text of the Apache License 2.0 for packages that ship none. */
const APACHE_TEXT_OF = { name: "typst-assets", file: "LICENSE" };

/**
 * The one package under a licence that asks for more than its text: the Mozilla Public License
 * 2.0 asks that whoever receives the program is told where the source of the files under it is.
 */
const SOURCE_HAS_TO_BE_NAMED = { "option-ext": "https://github.com/soc/option-ext" };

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

const office = officePackages();
const folders = officePackageFolders();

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

const foreign = office.shipped.filter((entry) => !entry.own);
const sections = [];
for (const entry of foreign) {
  const place = folders.get(`${entry.name}@${entry.version}`);
  if (!place || !existsSync(place.folder)) {
    throw new Error(`${entry.name} ${entry.version} is not in cargo's registry on this computer; build the Office module first (node scripts/build-office.mjs).`);
  }
  const label = `${entry.name} ${entry.version}`;
  const section = { entry, authors: place.authors, files: filesOf(place.folder, label), carried: [], usual: null };
  const known = { ...BELOW_THE_TOP[entry.name], ...ALSO_CARRIED[entry.name] };
  const found = new Set([...belowTheTop(place.folder), ...Object.keys(ALSO_CARRIED[entry.name] ?? {})]);
  for (const path of [...found].sort()) {
    const rule = known[path];
    if (!rule) {
      throw new Error(`${label} has a licence text below its top folder: ${path}. Find out what it covers and whether that is compiled into the module, and list it in scripts/make-office-notices.mjs.`);
    }
    if (rule.covers) {
      section.carried.push({ path, covers: rule.covers, number: numbered(tidy(readFileSync(join(place.folder, path), "utf8")), `${label}, ${path}`) });
    }
  }
  sections.push(section);
}

// The packages that ship no licence file: the usual text of a licence their manifest names.
const apacheSource = sections.find((section) => section.entry.name === APACHE_TEXT_OF.name);
const apacheFile = apacheSource?.files.find((file) => file.name === APACHE_TEXT_OF.file);
if (!apacheFile || !texts[apacheFile.number - 1].text.includes("Apache License") || !texts[apacheFile.number - 1].text.includes("Version 2.0")) {
  throw new Error(`${APACHE_TEXT_OF.name} does not ship the text of the Apache License 2.0 as ${APACHE_TEXT_OF.file} any more: choose another package to print that text from.`);
}
for (const section of sections) {
  if (section.files.length > 0) {
    continue;
  }
  const label = `${section.entry.name} ${section.entry.version}`;
  const named = section.entry.licence.replace(/[()]/g, "").split(/\s+OR\s+|\s+AND\s+|\s*\/\s*/).map((licence) => licence.trim());
  if (/\bAND\b/.test(section.entry.licence)) {
    throw new Error(`${label} ships no licence file and names licences that hold together (${section.entry.licence}). Look at it and list its texts in scripts/make-office-notices.mjs.`);
  }
  if (named.includes("Apache-2.0")) {
    section.usual = { licence: "Apache License 2.0", number: apacheFile.number, name: `${APACHE_TEXT_OF.file} of ${APACHE_TEXT_OF.name}` };
    continue;
  }
  const usual = named.find((licence) => USUAL_TEXTS[licence]);
  if (!usual) {
    throw new Error(`${label} ships no licence file, and this script has no usual text for ${section.entry.licence}. Look at it and list its text in scripts/make-office-notices.mjs.`);
  }
  if (section.authors.length === 0) {
    throw new Error(`${label} ships no licence file and its manifest names no author: the text of ${usual} cannot say whose it is. Look at it.`);
  }
  const holders = `the authors of ${section.entry.name}: ${section.authors.join("; ")}`;
  const called = { MIT: "MIT License", "0BSD": "BSD Zero Clause License" }[usual];
  section.usual = { licence: called, number: numbered(USUAL_TEXTS[usual](holders), `${label}, the usual text of the ${called}`), name: "its usual text, with the authors the manifest names" };
}

const lines = [];
const rule = (character, length = 79) => character.repeat(length);
const corrected = foreign.filter((entry) => entry.corrected);
lines.push(
  "Software from other authors in the Office module of Paperloom",
  rule("="),
  "",
  "The part of Paperloom that turns Word, Excel and PowerPoint documents into PDF files in the",
  "browser - the file office-....bin in this folder, which holds a WebAssembly module - is compiled",
  "from Paperloom's own code and from the packages listed below. Each package is named with its",
  "version, the licence its authors chose, where its source is, and the licence texts it ships,",
  "which are printed once each at the end of this file.",
  "",
  "Where a package offers a choice of licences, Paperloom uses it under any one of them that the",
  "choice allows. Packages that are only used while the module is built (procedural macros) are",
  "not part of the module and are not listed here.",
  "",
  `${corrected.length === 2 ? "Two" : corrected.length} of the packages are built from their published source with corrections of Paperloom's:`,
  `${corrected.map((entry) => `${entry.name} ${entry.version}`).join(" and ")}. What was changed, file by file, and why, is in the`,
  "folder local-engine/office/patches of Paperloom's source; the changed files say so themselves.",
  "",
  "The module holds fonts: those of the typesetter Typst - Libertinus Serif, New Computer Modern",
  "and DejaVu Sans Mono, whose notices are in the file NOTICE of the package typst-assets below -",
  "and Noto Serif, Noto Sans and Selawik, whose texts the package office2pdf carries. The font",
  "files that are fetched beside the module (office-fonts-....bin) have their own notice:",
  "FONT-LICENSES.txt. The engine's other modules have theirs in THIRD-PARTY-LICENSES.txt.",
  "",
  "Written by scripts/make-office-notices.mjs from local-engine/office/Cargo.lock. Do not edit.",
  "",
  "",
  `Packages (${foreign.length})`,
  rule("-"),
);
for (const { entry, authors, files, carried, usual } of sections) {
  lines.push("", `${entry.name} ${entry.version}`, `    Licence:  ${entry.licence}`);
  if (entry.repository) {
    lines.push(`    Source:   ${entry.repository}`);
  }
  if (authors.length > 0) {
    lines.push(`    Authors:  ${authors.join("; ")}`);
  }
  if (entry.corrected) {
    lines.push("    Changed:  built with corrections of Paperloom's (local-engine/office/patches)");
  }
  if (SOURCE_HAS_TO_BE_NAMED[entry.name]) {
    lines.push(`    Note:     this licence asks that you are told where the source of the package is: ${SOURCE_HAS_TO_BE_NAMED[entry.name]}`, "              (the files of this version, unchanged, are also at https://crates.io/crates/" + entry.name + ")");
  }
  if (usual) {
    lines.push(`    Texts:    the package ships no licence file. Its manifest names the licence above;`, `              the text of the ${usual.licence} is [${usual.number}] ${usual.name}`);
  } else {
    lines.push(`    Texts:    ${files.map((file) => `[${file.number}] ${file.name}`).join(", ")}`);
  }
  for (const file of carried) {
    lines.push(`    Carries:  ${file.covers}:`, `              [${file.number}] ${file.path}`);
  }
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
    console.error(`[office-notices] public/engine/${OFFICE_LICENCES} is not what the packages of local-engine/office/Cargo.lock give; make it again with node scripts/make-office-notices.mjs.`);
    process.exit(1);
  }
  console.log(`[office-notices] public/engine/${OFFICE_LICENCES} is up to date: ${foreign.length} packages, ${texts.length} licence texts`);
} else {
  writeFileSync(TARGET, content);
  console.log(`[office-notices] public/engine/${OFFICE_LICENCES}: ${foreign.length} packages, ${texts.length} distinct licence texts, ${(Buffer.byteLength(content) / 1000).toFixed(0)} kB`);
}
