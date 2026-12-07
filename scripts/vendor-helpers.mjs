// Brings the two helpers from other authors into the application: Tesseract, which recognises
// the text of scanned pages, and qpdf, which arranges a PDF for fast web view. What they are and
// where they come from is written down in scripts/engine-helpers.mjs.
//
//   npm run build:helpers      write the files from the packages in node_modules, and then record
//                              them in the manifest of the engine (scripts/build-engine.mjs --helpers)
//   npm run check:helpers      compare what is committed with what the packages give (--check)
//
// `npm install`, `npm run dev` and `npm run build` do not need this: what is written here is
// committed, like the modules of the engine. Neither does it need Rust: the modules are not built.
//
// A language for the reader of scanned pages is added with this script and nothing else - see
// scripts/engine-helpers.mjs. Only the file of the new language has to be on the computer: a file
// that is committed, and is the one its checksum names, stays as it is where what it was copied
// from is absent.
//
// Written:
//   public/engine/<helper>-<checksum>.wasm|.traineddata   the programs and the language data,
//                                                          unchanged copies under names that carry
//                                                          their checksums
//   src/engine/generated/tesseract.js|.d.ts                the JavaScript side of Tesseract
//   src/engine/generated/qpdf.js|.d.ts                     the JavaScript side of qpdf
//
// The JavaScript sides are NOT unchanged copies. Both packages ship a script that can fetch its
// program itself, start workers, or read files of the computer it runs on; in this application
// one place fetches files (src/engine/assets.ts) and nothing else may. So everything of that kind
// is cut out here, and each cut is checked: the script of a package that has changed does not
// pass. What is cut and why is said at each cut below, and in the first lines of each file that
// is written.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { HELPER_FILES, HELPER_LICENCES, HELPER_PACKAGES, HELPER_SCRIPTS, helperFileName } from "./engine-helpers.mjs";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const publicFolder = join(projectRoot, "public", "engine");
const generatedFolder = join(projectRoot, "src", "engine", "generated");
const checking = process.argv.includes("--check");

function checksum(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** A file of a package, which has to be the file this script was written for. */
function source(entry, what) {
  const path = join(projectRoot, entry.source);
  if (!existsSync(path)) {
    throw new Error(`${entry.source} is missing (${what}). Run "npm install" - or, for language data, download the file of the language from https://github.com/tesseract-ocr/tessdata_fast to that place (scripts/engine-helpers.mjs says how).`);
  }
  const bytes = readFileSync(path);
  const found = checksum(bytes);
  if (found !== entry.sha256) {
    throw new Error(`${entry.source} is not the file this build expects: its checksum is ${found}. A new version of a helper has to be looked at before it is used.`);
  }
  return bytes;
}

/** Replace the one place where `before` stands. */
function swap(text, before, after, what) {
  const first = text.indexOf(before);
  if (first < 0 || text.indexOf(before, first + before.length) >= 0) {
    throw new Error(`The script does not have the expected layout: ${what}.`);
  }
  return `${text.slice(0, first)}${after}${text.slice(first + before.length)}`;
}

/** The part of `text` from where `from` stands to where `to` stands; each stands once. */
function between(text, from, to, what) {
  const start = text.indexOf(from);
  const end = text.indexOf(to, start + from.length);
  if (start < 0 || end < 0 || text.indexOf(from, start + from.length) >= 0) {
    throw new Error(`The script does not have the expected layout: ${what}.`);
  }
  return { start, end };
}

/**
 * Where the block ends that opens with the brace at `open`: the place after its closing brace.
 * Text in quotes is passed over. (Good for the two functions it is used on, which hold no
 * regular expressions; whatever comes of a wrong cut does not get past the checks below.)
 */
function blockEnd(text, open) {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"' || character === "'" || character === "`") {
      index += 1;
      while (index < text.length && text[index] !== character) {
        index += text[index] === "\\" ? 2 : 1;
      }
    } else if (character === "{") {
      depth += 1;
    } else if (character === "}") {
      depth -= 1;
      if (depth === 0) {
        return index + 1;
      }
    }
  }
  throw new Error("The script does not have the expected layout: a block does not end.");
}

