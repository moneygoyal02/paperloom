// Lists every Rust package that ends up in the engine, with its version and licence, and fails if
// one has a licence that is not on the list below. The font files the engine serves are listed
// with it, and so is code from elsewhere that the project keeps a copy of.
//
//   npm run check:licences            (needs cargo; reads local-engine/Cargo.lock, changes nothing)
//   node scripts/check-engine-licences.mjs --write docs/verification/phase-3a/rust-dependencies.json
//                                     (the folder of the step that is being verified)
//
// Three sets are told apart (scripts/engine-packages.mjs):
//
//   - what is compiled into a module a browser fetches,
//   - what only runs while such a module is built (procedural macros and what they need),
//   - what only the native test runner uses in addition.
//
// The texts of the licences travel with the modules: public/engine/THIRD-PARTY-LICENSES.txt
// (scripts/make-engine-notices.mjs) and public/engine/FONT-LICENSES.txt.
//
// The Office module is a workspace of its own with some 350 packages of other authors
// (scripts/office-packages.mjs; needs its two corrected crates unpacked: `node
// scripts/build-office.mjs --prepare`). Its packages are held to the same list, with two
// licences only it brings, and their texts travel in public/engine/OFFICE-LICENSES.txt
// (scripts/make-office-notices.mjs); its twenty fonts are named in FONT-LICENSES.txt.
//
// The two helpers from other authors - Tesseract and qpdf, compiled to WebAssembly by two npm
// packages - are no Rust packages. They are listed with the packages they come from and what is
// compiled into them (scripts/engine-helpers.mjs), and their texts travel in
// public/engine/HELPER-LICENSES.txt (scripts/vendor-helpers.mjs).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { HELPER_FILES, HELPER_LICENCES, HELPER_PACKAGES } from "./engine-helpers.mjs";
import { COPIES, enginePackages, projectRoot } from "./engine-packages.mjs";
import { OFFICE_LICENCES } from "./office-files.mjs";
import { officePackages } from "./office-packages.mjs";

/**
 * Licences under which a package may be compiled into the application, whose own code is under the
 * MIT License: permissive ones, which ask that their text and their notices travel with every copy.
 */
const ACCEPTED = new Set([
  "MIT",
  "Apache-2.0",
  "Apache-2.0 WITH LLVM-exception",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "Zlib",
  "Unicode-3.0",
  "Unicode-DFS-2016",
  "Unlicense",
  "0BSD",
  "CC0-1.0",
  "BSL-1.0",
  // The conditions of the Independent JPEG Group's software: use for any purpose, with their
  // notice kept and the acknowledgement that the notices file carries.
  "IJG",
]);

/** The font files in public/engine: unchanged copies, fetched when text outside the Latin alphabet is put on a page. */
const FONT_LICENCES = [
  { test: /^NotoSans-/, family: "Noto Sans", licence: "OFL-1.1", mustRead: "SIL OPEN FONT LICENSE Version 1.1" },
  { test: /^DroidSansFallback$/, family: "Droid Sans Fallback", licence: "Apache-2.0", mustRead: "Apache License" },
];
const FONT_TEXTS = "public/engine/FONT-LICENSES.txt";
const PACKAGE_TEXTS = "public/engine/THIRD-PARTY-LICENSES.txt";

/**
 * Two licences that only packages of the Office module name. MIT-0 is MIT without the duty to
 * keep the notice. MPL-2.0 (one package, option-ext) keeps the files of that package under it and
 * asks that their source stays available: they are compiled in unchanged, their source is the
 * published package, and the licence allows them inside a larger work under other terms.
 *
 * One file inside that module comes under none of the licences a package names: the font New
 * Computer Modern 10 Regular, one of the fonts the typesetter brings (typst-assets, whose file
 * NOTICE is printed in OFFICE-LICENSES.txt). It is under the GPL, version 3 or later, with two
 * exceptions: a document that embeds the font is not covered by the GPL, and neither is a program
 * that passes the font on unchanged, as long as the program's own licence is compatible with the
 * GPL. The MIT License is; the font is compiled in as the file it is. Anyone who changes that
 * font, or puts the application under terms that are not compatible with the GPL, has to take
 * the font out first.
 */
