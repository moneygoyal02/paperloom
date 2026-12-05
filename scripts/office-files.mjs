// What the Office module is published as, shared by the script that builds it
// (scripts/build-office.mjs) and the one that records and checks every engine file
// (scripts/build-engine.mjs). See docs/17-phase-4-plan.md, section 4.2.
//
// Two files, each fetched by a task of the three Office tools and by nothing else:
//
//   public/engine/office-<checksum>.bin         the module, compressed
//   public/engine/office-fonts-<checksum>.bin   the 20 font files that stand in for the fonts
//                                               Office documents ask for most, compressed
//
// A file is "parts": pieces that are compressed with Brotli each for itself and written one after
// the other. Which piece is how long is in the record (local-engine/office/published.json) and in
// the manifest of the build; the file itself has no header. The module is cut into parts of
// 16 MiB, and a font is a part of its own. A worker unpacks a part piece by piece into its place
// (src/engine/office.ts), so what the decoder keeps of the browser's memory is a part as it
// arrived and the window it was compressed with - which is why that window is small (see
// `WINDOW_BITS`). The ending is `.bin` on purpose: a host that sees `.br` might answer with
// "Content-Encoding: br", and the browser would then hand the worker something else than the
// file that was checked.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, brotliDecompressSync, constants as zlib } from "node:zlib";

/** The record of what was published, written by scripts/build-office.mjs and committed. */
export const OFFICE_RECORD = join("local-engine", "office", "published.json");
/** The packages from other authors in the Office module, with their licence texts. */
export const OFFICE_LICENCES = "OFFICE-LICENSES.txt";
/** A part of the module is at most this long before it is compressed. */
export const PART_BYTES = 16 * 1024 * 1024;
/**
 * The window the parts are compressed with: 4 MiB. A decoder holds a window for as long as it
 * lives, and the memory of a WebAssembly module never shrinks. With the largest window Brotli
 * has (16 MiB) the module was 43 kB smaller, a third of a percent; smaller parts cost far more
 * (parts of 4 MiB: 4.3 percent) - measured on the module of step 4a.
 */
export const WINDOW_BITS = 22;

/**
 * What a visitor fetches for the module, in bytes: where it should stay, and what a build must
 * not exceed. The module is the largest file of the site by far; the limit is not raised to make
 * a build pass (as for the engine's modules: scripts/build-engine.mjs).
 */
export const MODULE_BUDGET = { targetBytes: 12_800_000, limitBytes: 13_500_000 };
/** No file of the site may be larger than this: what a static host such as Cloudflare Pages takes. */
export const LARGEST_FILE_BYTES = 25 * 1024 * 1024;

/**
 * The font files that stand in for the fonts of Office documents, as LibreOffice 26.8 ships
 * them: Liberation Sans, Serif and Mono 2.1.5 (SIL Open Font License 1.1) for Arial, Times New
 * Roman and Courier New, Carlito 1.103 (SIL Open Font License 1.1) for Calibri and Caladea 1.002
 * (Apache License 2.0) for Cambria. Their licences are in public/engine/FONT-LICENSES.txt.
 * The order is the order they are handed to the converter in.
 */
