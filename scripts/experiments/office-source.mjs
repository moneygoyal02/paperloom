// Writes out what the converter hands the typesetter for a document: for looking into a
// conversion while the Office module is worked on (docs/17-phase-4-plan.md, section 12).
//
//   node scripts/experiments/office-source.mjs <folder of the inspecting module> <folder of fonts> <document> [<file for the source>]
//
// The folder of the module is what `node scripts/build-office.mjs --inspect` writes:
// local-engine/office/target/bindgen/wasm-office-inspect. The fonts and the settings are those
// of scripts/experiments/office-convert.mjs, because the source depends on the fonts a
// conversion has. The module the application ships cannot do this.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { installOfficeHost } from "./office-host.mjs";

const [moduleFolder, fontFolder, documentPath, targetPath] = process.argv.slice(2);
if (!documentPath) {
  console.error("usage: office-source.mjs <folder of the inspecting module> <folder of fonts> <document> [<file for the source>]");
  process.exit(2);
}
const FORMATS = { ".docx": "docx", ".xlsx": "xlsx", ".pptx": "pptx", ".ppsx": "pptx" };
const format = FORMATS[extname(documentPath).toLowerCase()];
if (!format) {
  console.error(`${documentPath}: not a document the module converts`);
  process.exit(2);
}
installOfficeHost();
const bindings = await import(pathToFileURL(join(moduleFolder, "office.js")).href);
bindings.initSync({ module: new WebAssembly.Module(readFileSync(join(moduleFolder, "office_bg.wasm"))) });
const office = new bindings.Office();
if (typeof office.typstSource !== "function") {
  console.error("This module was not built for looking into a conversion: build it with --inspect.");
  process.exit(1);
}
office.setLastResort("Liberation Serif");
for (const name of readdirSync(fontFolder).sort()) {
  if (/^(Liberation(Sans|Serif|Mono)-|Carlito-|Caladea-).*\.ttf$/.test(name)) {
    office.addFont(readFileSync(join(fontFolder, name)));
  }
}
const source = office.typstSource(readFileSync(documentPath), format);
if (targetPath) {
  writeFileSync(targetPath, source);
  console.log(`${source.length} characters written to ${targetPath}`);
} else {
  process.stdout.write(source);
}
