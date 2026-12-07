/**
 * PDF to PowerPoint (src/engine/slides.ts): what the worker itself makes of the pictures of the
 * pages. The cases of the reference (scripts/engine-check-cases.mjs, "slides") hold the
 * presentations to their bytes; here the presentation is taken apart and looked at - its parts,
 * what they say of each other, and the pictures, which have to be the very files PDF to PNG and
 * PDF to JPG give.
 *
 * That PowerPoint, LibreOffice and python-pptx open what is written here is another check, made
 * with those programs (docs/19-phase-4b-verification.md).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { knownFailure } from "../../src/engine/failures";
import { runJob } from "../../src/engine/jobs";
import type { JobRequest, JobResult } from "../../src/engine/protocol";
import { pageList, pictureDpi, placed, PNG_BYTES_PER_PIXEL, PPTX_MIME, presentationParts, SLIDE_DPI, SLIDE_JPEG_QUALITY, slideSize } from "../../src/engine/slides";
import { nodeEngine, sampleFile, sha256 } from "./node-host";
import { readArchive, type Entry } from "./read-archive";

const engine = nodeEngine();

const job = (tool: JobRequest["tool"], files: JobRequest["files"], options: Record<string, unknown> = {}, memoryLimit = 0): JobRequest => ({ tool, files, options, memoryLimit, seed: "slides" });

async function refused(request: JobRequest): Promise<{ code: string; message: string; detail: Record<string, unknown> }> {
  try {
    await runJob(request, engine.host);
  } catch (thrown) {
    const failure = knownFailure(thrown);
    assert.ok(failure, `not an answer of the engine: ${String(thrown)}`);
    return failure;
  }
  throw new Error("the job gave a result");
}

const text = (entry: Entry | undefined): string => new TextDecoder("utf-8", { fatal: true }).decode(entry?.data ?? new Uint8Array(0));

/** The parts of a presentation, by their paths. */
async function partsOf(result: JobResult, index = 0): Promise<Map<string, Entry>> {
  const entries = await readArchive(result.outputs[index].blob);
  return new Map(entries.map((entry) => [entry.name, entry]));
}

/**
 * Every tag that is opened is closed, in order, and the text begins with the declaration every
 * part has. (Not a parser of XML: the parts are written by this project, in one known way.)
 */
function assertWellFormed(name: string, xml: string): void {
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<'), `${name} does not begin like a part`);
  const open: string[] = [];
  const tags = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>/g;
  let rest = xml.slice(xml.indexOf("?>") + 2);
  let last = 0;
  for (let match = tags.exec(rest); match; match = tags.exec(rest)) {
    const between = rest.slice(last, match.index);
    assert.ok(!between.includes("<") && !between.includes(">"), `${name}: something that is no tag stands at “${between.slice(0, 40)}”`);
    last = match.index + match[0].length;
    const [, closing, tag, , empty] = match;
    if (closing) {
      assert.equal(open.pop(), tag, `${name}: </${tag}> closes what was not opened`);
    } else if (!empty) {
      open.push(tag);
    }
  }
  rest = rest.slice(last);
  assert.equal(rest.trim(), "", `${name}: text after the last tag`);
  assert.deepEqual(open, [], `${name}: tags left open`);
}

const attribute = (xml: string, tag: string, name: string): string[] => [...xml.matchAll(new RegExp(`<${tag}\\b[^>]*\\s${name}="([^"]*)"`, "g"))].map((match) => match[1]);

/** The parts a part refers to, by the names it gives them: its relations, with every target resolved. */
function relationsOf(parts: Map<string, Entry>, part: string): Map<string, { kind: string; target: string }> {
  const slash = part.lastIndexOf("/");
  const folder = slash < 0 ? "" : part.slice(0, slash);
  const file = text(parts.get(`${folder ? `${folder}/` : ""}_rels/${part.slice(slash + 1)}.rels`));
  const found = new Map<string, { kind: string; target: string }>();
  for (const match of file.matchAll(/<Relationship Id="([^"]+)" Type="([^"]+)" Target="([^"]+)"\/>/g)) {
    const steps = folder ? folder.split("/") : [];
    for (const step of match[3].split("/")) {
      if (step === "..") {
        steps.pop();
      } else {
        steps.push(step);
      }
    }
    found.set(match[1], { kind: match[2].split("/").pop() ?? "", target: steps.join("/") });
  }
  return found;
}