export const OFFICE_FONTS = [
  { name: "Caladea-Bold.ttf", bytes: 58892, sha256: "74eda4fc5ffba0d8dc4aa76d41499f5ab76168d9ed6141c6417064c6244db9b6" },
  { name: "Caladea-BoldItalic.ttf", bytes: 61828, sha256: "f47a35ad6cd0efa9914d93f9d03c93e30c55da43674bccfabac73b3c0d522c01" },
  { name: "Caladea-Italic.ttf", bytes: 61860, sha256: "9c968bf60ba1e851cdfea77c71e3540c57792f77482dd241acc29d1425569c4e" },
  { name: "Caladea-Regular.ttf", bytes: 58964, sha256: "d2f6cad33f191e65b68bd74e6d4f7708080a41b32db635866109df3090265d91" },
  { name: "Carlito-Bold.ttf", bytes: 690516, sha256: "0f62ab34ad5d079a0a28fac01bcf7c7a724a4db4d6cb99cab9cabff382fbb80f" },
  { name: "Carlito-BoldItalic.ttf", bytes: 816716, sha256: "380764b6898d7b73ceae6384b2958b196d2a0428962ef3adf138d27947228666" },
  { name: "Carlito-Italic.ttf", bytes: 623416, sha256: "718a0663864d37a4868220a19b9668a5fe10a46197f6df367b4c2c30c04c026c" },
  { name: "Carlito-Regular.ttf", bytes: 635996, sha256: "b4ff23ba370cc95a3c349336b73f9c28514a1371210f89832efc85c4b1ea7131" },
  { name: "LiberationMono-Bold.ttf", bytes: 307996, sha256: "bd62a0672d0b9b6710b01df434c80ad54fa5f0835207eb7b17b7a761463067bb" },
  { name: "LiberationMono-BoldItalic.ttf", bytes: 284068, sha256: "79451f3c09fe25116098853b7a2ca6e2436220ccc11af022979adbcf195be130" },
  { name: "LiberationMono-Italic.ttf", bytes: 281536, sha256: "605c01c711b44480a7508d349dfbf3264e81fa43d69e61cfa7d10b86e764c4d1" },
  { name: "LiberationMono-Regular.ttf", bytes: 319508, sha256: "f2b83c763e8afd21709333370bed4774337fae82267937e2b5aea7e2fbd922c1" },
  { name: "LiberationSans-Bold.ttf", bytes: 414456, sha256: "788abee4c806d660e8aee46689dd8540cd4bb98da03dcc9d171ce3efd99a9173" },
  { name: "LiberationSans-BoldItalic.ttf", bytes: 408996, sha256: "698da70fc191cc5f33ad4d6d3fe830fe4624b898ea2e3169955928b7c491f1ee" },
  { name: "LiberationSans-Italic.ttf", bytes: 415816, sha256: "e5bae5c4cde31f22142753855f4f8fb86da6ff39955ed3c0a11248b0d16948b0" },
  { name: "LiberationSans-Regular.ttf", bytes: 410712, sha256: "76d04c18ea243f426b7de1f3ad208e927008f961dc5945e5aad352d0dfde8ee8" },
  { name: "LiberationSerif-Bold.ttf", bytes: 370096, sha256: "d754ba427cfe0bca54ae052384baa8f842da5bd6550ad4da024ac441e7a7d5ce" },
  { name: "LiberationSerif-BoldItalic.ttf", bytes: 376772, sha256: "f17db8af71e24d2066b587546021d4f0b296be389512b658dec3c09affeb11a7" },
  { name: "LiberationSerif-Italic.ttf", bytes: 375632, sha256: "0e3dea9f8d613e006ccfa62201f33e265d19167bd0907725c3e145368b04fc2e" },
  { name: "LiberationSerif-Regular.ttf", bytes: 393576, sha256: "058ea80864aef09a23f45cbec2bb5400bc3dfbdea01c3f10538a21fcb497fb74" },
];

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const compress = promisify(brotliCompress);

/** Compress pieces, each for itself, and put them one after the other. */
export async function packParts(pieces) {
  const packed = await Promise.all(
    pieces.map((piece) =>
      compress(piece, {
        params: { [zlib.BROTLI_PARAM_QUALITY]: 11, [zlib.BROTLI_PARAM_LGWIN]: WINDOW_BITS, [zlib.BROTLI_PARAM_SIZE_HINT]: piece.length },
      }),
    ),
  );
  return {
    file: Buffer.concat(packed),
    parts: packed.map((part, index) => ({ bytes: part.length, unpackedBytes: pieces[index].length })),
  };
}