const OFFICE_ALSO_ACCEPTED = new Set(["MIT-0", "MPL-2.0"]);

function accepted(expression, also = new Set()) {
  // Stricter than necessary on purpose: every licence a package names has to be on the list, also
  // where the package offers a choice. A package that offers "GPL-3.0 OR MIT" then fails and is
  // looked at by a person.
  return expression
    .replace(/[()]/g, "")
    .split(/\s+OR\s+|\s+AND\s+|\s*\/\s*/)
    .every((licence) => ACCEPTED.has(licence.trim()) || also.has(licence.trim()));
}

let failed = false;
const fail = (message) => {
  console.error(`[check:licences] ${message}`);
  failed = true;
};

const manifest = JSON.parse(readFileSync(join(projectRoot, "public", "engine", "manifest.json"), "utf8"));
const engine = enginePackages();
const modules = Object.fromEntries(
  Object.entries(engine.modules).map(([module, entry]) => {
    const built = manifest.modules[module];
    return [module, { builtFrom: entry.builtFrom, file: built?.file ?? null, bytes: built?.bytes ?? null, brotliBytes: built?.brotliBytes ?? null, packages: entry.packages }];
  }),
);

const sets = [
  ["compiled into the modules a browser fetches", engine.shipped],
  ["only run while those modules are built", engine.building],
  ["only in the native test runner", engine.onlyNative],
];
const lists = [];
for (const [label, list] of sets) {
  const foreign = list.filter((entry) => !entry.own);
  const licences = new Map();
  for (const entry of foreign) {
    licences.set(entry.licence, (licences.get(entry.licence) ?? 0) + 1);
    if (!accepted(entry.licence)) {
      fail(`NOT ACCEPTED: ${entry.name} ${entry.version} (${entry.licence})`);
    }
  }
  lists.push(foreign.map((entry) => ({ name: entry.name, version: entry.version, licence: entry.licence, repository: entry.repository, ...(entry.modules ? { modules: entry.modules } : {}) })));
  console.log(`[check:licences] ${foreign.length} packages ${label}: ${[...licences.entries()].map(([licence, count]) => `${count} x ${licence}`).join(", ") || "none"}`);
}
for (const [module, entry] of Object.entries(modules)) {
  console.log(`[check:licences]   ${module}: ${entry.packages.length} packages, ${entry.brotliBytes ?? "?"} bytes as Brotli`);
}

// The core must stay without what only few files and few passwords need.
for (const [prefix, what] of [
  ["unicode-normalization ", "the Unicode tables for passwords beyond plain ASCII"],
  ["unicode-bidi ", "the Unicode tables for passwords beyond plain ASCII"],
  ["unicode-properties ", "the Unicode tables for passwords beyond plain ASCII"],
  ["brotli-decompressor 4.", "the Brotli decoder"],
]) {
  const inCore = modules.core.packages.find((entry) => entry.startsWith(prefix));
  if (inCore) {
    fail(`the core module holds ${inCore} (${what}), which belongs in a module of its own`);
  }
}

// Code from elsewhere that the project keeps a copy of.
const copies = COPIES.map(({ compiledWith, ...copy }) => {
  if (!accepted(copy.licence)) {
    fail(`NOT ACCEPTED: the copy in ${copy.folder} (${copy.licence})`);
  }
  for (const text of copy.texts) {
    if (!existsSync(join(projectRoot, text))) {
      fail(`the licence text ${text} is missing`);
    }
  }
  const compiledInto = Object.entries(modules)
    .filter(([, entry]) => entry.packages.some((listed) => listed.startsWith(`${compiledWith} `)))
    .map(([module]) => module);
  return { ...copy, compiledInto };
});
console.log(`[check:licences] ${copies.length} parts with code from elsewhere: ${copies.map((copy) => `${copy.package} (${copy.licence}; compiled into: ${copy.compiledInto.join(", ") || "no browser module"})`).join(", ")}`);

