// Copies the PDF.js worker (and its supporting assets) out of node_modules into
// public/pdfjs so the browser always loads a worker that matches the installed
// pdfjs-dist version. `npm run dev` and `npm run build` run it first (install scripts are off, see .npmrc).
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const pdfjsRoot = join(projectRoot, "node_modules", "pdfjs-dist");
const targetRoot = join(projectRoot, "public", "pdfjs");

if (!existsSync(pdfjsRoot)) {
  console.warn("[copy-pdf-worker] pdfjs-dist is not installed yet; skipping.");
  process.exit(0);
}

mkdirSync(targetRoot, { recursive: true });

// The legacy build of the worker matches the legacy build of the library used in src/components/pdf/pdfjs.ts.
const filesToCopy = [["legacy/build/pdf.worker.min.mjs", "pdf.worker.min.mjs"]];
for (const [source, target] of filesToCopy) {
  cpSync(join(pdfjsRoot, source), join(targetRoot, target));
}

// Character maps, standard fonts and wasm decoders are needed to render PDFs
// that rely on non-embedded fonts or JPEG 2000 / JBIG2 images.
for (const assetDirectory of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
  const sourceDirectory = join(pdfjsRoot, assetDirectory);
  if (existsSync(sourceDirectory)) {
    cpSync(sourceDirectory, join(targetRoot, assetDirectory), { recursive: true });
  }
}

console.log("[copy-pdf-worker] PDF.js worker assets copied to public/pdfjs");