test("a presentation is the parts PowerPoint expects, each well formed, and every one of them is named by another", async () => {
  const result = await runJob(job("pdf-to-powerpoint", [sampleFile("report.pdf")]), engine.host);
  assert.deepEqual(result.outputs.map((output) => [output.name, output.mime, output.facts]), [["report.pptx", PPTX_MIME, { pages: 3, slides: 3, jpegPages: 0 }]]);
  assert.deepEqual(result.stats, { files: 1, slides: 3 });
  assert.deepEqual(result.notes, []);
  const parts = await partsOf(result);
  assert.deepEqual([...parts.keys()], [
    "[Content_Types].xml",
    "_rels/.rels",
    "docProps/core.xml",
    "docProps/app.xml",
    "ppt/presentation.xml",
    "ppt/_rels/presentation.xml.rels",
    "ppt/slideMasters/slideMaster1.xml",
    "ppt/slideMasters/_rels/slideMaster1.xml.rels",
    "ppt/slideLayouts/slideLayout1.xml",
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
    "ppt/theme/theme1.xml",
    "ppt/slides/slide1.xml",
    "ppt/slides/_rels/slide1.xml.rels",
    "ppt/slides/slide2.xml",
    "ppt/slides/_rels/slide2.xml.rels",
    "ppt/slides/slide3.xml",
    "ppt/slides/_rels/slide3.xml.rels",
    "ppt/media/image1.png",
    "ppt/media/image2.png",
    "ppt/media/image3.png",
  ]);
  for (const [name, entry] of parts) {
    if (!name.startsWith("ppt/media/")) {
      assertWellFormed(name, text(entry));
    }
  }

  // The list of contents knows every part: by its ending, or by its own path.
  const types = text(parts.get("[Content_Types].xml"));
  const endings = new Set(attribute(types, "Default", "Extension"));
  const named = new Set(attribute(types, "Override", "PartName"));
  for (const name of parts.keys()) {
    if (name !== "[Content_Types].xml") {
      assert.ok(named.has(`/${name}`) || endings.has(name.split(".").pop() ?? ""), `${name} has no kind`);
    }
  }
  for (const path of named) {
    assert.ok(parts.has(path.slice(1)), `the list of contents names ${path}, which is not there`);
  }

  // From the archive to the presentation, to its master, layout, theme and slides, to their pictures: every target is there.
  const reached = new Set<string>(["[Content_Types].xml"]);
  const follow = (part: string): void => {
    for (const relation of relationsOf(parts, part).values()) {
      assert.ok(parts.has(relation.target), `${part} refers to ${relation.target}, which is not there`);
      if (!reached.has(relation.target)) {
        reached.add(relation.target);
        follow(relation.target);
      }
    }
  };
  assert.deepEqual([...relationsOf(parts, "").values()].map((relation) => relation.kind), ["officeDocument", "core-properties", "extended-properties"]);
  follow("");
  for (const name of parts.keys()) {
    assert.ok(reached.has(name) || name.includes("_rels/"), `${name} is referred to by nothing`);
  }

  // The presentation lists its slides in the order of the pages, each under a number of its own.
  const presentation = text(parts.get("ppt/presentation.xml"));
  const relations = relationsOf(parts, "ppt/presentation.xml");
  assert.deepEqual(attribute(presentation, "p:sldId", "r:id").map((id) => relations.get(id)?.target), ["ppt/slides/slide1.xml", "ppt/slides/slide2.xml", "ppt/slides/slide3.xml"]);
  assert.deepEqual(attribute(presentation, "p:sldId", "id"), ["256", "257", "258"]);
  assert.equal(relations.get(attribute(presentation, "p:sldMasterId", "r:id")[0])?.target, "ppt/slideMasters/slideMaster1.xml");
  assert.match(text(parts.get("docProps/core.xml")), /<dc:title>report<\/dc:title>/);
  assert.match(text(parts.get("docProps/app.xml")), /<Slides>3<\/Slides>/);
});