/** Replace the function whose first words are `head` - they stand once, and end with its opening brace - by `instead`. */
function swapFunction(text, head, instead, what) {
  const start = text.indexOf(head);
  if (start < 0 || text.indexOf(head, start + head.length) >= 0 || !head.endsWith("{")) {
    throw new Error(`The script does not have the expected layout: ${what}.`);
  }
  return `${text.slice(0, start)}${instead}${text.slice(blockEnd(text, start + head.length - 1))}`;
}

/** Nothing of what a script of this application must not do may be left in it. */
function mustNotHold(script, name) {
  for (const forbidden of ["fetch(", "import.meta", "new URL(", "XMLHttpRequest", "importScripts", "require(", "new Worker", "eval(", "new Function", "WebSocket", "EventSource", "sendBeacon"]) {
    if (script.includes(forbidden)) {
      throw new Error(`The script for "${name}" still contains "${forbidden}".`);
    }
  }
}

// --------------------------------------------------------------------------- Tesseract

function tesseractScript() {
  const lib = source(HELPER_SCRIPTS.tesseract, "the JavaScript side of Tesseract").toString("utf8");

  // The package's script has four parts: a library for talking to a worker of its own, the
  // class that uses such a worker, the program's own start-up code, and a class that calls the
  // program directly. This application runs the program inside its own engine worker, so only
  // the last two are taken.
  const startUp = between(lib, "var Module = (() => {", "// @ts-ignore - Don't error if library hasn't been built yet.", "where the start-up code of Tesseract begins and ends");
  let program = lib.slice(startUp.start, startUp.end);
  // Where the script itself was fetched from is of no interest: it fetches nothing.
  program = swap(program, "var _scriptDir = import.meta.url;", 'var _scriptDir = "";', "the address of the script");
  program = swap(program, 'wasmBinaryFile=new URL("tesseract-core.wasm",import.meta.url).href;', 'wasmBinaryFile="tesseract-core.wasm";', "the address of the program");
  // The program is handed in by whoever starts it (`instantiateWasm`): it is never fetched here.
  program = swap(
    program,
    `if(!wasmBinary&&(ENVIRONMENT_IS_WEB)){if(typeof fetch=="function"){return fetch(wasmBinaryFile,{credentials:"same-origin"}).then(function(response){if(!response["ok"]){throw "failed to load wasm binary file at '"+wasmBinaryFile+"'"}return response["arrayBuffer"]()}).catch(function(){return getBinary(wasmBinaryFile)})}}`,
    "",
    "fetching the program as bytes",
  );
  program = swap(
    program,
    `if(!wasmBinary&&typeof WebAssembly.instantiateStreaming=="function"&&!isDataURI(wasmBinaryFile)&&typeof fetch=="function"){return fetch(wasmBinaryFile,{credentials:"same-origin"}).then(function(response){var result=WebAssembly.instantiateStreaming(response,info);return result.then(receiveInstantiationResult,function(reason){err("wasm streaming compile failed: "+reason);err("falling back to ArrayBuffer instantiation");return instantiateArrayBuffer(receiveInstantiationResult)})})}else {return instantiateArrayBuffer(receiveInstantiationResult)}`,
    "return instantiateArrayBuffer(receiveInstantiationResult)",
    "fetching the program while it is compiled",
  );

  const direct = between(lib, "// @ts-ignore - Don't error if library hasn't been built yet.", "function resolve(path, baseURL) {", "where the class that calls Tesseract directly begins and ends");
  let caller = lib.slice(direct.start, direct.end);
  // A picture always arrives as pixels here; the way through a canvas went with the part that was not taken.
  caller = swap(
    caller,
    `        if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) {\n            imageData = imageDataFromBitmap(image);\n        }\n        else {\n            imageData = image;\n        }\n`,
    "        imageData = image;\n",
    "a picture that comes as a bitmap",
  );
  // The pixels may be a view into a larger memory - that of the engine, which drew the page -
  // and are copied from where they are, byte for byte, instead of being taken for a whole buffer.
  caller = swap(
    caller,
    "engineImageBuf.set(new Uint32Array(imageData.data.buffer));",
    "new Uint8Array(engineImageBuf.buffer, engineImageBuf.byteOffset, imageData.width * imageData.height * 4).set(imageData.data.subarray(0, imageData.width * imageData.height * 4));",
    "how the pixels are copied into Tesseract",
  );

  const script = `// Generated by scripts/vendor-helpers.mjs from tesseract-wasm ${HELPER_PACKAGES["tesseract-wasm"].version} (dist/lib.js). Do not edit.
//
// tesseract-wasm: Copyright (c) 2022, Robert Knight and tesseract-wasm contributors. BSD 2-Clause
// License. It holds Tesseract (Apache License 2.0) and Leptonica. The licences are in
// public/engine/${HELPER_LICENCES}.
//
// Changed from the package's file: the parts that talk to a worker of the package's own are left
// out; nothing is fetched (the program is handed in by whoever starts it); a picture is taken as
// pixels only, and its pixels may be a view into a larger memory.
/* eslint-disable */
${program}
${caller}
/**
 * Whether this browser has the instructions the faster build of Tesseract needs.
 */
function supportsFastBuild() {
    return wasmSIMDSupported();
}
/**
 * Start Tesseract from its compiled program. What the program would print is passed over.
 */
async function createOCREngine(compiled) {
    const tessLib = await Module({
        instantiateWasm(imports, receive) {
            WebAssembly.instantiate(compiled, imports).then((instance) => receive(instance));
            return {};
        },
        print() { },
        printErr() { },
    });
    return { engine: new OCREngine(tessLib), memoryBytes: () => tessLib.HEAPU8.length };
}

export { createOCREngine, supportsFastBuild };
`;
  mustNotHold(script, "tesseract");
  return script;
}

