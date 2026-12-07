/**
 * Word to PDF, Excel to PDF and PowerPoint to PDF (docs/17-phase-4-plan.md, docs/18-phase-4a-verification.md).
 *
 * Their work is done by the Office module, which is run here as a worker runs it: the published
 * file, unpacked with the engine's Brotli decoder, started with its fonts (tests/engine/node-host.ts).
 * What it makes of the documents of the check is compared byte for byte in conformance.test.ts;
 * that its pages show what Microsoft Office prints is measured on a larger set and recorded in
 * docs/verification/phase-4a. This file is about everything around the converter: what is read
 * of a document before it is converted, what is refused and how, what a conversion is estimated
 * to take, and what the result says.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { decodeText, delimiterOf, layoutOf, readCsv, storedArchive, workbookOf } from "../../src/engine/csv";
import { failureOf, installHostReports, knownFailure } from "../../src/engine/failures";
import { ENGINE_MANIFEST } from "../../src/engine/generated/manifest";
import { runJob } from "../../src/engine/jobs";
import { assess, estimatePeakBytes, inputLimits, MEMORY_MODELS, OFFICE_MEMORY, officeBytes, officeCapacity } from "../../src/engine/limits";
import { OFFICE_DOCUMENTS, holdsInWords, paperHere, partDecoder, pdfName, placedInWords, remarkSentences, unpackParts, type PieceReader } from "../../src/engine/office";
import { holdsEncryptedPackage, holdsWideLetters, isOldContainer, isZip, pixelsOf, readPackageFacts } from "../../src/engine/package";
import { EngineError, EngineStopped, OFFICE_TOOLS, isOfficeTool, type JobFile, type JobResult } from "../../src/engine/protocol";
import { FILE_KINDS, acceptAttribute, describeKinds, kindForExtension, olderFormatOf } from "../../src/lib/file-kinds";
import { sniffHead } from "../../src/lib/sniff-content";
import { OFFICE_DOWNLOAD_MB, TOOLS } from "../../src/lib/tools/registry";
import { nodeEngine, sampleFile } from "./node-host";

const MB = 1024 * 1024;
const engine = nodeEngine();

const bytesOf = async (file: JobFile): Promise<Uint8Array> => new Uint8Array(await file.blob.arrayBuffer());
const named = (name: string, bytes: Uint8Array): JobFile => ({ blob: new Blob([bytes as BlobPart]), name });
const code = (thrown: unknown): string | undefined => knownFailure(thrown)?.code;

async function failure(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
    return null;
  } catch (thrown) {
    return thrown;
  }
}

/** The text of a PDF, read by the engine's own module that reads pages. */
async function textOf(result: JobResult, index = 0): Promise<string> {
  const read = await runJob({ tool: "pdf-to-txt", files: [{ blob: result.outputs[index].blob, name: result.outputs[index].name }], options: {}, memoryLimit: 0 }, engine.host);
  return new TextDecoder().decode(await read.outputs[0].blob.arrayBuffer());
}

/** A Word document of the smallest kind, with what stands in its body. */
function wordDocument(body: string): Uint8Array {
  return storedArchive([
    {
      name: "[Content_Types].xml",
      text: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    },
    {
      name: "_rels/.rels",
      text: '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    },
    { name: "word/document.xml", text: `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>` },
  ]);
}

// --------------------------------------------------------------------------- what a document is and holds

test("the three tools and what each of them converts", () => {
  assert.deepEqual([...OFFICE_TOOLS], ["word-to-pdf", "excel-to-pdf", "powerpoint-to-pdf"]);
  assert.deepEqual(Object.keys(OFFICE_DOCUMENTS), [...OFFICE_TOOLS]);
  assert.deepEqual(
    OFFICE_TOOLS.map((tool) => OFFICE_DOCUMENTS[tool].kind),
    ["docx", "xlsx", "pptx"],
  );
  assert.ok(isOfficeTool("excel-to-pdf") && !isOfficeTool("pdf-to-word") && !isOfficeTool("describe-document"));
});

test("an archive is told from the container Office wrote before 2007, and a document under a password from an old one", async () => {
  const old = await bytesOf(sampleFile("old-format.doc"));
  const locked = await bytesOf(sampleFile("under-a-password.xlsx"));
  const document = await bytesOf(sampleFile("word-tables.docx"));
  assert.deepEqual([isZip(old), isOldContainer(old), holdsEncryptedPackage(old)], [false, true, false]);
  assert.deepEqual([isZip(locked), isOldContainer(locked), holdsEncryptedPackage(locked)], [false, true, true]);
  assert.deepEqual([isZip(document), isOldContainer(document)], [true, false]);
  assert.equal(isZip(new TextEncoder().encode("PK is how this text begins")), false);
  assert.equal(isZip(new Uint8Array(0)), false);
});

test("what an archive holds is read without the converter: the kind, the slides, the sheets, the cells, the pictures", async () => {
  const word = await readPackageFacts(await bytesOf(sampleFile("word-tables.docx")));
  assert.deepEqual({ kind: word?.kind, cells: word?.cells, slides: word?.slides, sheets: word?.sheets, pictures: word?.pictures, damagedPart: word?.damagedPart }, { kind: "docx", cells: 27, slides: 0, sheets: 0, pictures: 0, damagedPart: null });
  assert.ok((word?.textBytes ?? 0) > 1000, "the body of a Word document counts as its text");

  const workbook = await readPackageFacts(await bytesOf(sampleFile("excel-sheets.xlsx")));
  // Four sheets, one of them hidden: what is in the archive is counted, whatever is printed.
  assert.deepEqual({ kind: workbook?.kind, sheets: workbook?.sheets, slides: workbook?.slides, damagedPart: workbook?.damagedPart }, { kind: "xlsx", sheets: 4, slides: 0, damagedPart: null });
  assert.ok((workbook?.cells ?? 0) >= 40);

  const deck = await readPackageFacts(await bytesOf(sampleFile("ppt-pictures.pptx")));
  assert.deepEqual({ kind: deck?.kind, slides: deck?.slides, pictures: deck?.pictures, cells: deck?.cells, damagedPart: deck?.damagedPart }, { kind: "pptx", slides: 1, pictures: 3, cells: 0, damagedPart: null });
  assert.equal(deck?.picturePixels, 602_000, "the pixels of the three pictures, read from the beginnings of their files");
  assert.equal(deck?.otherPictureBytes, 0);

  const hidden = await readPackageFacts(await bytesOf(sampleFile("ppt-wide-hidden.pptx")));
  assert.equal(hidden?.slides, 3, "a slide the presentation hides is in the archive all the same");

  // An archive of something else has no kind; a file that is no archive has no facts.
  assert.equal((await readPackageFacts(await bytesOf(sampleFile("an-archive.pptx"))))?.kind, null);
  assert.equal(await readPackageFacts(await bytesOf(sampleFile("old-format.doc"))), null);
  assert.equal(await readPackageFacts(await bytesOf(sampleFile("not-a-workbook.xlsx"))), null);
  // A document that was cut off has no list of its files any more.
  const whole = await bytesOf(sampleFile("word-tables.docx"));
  assert.equal(await readPackageFacts(whole.subarray(0, whole.length >> 1)), null);
});

test("every part is compared with what the archive says of it: a damaged or a missing part is found", async () => {
  // Every document of the check that is to be converted is sound.
  for (const name of ["word-fonts.docx", "word-footnotes.docx", "word-wrapped-picture.docx", "word-chart.docx", "excel-numbers-more.xlsx", "excel-chart.xlsx", "excel-chart-bare.xlsx", "excel-print.xlsx", "ppt-show.ppsx", "ppt-chart.pptx", "east-asian.docx"]) {
    assert.equal((await readPackageFacts(await bytesOf(sampleFile(name))))?.damagedPart, null, name);
  }
  assert.equal((await readPackageFacts(await bytesOf(sampleFile("damaged.docx"))))?.damagedPart, "word/document.xml");
  assert.equal((await readPackageFacts(await bytesOf(sampleFile("sheet-missing.xlsx"))))?.damagedPart, "xl/worksheets/sheet1.xml");

  // A part that is packed, with a few bytes of it changed: it does not unpack, or not to what was recorded.
  const sound = await bytesOf(sampleFile("excel-numbers-more.xlsx"));
  const text = new TextDecoder("latin1").decode(sound);
  const header = text.indexOf("xl/worksheets/sheet1.xml");
  assert.ok(header > 30, "the workbook has its first sheet");
  const spoiled = sound.slice();
  for (let at = header + 80; at < header + 96; at += 1) {
    spoiled[at] ^= 0x5a;
  }
  assert.equal((await readPackageFacts(spoiled))?.damagedPart, "xl/worksheets/sheet1.xml");
  // One byte in a picture is enough.
  const pictures = await bytesOf(sampleFile("ppt-pictures.pptx"));
  const media = new TextDecoder("latin1").decode(pictures).indexOf("ppt/media/");
  const changed = pictures.slice();
  changed[media + 400] ^= 0xff;
  assert.match((await readPackageFacts(changed))?.damagedPart ?? "", /^ppt\/media\//);
});

test("letters of Chinese, Japanese and Korean count where they are text, not where a font is named", async () => {
  assert.equal((await readPackageFacts(await bytesOf(sampleFile("east-asian.docx"))))?.wideText, true);
  assert.equal((await readPackageFacts(await bytesOf(sampleFile("word-fonts.docx"))))?.wideText, false);
  const paragraph = (text: string, font = ""): string => `<w:p><w:r>${font}<w:t>${text}</w:t></w:r></w:p>`;
  // The name of a font for these scripts stands in a tag of nearly every document of Office.
  const namesAFont = wordDocument(paragraph("Plain words.", '<w:rPr><w:rFonts w:eastAsia="ＭＳ 明朝"/></w:rPr>'));
  assert.equal((await readPackageFacts(namesAFont))?.wideText, false);
  for (const text of ["中文", "ひらがな", "カタカナ", "한국어"]) {
    assert.equal((await readPackageFacts(wordDocument(paragraph(`Latin and ${text}.`))))?.wideText, true, text);
    assert.equal(holdsWideLetters(`Latin and ${text}.`), true, text);
  }
  for (const text of ["Ελληνικά", "кириллица", "العربية", "עברית", "ไทย", "naïve café – “quoted” €"]) {
    assert.equal((await readPackageFacts(wordDocument(paragraph(text))))?.wideText, false, text);
    assert.equal(holdsWideLetters(text), false, text);
  }
});

test("the size of a picture is read from the beginning of its file", () => {
  const png = new Uint8Array(24);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x03, 0x20, 0, 0, 0x02, 0x58]);
  assert.equal(pixelsOf(png), 800 * 600);
  const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x40, 0x01, 0xf0, 0x00]);
  assert.equal(pixelsOf(gif), 320 * 240);
  // A JPEG file says its size after the parts that stand before it.
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x04, 0x38, 0x07, 0x80, 0x03]);
  assert.equal(pixelsOf(jpeg), 1080 * 1920);
  assert.equal(pixelsOf(jpeg.subarray(0, 12)), null, "not yet: the part that says it is not whole");
  assert.equal(pixelsOf(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>")), null);
  assert.equal(pixelsOf(new Uint8Array(0)), null);
});