test("a slide is the size of its page, and holds the picture of the page and nothing else", async () => {
  const result = await runJob(job("pdf-to-powerpoint", [sampleFile("report.pdf")]), engine.host);
  const parts = await partsOf(result);
  const presentation = text(parts.get("ppt/presentation.xml"));
  // A sheet of A4 drawn at 200 dots per inch is 1654 by 2339 pixels: 4572 units of a slide for each.
  const slide = { width: Number(attribute(presentation, "p:sldSz", "cx")[0]), height: Number(attribute(presentation, "p:sldSz", "cy")[0]) };
  assert.deepEqual(slide, { width: 1654 * 4572, height: 2339 * 4572 });
  // What PDF to PNG gives for the same pages at the same resolution: the very same files.
  const pictures = await runJob(job("pdf-to-png", [sampleFile("report.pdf")], { dpi: SLIDE_DPI }), engine.host);
  for (const number of [1, 2, 3]) {
    const xml = text(parts.get(`ppt/slides/slide${number}.xml`));
    assert.equal((xml.match(/<p:pic>/g) ?? []).length, 1);
    assert.ok(!/<p:sp>|<p:txBody>|<a:t>/.test(xml), "no shape and no text beside the picture");
    assert.deepEqual([attribute(xml, "a:off", "x")[1], attribute(xml, "a:off", "y")[1], attribute(xml, "a:ext", "cx")[1], attribute(xml, "a:ext", "cy")[1]].map(Number), [0, 0, slide.width, slide.height]);
    assert.deepEqual(attribute(xml, "p:cNvPr", "descr"), [`Page ${number} of report.pdf`]);
    const relation = relationsOf(parts, `ppt/slides/slide${number}.xml`);
    assert.equal(relation.get(attribute(xml, "a:blip", "r:embed")[0])?.target, `ppt/media/image${number}.png`);
    assert.equal(relation.get("rId1")?.target, "ppt/slideLayouts/slideLayout1.xml");
    const drawn = pictures.outputs[number - 1];
    assert.deepEqual(parts.get(`ppt/media/image${number}.png`)?.data, new Uint8Array(await drawn.blob.arrayBuffer()), `the picture of page ${number} is the file PDF to PNG gives`);
  }
});

test("a page that would be a large PNG file is drawn again as a JPEG file, and no other", async () => {
  const result = await runJob(job("pdf-to-powerpoint", [sampleFile("photos.pdf"), sampleFile("customer-letter.pdf")]), engine.host);
  assert.deepEqual(result.outputs.map((output) => [output.name, output.facts]), [
    ["photos.pptx", { pages: 4, slides: 4, jpegPages: 4 }],
    ["customer-letter.pptx", { pages: 1, slides: 1, jpegPages: 0 }],
  ]);
  // The rule, as it is written: as a PNG file, more than a fifth of a byte for every pixel.
  for (const [name, large] of [["photos.pdf", true], ["customer-letter.pdf", false]] as const) {
    const asPng = await runJob(job("pdf-to-png", [sampleFile(name)], { dpi: SLIDE_DPI }), engine.host);
    for (const output of asPng.outputs) {
      assert.equal(output.size > Number(output.facts.width) * Number(output.facts.height) * PNG_BYTES_PER_PIXEL, large, `${output.name}: ${output.size} bytes`);
    }
  }
  const parts = await partsOf(result);
  const asJpeg = await runJob(job("pdf-to-jpg", [sampleFile("photos.pdf")], { dpi: SLIDE_DPI, jpegQuality: SLIDE_JPEG_QUALITY }), engine.host);
  for (const number of [1, 2, 3, 4]) {
    assert.ok(!parts.has(`ppt/media/image${number}.png`));
    assert.deepEqual(parts.get(`ppt/media/image${number}.jpg`)?.data, new Uint8Array(await asJpeg.outputs[number - 1].blob.arrayBuffer()), `the picture of page ${number} is the file PDF to JPG gives`);
    assert.equal(relationsOf(parts, `ppt/slides/slide${number}.xml`).get("rId2")?.target, `ppt/media/image${number}.jpg`);
  }
  // A fifth of the size, or less, of what the pages would take as PNG files.
  const asPng = await runJob(job("pdf-to-png", [sampleFile("photos.pdf")], { dpi: SLIDE_DPI }), engine.host);
  assert.ok(result.outputs[0].size < asPng.outputs.reduce((sum, output) => sum + output.size, 0) / 5);
  // The letter keeps every pixel as it was drawn.
  assert.ok((await partsOf(result, 1)).has("ppt/media/image1.png"));
});