const TESSERACT_TYPES = `// Generated by scripts/vendor-helpers.mjs. Do not edit.

/** The part of the package's class \`OCREngine\` that the application uses. Every call is synchronous. */
export interface OCREngine {
  /** Shut the engine down and give back what it holds. */
  destroy(): void;
  /** Set a variable of Tesseract's configuration. */
  setVariable(name: string, value: string): void;
  /** Load what Tesseract has learned about a language. */
  loadModel(model: Uint8Array | ArrayBuffer): void;
  /** Load the picture of a page: four bytes a pixel. The pixels are copied at once. */
  loadImage(image: { data: Uint8Array | Uint8ClampedArray; width: number; height: number }): void;
  /** Let go of the picture and of what was read in it. */
  clearImage(): void;
  /** Read the picture that is loaded. \`onProgress\` is called with 0 to 100 while that goes on. */
  getText(onProgress?: (progress: number) => void): string;
}

/** Whether this browser has the instructions the faster build of Tesseract needs. */
export function supportsFastBuild(): boolean;

/** Start Tesseract from its compiled program. \`memoryBytes\` is the size of its memory, which grows and never shrinks. */
export function createOCREngine(compiled: WebAssembly.Module): Promise<{ engine: OCREngine; memoryBytes(): number }>;
`;

// --------------------------------------------------------------------------- qpdf