// --------------------------------------------------------------------------- a table of text

test("a table of text is read as the program that wrote it stored it", () => {
  const utf8 = decodeText(new TextEncoder().encode("Zoë;Zürich\n"));
  assert.deepEqual(utf8, { text: "Zoë;Zürich\n", encoding: "utf-8" });
  // With its mark, which is no part of the text.
  assert.deepEqual(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61])), { text: "a", encoding: "utf-8" });
  // The code page of Windows: the euro sign, the dashes and the quotation marks it has where Latin-1 has none.
  const windows = decodeText(new Uint8Array([0x4b, 0xe4, 0x73, 0x65, 0x20, 0x96, 0x20, 0x33, 0x2c, 0x35, 0x30, 0x20, 0x80, 0x20, 0x93, 0x78, 0x94, 0x20, 0x85]));
  assert.deepEqual(windows, { text: "Käse – 3,50 € “x” …", encoding: "windows-1252" });
  // Two bytes a letter, with its mark and without.
  const marked = new Uint8Array([0xff, 0xfe, 0x5a, 0x00, 0x6f, 0x00, 0xeb, 0x00]);
  assert.deepEqual(decodeText(marked), { text: "Zoë", encoding: "utf-16le" });
  const unmarked = new Uint8Array(Array.from("Name,City\r\nAda,London\r\n", (letter) => [letter.charCodeAt(0), 0]).flat());
  assert.equal(decodeText(unmarked).encoding, "utf-16le");
  assert.equal(decodeText(new Uint8Array([0xfe, 0xff, 0x00, 0x5a])).text, "Z");
});

test("what stands between the fields is found, and a field in quotation marks is one field", () => {
  assert.equal(delimiterOf("a,b,c\n1,2,3\n"), ",");
  assert.equal(delimiterOf("a;b;c\n1,5;2,5;3,5\n"), ";");
  assert.equal(delimiterOf("a\tb\n1\t2\n"), "\t");
  assert.equal(delimiterOf("a|b|c\n1|2|3\n"), "|");
  assert.equal(delimiterOf("one column only\nno delimiter\n"), ",");

  const table = readCsv(new TextEncoder().encode('Name,Note\r\n"Lovelace, Ada","said ""hello""\nand left"\r\nGrace,\r\n\r\n'), "t.csv");
  assert.deepEqual(table.rows, [
    ["Name", "Note"],
    ["Lovelace, Ada", 'said "hello"\nand left'],
    ["Grace", ""],
  ]);
  assert.equal(table.columns, 2);
  // Excel names the delimiter in a first line of its own.
  assert.deepEqual(readCsv(new TextEncoder().encode("sep=|\na|b,c\n"), "t.csv").rows, [["a", "b,c"]]);
  // Rows of unequal length: the widest one says how many columns there are.
  assert.equal(readCsv(new TextEncoder().encode("a,b\nc\nd,e,f\n"), "t.csv").columns, 3);
  // A file without a single field is refused with its name.
  for (const empty of ["", "\n\n", "\r\n"]) {
    assert.throws(
      () => readCsv(new TextEncoder().encode(empty), "empty.csv"),
      (thrown: unknown) => thrown instanceof EngineError && thrown.code === "CORRUPT_FILE" && thrown.message.includes("empty.csv"),
    );
  }
});

test("the workbook of a table holds every field as the text it is, and is the same file every time", async () => {
  const table = readCsv(new TextEncoder().encode("Code,Amount,Note\n0042,1234.50,a < b & c\n,-7%,\n"), "t.csv");
  const workbook = workbookOf(table, { paper: "a4" });
  assert.deepEqual(workbook, workbookOf(table, { paper: "a4" }), "no date and no chance in it");
  assert.notDeepEqual(workbook, workbookOf(table, { paper: "letter" }));
  const facts = await readPackageFacts(workbook);
  assert.deepEqual({ kind: facts?.kind, sheets: facts?.sheets, cells: facts?.cells, damagedPart: facts?.damagedPart }, { kind: "xlsx", sheets: 1, cells: 9, damagedPart: null });
  const text = new TextDecoder().decode(workbook);
  // Text, not numbers: a leading zero stays, and what XML reserves is written out.
  assert.ok(text.includes("<t xml:space=\"preserve\">0042</t>"));
  assert.ok(text.includes("a &lt; b &amp; c"));
  // What is written as a number stands at the right, like a number.
  assert.match(text, /<c r="A2" s="2" t="s">/);
  assert.match(text, /<c r="C2" s="1" t="s">/);
  assert.match(text, /<c r="B3" s="2" t="s">/);
  // An empty field is a cell all the same: it has its lines.
  assert.ok(text.includes('<c r="A3" s="1"/>'));
  assert.ok(text.includes('paperSize="9" orientation="portrait"'));
  assert.ok(workbookOf(table, { paper: "letter" }).length > 0 && new TextDecoder().decode(workbookOf(table, { paper: "letter" })).includes('paperSize="1"'));
});

test("a wide table is turned, and one that is wider still is made smaller to the width of a page", () => {
  assert.deepEqual(layoutOf([10, 10, 10], "a4"), { landscape: false, fitted: false });
  assert.deepEqual(layoutOf(new Array(10).fill(10), "a4"), { landscape: true, fitted: false });
  assert.deepEqual(layoutOf(new Array(20).fill(10), "a4"), { landscape: true, fitted: true });
  const wide = readCsv(new TextEncoder().encode(`${Array.from({ length: 30 }, (_, index) => `Column ${index + 1}`).join(",")}\n`), "wide.csv");
  const text = new TextDecoder().decode(workbookOf(wide, { paper: "a4" }));
  assert.ok(text.includes('orientation="landscape" fitToWidth="1" fitToHeight="0"') && text.includes('<pageSetUpPr fitToPage="1"/>'));
});