test("the same pages give the same presentation, byte for byte", async () => {
  const first = await runJob(job("pdf-to-powerpoint", [sampleFile("mixed-sizes.pdf"), sampleFile("photos.pdf")]), engine.host);
  await new Promise((resolve) => setTimeout(resolve, 2100));
  const second = await runJob(job("pdf-to-powerpoint", [sampleFile("mixed-sizes.pdf"), sampleFile("photos.pdf")]), engine.host);
  assert.deepEqual(await Promise.all(first.outputs.map((output) => sha256(output.blob))), await Promise.all(second.outputs.map((output) => sha256(output.blob))));
});

test("a page of another size than the first is fitted into the slide and stands in its middle", async () => {
  const result = await runJob(job("pdf-to-powerpoint", [sampleFile("mixed-sizes.pdf")]), engine.host);
  assert.deepEqual(result.notes, ["The pages of “mixed-sizes.pdf” are not all of one size. The slides have the size of the first page; 9 pages of another size were fitted into it."]);
  const parts = await partsOf(result);
  const presentation = text(parts.get("ppt/presentation.xml"));
  const slide = { width: Number(attribute(presentation, "p:sldSz", "cx")[0]), height: Number(attribute(presentation, "p:sldSz", "cy")[0]) };
  const pictures = await runJob(job("pdf-to-png", [sampleFile("mixed-sizes.pdf")], { dpi: SLIDE_DPI }), engine.host);
  let fitted = 0;
  for (const [index, drawn] of pictures.outputs.entries()) {
    const xml = text(parts.get(`ppt/slides/slide${index + 1}.xml`));
    const [x, y, width, height] = [attribute(xml, "a:off", "x")[1], attribute(xml, "a:off", "y")[1], attribute(xml, "a:ext", "cx")[1], attribute(xml, "a:ext", "cy")[1]].map(Number);
    assert.ok(x >= 0 && y >= 0 && x + width <= slide.width && y + height <= slide.height, `page ${index + 1} leaves its slide`);
    // In the middle, to the unit; touching two opposite sides; and in the proportions it was drawn in.
    assert.ok(Math.abs(2 * x + width - slide.width) <= 1 && Math.abs(2 * y + height - slide.height) <= 1, `page ${index + 1} is not in the middle`);
    assert.ok(width === slide.width || height === slide.height, `page ${index + 1} is smaller than it could be`);
    assert.ok(Math.abs(width / height / (Number(drawn.facts.width) / Number(drawn.facts.height)) - 1) < 0.0005, `page ${index + 1} is stretched`);
    fitted += width === slide.width && height === slide.height ? 0 : 1;
  }
  assert.equal(fitted, 9);
});

