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
// The two helpers from other authors - Tesseract and qpdf, compiled to WebAssembly by two npm
// packages - are no Rust packages. They are listed with the packages they come from and what is
// compiled into them (scripts/engine-helpers.mjs), and their texts travel in
// public/engine/HELPER-LICENSES.txt (scripts/vendor-helpers.mjs).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { HELPER_FILES, HELPER_LICENCES, HELPER_PACKAGES } from "./engine-helpers.mjs";
import { COPIES, enginePackages, projectRoot } from "./engine-packages.mjs";

/** Licences that allow the engine to be shipped inside an AGPL-licensed application, with what they ask for. */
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

function accepted(expression) {
  // Stricter than necessary on purpose: every licence a package names has to be on the list, also
  // where the package offers a choice. A package that offers "GPL-3.0 OR MIT" then fails and is
  // looked at by a person.
  return expression
    .replace(/[()]/g, "")
    .split(/\s+OR\s+|\s+AND\s+|\s*\/\s*/)
    .every((licence) => ACCEPTED.has(licence.trim()));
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
        licenceTexts: [PACKAGE_TEXTS, FONT_TEXTS, HELPER_TEXTS],
        modules,
        shippedInTheBrowserModules: lists[0],
        onlyWhileTheModulesAreBuilt: lists[1],
        onlyInTheNativeTestRunner: lists[2],
        copiesOfCodeFromElsewhere: copies,
        fonts,
        helpersFromOtherAuthors: { packages: helperPackages, files: helperFiles },
      },
      null,
      2,
    )}\n`,
  );
}
process.exit(failed ? 1 : 0);