test("a table that names no paper is printed on Letter where the browser's language is of a country that uses it", () => {
  assert.equal(paperHere("en-US"), "letter");
  assert.equal(paperHere("es-MX"), "letter");
  assert.equal(paperHere("fr-CA"), "letter");
  for (const language of ["en-GB", "de-DE", "en", "hi-IN", "ja-JP", ""]) {
    assert.equal(paperHere(language), "a4", language);
  }
});

// --------------------------------------------------------------------------- what a conversion takes

test("what a conversion takes follows from what the document holds, not from the size of its file", () => {
  const nothing = { slides: 0, sheets: 0, effects: 0, cells: 0, textBytes: 0, picturePixels: 0, losslessPictureBytes: 0, otherPictureBytes: 0 };
  const smallest = officeBytes("docx", nothing, 0);
  assert.equal(smallest, OFFICE_MEMORY.fixedBytes + OFFICE_MEMORY.documentBytes);
  // A workbook of 64 kB with 8,000 cells: measured at 302 MB for the document, and never estimated below that.
  const sheet = officeBytes("xlsx", { ...nothing, sheets: 1, cells: 8008 }, 63_955) - OFFICE_MEMORY.fixedBytes;
  assert.ok(sheet >= 302 * MB * 0.95 && sheet <= 302 * MB * 1.25, `${Math.round(sheet / MB)} MB`);
  // 300 slides of text: measured at 1,740 MB.
  const slides = officeBytes("pptx", { ...nothing, slides: 300, textBytes: 504_139 }, 363_658) - OFFICE_MEMORY.fixedBytes;
  assert.ok(slides >= 1740 * MB && slides <= 1740 * MB * 1.25, `${Math.round(slides / MB)} MB`);
  // 240 megapixels of photographs in a Word document of 124 MB: measured at 1,880 MB.
  const photographs = officeBytes("docx", { ...nothing, picturePixels: 240_000_000 }, 124_374_156) - OFFICE_MEMORY.fixedBytes;
  assert.ok(photographs >= 1880 * MB && photographs <= 1880 * MB * 1.5, `${Math.round(photographs / MB)} MB`);
  // Those were JPEG files, which go into the PDF as they are. A picture in another format is unpacked and packed
  // anew, and a photograph stored as PNG is a large file that is held several times over: found with step 4c,
  // when such documents took up to 1.6 times what the pixels alone had said (docs/20-phase-4c-verification.md).
  // Each line: the pixels, the bytes of the pictures as they are stored, the bytes of the document, and what the
  // memory of the module grew by.
  const packedAnew: Array<[string, number, number, number, number]> = [
    ["12 photographs of 2 megapixels as PNG, smooth", 23040000, 35030185, 35051221, 552534016],
    ["12 photographs of 2 megapixels as PNG, with much grain", 23040000, 55271094, 55292130, 681246720],
    ["3 photographs of 8 megapixels as PNG", 23970816, 36417920, 36427592, 599064576],
    ["12 photographs of 2 megapixels as PNG with transparency", 23040000, 41457954, 41478990, 619708416],
    ["12 grey photographs of 2 megapixels as PNG", 23040000, 18421771, 18442807, 216334336],
    ["12 drawings of 2 megapixels as PNG", 23040000, 972161, 993197, 87490560],
    ["12 drawings of 2 megapixels as GIF", 23040000, 1385801, 1406837, 149749760],
    ["6 photographs of 2 megapixels as BMP", 11520000, 34560324, 34573773, 321060864],
  ];
  for (const [what, picturePixels, losslessPictureBytes, fileBytes, grew] of packedAnew) {
    const estimated = officeBytes("docx", { ...nothing, picturePixels, losslessPictureBytes }, fileBytes) - OFFICE_MEMORY.fixedBytes;
    assert.ok(estimated >= grew * 1.1 && estimated <= grew * 3, `${what}: estimated ${Math.round(estimated / MB)} MB, took ${Math.round(grew / MB)} MB`);
    // The pixels alone were not enough for the photographs among them.
    const before = officeBytes("docx", { ...nothing, picturePixels }, fileBytes) - OFFICE_MEMORY.fixedBytes;
    assert.equal(before < grew, /photographs of \d megapixels as (PNG|BMP)/.test(what) && !/grey/.test(what), what);
  }
  assert.equal(OFFICE_MEMORY.losslessPictureFactor, 9);
  // A table of text whose fields hold 1.4 MB of words: measured at 312 MB.
  const words = officeBytes("xlsx", { ...nothing, sheets: 1, cells: 484, textBytes: 1_455_493 }, 1_455_493) - OFFICE_MEMORY.fixedBytes;
  assert.ok(words >= 200 * MB && words <= 312 * MB * 1.25, `${Math.round(words / MB)} MB`);
  // A cell of a table in a Word document costs twice a cell of a sheet; a shadow on a slide is counted.
  assert.equal(officeBytes("docx", { ...nothing, cells: 100 }, 0) - smallest, 100 * OFFICE_MEMORY.tableCellBytes);
  assert.equal(officeBytes("xlsx", { ...nothing, cells: 100 }, 0) - smallest, 100 * OFFICE_MEMORY.sheetCellBytes);
  assert.equal(officeBytes("pptx", { ...nothing, effects: 3 }, 0) - smallest, 3 * OFFICE_MEMORY.effectBytes);
  // What the module's own allocator never sees is part of what is fixed.
  assert.ok(OFFICE_MEMORY.outsideBytes < OFFICE_MEMORY.fixedBytes);
});

test("the page judges a task of these tools by the document that takes most, once it has looked into the documents", () => {
  for (const tool of OFFICE_TOOLS) {
    // Before a document was looked into: what is fixed, and the file three times.
    assert.deepEqual(MEMORY_MODELS[tool], { perTotal: 0, perLargest: OFFICE_MEMORY.fileFactor, fixedBytes: OFFICE_MEMORY.fixedBytes });
    assert.equal(estimatePeakBytes(tool, [10 * MB]), OFFICE_MEMORY.fixedBytes + 30 * MB);
    // One document at a time: three small ones and a large one take what the large one takes.
    assert.equal(estimatePeakBytes(tool, [MB, MB, MB, MB], {}, { documents: [170 * MB, 900 * MB, 180 * MB, 175 * MB] }), 900 * MB);
    // A document that was not looked into yet still counts by its size.
    assert.equal(estimatePeakBytes(tool, [200 * MB, MB], {}, { documents: [170 * MB] }), OFFICE_MEMORY.fixedBytes + 600 * MB);
    assert.equal(estimatePeakBytes(tool, [MB], {}, { documents: [] }), OFFICE_MEMORY.fixedBytes + 3 * MB);
  }
  // Other tools know nothing of documents.
  assert.equal(estimatePeakBytes("merge-pdf", [MB], {}, { documents: [900 * MB] }), estimatePeakBytes("merge-pdf", [MB]));
  // The smallest phone: every conversion is above half of what it gives a task, so the visitor is asked first.
  assert.equal(assess(estimatePeakBytes("word-to-pdf", [50_000], {}, { documents: [officeBytes("docx", { slides: 0, sheets: 0, effects: 0, cells: 27, textBytes: 5763, picturePixels: 0, losslessPictureBytes: 0, otherPictureBytes: 0 }, 37_152)] }), 256 * MB), "warn");
  // A computer runs it without a question.
  assert.equal(assess(estimatePeakBytes("word-to-pdf", [50_000], {}, { documents: [172 * MB] }), 1024 * MB), "run");
  assert.equal(inputLimits("excel-to-pdf", 1024 * MB).basis, "largest");
  // The question itself reads the file once and unpacks its parts a piece at a time.
  assert.equal(estimatePeakBytes("describe-document", [40 * MB]), 54 * MB);
});

test("what a device can take of each thing alone is said in round numbers", () => {
  assert.deepEqual(officeCapacity(2048 * MB), { slides: 280, sheetCells: 48_000, tableCells: 24_000, megapixels: 190 });
  assert.deepEqual(officeCapacity(1024 * MB), { slides: 130, sheetCells: 22_000, tableCells: 11_000, megapixels: 89 });
  assert.deepEqual(officeCapacity(256 * MB), { slides: 12, sheetCells: 1900, tableCells: 1100, megapixels: 8 });
  // A device that gives less than the module takes before its first document can take nothing.
  assert.deepEqual(officeCapacity(128 * MB), { slides: 0, sheetCells: 0, tableCells: 0, megapixels: 0 });
});