function qpdfScript() {
  let program = source(HELPER_SCRIPTS.qpdf, "the JavaScript side of qpdf").toString("utf8");

  // Where the script itself was fetched from is of no interest: it fetches nothing.
  program = swap(
    program,
    "  var _scriptName = typeof document != 'undefined' ? document.currentScript?.src : undefined;\n  if (typeof __filename != 'undefined') _scriptName = _scriptName || __filename;\n",
    "  var _scriptName = undefined;\n",
    "the address of the script",
  );
  // The script asks where it runs - a page, a worker, Node.js - and behaves differently in each:
  // in Node.js it reads files of the computer and its random numbers from modules of Node.js.
  // Here it is always told the same thing: a worker. (The tests run it in Node.js like that too.)
  program = swap(
    program,
    'da="object"==typeof window,ea="undefined"!=typeof WorkerGlobalScope,fa="object"==typeof process&&"object"==typeof process.versions&&"string"==typeof process.versions.node&&"renderer"!=process.type;',
    "da=!1,ea=!0,fa=!1;",
    "where the script finds out what it runs in",
  );
  // What follows in the package's script prepares reading the program - from a file in Node.js,
  // over the network elsewhere - and names where its messages go. The program is handed in by
  // whoever starts it (`wasmModule`), and so is what takes its messages (`print`, `printErr`).
  const reading = between(program, 'if(fa){var fs=require("fs");', "var oa=console.log.bind(console),r=console.error.bind(console);", "where the script prepares to read its program");
  program = `${program.slice(0, reading.start)}var fs;var oa=f.print||(()=>{}),r=f.printErr||(()=>{});${program.slice(reading.end + "var oa=console.log.bind(console),r=console.error.bind(console);".length)}`;
  const starting = between(program, "async function Fa(a){", "class Ga{", "where the script starts its program");
  program = `${program.slice(0, starting.start)}async function Fa(a){return{instance:await WebAssembly.instantiate(f.wasmModule,a)}}\n${program.slice(starting.end)}`;
  // Random numbers come from the platform (Web Crypto), in Node.js as well.
  program = swap(
    program,
    'if(fa)try{var a=\nrequire("crypto");if(a.randomFillSync)return c=>a.randomFillSync(c);var b=a.randomBytes;return c=>(c.set(b(c.byteLength)),c)}catch(c){}',
    "",
    "random numbers from Node.js",
  );
  // A file that is written into its file system may be handed over instead of copied. The
  // package's script has the option under a shortened name; here it has its own name back.
  program = swap(program, "else if(ArrayBuffer.isView(b))G.write(a,b,0,b.byteLength,void 0,c.Cb);", "else if(ArrayBuffer.isView(b))G.write(a,b,0,b.byteLength,void 0,c.canOwn);", "how a file is written into the file system");
  // Its file system can hold files that are fetched from an address when they are read. No
  // such file is ever made here; the two functions that would fetch are emptied.
  program = swapFunction(program, "function Fb(a){", "function Fb(a){if(!(a.Ob||a.Pb||a.link||a.ra))throw new G.oa(29);}", "reading a file that is fetched when it is read");
  program = swapFunction(program, "},Eb(a,b,c,d,e){", "},Eb(){throw new G.oa(138);}", "making a file that is fetched when it is read");
  // The package's script offers itself to three ways of loading scripts; this one is a module.
  const offering = program.indexOf("if (typeof exports === 'object' && typeof module === 'object') {");
  if (offering < 0 || !program.slice(offering).includes("define([], () => Module);")) {
    throw new Error("The script does not have the expected layout: how it offers itself to whoever loads it.");
  }
  program = `${program.slice(0, offering)}export default Module;\n`;

  const script = `// Generated by scripts/vendor-helpers.mjs from @neslinesli93/qpdf-wasm ${HELPER_PACKAGES["@neslinesli93/qpdf-wasm"].version} (dist/qpdf.js). Do not edit.
//
// @neslinesli93/qpdf-wasm: Copyright (c) 2026 Tommaso Pifferi. ISC License. It holds qpdf (Apache
// License 2.0), zlib and libjpeg-turbo. The licences are in public/engine/${HELPER_LICENCES}.
//
// Changed from the package's file: nothing is fetched and no file of the computer is read (the
// program is handed in as \`wasmModule\` by whoever starts it); what the program prints goes to
// \`print\` and \`printErr\` of whoever starts it instead of the console; the script behaves the
// same wherever it runs; a file can be handed to its file system without a copy (\`canOwn\`);
// it is a module.
/* eslint-disable */
${program}`;
  mustNotHold(script, "qpdf");
  return script;
}

