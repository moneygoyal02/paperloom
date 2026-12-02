// Writes two small PDF files whose streams are compressed with Brotli, for the engine check.
//
//   node scripts/make-brotli-samples.mjs <folder>
//
// PDF 2.0 allows the filter /BrotliDecode, and next to no program writes it yet - so the samples
// are put together here by hand. The local engine keeps its Brotli decoder in a module of its own
// that is fetched when a file needs it; these two files are what makes the check need it.
//
//   brotli-content.pdf   what the page draws is compressed with Brotli. Most tools never look at
//                        that and pass the file on without the decoder; Repair PDF looks.
//   brotli-objects.pdf   the catalog, the page tree and the page themselves are in an object
//                        stream compressed with Brotli: nothing can be done with the file
//                        without the decoder.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants as zlib, deflateSync } from "node:zlib";

const brotli = (bytes) => brotliCompressSync(bytes, { params: { [zlib.BROTLI_PARAM_QUALITY]: 11, [zlib.BROTLI_PARAM_SIZE_HINT]: bytes.length } });
const latin = (text) => Buffer.from(text, "latin1");

function drawing(title) {
  const lines = ["BT", "/F1 24 Tf", "72 760 Td", `(${title}) Tj`, "/F1 11 Tf", "0 -28 Td"];
  for (let line = 1; line <= 12; line += 1) {
    lines.push(`(Line ${line}: the quick brown fox jumps over the lazy dog.) Tj`, "0 -16 Td");
  }
  lines.push("ET");
  return latin(lines.join("\n"));
}

const FONT = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";

/** A file with a classic cross-reference table. `objects` are the bodies of objects 1, 2, 3 ... */
function classicFile(objects) {
  const parts = [latin("%PDF-2.0\n%\xE2\xE3\xCF\xD3\n")];
  const offsets = [];
  let position = parts[0].length;
  objects.forEach((body, index) => {
    offsets.push(position);
    const piece = Buffer.concat([latin(`${index + 1} 0 obj\n`), body, latin("\nendobj\n")]);
    parts.push(piece);
    position += piece.length;
  });
  const table = [`xref\n0 ${objects.length + 1}\n`, "0000000000 65535 f \n", ...offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)];
  parts.push(latin(`${table.join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${position}\n%%EOF\n`));
  return Buffer.concat(parts);
}

function stream(dictionary, data) {
  return Buffer.concat([latin(`<< ${dictionary} /Length ${data.length} >>\nstream\n`), data, latin("\nendstream")]);
}

function contentSample() {
  return classicFile([
    latin("<< /Type /Catalog /Pages 2 0 R >>"),
    latin("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    latin("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>"),
    latin(FONT),
    stream("/Filter /BrotliDecode", brotli(drawing("Brotli content"))),
  ]);
}

function objectsSample() {
  // Objects 1 to 4 live inside object 6, an object stream; object 7 is the cross-reference stream.
  const inside = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    FONT,
  ];
  let body = "";
  const pairs = [];
  inside.forEach((text, index) => {
    pairs.push(`${index + 1} ${body.length}`);
    body += `${text}\n`;
  });
  const header = `${pairs.join(" ")}\n`;
  const packed = brotli(latin(header + body));

  const parts = [latin("%PDF-2.0\n%\xE2\xE3\xCF\xD3\n")];
  let position = parts[0].length;
  const offsets = {};
  const add = (number, bodyBytes) => {
    offsets[number] = position;
    const piece = Buffer.concat([latin(`${number} 0 obj\n`), bodyBytes, latin("\nendobj\n")]);
    parts.push(piece);
    position += piece.length;
  };
  add(5, stream("/Filter /FlateDecode", deflateSync(drawing("Brotli objects"), { level: 9 })));
  add(6, stream(`/Type /ObjStm /N ${inside.length} /First ${header.length} /Filter /BrotliDecode`, packed));

  // One entry for each object 0 to 7: a type, four bytes of position, two bytes of index.
  const entry = (type, field, last) => Buffer.from([type, (field >>> 24) & 255, (field >>> 16) & 255, (field >>> 8) & 255, field & 255, (last >>> 8) & 255, last & 255]);
  const start = position;
  const entries = Buffer.concat([
    entry(0, 0, 65535),
    entry(2, 6, 0),
    entry(2, 6, 1),
    entry(2, 6, 2),
    entry(2, 6, 3),
    entry(1, offsets[5], 0),
    entry(1, offsets[6], 0),
    entry(1, start, 0),
  ]);
  add(7, stream("/Type /XRef /Size 8 /W [1 4 2] /Root 1 0 R", entries));
  parts.push(latin(`startxref\n${start}\n%%EOF\n`));
  return Buffer.concat(parts);
}

export const BROTLI_SAMPLES = { "brotli-content.pdf": contentSample, "brotli-objects.pdf": objectsSample };

export function writeBrotliSamples(folder, names = Object.keys(BROTLI_SAMPLES)) {
  mkdirSync(folder, { recursive: true });
  for (const name of names) {
    writeFileSync(join(folder, name), BROTLI_SAMPLES[name]());
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll("\\", "/").split("/").pop())) {
  const folder = process.argv[2];
  if (!folder) {
    console.error("Usage: node scripts/make-brotli-samples.mjs <folder>");
    process.exit(1);
  }
  writeBrotliSamples(folder);
  console.log(`[brotli-samples] ${Object.keys(BROTLI_SAMPLES).join(", ")} written to ${folder}`);
}