test("what a document holds is said in words", () => {
  assert.equal(holdsInWords("pptx", { slides: 300, cells: 0, picturePixels: 0 }), "300 slides");
  assert.equal(holdsInWords("pptx", { slides: 1, cells: 0, picturePixels: 115_000_000 }), "1 slide, pictures of 115 megapixels");
  assert.equal(holdsInWords("xlsx", { slides: 0, cells: 32_008, picturePixels: 0 }), "32,008 cells");
  assert.equal(holdsInWords("docx", { slides: 0, cells: 1, picturePixels: 1_400_000 }), "1 table cell, pictures of 1 megapixel");
  // A thumbnail is not worth a word.
  assert.equal(holdsInWords("docx", { slides: 0, cells: 0, picturePixels: 300_000 }), "");
});

// --------------------------------------------------------------------------- what the result says

test("the remarks of the converter are put into the words of the application", () => {
  const sentences = remarkSentences([
    "fallback\tDOCX\tCalibri\tCarlito",
    "fallback\tDOCX\tArial\tLiberation Sans",
    "fallback\tDOCX\tCalibri\tCarlito",
    "fallback\tDOCX\tPapyrus Fancy\tLiberation Serif",
    "fallback\tXLSX\tchart\tframe with its title",
    "fallback\tPPTX\tchart\tdata table",
    "fallback\tDOCX\ttext that flows around a picture\tparagraphs narrowed as a whole",
    "unsupported\tPPTX\ta video",
    "partial\tDOCX\ta drawing\tits shadow",
    "skipped\tDOCX\tSmartArt drawing cache could not be loaded",
    "fallback\tDOCX\tعربى\t.notdef",
    "fallback\tDOCX\teven-page header/footer\tthe section's default header/footer",
    "fallback\tDOCX\tnext-column section break\tpage-level section split",
    "fallback\tPPTX\tSmartArt diagram\ttext list",
  ]);
  assert.deepEqual(sentences, [
    "Replaced by fonts of the same widths, so lines break where they broke: Calibri by Carlito and Arial by Liberation Sans.",
    "Replaced by a font with other widths, so lines may break at other places: Papyrus Fancy by Liberation Serif.",
    "A chart that was saved without the numbers it draws is shown as a frame with its title.",
    "A chart of a kind the converter does not draw is written as a table of its numbers.",
    "Text that flows around a picture is narrowed by the whole paragraph, not line by line: pages can break at other places than in Word.",
    "Not drawn: a video.",
    "Drawn in part: a drawing (its shadow).",
    "Passed over: SmartArt drawing cache could not be loaded.",
    "Some text is in a script that none of the fonts of this tool can draw; it appears as empty boxes.",
    // What is no replacement of a font is not listed among the fonts.
    "A header or footer of its own for the even pages is not kept: every page has the header and the footer of the odd pages.",
    "A section that begins in the next column begins on a new page.",
    "A SmartArt diagram is written as a list of its text, without its shapes.",
  ]);
  // With the font for Chinese, Japanese and Korean handed in, the result says which font that is - and what still is not drawn.
  const wide = remarkSentences(["fallback\tDOCX\tAptos\tNoto Sans", "fallback\tDOCX\t漢\t.notdef"], true);
  assert.equal(wide.length, 2);
  assert.match(wide[0], /^Replaced by a font with other widths.*Aptos by Noto Sans\.$/);
  assert.match(wide[1], /^Text in Chinese, Japanese or Korean is set in Droid Sans Fallback/);
  assert.deepEqual(remarkSentences([]), []);
  // The same widths only where the stand-in is the one that has them.
  assert.match(remarkSentences(["fallback\tDOCX\tArial\tCarlito"])[0], /^Replaced by a font with other widths/);
  assert.match(remarkSentences(["fallback\tDOCX\tTimes New Roman\tLiberation Serif"])[0], /^Replaced by fonts of the same widths/);
});

test("a PDF is called what its document is called", () => {
  assert.equal(pdfName("report.docx"), "report.pdf");
  assert.equal(pdfName("budget.2026.final.xlsx"), "budget.2026.final.pdf");
  assert.equal(pdfName("noending"), "noending.pdf");
  assert.equal(pdfName(".hidden"), ".hidden.pdf");
});

// --------------------------------------------------------------------------- the published files

test("the parts of a published file are unpacked into their places, and a part that is not what was recorded is refused", () => {
  /** A decoder that hands out what it was given, three bytes at a time, doubled. */
  const doubling = partDecoder((part): PieceReader => {
    let at = 0;
    return {
      read(most) {
        const piece = part.subarray(at, at + Math.min(3, most));
        at += piece.length;
        return Uint8Array.from(Array.from(piece).flatMap((byte) => [byte, byte]));
      },
      free() {},
    };
  });
  const file = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  let signs = 0;
  const { whole, pieces } = unpackParts(file, [{ bytes: 4, unpackedBytes: 8 }, { bytes: 5, unpackedBytes: 10 }], doubling, () => {
    signs += 1;
  });
  assert.deepEqual([...whole], [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9]);
  assert.deepEqual(pieces.map((piece) => piece.length), [8, 10]);
  assert.equal(pieces[1].buffer, whole.buffer, "the pieces are views of the whole: nothing is held twice");
  assert.equal(signs, 2, "a sign of life after every part");
  assert.throws(() => unpackParts(file, [{ bytes: 4, unpackedBytes: 7 }, { bytes: 5, unpackedBytes: 10 }], doubling), /decodes to more than the 7 bytes/);
  assert.throws(() => unpackParts(file, [{ bytes: 4, unpackedBytes: 9 }, { bytes: 5, unpackedBytes: 10 }], doubling), /decodes to 8 bytes instead of 9/);
  assert.throws(() => unpackParts(file, [{ bytes: 4, unpackedBytes: 8 }], doubling), /the parts are 4 bytes together, the file has 9/);
  assert.throws(() => unpackParts(file, [{ bytes: 4, unpackedBytes: 8 }, { bytes: 6, unpackedBytes: 12 }], doubling), /fewer than its parts together/);
});

test("the build records the two files of the module, and what a task fetches is what the page says it fetches", () => {
  const { module, fonts } = ENGINE_MANIFEST.office;
  assert.match(module.file, /^office-[0-9a-f]{16}\.bin$/);
  assert.match(fonts.file, /^office-fonts-[0-9a-f]{16}\.bin$/);
  assert.equal(module.parts.reduce((sum, part) => sum + part.bytes, 0), module.bytes);
  assert.equal(module.parts.reduce((sum, part) => sum + part.unpackedBytes, 0), module.unpackedBytes);
  assert.ok(module.parts.every((part) => part.unpackedBytes <= 16 * MB), "no part is larger than 16 MiB unpacked");
  assert.ok(module.bytes <= module.budget.limitBytes, "the module is within what a visitor may be made to fetch");
  assert.equal(fonts.parts.length, 20);
  assert.equal(fonts.parts.reduce((sum, part) => sum + part.bytes, 0), fonts.bytes);
  // No file of the site is larger than a static host takes.
  assert.ok(module.bytes < 25 * MB && fonts.bytes < 25 * MB);
  // The converter, its fonts and the decoder that unpacks them, in megabytes as they travel.
  assert.equal(OFFICE_DOWNLOAD_MB, Math.round((module.bytes + fonts.bytes + ENGINE_MANIFEST.modules.brotli.brotliBytes) / 1e6));
  assert.ok(OFFICE_DOWNLOAD_MB >= 15 && OFFICE_DOWNLOAD_MB <= 17, `${OFFICE_DOWNLOAD_MB} MB`);
});

// --------------------------------------------------------------------------- the tools

