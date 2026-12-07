// The helpers from other authors that the application serves next to its own engine: what they
// are, where they come from and what they must hash to. Read by scripts/vendor-helpers.mjs,
// which brings them into the application, and by scripts/build-engine.mjs, which records them in
// the manifest.
//
// The engine itself is this project's Rust code. Two things it does not do itself, by decision
// (docs/08-local-processing-plan.md): recognising the text of scanned pages, which is the work of
// Tesseract, and arranging a PDF for fast web view, which is the work of qpdf. Both are programs
// in C++, compiled to WebAssembly by the packages named here. A visitor's browser fetches one of
// them only when a job needs it - never with a page, and never for any other job.

/** The packages the helpers are taken from, at exactly these versions (package.json pins them). */
export const HELPER_PACKAGES = {
  "tesseract-wasm": {
    version: "0.11.0",
    holds: "Tesseract 5.3.0 and Leptonica, compiled to WebAssembly, with a JavaScript interface",
    licence: "BSD-2-Clause (the package), Apache-2.0 (Tesseract), Leptonica licence",
    from: "https://github.com/robertknight/tesseract-wasm",
  },
  "@neslinesli93/qpdf-wasm": {
    version: "0.3.1",
    holds: "qpdf 12.2.0 with zlib and libjpeg-turbo 2.1.1, compiled to WebAssembly",
    licence: "ISC (the package), Apache-2.0 (qpdf), zlib licence, IJG and BSD-3-Clause (libjpeg-turbo)",
    from: "https://github.com/neslinesli93/qpdf-wasm",
  },
};

/**
 * The files a browser fetches, each under a name that carries its checksum. `source` is where
 * scripts/vendor-helpers.mjs copies the file from; the file is served unchanged.
 *
 * A file with `language` is what Tesseract has learned about one language (a `.traineddata`
 * file of https://github.com/tesseract-ocr/tessdata_fast). The first of them is the language of
 * a job that names none. To add a language:
 *
 *   1. put its file on this computer, for German for example:
 *      `curl -L -o local-engine/tessdata/deu.traineddata https://github.com/tesseract-ocr/tessdata_fast/raw/main/deu.traineddata`
 *      (the folder is not committed; any other place will do: `source` names it);
 *   2. add an entry here - the name `tesseract-<code>`, the file, its SHA-256 checksum, the
 *      code Tesseract knows the language by and its name for a visitor;
 *   3. run `npm run build:helpers`, which copies the file to public/engine under a name that
 *      carries its checksum and records it in the manifest of the engine.
 *
 * Nothing else has to change: the manifest lists the languages, the page offers them where there
 * is more than one, and the worker fetches the file of the language a job asks for
 * (src/engine/languages.ts). The engine is not built again - no Rust is needed, and its modules
 * stay the files they were: it hands the picture of a page to whatever reader it is given.
 * docs/04-deployment.md, section 8, says what else is to be looked at (the licence note, the
 * size a visitor fetches, the test that holds which languages a build has).
 */
export const HELPER_FILES = [
  {
    name: "tesseract",
    extension: "wasm",
    source: "node_modules/tesseract-wasm/dist/tesseract-core.wasm",
    sha256: "3822dc6ee83d507f2bd2f83b97a3dd5dabf3ea71a9836d951602c9054615137e",
    what: "Tesseract, for browsers that have the SIMD instructions of WebAssembly (every current one)",
  },
  {
    name: "tesseract-plain",
    extension: "wasm",
    source: "node_modules/tesseract-wasm/dist/tesseract-core-fallback.wasm",
    sha256: "94d9ce820d31a75814d0b4e5d099405b8738b11633bcef8c0d078a53b2b1ded2",
    what: "Tesseract, for browsers without those instructions",
  },
  {
    name: "tesseract-eng",
    extension: "traineddata",
    // Not from a package: the file `eng.traineddata` of https://github.com/tesseract-ocr/tessdata_fast
    // (Apache-2.0), as it was downloaded. The copy under its checksum name is committed
    // (public/engine), so this file only has to be here when that copy is to be written again.
    source: "local-engine/tessdata/eng.traineddata",
    sha256: "7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2",
    what: "what Tesseract has learned about English text (tessdata_fast)",
    language: { code: "eng", name: "English" },
  },
  {
    name: "qpdf",
    extension: "wasm",
    source: "node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm",
    sha256: "69a17eecb26ef73e6b853487500802b18523c7b453382de0063bb2d387edb6bd",
    what: "qpdf",
  },
];

/** The JavaScript sides of the two programs, as their packages ship them. */
export const HELPER_SCRIPTS = {
  tesseract: { source: "node_modules/tesseract-wasm/dist/lib.js", sha256: "ed6b39d775484081affa3d21bf491f705673c2a3fd616b2f7bce9020ed8eba13" },
  qpdf: { source: "node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.js", sha256: "c0e8fe62e0c3385dd8cb5d6b613f74d87a4138a3a3343e2add45a067a14d0884" },
};

/** The licences of the helpers and of what is compiled into them; it has to travel with them. */
export const HELPER_LICENCES = "HELPER-LICENSES.txt";

export function helperFileName(helper) {
  return `${helper.name}-${helper.sha256.slice(0, 16)}.${helper.extension}`;
}