test("where a picture stands on a slide", () => {
  const slide = { width: 1000, height: 2000 };
  assert.deepEqual(placed({ width: 1000, height: 2000 }, slide), { x: 0, y: 0, width: 1000, height: 2000 });
  // Wider than the slide: as wide as the slide, in the middle of its height.
  assert.deepEqual(placed({ width: 2000, height: 1000 }, slide), { x: 0, y: 750, width: 1000, height: 500 });
  // Narrower: as high as the slide, in the middle of its width.
  assert.deepEqual(placed({ width: 500, height: 2000 }, slide), { x: 250, y: 0, width: 500, height: 2000 });
  // Smaller in both: made larger until it touches.
  assert.deepEqual(placed({ width: 100, height: 100 }, slide), { x: 0, y: 500, width: 1000, height: 1000 });
  // Never beyond the slide, whatever rounding does.
  for (const paper of [{ width: 3333, height: 7777 }, { width: 7777, height: 3333 }, { width: 1, height: 999_999 }]) {
    const at = placed(paper, slide);
    assert.ok(at.x >= 0 && at.y >= 0 && at.x + at.width <= slide.width && at.y + at.height <= slide.height, JSON.stringify(at));
  }
});

test("a list of pages as the engine reads one", () => {
  assert.equal(pageList([3]), "3");
  assert.equal(pageList([1, 2, 3]), "1-3");
  assert.equal(pageList([1, 3, 4, 5, 9, 11, 12]), "1,3-5,9,11-12");
  assert.equal(pageList([]), "");
});

test("the resolution a picture was drawn at is read from its file", async () => {
  // As the engine writes them: asked for 200 dots per inch, and for others.
  for (const dpi of [200, 96, 131]) {
    const drawn = await runJob(job("pdf-to-png", [sampleFile("report.pdf")], { dpi, pages: "1" }), engine.host);
    // A PNG file counts its dots by the metre, in whole numbers: that is exact to a hundredth of a dot per inch.
    assert.ok(Math.abs((await pictureDpi(drawn.outputs[0].blob, "png")) - dpi) < 0.013, `PNG at ${dpi}`);
    const photograph = await runJob(job("pdf-to-jpg", [sampleFile("report.pdf")], { dpi, pages: "1" }), engine.host);
    assert.equal(await pictureDpi(photograph.outputs[0].blob, "jpg"), dpi, `JPEG at ${dpi}`);
  }
  // 200 to the inch is written into a PNG file as 7874 to the metre, and read back as exactly 200.
  const exact = await runJob(job("pdf-to-png", [sampleFile("report.pdf")], { dpi: 200, pages: "1" }), engine.host);
  assert.equal(await pictureDpi(exact.outputs[0].blob, "png"), 200);
  // A file that does not say - or is no picture at all - was drawn as asked.
  assert.equal(await pictureDpi(new Blob([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0x49, 0x44, 0x41, 0x54])]), "png"), SLIDE_DPI);
  assert.equal(await pictureDpi(new Blob([Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0, 2])]), "jpg"), SLIDE_DPI);
  assert.equal(await pictureDpi(new Blob([]), "png"), SLIDE_DPI);
  // Dots per centimetre, as some programs write them.
  const jfif = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 2, 0, 50, 0, 50, 0, 0]);
  assert.equal(await pictureDpi(new Blob([jfif]), "jpg"), 127);
});