test("the question about a document needs no module, and says what converting it would take", async () => {
  const fresh = nodeEngine();
  const asked = await runJob({ tool: "describe-document", files: [sampleFile("ppt-pictures.pptx")], options: { tool: "powerpoint-to-pdf" }, memoryLimit: 0 }, fresh.host);
  assert.deepEqual(fresh.loaded, [], "nothing was fetched for it");
  assert.equal(asked.stats.kind, "pptx");
  assert.equal(asked.stats.holds, "1 slide, pictures of 1 megapixel");
  assert.equal(asked.stats.estimateBytes, officeBytes("pptx", { slides: 1, sheets: 0, effects: 0, cells: 0, textBytes: asked.stats.textBytes as number, picturePixels: 602_000, losslessPictureBytes: asked.stats.losslessPictureBytes as number, otherPictureBytes: 0 }, sampleFile("ppt-pictures.pptx").blob.size));
  assert.deepEqual(asked.outputs, []);
  // A table of text is described as the sheet it becomes.
  const table = await runJob({ tool: "describe-document", files: [sampleFile("table.csv")], options: { tool: "excel-to-pdf" }, memoryLimit: 0 }, fresh.host);
  assert.deepEqual({ kind: table.stats.kind, sheets: table.stats.sheets, cells: table.stats.cells, holds: table.stats.holds }, { kind: "xlsx", sheets: 1, cells: 20, holds: "20 cells" });
  // The tool has to be one of the three, and there is one file.
  for (const options of [{}, { tool: "merge-pdf" }, { tool: 7 }]) {
    assert.equal(code(await failure(runJob({ tool: "describe-document", files: [sampleFile("table.csv")], options, memoryLimit: 0 }, fresh.host))), "INVALID_OPTIONS");
  }
  assert.equal(code(await failure(runJob({ tool: "describe-document", files: [], options: { tool: "word-to-pdf" }, memoryLimit: 0 }, fresh.host))), "INVALID_OPTIONS");
  assert.deepEqual(fresh.loaded, []);
});

test("what is no document of the kind is turned away with the reason, before anything is fetched", async () => {
  const fresh = nodeEngine();
  const refused = async (tool: "word-to-pdf" | "excel-to-pdf" | "powerpoint-to-pdf", file: JobFile): Promise<{ code: string; message: string; reason: unknown }> => {
    const thrown = knownFailure(await failure(runJob({ tool, files: [file], options: {}, memoryLimit: 0 }, fresh.host)));
    assert.ok(thrown, `${file.name} was not refused`);
    return { code: thrown.code, message: thrown.message, reason: thrown.detail.reason };
  };
  assert.deepEqual(await refused("word-to-pdf", sampleFile("old-format.doc")), {
    code: "UNSUPPORTED_FILE",
    message: "“old-format.doc” is in the format Word wrote before 2007 (.doc), whatever its name says. Open it in Word, save it as .docx, and convert that file.",
    reason: "old format",
  });
  assert.deepEqual(await refused("excel-to-pdf", sampleFile("under-a-password.xlsx")), {
    code: "UNSUPPORTED_FILE",
    message: "“under-a-password.xlsx” is protected with a password. Open it in Excel, remove the password, save it, and convert that file.",
    reason: "protected",
  });
  assert.deepEqual(await refused("powerpoint-to-pdf", sampleFile("word-tables.docx")), {
    code: "CORRUPT_FILE",
    message: "“word-tables.docx” is not a PowerPoint presentation: it is a Word document.",
    reason: "another kind of document",
  });
  assert.deepEqual(await refused("excel-to-pdf", sampleFile("not-a-workbook.xlsx")), {
    code: "CORRUPT_FILE",
    message: "“not-a-workbook.xlsx” is not a readable Excel workbook. It may be damaged, or be another kind of file than its name says.",
    reason: "not a document",
  });
  const damaged = await refused("word-to-pdf", sampleFile("damaged.docx"));
  assert.equal(damaged.code, "CORRUPT_FILE");
  assert.match(damaged.message, /^“damaged\.docx” is a damaged Word document: a part of it \(word\/document\.xml\) cannot be read\. Nothing was converted\./);
  // A workbook under the name of a table of text is a workbook.
  const renamed = { ...sampleFile("word-tables.docx"), name: "table.csv" };
  assert.equal((await refused("excel-to-pdf", renamed)).reason, "another kind of document");
  // A file that can no longer be read.
  const gone = { size: 100, arrayBuffer: () => Promise.reject(Object.assign(new Error("gone"), { name: "NotReadableError" })) } as unknown as Blob;
  assert.equal((await refused("word-to-pdf", { blob: gone, name: "gone.docx" })).code, "FILE_UNREADABLE");
  assert.equal(code(await failure(runJob({ tool: "word-to-pdf", files: [], options: {}, memoryLimit: 0 }, fresh.host))), "INVALID_OPTIONS");
  assert.deepEqual(fresh.loaded, [], "nothing was fetched for any of them");
});

test("a document that cannot fit is turned away before anything is fetched, and the answer says what it holds", async () => {
  const fresh = nodeEngine();
  // 1,696 cells in a table of 16 kB: 247 MB with what is fixed. A phone that gives a task 256 MB takes it ...
  const rows = Array.from({ length: 212 }, (_, row) => Array.from({ length: 8 }, (_, column) => `r${row}c${column}`).join(",")).join("\n");
  const table = named("rows.csv", new TextEncoder().encode(rows));
  const needed = (await runJob({ tool: "describe-document", files: [table], options: { tool: "excel-to-pdf" }, memoryLimit: 0 }, fresh.host)).stats.estimateBytes as number;
  assert.ok(needed > 240 * MB && needed < 256 * MB, `${Math.round(needed / MB)} MB`);
  // ... and one that gives 240 MB does not.
  const thrown = knownFailure(await failure(runJob({ tool: "excel-to-pdf", files: [table], options: { paper: "a4" }, memoryLimit: 240 * MB }, fresh.host)));
  assert.equal(thrown?.code, "TOO_LARGE_FOR_DEVICE");
  assert.equal(thrown?.message, `“rows.csv” is too large to be converted on this device: it holds 1,696 cells. Converting it would take about ${Math.round(needed / MB)} MB of memory, and this device gives a task 240 MB. Nothing was changed.`);
  assert.deepEqual({ file: thrown?.detail.file, estimateBytes: thrown?.detail.estimateBytes, budgetBytes: thrown?.detail.budgetBytes, cells: thrown?.detail.cells }, { file: "rows.csv", estimateBytes: needed, budgetBytes: 240 * MB, cells: 1696 });
  // The second of two documents is looked into before it is converted, too: the first one is done by then.
  const second = knownFailure(await failure(runJob({ tool: "excel-to-pdf", files: [sampleFile("table.csv"), table], options: { paper: "a4" }, memoryLimit: 240 * MB }, engine.host)));
  assert.equal(second?.code, "TOO_LARGE_FOR_DEVICE");
  assert.deepEqual(fresh.loaded, [], "nothing was fetched for the document that could not fit");
});

test("Word, Excel and PowerPoint documents become PDFs that hold their text, and say what was replaced", async () => {
  const word = await runJob({ tool: "word-to-pdf", files: [sampleFile("word-footnotes.docx")], options: {}, memoryLimit: 0 }, engine.host);
  assert.deepEqual(word.stats, { documents: 1, pages: 1 });
  assert.deepEqual(word.outputs.map((output) => [output.name, output.mime, output.facts]), [["word-footnotes.pdf", "application/pdf", { pages: 1, source: "word-footnotes.docx" }]]);
  assert.equal(new TextDecoder("latin1").decode(await word.outputs[0].blob.slice(0, 5).arrayBuffer()), "%PDF-");
  const footnotes = await textOf(word);
  assert.ok(footnotes.includes("Quarterly revenue grew by twelve percent") && footnotes.includes("The first note"));
  assert.deepEqual(word.notes, ["Replaced by fonts of the same widths, so lines break where they broke: Arial by Liberation Sans and Times New Roman by Liberation Serif."]);
  // The measures of a task: the module's own count of what it held, and the memory it has grown to.
  assert.ok(word.metrics.enginePeakBytes > 7 * MB && word.metrics.enginePeakBytes < 64 * MB, `${Math.round(word.metrics.enginePeakBytes / MB)} MB held at most`);
  assert.ok(word.metrics.memoryBytes >= 32 * MB);
  assert.equal(word.metrics.cipher, "none");
  assert.equal(word.metrics.inputBytes, sampleFile("word-footnotes.docx").blob.size);

  // The formats the first run got wrong: scientific notation and leading zeros.
  const numbers = await runJob({ tool: "excel-to-pdf", files: [sampleFile("excel-numbers-more.xlsx")], options: {}, memoryLimit: 0 }, engine.host);
  const written = await textOf(numbers);
  for (const value of ["0.00E+00", "-1.23E+03", "2.9979E+08", "1.50E+100", "12.3E+3", "00007", "-005", "003.50", "0,042", "INV-00815", "123-45-6789"]) {
    assert.ok(written.includes(value), `${value} is not in the PDF`);
  }
  assert.equal(numbers.stats.pages, 2);

  // A sheet the workbook hides is not printed.
  const sheets = await runJob({ tool: "excel-to-pdf", files: [sampleFile("excel-sheets.xlsx")], options: {}, memoryLimit: 0 }, engine.host);
  const printed = await textOf(sheets);
  assert.equal(sheets.stats.pages, 3);
  assert.ok(printed.includes("This is the sheet called Appendix") && !printed.includes("Hidden notes line"));

  // A chart that comes without its numbers: a frame with its title, and the result says so.
  const bare = await runJob({ tool: "excel-to-pdf", files: [sampleFile("excel-chart-bare.xlsx")], options: {}, memoryLimit: 0 }, engine.host);
  assert.ok(bare.notes.includes("A chart that was saved without the numbers it draws is shown as a frame with its title."));

  const show = await runJob({ tool: "powerpoint-to-pdf", files: [sampleFile("ppt-show.ppsx")], options: {}, memoryLimit: 0 }, engine.host);
  assert.deepEqual([show.outputs[0].name, show.stats.pages], ["ppt-show.pdf", 2]);
});