// The texts that travel with the modules name every package that is compiled into them.
const packageTexts = existsSync(join(projectRoot, PACKAGE_TEXTS)) ? readFileSync(join(projectRoot, PACKAGE_TEXTS), "utf8") : null;
if (packageTexts === null) {
  fail(`${PACKAGE_TEXTS} is missing (npm run build:engine writes it)`);
} else {
  const unnamed = lists[0].filter((entry) => !packageTexts.includes(`\n${entry.name} ${entry.version}\n`));
  if (unnamed.length > 0) {
    fail(`${PACKAGE_TEXTS} does not name ${unnamed.map((entry) => `${entry.name} ${entry.version}`).join(", ")}; make it again with npm run build:engine`);
  } else {
    console.log(`[check:licences] ${PACKAGE_TEXTS} names all ${lists[0].length} packages`);
  }
}

// The font files.
const fontTexts = existsSync(join(projectRoot, FONT_TEXTS)) ? readFileSync(join(projectRoot, FONT_TEXTS), "utf8") : null;
if (fontTexts === null) {
  fail(`${FONT_TEXTS} is missing`);
}
const fonts = Object.entries(manifest.fonts ?? {}).map(([name, font]) => {
  const rule = FONT_LICENCES.find((entry) => entry.test.test(name));
  if (!rule) {
    fail(`no licence is recorded for the font ${name}`);
    return { name, file: font.file, bytes: font.bytes, licence: "unknown" };
  }
  if (fontTexts !== null && !fontTexts.includes(rule.mustRead)) {
    fail(`${FONT_TEXTS} does not hold the text of the licence of ${rule.family}`);
  }
  return { name, family: rule.family, file: font.file, bytes: font.bytes, brotliBytes: font.brotliBytes, licence: rule.licence, text: FONT_TEXTS };
});
console.log(`[check:licences] ${fonts.length} font files: ${fonts.map((font) => `${font.name} (${font.licence})`).join(", ")}`);

// The Office module: the licences of the packages that are compiled into it, the text that
// travels with it, and its fonts.
const OFFICE_TEXTS = `public/engine/${OFFICE_LICENCES}`;
const OFFICE_FONTS = [
  { test: /^Liberation(Sans|Serif|Mono)-/, family: "Liberation Fonts", licence: "OFL-1.1", mustRead: "Reserved Font Name Liberation" },
  { test: /^Carlito-/, family: "Carlito", licence: "OFL-1.1", mustRead: 'Reserved Font Name "Carlito"' },
  { test: /^Caladea-/, family: "Caladea", licence: "Apache-2.0", mustRead: "Copyright (c) 2012 Huerta Tipografia" },
];
const office = officePackages();
const officeForeign = office.shipped.filter((entry) => !entry.own);
const officeTexts = existsSync(join(projectRoot, OFFICE_TEXTS)) ? readFileSync(join(projectRoot, OFFICE_TEXTS), "utf8") : null;
if (officeTexts === null) {
  fail(`${OFFICE_TEXTS} is missing (node scripts/build-office.mjs writes it)`);
}
const officeLicences = new Map();
for (const entry of [...officeForeign, ...office.building.filter((candidate) => !candidate.own)]) {
  if (!accepted(entry.licence, OFFICE_ALSO_ACCEPTED)) {
    fail(`NOT ACCEPTED: ${entry.name} ${entry.version} of the Office module (${entry.licence})`);
  }
}
for (const entry of officeForeign) {
  officeLicences.set(entry.licence, (officeLicences.get(entry.licence) ?? 0) + 1);
  if (officeTexts !== null && !officeTexts.includes(`${entry.name} ${entry.version}`)) {
    fail(`${OFFICE_TEXTS} does not name ${entry.name} ${entry.version}`);
  }
}
const published = JSON.parse(readFileSync(join(projectRoot, "local-engine", "office", "published.json"), "utf8"));
const officeFonts = published.fonts.parts.map((part) => {
  const rule = OFFICE_FONTS.find((entry) => entry.test.test(part.name));
  if (!rule) {
    fail(`no licence is recorded for the font ${part.name} of the Office module`);
    return { name: part.name, licence: "unknown" };
  }
  if (fontTexts !== null && !fontTexts.includes(rule.mustRead)) {
    fail(`${FONT_TEXTS} does not hold the notice of ${rule.family}`);
  }
  return { name: part.name, family: rule.family, licence: rule.licence, sha256: part.sha256, text: FONT_TEXTS };
});
const uncommon = [...officeLicences.entries()].filter(([licence]) => !accepted(licence));
console.log(
  `[check:licences] Office module: ${officeForeign.length} packages compiled into ${published.module.file}, ${office.building.length} more only while it is built; all on the list` +
    `${uncommon.length ? `, with ${uncommon.map(([licence, count]) => `${count} x ${licence}`).join(", ")}` : ""}; ${OFFICE_TEXTS} names them all`,
);
console.log(`[check:licences] Office module: ${officeFonts.length} font files in ${published.fonts.file}: ${[...new Set(officeFonts.map((font) => `${font.family} (${font.licence})`))].join(", ")}`);