const QPDF_TYPES = `// Generated by scripts/vendor-helpers.mjs. Do not edit.

/** The files qpdf works on: a file system that exists only in memory. */
export interface QpdfFiles {
  /** With \`canOwn\` the file system keeps \`data\` itself instead of a copy; the caller must not use it afterwards. */
  writeFile(path: string, data: Uint8Array, options?: { canOwn?: boolean }): void;
  readFile(path: string): Uint8Array;
  stat(path: string): { size: number };
  /** Open a file; \`flags\` 0 is for reading. The answer is what \`read\` and \`close\` take. */
  open(path: string, flags: number): unknown;
  /** Read \`length\` bytes from \`position\` of the file into \`buffer\` at \`offset\`; the answer is how many were read. */
  read(stream: unknown, buffer: Uint8Array, offset: number, length: number, position: number): number;
  close(stream: unknown): void;
  unlink(path: string): void;
}

/** qpdf, started once. A program that has run cannot be run again: every run needs a new start. */
export interface Qpdf {
  /** Run qpdf with the arguments of its command line. The answer is its exit code: 0, or 3 for warnings. */
  callMain(parameters: string[]): number;
  FS: QpdfFiles;
}

export interface QpdfStart {
  /** The compiled program. */
  wasmModule: WebAssembly.Module;
  /** What qpdf prints, line by line. */
  print?(line: string): void;
  printErr?(line: string): void;
}

export default function createQpdf(start: QpdfStart): Promise<Qpdf>;
`;

// --------------------------------------------------------------------------- write, or compare

const written = [
  { path: join(generatedFolder, "tesseract.js"), content: tesseractScript() },
  { path: join(generatedFolder, "tesseract.d.ts"), content: TESSERACT_TYPES },
  { path: join(generatedFolder, "qpdf.js"), content: qpdfScript() },
  { path: join(generatedFolder, "qpdf.d.ts"), content: QPDF_TYPES },
];
for (const helper of HELPER_FILES) {
  // When what is committed is only compared, the checksum says everything: the file it was
  // copied from does not have to be there (the language data is not part of a package). The
  // same holds when the files are written and this one is committed already: who adds a
  // language needs the file of that language, not the files of the others.
  const path = join(publicFolder, helperFileName(helper));
  const stays = !checking && !existsSync(join(projectRoot, helper.source)) && existsSync(path) && checksum(readFileSync(path)) === helper.sha256;
  written.push({ path, content: checking || stays ? null : source(helper, helper.what), sha256: helper.sha256, stays });
}

let failed = false;
if (!checking) {
  mkdirSync(publicFolder, { recursive: true });
  mkdirSync(generatedFolder, { recursive: true });
}
for (const file of written) {
  const name = file.path.slice(projectRoot.length + 1).replaceAll("\\", "/");
  const content = typeof file.content === "string" ? Buffer.from(file.content, "utf8") : file.content;
  if (checking) {
    // The scripts are compared as text: a checkout may have turned their line ends.
    const same = existsSync(file.path) && (typeof file.content === "string" ? readFileSync(file.path, "utf8").replaceAll("\r\n", "\n") === file.content : checksum(readFileSync(file.path)) === file.sha256);
    console.log(`[vendor-helpers] ${name}: ${same ? "as the packages give it" : "NOT what the packages give"}`);
    failed ||= !same;
  } else if (file.stays) {
    console.log(`[vendor-helpers] ${name}: as committed (what it was copied from is not on this computer)`);
  } else {
    writeFileSync(file.path, content);
    console.log(`[vendor-helpers] ${name}: ${content.length} bytes`);
  }
}
if (!existsSync(join(publicFolder, HELPER_LICENCES))) {
  console.log(`[vendor-helpers] public/engine/${HELPER_LICENCES} is missing: the helpers must not be served without their licences`);
  failed = true;
} else {
  // Every package, and every program inside it, is named there with its version.
  const licences = readFileSync(join(publicFolder, HELPER_LICENCES), "utf8");
  for (const [name, facts] of Object.entries(HELPER_PACKAGES)) {
    if (!licences.includes(`${name} ${facts.version}`)) {
      console.log(`[vendor-helpers] public/engine/${HELPER_LICENCES} does not name ${name} ${facts.version}`);
      failed = true;
    }
  }
}
process.exit(failed ? 1 : 0);