test("what a Word document places on its pages is counted, and said before and after it is converted", async () => {
  const placedOf = async (body: string): Promise<number | undefined> => (await readPackageFacts(wordDocument(body)))?.placed;
  const words = "<w:p><w:r><w:t>Words that run from line to line.</w:t></w:r></w:p>";
  assert.equal(await placedOf(words), 0);
  // A shape of today stands in the document twice - as a drawing, and as the drawing of an older Word - and counts once.
  const shape = "<w:p><w:r><mc:AlternateContent><mc:Choice><w:drawing><wp:anchor><wps:wsp><wps:txbx/></wps:wsp></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:rect id=\"1\"><v:textbox/></v:rect></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>";
  assert.equal(await placedOf(words + shape + shape), 2);
  // A drawing of several shapes: the drawing and each of its shapes.
  assert.equal(await placedOf("<w:p><w:r><w:drawing><wpg:wgp><wps:wsp><wps:spPr/></wps:wsp><wps:wsp><wps:spPr/></wps:wsp></wpg:wgp></w:drawing></w:r></w:p>"), 3);
  // The drawings of Word before 2010 count where there are no others; a table that stands where it was put; a paragraph in a frame.
  assert.equal(await placedOf('<w:p><w:r><w:pict><v:shapetype id="t"/><v:shape id="1" type="#t"/><v:oval id="2"/></w:pict></w:r></w:p>'), 2);
  assert.equal(await placedOf('<w:tbl><w:tblPr><w:tblpPr w:tblpY="1"/></w:tblPr><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>' + '<w:p><w:pPr><w:framePr w:w="2000"/></w:pPr></w:p>'), 2);
  // A picture in the text, or one that text flows around, is not what is meant.
  assert.equal(await placedOf("<w:p><w:r><w:drawing><wp:anchor><a:graphic><pic:pic/></a:graphic></wp:anchor></w:drawing></w:r></w:p>"), 0);

  assert.equal(placedInWords(0), "");
  assert.match(placedInWords(1), /^This document places one shape, text box or table freely on its pages\./);
  assert.match(placedInWords(1234), /^This document places 1,234 shapes, text boxes or tables freely on its pages\. .* Please compare the PDF with the document\.$/);

  // Said when the document is chosen, and again with its PDF.
  const boxes = sampleFile("word-boxes.docx");
  const asked = await runJob({ tool: "describe-document", files: [boxes], options: { tool: "word-to-pdf" }, memoryLimit: 0 }, engine.host);
  assert.equal(asked.stats.placed, 3);
  assert.equal(asked.stats.caution, placedInWords(3));
  const converted = await runJob({ tool: "word-to-pdf", files: [boxes], options: {}, memoryLimit: 0 }, engine.host);
  assert.equal(converted.notes[0], placedInWords(3));
  // A document that places nothing is not spoken of that way.
  const plain = await runJob({ tool: "describe-document", files: [sampleFile("word-footnotes.docx")], options: { tool: "word-to-pdf" }, memoryLimit: 0 }, engine.host);
  assert.deepEqual([plain.stats.placed, plain.stats.caution], [0, ""]);
});

test("what was corrected after the converter met documents of Microsoft: headings, small capitals, fonts by their kind, currencies, hidden masters", async () => {
  // Word. Small capitals are capitals in the PDF; a heading is as its style states it; and a font that is not at hand is
  // replaced by one of its own kind - known by its name, or by what the font table of the document says of it.
  const looks = await runJob({ tool: "word-to-pdf", files: [sampleFile("word-looks.docx")], options: {}, memoryLimit: 0 }, engine.host);
  const written = (await textOf(looks)).replace(/\s+/g, " ");
  assert.ok(written.includes("Plain words, then SMALL CAPITALS OF A RUN, then plain words again."), written);
  assert.ok(written.includes("SMALL CAPITALS OF A STYLE"));
  assert.ok(written.includes("A heading that is light, blue and not bold"));
  const fonts = looks.notes.join(" ");
  for (const replaced of [
    "Arial Black by Liberation Sans",
    "Gill Sans MT by Carlito",
    "Constantia by Caladea",
    "Courier by Liberation Mono",
    "Quillon by Liberation Sans",
    "Marlowe Text by Liberation Serif",
    "Tickertape by Liberation Mono",
  ]) {
    assert.ok(fonts.includes(replaced), `${replaced} is not in: ${fonts}`);
  }
  assert.ok(!/Arial Black by Liberation Serif|Quillon by Liberation Serif/.test(fonts));
  assert.equal(looks.stats.pages, 1);

  // Excel. The amounts as Excel 16 writes them: the sign of the currency, and the minus sign before it.
  const currencies = await runJob({ tool: "excel-to-pdf", files: [sampleFile("excel-currencies.xlsx")], options: {}, memoryLimit: 0 }, engine.host);
  const amounts = (await textOf(currencies)).replace(/\s+/g, " ");
  for (const amount of ["1,170.00 \u20ac", "-312.50 \u20ac", "\u00a31,170.00", "-\u00a3312.50", "\u00a30.00", "(312.50)", "2,607.15"]) {
    assert.ok(amounts.includes(amount), `${amount} is not in: ${amounts}`);
  }
  // The dollar of the accounting format stands at the left of its cell, once for every amount.
  assert.equal(amounts.split("$").length - 1, 4, amounts);
  assert.ok(!amounts.includes("\u00a3-"));

  // PowerPoint. The first layout hides the shapes of its master, the second does not; a title is in small capitals.
  const deck = await runJob({ tool: "powerpoint-to-pdf", files: [sampleFile("ppt-master-hidden.pptx")], options: {}, memoryLimit: 0 }, engine.host);
  assert.equal(deck.stats.pages, 2);
  const [first, second] = await Promise.all([1, 2].map(async (page) => {
    const read = await runJob({ tool: "pdf-to-txt", files: [{ blob: deck.outputs[0].blob, name: "deck.pdf" }], options: { pages: String(page) }, memoryLimit: 0 }, engine.host);
    return new TextDecoder().decode(await read.outputs[0].blob.arrayBuffer()).replace(/\s+/g, " ");
  }));
  assert.ok(first.includes("A slide whose layout hides the master") && first.includes("Mark of the first layout"), first);
  assert.ok(!first.includes("Band of the master"), "the first layout hides the shapes of its master");
  assert.ok(second.includes("Band of the master") && second.includes("A TITLE IN SMALL CAPITALS"), second);
  // What a layout says where text may go is never text of the slide.
  assert.ok(![first, second].some((page) => /The (title|text) of the (master|first layout|second layout)/.test(page)));
  assert.ok(deck.notes.join(" ").includes("Tw Cen MT by Carlito"));
});

test("a slide the presentation hides is left out, unless it is asked for", async () => {
  const deck = sampleFile("ppt-wide-hidden.pptx");
  const without = await runJob({ tool: "powerpoint-to-pdf", files: [deck], options: {}, memoryLimit: 0 }, engine.host);
  const withIt = await runJob({ tool: "powerpoint-to-pdf", files: [deck], options: { hiddenSlides: true }, memoryLimit: 0 }, engine.host);
  assert.deepEqual([without.stats.pages, withIt.stats.pages], [2, 3]);
  assert.ok(!(await textOf(without)).includes("A hidden slide"));
  assert.ok((await textOf(withIt)).includes("A hidden slide"));
  // The choice is that of the task, not of the converter: the next task without it leaves the slide out again.
  const again = await runJob({ tool: "powerpoint-to-pdf", files: [deck], options: { hiddenSlides: false }, memoryLimit: 0 }, engine.host);
  assert.equal(again.stats.pages, 2);
  // Only a switch that is on counts, and only for a presentation.
  assert.equal((await runJob({ tool: "powerpoint-to-pdf", files: [deck], options: { hiddenSlides: "yes" }, memoryLimit: 0 }, engine.host)).stats.pages, 2);
});