/** A PDF of one page of the given size, in points, with a blue rectangle on it: written out object by object. */
function onePage(width: number, height: number): Blob {
  const drawing = `0.2 0.4 0.8 rg\n${width / 10} ${height / 10} ${width * 0.8} ${height * 0.8} re\nf\n`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Contents 4 0 R /Resources << >> >>`,
    `<< /Length ${drawing.length} >>\nstream\n${drawing}endstream`,
  ];
  let file = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(file.length);
    file += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const table = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return new Blob([file]);
}

test("a very large page is drawn with fewer dots, and its slide still has the size of the page", async () => {
  // A poster of 4000 by 3000 points - 55.6 by 41.7 inches: at 200 dots per inch it would be 92 million pixels, and the engine draws at most 40 million.
  const poster = { blob: onePage(4000, 3000), name: "poster.pdf" };
  const result = await runJob(job("pdf-to-powerpoint", [poster]), engine.host);
  assert.equal(result.notes.length, 1);
  const lowered = /^Page 1 of “poster\.pdf” is very large and was drawn at (\d+) dpi instead of 200\.$/.exec(result.notes[0]);
  assert.ok(lowered, result.notes[0]);
  assert.ok(Number(lowered[1]) > 100 && Number(lowered[1]) < 140, `drawn at ${lowered[1]} dpi`);
  const parts = await partsOf(result);
  const presentation = text(parts.get("ppt/presentation.xml"));
  const slide = { width: Number(attribute(presentation, "p:sldSz", "cx")[0]), height: Number(attribute(presentation, "p:sldSz", "cy")[0]) };
  // 12,700 units of a slide are a point: the slide is the page, to the half per cent that a whole number of dots per inch allows.
  assert.ok(Math.abs(slide.width / 12_700 / 4000 - 1) < 0.005 && Math.abs(slide.height / 12_700 / 3000 - 1) < 0.005, `${slide.width / 12_700} by ${slide.height / 12_700} points`);
  const xml = text(parts.get("ppt/slides/slide1.xml"));
  assert.deepEqual([attribute(xml, "a:off", "x")[1], attribute(xml, "a:off", "y")[1], attribute(xml, "a:ext", "cx")[1], attribute(xml, "a:ext", "cy")[1]].map(Number), [0, 0, slide.width, slide.height]);

  // A sheet larger than a slide can be - 100 by 50 inches - gives the largest slide of its proportions.
  const sheet = await runJob(job("pdf-to-powerpoint", [{ blob: onePage(7200, 3600), name: "sheet.pdf" }]), engine.host);
  const sheetParts = await partsOf(sheet);
  const sizes = text(sheetParts.get("ppt/presentation.xml"));
  const largest = { width: Number(attribute(sizes, "p:sldSz", "cx")[0]), height: Number(attribute(sizes, "p:sldSz", "cy")[0]) };
  assert.equal(largest.width, 56 * 914_400);
  assert.ok(Math.abs(largest.height - 28 * 914_400) < 914_400 / 100, `${largest.height / 914_400} inches high`);
  const sheetSlide = text(sheetParts.get("ppt/slides/slide1.xml"));
  assert.deepEqual([attribute(sheetSlide, "a:ext", "cx")[1], attribute(sheetSlide, "a:ext", "cy")[1]].map(Number), [largest.width, largest.height]);
});

test("what is refused names the file among those of the task, in the words of the other tools", async () => {
  const locked = await refused(job("pdf-to-powerpoint", [sampleFile("report.pdf"), sampleFile("locked.pdf")]));
  assert.deepEqual(locked, { code: "PASSWORD_REQUIRED", message: "“locked.pdf” is password protected. Enter its password to continue.", detail: { file: "locked.pdf", index: 1 } });
  const wrong = await refused(job("pdf-to-powerpoint", [sampleFile("report.pdf"), sampleFile("report.pdf"), sampleFile("locked.pdf", "nope")]));
  assert.deepEqual(wrong, { code: "WRONG_PASSWORD", message: "The password for “locked.pdf” is not correct.", detail: { file: "locked.pdf", index: 2 } });
  const none = await refused(job("pdf-to-powerpoint", []));
  assert.deepEqual(none, { code: "INVALID_OPTIONS", message: "Add at least one PDF file.", detail: {} });
  // A page that cannot be drawn with the memory the task was given: said of the slide, without advice about a choice this tool does not have.
  // (30 MB are enough for a sheet of A4 at 200 dots per inch, and not for the sheet of A3 the second file begins with.)
  const tight = await refused(job("pdf-to-powerpoint", [sampleFile("report.pdf"), sampleFile("page-boxes.pdf")], {}, 30 * 1024 * 1024));
  assert.equal(tight.code, "TOO_LARGE_FOR_DEVICE");
  assert.match(tight.message, /^Page \d+ of “page-boxes\.pdf” is too large to be drawn as a slide with the memory this device allows\.$/);
  assert.equal(tight.detail.file, "page-boxes.pdf");
});

test("what the engine could not draw is said of the slides, once", async () => {
  const result = await runJob(job("pdf-to-powerpoint", [sampleFile("east-asian.pdf")]), engine.host);
  assert.deepEqual(result.notes, ["“east-asian.pdf” has Chinese, Japanese or Korean text in a font that is not part of the file. This application cannot read such text yet: it is missing from the slides."]);
});

test("a task tells how far it is, file by file, and never goes back", async () => {
  const seen: Array<[number, string]> = [];
  const host = { ...engine.host, progress: (fraction: number, message: string) => void seen.push([fraction, message]) };
  await runJob(job("pdf-to-powerpoint", [sampleFile("report.pdf"), sampleFile("photos.pdf")]), host);
  const fractions = seen.map(([fraction]) => fraction);
  assert.deepEqual(fractions, [...fractions].sort((a, b) => a - b), JSON.stringify(seen));
  assert.equal(seen[seen.length - 1][0], 1);
  assert.equal(seen[seen.length - 1][1], "Done");
  assert.equal(seen.filter(([, message]) => message === "Done").length, 1, "it is done once");
  assert.equal(seen.filter(([, message]) => message === "Writing the presentation").length, 2);
  assert.ok(seen.some(([fraction, message]) => fraction < 0.5 && message === "Rendered page 3 of 3"));
});

test("the parts of a presentation follow from its pages alone", () => {
  const picture = new Blob([new Uint8Array(10)]);
  const { parts, slide, fitted } = presentationParts(
    [
      { number: 2, width: 2000, height: 1000, dpi: 200, picture, kind: "png" },
      { number: 5, width: 1000, height: 1000, dpi: 100, picture, kind: "jpg" },
    ],
    'A "quoted" & <odd> name.pdf',
  );
  // Ten inches by five: 914,400 units an inch.
  assert.deepEqual(slide, { width: 9_144_000, height: 4_572_000 });
  assert.equal(fitted, 1);
  const named = new Map(parts.map((part) => [part.name, part.data]));
  const read = (name: string): string => new TextDecoder().decode(named.get(name) as Uint8Array);
  assert.ok(named.get("ppt/media/image1.png") === picture && named.get("ppt/media/image2.jpg") === picture, "the pictures go in as they are, not as copies");
  // What a name holds that XML reads as its own is written out.
  assert.match(read("ppt/slides/slide1.xml"), /descr="Page 2 of A &quot;quoted&quot; &amp; &lt;odd&gt; name\.pdf"/);
  // (The title is the name as a result is named after it: without what a file name cannot hold.)
  assert.match(read("docProps/core.xml"), /<dc:title>A _quoted_ &amp; _odd_ name<\/dc:title>/);
  // The second page is a square of ten inches on a slide of ten by five: five by five, in the middle.
  assert.match(read("ppt/slides/slide2.xml"), /<a:off x="2286000" y="0"\/><a:ext cx="4572000" cy="4572000"\/>/);
  // A page smaller than an inch, or larger than 56: the slide is what PowerPoint accepts, in the proportions of the page.
  const tiny = presentationParts([{ number: 1, width: 100, height: 200, dpi: 200, picture, kind: "png" }], "tiny.pdf");
  assert.deepEqual(tiny.slide, { width: 914_400, height: 2 * 914_400 });
  const huge = presentationParts([{ number: 1, width: 12_000, height: 6000, dpi: 100, picture, kind: "png" }], "huge.pdf");
  assert.deepEqual(huge.slide, { width: 56 * 914_400, height: 28 * 914_400 });
  assert.equal(huge.fitted, 0, "the page fills its slide");
  // Only a page so long and narrow that both cannot be had loses its proportions - and is still fitted, not cut.
  assert.deepEqual(slideSize({ width: 914_400 / 2, height: 100 * 914_400 }), { width: 914_400, height: 56 * 914_400 });
  assert.deepEqual(placed({ width: 914_400 / 2, height: 100 * 914_400 }, { width: 914_400, height: 56 * 914_400 }), { x: 329_184, y: 0, width: 256_032, height: 51_206_400 });
});