/** The pieces of a file of parts, decoded. Fails where a part is not what its record says. */
export function unpackParts(file, parts) {
  const pieces = [];
  let offset = 0;
  for (const part of parts) {
    const piece = brotliDecompressSync(file.subarray(offset, offset + part.bytes));
    if (piece.length !== part.unpackedBytes) {
      throw new Error(`a part decodes to ${piece.length} bytes instead of ${part.unpackedBytes}`);
    }
    pieces.push(piece);
    offset += part.bytes;
  }
  if (offset !== file.length) {
    throw new Error(`the parts are ${offset} bytes together, the file has ${file.length}`);
  }
  return pieces;
}

/** A buffer cut into pieces of at most `PART_BYTES`. */
export function inParts(bytes) {
  const pieces = [];
  for (let offset = 0; offset < bytes.length; offset += PART_BYTES) {
    pieces.push(bytes.subarray(offset, Math.min(bytes.length, offset + PART_BYTES)));
  }
  return pieces;
}

/** What the manifest says of a published file besides its parts. */
export function described(name, file) {
  const checksum = sha256(file);
  return {
    file: `${name}-${checksum.slice(0, 16)}.bin`,
    bytes: file.length,
    sha256: checksum,
    // For the browser's own check of what it fetched (Subresource Integrity).
    integrity: `sha256-${createHash("sha256").update(file).digest("base64")}`,
  };
}

/** The record of what was published, or null where nothing was. */
export function readOfficeRecord(projectRoot) {
  const path = join(projectRoot, OFFICE_RECORD);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
}

/**
 * Compare the two published files with their record: each is there, hashes to what the record
 * says, and decodes to what it should hold - the module to the bytes that were built, the fonts
 * to the 20 files this script knows by their checksums. Returns the problems found, as sentences.
 */
export function checkOfficeFiles(projectRoot, record) {
  const problems = [];
  const folder = join(projectRoot, "public", "engine");
  for (const kind of ["module", "fonts"]) {
    const entry = record?.[kind];
    if (!entry) {
      problems.push(`the record names no ${kind}`);
      continue;
    }
    const path = join(folder, entry.file);
    if (!existsSync(path)) {
      problems.push(`public/engine/${entry.file} is missing`);
      continue;
    }
    const file = readFileSync(path);
    const checksum = sha256(file);
    if (checksum !== entry.sha256 || file.length !== entry.bytes) {
      problems.push(`public/engine/${entry.file} is not the file of the record (its checksum is ${checksum})`);
      continue;
    }
    if (!entry.file.includes(checksum.slice(0, 16))) {
      problems.push(`the name of ${entry.file} does not carry its checksum`);
    }
    if (file.length > LARGEST_FILE_BYTES) {
      problems.push(`${entry.file} has ${file.length} bytes, more than a static host takes (${LARGEST_FILE_BYTES})`);
    }
    let pieces;
    try {
      pieces = unpackParts(file, entry.parts);
    } catch (error) {
      problems.push(`${entry.file}: ${error.message}`);
      continue;
    }
    if (kind === "module") {
      const whole = Buffer.concat(pieces);
      if (sha256(whole) !== entry.unpackedSha256 || whole.length !== entry.unpackedBytes) {
        problems.push(`${entry.file} does not decode to the module of the record`);
      }
      if (file.length > MODULE_BUDGET.limitBytes) {
        problems.push(`${entry.file} has ${file.length} bytes, above the limit of ${MODULE_BUDGET.limitBytes}`);
      }
    } else {
      if (pieces.length !== OFFICE_FONTS.length) {
        problems.push(`${entry.file} holds ${pieces.length} fonts instead of ${OFFICE_FONTS.length}`);
        continue;
      }
      OFFICE_FONTS.forEach((font, index) => {
        if (entry.parts[index].name !== font.name || sha256(pieces[index]) !== font.sha256) {
          problems.push(`part ${index + 1} of ${entry.file} is not ${font.name} as this build knows it`);
        }
      });
    }
  }
  return problems;
}