test("a table of text is printed field for field, in the encodings such files come in", async () => {
  const table = await runJob({ tool: "excel-to-pdf", files: [sampleFile("table.csv")], options: { paper: "a4" }, memoryLimit: 0 }, engine.host);
  const text = await textOf(table);
  for (const field of ["Lovelace, Ada", "1843-10-05", "1,234.50", 'First "program", for the Analytical Engine', "0042", "lines in one field", "Zoë Müller", "Zürich", "-17.3"]) {
    assert.ok(text.includes(field), `${field} is not in the PDF`);
  }
  assert.equal(table.notes[0], "A .csv file is a table of text: its 4 rows are laid out as a sheet on A4 paper, every field as it is written.");
  assert.equal(table.outputs[0].name, "table.pdf");

  const windows = await runJob({ tool: "excel-to-pdf", files: [sampleFile("prices-windows.csv")], options: { paper: "letter" }, memoryLimit: 0 }, engine.host);
  const prices = await textOf(windows);
  for (const field of ["Käse – jung", "3,50 €", "Brötchen", "Crème fraîche"]) {
    assert.ok(prices.includes(field), `${field} is not in the PDF`);
  }
  assert.match(windows.notes[0], /on Letter paper/);

  const wide = await runJob({ tool: "excel-to-pdf", files: [sampleFile("names-utf16.csv")], options: { paper: "a4" }, memoryLimit: 0 }, engine.host);
  const names = await textOf(wide);
  for (const field of ["Ελληνικά", "Θεσσαλονίκη", "Иван", "Россия", "Schweiz"]) {
    assert.ok(names.includes(field), `${field} is not in the PDF`);
  }
});

test("Chinese, Japanese and Korean text is drawn with a font that is fetched for it, and the result says so", async () => {
  const fresh = nodeEngine();
  const plain = await runJob({ tool: "word-to-pdf", files: [sampleFile("word-footnotes.docx")], options: {}, memoryLimit: 0 }, fresh.host);
  assert.ok(!fresh.loaded.some((name) => name.startsWith("font:")), "a document in Latin letters fetches no font");
  assert.ok(!plain.notes.some((note) => note.includes("Droid Sans Fallback")));
  const result = await runJob({ tool: "word-to-pdf", files: [sampleFile("east-asian.docx")], options: {}, memoryLimit: 0 }, fresh.host);
  assert.deepEqual(fresh.loaded.filter((name) => name.startsWith("font:")), ["font:DroidSansFallback"]);
  const text = await textOf(result);
  for (const sentence of ["敏捷的棕色狐狸跳过懒狗", "いろはにほへと", "다람쥐 헌 쳇바퀴에 타고파"]) {
    assert.ok(text.includes(sentence), `${sentence} is not in the PDF`);
  }
  assert.ok(result.notes.some((note) => note.startsWith("Text in Chinese, Japanese or Korean is set in Droid Sans Fallback")));
  assert.ok(!result.notes.some((note) => note.includes("empty boxes;") || note.startsWith("Some text is in a script")));
});

test("several documents: a PDF for each, names that do not collide, and notes that say whose they are", async () => {
  const result = await runJob({ tool: "word-to-pdf", files: [sampleFile("word-tables.docx"), sampleFile("word-footnotes.docx"), { ...sampleFile("word-tables.docx"), name: "WORD-TABLES.DOCX" }], options: {}, memoryLimit: 0 }, engine.host);
  assert.deepEqual(result.outputs.map((output) => output.name), ["word-tables.pdf", "word-footnotes.pdf", "WORD-TABLES (2).pdf"]);
  assert.deepEqual(result.stats, { documents: 3, pages: 3 });
  assert.deepEqual(result.notes, [
    "word-tables.docx: Replaced by fonts of the same widths, so lines break where they broke: Calibri by Carlito and Cambria by Caladea.",
    "word-footnotes.docx: Replaced by fonts of the same widths, so lines break where they broke: Arial by Liberation Sans and Times New Roman by Liberation Serif.",
    "WORD-TABLES.DOCX: Replaced by fonts of the same widths, so lines break where they broke: Calibri by Carlito and Cambria by Caladea.",
  ]);
  // The same document gives the same file, whichever place it has in a task.
  assert.deepEqual(new Uint8Array(await result.outputs[0].blob.arrayBuffer()), new Uint8Array(await result.outputs[2].blob.arrayBuffer()));
  // One document that cannot be used ends the task: nothing is handed out for the others.
  const mixed = await failure(runJob({ tool: "word-to-pdf", files: [sampleFile("word-tables.docx"), sampleFile("old-format.doc")], options: {}, memoryLimit: 0 }, engine.host));
  assert.equal(code(mixed), "UNSUPPORTED_FILE");

  // Two presentations in a task, one of them saved as a show: a PDF for each, and each the file
  // its presentation gives alone. (The tests of the server held this for its converter; they left
  // with it, and no case of the reference gives this tool two files.)
  const decks = await runJob({ tool: "powerpoint-to-pdf", files: [sampleFile("ppt-master-hidden.pptx"), sampleFile("ppt-show.ppsx")], options: {}, memoryLimit: 0 }, engine.host);
  assert.deepEqual(decks.outputs.map((output) => output.name), ["ppt-master-hidden.pdf", "ppt-show.pdf"]);
  assert.deepEqual(decks.stats, { documents: 2, pages: 4 });
  for (const [index, name] of ["ppt-master-hidden.pptx", "ppt-show.ppsx"].entries()) {
    const alone = await runJob({ tool: "powerpoint-to-pdf", files: [sampleFile(name)], options: {}, memoryLimit: 0 }, engine.host);
    assert.deepEqual(new Uint8Array(await decks.outputs[index].blob.arrayBuffer()), new Uint8Array(await alone.outputs[0].blob.arrayBuffer()), name);
  }
});

test("the module says that it is alive while it converts, and progress goes from document to document", async () => {
  // A table of 1,200 cells takes a second to lay out: long enough to be asked whether anything is alive.
  const rows = Array.from({ length: 150 }, (_, row) => Array.from({ length: 8 }, (_, column) => `row ${row}, column ${column}`).join(",")).join("\n");
  const before = engine.signs();
  engine.progress.length = 0;
  await runJob({ tool: "excel-to-pdf", files: [sampleFile("excel-chart.xlsx"), named("rows.csv", new TextEncoder().encode(rows))], options: { paper: "a4" }, memoryLimit: 0 }, engine.host);
  // From inside the conversion - the module's allocator gives a sign with every eight megabytes
  // it is asked for - and once after each document.
  assert.ok(engine.signs() - before >= 12, `${engine.signs() - before} signs of life`);
  const messages = engine.progress.map((step) => step.message);
  assert.deepEqual(messages.filter((message) => message.startsWith("Converting")), ["Converting “excel-chart.xlsx”", "Converting “rows.csv”"]);
  const fractions = engine.progress.map((step) => step.fraction);
  assert.deepEqual(fractions, [...fractions].sort((a, b) => a - b), "progress never goes back");
  assert.equal(fractions.at(-1), 1);
});

// --------------------------------------------------------------------------- how a task that stopped is told