// The helpers from other authors: every file the manifest lists comes from a package that is
// named with its licences, and the text that travels with the files names package and version.
const HELPER_TEXTS = `public/engine/${HELPER_LICENCES}`;
const helperTexts = existsSync(join(projectRoot, HELPER_TEXTS)) ? readFileSync(join(projectRoot, HELPER_TEXTS), "utf8") : null;
if (helperTexts === null) {
  fail(`${HELPER_TEXTS} is missing (npm run build:helpers writes it)`);
}
const helperPackages = Object.entries(HELPER_PACKAGES).map(([name, helper]) => {
  if (helperTexts !== null && !helperTexts.includes(`${name} ${helper.version}`)) {
    fail(`${HELPER_TEXTS} does not name ${name} ${helper.version}`);
  }
  return { package: name, version: helper.version, holds: helper.holds, licence: helper.licence, from: helper.from, text: HELPER_TEXTS };
});
const helperFiles = HELPER_FILES.map((helper) => {
  const listed = manifest.helpers?.[helper.name];
  if (!listed) {
    fail(`the manifest of the engine does not list the helper file ${helper.name}`);
  } else if (listed.sha256 !== helper.sha256) {
    fail(`the helper file ${helper.name} is not the file that was reviewed (its checksum differs)`);
  }
  return { name: helper.name, what: helper.what, file: listed?.file ?? null, bytes: listed?.bytes ?? null, brotliBytes: listed?.brotliBytes ?? null, sha256: helper.sha256 };
});
console.log(`[check:licences] ${helperFiles.length} files of ${helperPackages.length} helpers from other authors: ${helperPackages.map((helper) => `${helper.package} ${helper.version} (${helper.licence})`).join("; ")}`);

const target = process.argv.indexOf("--write");
if (target > 0 && process.argv[target + 1]) {
  writeFileSync(
    join(projectRoot, process.argv[target + 1]),
    `${JSON.stringify(
      {
        checked: new Date().toISOString(),
        accepted: [...ACCEPTED],
        alsoAcceptedInTheOfficeModule: [...OFFICE_ALSO_ACCEPTED],
        licenceTexts: [PACKAGE_TEXTS, FONT_TEXTS, HELPER_TEXTS, OFFICE_TEXTS],
        modules,
        shippedInTheBrowserModules: lists[0],
        onlyWhileTheModulesAreBuilt: lists[1],
        onlyInTheNativeTestRunner: lists[2],
        copiesOfCodeFromElsewhere: copies,
        fonts,
        helpersFromOtherAuthors: { packages: helperPackages, files: helperFiles },
        officeModule: {
          file: published.module.file,
          version: published.version,
          compiledIn: officeForeign.map((entry) => ({ name: entry.name, version: entry.version, licence: entry.licence, repository: entry.repository, ...(entry.corrected ? { builtWithCorrections: true } : {}) })),
          onlyWhileItIsBuilt: office.building.filter((entry) => !entry.own).map((entry) => ({ name: entry.name, version: entry.version, licence: entry.licence })),
          fonts: officeFonts,
        },
      },
      null,
      2,
    )}\n`,
  );
}
process.exit(failed ? 1 : 0);
