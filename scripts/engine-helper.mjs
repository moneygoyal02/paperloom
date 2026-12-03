// The two helpers from other authors, for the NATIVE program of the engine.
//
// The engine does not arrange a file for fast web view, and does not recognise the text of
// scanned pages: in a browser those are qpdf and Tesseract, compiled to WebAssembly and fetched
// when a task needs them (src/engine/helpers.ts). The native program is handed a helper by
// whoever runs it. This script is such a helper, and it runs the very same WebAssembly files -
// so that what the native program gives can be compared, byte for byte, with what a browser gives
// (scripts/make-engine-reference.mjs).
//
//   node scripts/engine-helper.mjs linearize <file in> <file out> [password]
//   node scripts/engine-helper.mjs recognise <file of pixels> <width> <height> <dpi>
//
// The file of pixels holds four bytes for every pixel; the text that was recognised is printed.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const engineFolder = join(projectRoot, "public", "engine");
const manifest = JSON.parse(readFileSync(join(engineFolder, "manifest.json"), "utf8"));

/** A file of a helper, compared with the checksum of the manifest like a browser compares it. */
function helperFile(name) {
  const entry = manifest.helpers[name];
  const bytes = readFileSync(join(engineFolder, entry.file));
  if (createHash("sha256").update(bytes).digest("hex") !== entry.sha256) {
    throw new Error(`public/engine/${entry.file} does not have the checksum of the manifest.`);
  }
  return bytes;
}

const generated = (name) => import(pathToFileURL(join(projectRoot, "src", "engine", "generated", name)).href);

async function linearize(input, output, password) {
  const createQpdf = (await generated("qpdf.js")).default;
  const compiled = await WebAssembly.compile(helperFile("qpdf"));
  // As in a browser: an identifier made from the content where qpdf can make one, which it
  // cannot for a file it writes protected. Whether the file is protected is found by trying.
  for (const reproducible of [true, false]) {
    const said = [];
    const qpdf = await createQpdf({ wasmModule: compiled, print: () => {}, printErr: (line) => said.push(line) });
    qpdf.FS.writeFile("/in.pdf", new Uint8Array(readFileSync(input)));
    const parameters = ["--linearize"];
    if (password) {
      parameters.push(`--password=${password}`);
    }
    if (reproducible) {
      parameters.push("--deterministic-id");
    }
    const code = qpdf.callMain([...parameters, "/in.pdf", "/out.pdf"]);
    if (code === 0 || code === 3) {
      writeFileSync(output, qpdf.FS.readFile("/out.pdf"));
      return;
    }
    if (!(reproducible && said.some((line) => line.includes("deterministic")))) {
      throw new Error(said.join(" ") || `qpdf ended with code ${code}`);
    }
  }
}

async function recognise(file, width, height, dpi) {
  const tesseract = await generated("tesseract.js");
  const compiled = await WebAssembly.compile(helperFile(tesseract.supportsFastBuild() ? "tesseract" : "tesseract-plain"));
  const { engine } = await tesseract.createOCREngine(compiled);
  engine.loadModel(new Uint8Array(helperFile("tesseract-eng")));
  engine.setVariable("user_defined_dpi", String(Math.round(dpi)));
  engine.loadImage({ data: new Uint8Array(readFileSync(file)), width, height });
  process.stdout.write(engine.getText());
}

const [what, ...given] = process.argv.slice(2);
try {
  if (what === "linearize" && given.length >= 2) {
    await linearize(given[0], given[1], given[2] ?? "");
  } else if (what === "recognise" && given.length === 4) {
    await recognise(given[0], Number(given[1]), Number(given[2]), Number(given[3]));
  } else {
    throw new Error("usage: engine-helper.mjs linearize <in> <out> [password] | recognise <pixels> <width> <height> <dpi>");
  }
} catch (error) {
  console.error(error?.message ?? String(error));
  process.exit(1);
}