test("a job that stopped on a document says so of that document, and its worker is not used again", () => {
  const reports = installHostReports({});
  const stopped = new EngineStopped({ code: "CONVERSION_FAILED", message: "“a.docx” could not be converted.", detail: { file: "a.docx" } }, new WebAssembly.RuntimeError("unreachable"));
  // Nothing reported: the words of the job, and the reason.
  assert.deepEqual(failureOf(stopped, reports), { error: { code: "CONVERSION_FAILED", message: "“a.docx” could not be converted.", detail: { file: "a.docx", reason: "RuntimeError: unreachable" } }, fatal: true });
  // The module said what it stopped on: that is kept with it.
  reports.panic = "panicked at reader.rs:27: no such element";
  assert.equal(failureOf(stopped, reports).error.detail.panic, "panicked at reader.rs:27: no such element");
  reports.reset();
  // Memory ran out: that is what is said, of that document.
  reports.outOfMemory = { requested: 4096, used: 135 * MB, limit: 136 * MB };
  const memory = failureOf(stopped, reports);
  assert.equal(memory.fatal, true);
  assert.equal(memory.error.code, "OUT_OF_MEMORY");
  assert.equal(memory.error.message, "“a.docx”: This task needs more memory than it was given on this device. Try a smaller file, or fewer files at once.");
  assert.deepEqual({ file: memory.error.detail.file, refusedBy: memory.error.detail.refusedBy, limit: memory.error.detail.limit }, { file: "a.docx", refusedBy: "engine limit", limit: 136 * MB });
  reports.reset();
  // The browser itself refused memory before the module could say so.
  const refused = failureOf(new EngineStopped({ code: "CONVERSION_FAILED", message: "x", detail: { file: "b.pptx" } }, new RangeError("WebAssembly.Memory.grow(): Maximum memory size exceeded")), reports);
  assert.deepEqual([refused.error.code, refused.error.detail.refusedBy, refused.fatal], ["OUT_OF_MEMORY", "browser", true]);
  // An answer stays an answer, and anything else is the engine that stopped - as before.
  assert.deepEqual(failureOf(new EngineError({ code: "CORRUPT_FILE", message: "m", detail: {} }), reports), { error: { code: "CORRUPT_FILE", message: "m", detail: {} }, fatal: false });
  assert.deepEqual([failureOf(new Error("boom"), reports).error.code, failureOf(new Error("boom"), reports).fatal], ["ENGINE_FAILURE", true]);
  // A sign of life reaches whoever listens, and nobody when nobody does.
  let signs = 0;
  const scope: { __paperloomHost?: { alive(): void } } = {};
  const listening = installHostReports(scope);
  scope.__paperloomHost?.alive();
  listening.alive = () => {
    signs += 1;
  };
  scope.__paperloomHost?.alive();
  listening.reset();
  scope.__paperloomHost?.alive();
  assert.equal(signs, 2, "who listens stays when the reports of a job are forgotten");
});

// --------------------------------------------------------------------------- the pages of the tools

test("the pages of the three tools take what the converter reads, and say so", () => {
  // What is taken of each kind of Office document: the formats written since 2007.
  assert.deepEqual(FILE_KINDS.word.extensions, ["docx"]);
  assert.deepEqual(FILE_KINDS.excel.extensions, ["xlsx", "csv"]);
  assert.deepEqual(FILE_KINDS.powerpoint.extensions, ["pptx", "ppsx"]);
  assert.equal(kindForExtension("docx", ["word"]), "word");
  assert.equal(kindForExtension("DOCX", ["word"]), "word");
  assert.equal(kindForExtension("doc", ["word"]), null);
  assert.equal(kindForExtension("csv", ["excel"]), "excel");
  assert.equal(kindForExtension("ppsx", ["powerpoint"]), "powerpoint");
  assert.equal(kindForExtension("docx", ["excel", "powerpoint"]), null);
  // An older or a foreign format of the same kind: the visitor is told what to save it as.
  assert.deepEqual(olderFormatOf("doc", ["word"]), { kind: "word", saveAs: ".docx" });
  assert.deepEqual(olderFormatOf("ODS", ["excel"]), { kind: "excel", saveAs: ".xlsx" });
  assert.deepEqual(olderFormatOf("ppt", ["powerpoint"]), { kind: "powerpoint", saveAs: ".pptx" });
  assert.equal(olderFormatOf("docx", ["word"]), null);
  assert.equal(olderFormatOf("jpg", ["word"]), null);
  assert.equal(olderFormatOf("doc", ["pdf"]), null);
  // No ending is both read and not read, and only kinds of Office document have older formats.
  for (const [kind, info] of Object.entries(FILE_KINDS)) {
    assert.deepEqual((info.notRead ?? []).filter((ending) => info.extensions.includes(ending)), [], kind);
    assert.equal(Boolean(info.notRead), ["word", "excel", "powerpoint"].includes(kind), kind);
  }
  assert.equal(describeKinds(["excel"]), "XLSX, CSV");
  assert.ok(acceptAttribute(["word"]).split(",").includes(".docx") && !acceptAttribute(["word"]).includes(".doc,") && !acceptAttribute(["word"]).includes("msword"));

  const tool = (slug: string) => TOOLS.find((candidate) => candidate.slug === slug);
  for (const slug of OFFICE_TOOLS) {
    const entry = tool(slug);
    assert.ok(entry, slug);
    assert.equal(entry.maxFiles, 10);
    // What a visitor has to know stands on the page: the formats, the fonts, the charts, the scripts.
    const notes = (entry.notes ?? []).join(" ");
    assert.ok((entry.notes?.length ?? 0) >= 5, `${slug} says too little about itself`);
    assert.match(notes, /Reads \.(docx|xlsx|pptx)/);
    assert.match(notes, /protected with a password has to be saved without it/);
    assert.match(notes, /Calibri, Cambria, Arial, Times New Roman and Courier New get stand-ins of the same widths/);
    assert.match(notes, /A chart is drawn from the numbers saved with it\./);
    assert.match(notes, /appears as empty boxes/);
    // No sentence of an older build is left: no program on a server converts anything.
    const everything = JSON.stringify(entry);
    assert.ok(!/LibreOffice|installed on the server|DOC, ODT|XLS, ODS|PPT or ODP/.test(everything), `${slug} still speaks of the server path`);
    assert.ok(entry.faq.some((item) => item.question === "Why is a converter fetched?" && item.answer.includes(`about ${OFFICE_DOWNLOAD_MB} MB`)));
  }
  // The sentence about charts is the first thing the page of Excel to PDF says.
  assert.match(tool("excel-to-pdf")?.notes?.[0] ?? "", /^A chart is drawn from the numbers saved with it\. One that was saved without them/);
  // What can be chosen: nothing for a Word document, which says how it is printed; the paper
  // of a table of text, which does not; and the slides a presentation hides.
  const choices = (slug: string) => tool(slug)?.fields.map((field) => [field.key, field.type, "default" in field ? field.default : null]);
  assert.deepEqual(choices("word-to-pdf"), []);
  assert.deepEqual(choices("excel-to-pdf"), [["paper", "select", "auto"]]);
  assert.deepEqual(choices("powerpoint-to-pdf"), [["hiddenSlides", "toggle", false]]);
  const paper = tool("excel-to-pdf")?.fields[0];
  assert.deepEqual(paper && "choices" in paper ? paper.choices.map((choice) => choice.value) : [], ["auto", "a4", "letter"]);
});

test("the first bytes of a file say whether it can be an Office document; what is in it is asked of the engine", async () => {
  const head = async (name: string): Promise<Uint8Array> => (await bytesOf(sampleFile(name))).subarray(0, 4096);
  assert.equal(sniffHead(await head("word-tables.docx"), ["word"]), "word");
  assert.equal(sniffHead(await head("excel-chart.xlsx"), ["excel"]), "excel");
  assert.equal(sniffHead(await head("ppt-show.ppsx"), ["powerpoint"]), "powerpoint");
  // An archive is an archive: that it is a workbook and no presentation is found when it is looked into.
  assert.equal(sniffHead(await head("excel-chart.xlsx"), ["powerpoint"]), "powerpoint");
  // The older container is let through, so that the engine can say what it is: an old format, or a password.
  assert.equal(sniffHead(await head("old-format.doc"), ["word"]), "word");
  assert.equal(sniffHead(await head("under-a-password.xlsx"), ["excel"]), "excel");
  // A table of text is what Excel to PDF takes besides workbooks - and nothing the other two take.
  assert.equal(sniffHead(await head("table.csv"), ["excel"]), "excel");
  assert.equal(sniffHead(await head("names-utf16.csv"), ["excel"]), "excel");
  assert.equal(sniffHead(await head("table.csv"), ["word"]), null);
  assert.equal(sniffHead(await head("table.csv"), ["powerpoint"]), null);
  // What is something else stays something else.
  assert.equal(sniffHead(await head("report.pdf"), ["word"]), null);
  assert.equal(sniffHead(await head("logo.png"), ["excel"]), null);
  assert.equal(sniffHead(new TextEncoder().encode("{\\rtf1\\ansi A document written out as text}"), ["word"]), null);
  assert.equal(sniffHead(new TextEncoder().encode("{\\rtf1\\ansi A document written out as text}"), ["excel"]), null);
  // And the tools that take no documents are as they were.
  assert.equal(sniffHead(await head("word-tables.docx"), ["pdf"]), null);
  assert.equal(sniffHead(await head("word-tables.docx"), ["text"]), null);
  assert.equal(sniffHead(await head("table.csv"), ["text"]), "text");
});
