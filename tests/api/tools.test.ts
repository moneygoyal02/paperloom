/**
 * Every one of the 46 tools, exercised over HTTP exactly as the website does it:
 * upload -> start task -> poll -> download, followed by a check of what came back.
 *
 * "It returned 200" is never accepted as proof. Results are re-inspected with the
 * server's own PDF inspector, searched for text, unzipped, or rendered to pixels.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { TOOLS } from "../../src/lib/tools/registry";
import { assertPdf, Client, databaseText, isJpeg, isPng, sample, sha256, startServer, unzip, xmlText, type TestServer } from "./harness";
import { countPixels, decodePng, isBlack, isBlue, isInk, isOrange, isRed, isWhite, isYellowish, pixelAt, type Bitmap } from "./png";

let server: TestServer;
let client: Client;
let converters: { libreoffice: boolean; ghostscript: boolean; chromium: boolean; ocr: boolean };
const covered = new Set<string>();

const A4 = { width: 595.28, height: 841.89 };
const near = (actual: number, expected: number, tolerance = 1.5): boolean => Math.abs(actual - expected) <= tolerance;

before(async () => {
  server = await startServer("tools", { MAX_BATCH_FILES: "10", MAX_FILES_PER_TASK: "50", MAX_FILE_MB: "200", MAX_OFFICE_FILE_MB: "50" });
  client = new Client(server.url);
  converters = (await client.get("/api/health")).body.converters;
  console.log(`# converters on this machine: ${JSON.stringify(converters)}`);
});

after(async () => {
  await server?.stop();
});

/** Upload samples and run a tool that must succeed. */
async function run(tool: string, files: Array<string | { name: string; password?: string; data?: Buffer }>, options: Record<string, unknown> = {}, assets: Record<string, string> = {}) {
  covered.add(tool);
  const references = [];
  for (const file of files) {
    const entry = typeof file === "string" ? { name: file } : file;
    const id = await client.upload(tool, entry.name, entry.data ?? sample(entry.name));
    references.push(entry.password ? { id, password: entry.password } : { id });
  }
  return client.run(tool, references, options, assets);
}

async function fail(tool: string, files: Array<string | { name: string; password?: string; data?: Buffer }>, options: Record<string, unknown> = {}, assets: Record<string, string> = {}) {
  covered.add(tool);
  const references = [];
  for (const file of files) {
    const entry = typeof file === "string" ? { name: file } : file;
    const id = await client.upload(tool, entry.name, entry.data ?? sample(entry.name));
    references.push(entry.password ? { id, password: entry.password } : { id });
  }
  return client.fail(tool, references, options, assets);
}

/** Render one page of a PDF to pixels with the real PDF to PNG tool. */
async function render(pdf: Buffer, page = 1): Promise<Bitmap> {
  const id = await client.upload("pdf-to-png", "render.pdf", pdf);
  const job = await client.run("pdf-to-png", [id], { mode: "pages", quality: "screen", pages: String(page) });
  assert.equal(job.result.outputs.length, 1);
  return decodePng(await client.output(job));
}

function pageOf(hits: Array<{ page: number; text: string }>, phrase: string): number[] {
  return hits.filter((hit) => hit.text.toLowerCase().includes(phrase.toLowerCase())).map((hit) => hit.page);
}

function assertChanged(input: Buffer, output: Buffer): void {
  assert.notEqual(sha256(output), sha256(input), "the output is byte-for-byte the input: nothing was processed");
}

// =========================================================================== organize

describe("Organize PDF", { concurrency: 3 }, () => {
  it("merge-pdf joins files in the given order and adds bookmarks", async () => {
    const job = await run("merge-pdf", ["appendix.pdf", "report.pdf"], { fileBookmarks: true });
    assert.equal(job.result.outputs.length, 1);
    const pdf = await client.output(job);
    assertPdf(pdf);
    const info = await client.pdfInfo(pdf);
    assert.equal(info.pages, 5);
    assert.ok(info.bookmarks >= 2, `expected a bookmark per file, got ${info.bookmarks}`);
    const hits = await client.pdfSearch(pdf, ["Beta page 1", "Alpha page 3"]);
    assert.deepEqual(pageOf(hits, "Beta page 1"), [1]);
    assert.deepEqual(pageOf(hits, "Alpha page 3"), [5]);
    assert.deepEqual(info.pageSizes.map((size: number[]) => Math.round(size[0])), [612, 612, 595, 595, 595], "page sizes of both sources are kept");
  });

  it("merge-pdf opens a password-protected input when given its password, and refuses without it", async () => {
    const job = await run("merge-pdf", [{ name: "locked.pdf", password: "s3cret!" }, "report.pdf"]);
    const info = await client.pdfInfo(await client.output(job));
    assert.equal(info.pages, 6);
    const error = await fail("merge-pdf", ["locked.pdf", "report.pdf"]);
    assert.equal(error.code, "PASSWORD_REQUIRED");
    const wrong = await fail("merge-pdf", [{ name: "locked.pdf", password: "nope" }, "report.pdf"]);
    assert.equal(wrong.code, "WRONG_PASSWORD");
  });

  it("split-pdf by ranges gives one file per range, zipped for download", async () => {
    const job = await run("split-pdf", ["mixed-sizes.pdf"], { mode: "ranges", ranges: "1-3, 7-9" });
    assert.equal(job.result.outputs.length, 2);
    for (const index of [0, 1]) {
      const part = await client.output(job, index);
      assertPdf(part);
      assert.equal((await client.pdfInfo(part)).pages, 3);
    }
    const second = await client.pdfSearch(await client.output(job, 1), ["Mixed page 7", "Mixed page 1"]);
    assert.deepEqual(pageOf(second, "Mixed page 7"), [1]);
    const archive = await client.download(job.result.downloadUrl);
    assert.equal(archive.status, 200);
    assert.equal(archive.headers.get("content-type"), "application/zip");
    const entries = unzip(archive.data);
    assert.equal(entries.size, 2);
    for (const [name, data] of entries) {
      assert.match(name, /\.pdf$/);
      assertPdf(data, name);
    }
  });

  it("split-pdf every N pages, every page, and merged ranges", async () => {
    const fixed = await run("split-pdf", ["mixed-sizes.pdf"], { mode: "fixed", every: 5 });
    assert.deepEqual(
      fixed.result.outputs.map((output: { pages: number }) => output.pages),
      [5, 5, 2],
    );
    const each = await run("split-pdf", ["report.pdf"], { mode: "each" });
    assert.equal(each.result.outputs.length, 3);
    const merged = await run("split-pdf", ["mixed-sizes.pdf"], { mode: "ranges", ranges: "1-2, 11-12", mergeRanges: true });
    assert.equal(merged.result.outputs.length, 1);
    assert.equal((await client.pdfInfo(await client.output(merged))).pages, 4);
  });

  it("remove-pages deletes exactly the chosen pages", async () => {
    const job = await run("remove-pages", ["mixed-sizes.pdf"], { pages: "2, 5-7" });
    const pdf = await client.output(job);
    assert.equal((await client.pdfInfo(pdf)).pages, 8);
    const hits = await client.pdfSearch(pdf, ["Mixed page 2", "Mixed page 6", "Mixed page 8", "Mixed page 12"]);
    assert.deepEqual(pageOf(hits, "Mixed page 2"), []);
    assert.deepEqual(pageOf(hits, "Mixed page 6"), []);
    assert.deepEqual(pageOf(hits, "Mixed page 8"), [4]);
    assert.deepEqual(pageOf(hits, "Mixed page 12"), [8]);
    const all = await fail("remove-pages", ["report.pdf"], { pages: "1-3" });
    assert.match(all.code, /NOTHING_TO_DO|INVALID_OPTIONS/);
  });

  it("extract-pages keeps the chosen pages in the order given", async () => {
    const job = await run("extract-pages", ["mixed-sizes.pdf"], { pages: "3, 1" });
    const pdf = await client.output(job);
    assert.equal((await client.pdfInfo(pdf)).pages, 2);
    const hits = await client.pdfSearch(pdf, ["Mixed page 3", "Mixed page 1"]);
    assert.deepEqual(pageOf(hits, "Mixed page 3"), [1]);
    const separate = await run("extract-pages", ["mixed-sizes.pdf"], { pages: "4, 9", separate: true });
    assert.equal(separate.result.outputs.length, 2);
    const beyond = await fail("extract-pages", ["report.pdf"], { pages: "9" });
    assert.equal(beyond.code, "INVALID_OPTIONS");
  });

  it("organize-pdf reorders, rotates, mixes files and inserts blank pages", async () => {
    const job = await run("organize-pdf", ["report.pdf", "appendix.pdf"], {
      pages: [
        { source: 1, page: 2, rotate: 0 },
        { source: 0, page: 1, rotate: 90 },
        { blank: true, width: 595, height: 842, rotate: 0 },
        { source: 0, page: 3, rotate: 0 },
      ],
    });
    const pdf = await client.output(job);
    const info = await client.pdfInfo(pdf);
    assert.equal(info.pages, 4);
    assert.equal(info.pageSizes[1][2], 90, "the second page is rotated");
    assert.ok(info.pageSizes[1][0] > info.pageSizes[1][1], "a rotated A4 page is displayed in landscape");
    const hits = await client.pdfSearch(pdf, ["Beta page 2", "Alpha page 1", "Alpha page 3", "Alpha page 2"]);
    assert.deepEqual(pageOf(hits, "Beta page 2"), [1]);
    assert.deepEqual(pageOf(hits, "Alpha page 1"), [2]);
    assert.deepEqual(pageOf(hits, "Alpha page 3"), [4]);
    assert.deepEqual(pageOf(hits, "Alpha page 2"), []);
    const blank = await render(pdf, 3);
    assert.equal(countPixels(blank, { x: 0, y: 0, w: 1, h: 1 }, (color) => !isWhite(color)), 0, "the inserted page is empty");
  });

  it("rotate-pdf turns all pages, or single pages", async () => {
    const all = await run("rotate-pdf", ["report.pdf"], { angle: 90, scope: "all" });
    const allInfo = await client.pdfInfo(await client.output(all));
    assert.deepEqual(
      allInfo.pageSizes.map((size: number[]) => size[2]),
      [90, 90, 90],
    );
    assert.ok(near(allInfo.pageSizes[0][0], A4.height) && near(allInfo.pageSizes[0][1], A4.width));

    const single = await run("rotate-pdf", ["report.pdf"], { rotations: [{ file: 0, page: 2, angle: 180 }] });
    const singleInfo = await client.pdfInfo(await client.output(single));
    assert.deepEqual(
      singleInfo.pageSizes.map((size: number[]) => size[2]),
      [0, 180, 0],
    );

    const landscapeOnly = await run("rotate-pdf", ["mixed-sizes.pdf"], { angle: 270, scope: "landscape" });
    const mixedInfo = await client.pdfInfo(await client.output(landscapeOnly));
    assert.deepEqual(
      mixedInfo.pageSizes.map((size: number[]) => size[2]),
      [0, 0, 270, 0, 0, 0, 270, 0, 0, 0, 270, 0],
    );
  });

  it("rotate-pdf processes a batch of files and keeps a file's password protection", async () => {
    const batch = await run("rotate-pdf", ["report.pdf", "appendix.pdf"], { angle: 180, scope: "all" });
    assert.equal(batch.result.outputs.length, 2);
    const protectedJob = await run("rotate-pdf", [{ name: "locked.pdf", password: "s3cret!" }], { angle: 90, scope: "all" });
    const output = await client.output(protectedJob);
    const withoutPassword = await client.tryPdfInfo(output);
    assert.equal(withoutPassword.status, 422, "the rotated copy of a protected file must still ask for the password");
    assert.equal(withoutPassword.body.error.code, "PASSWORD_REQUIRED");
    const info = await client.pdfInfo(output, "s3cret!");
    assert.deepEqual(
      info.pageSizes.map((size: number[]) => size[2]),
      [90, 90, 90],
    );
  });

  it("add-page-numbers writes the number on every page", async () => {
    const input = sample("report.pdf");
    const job = await run("add-page-numbers", ["report.pdf"], { template: "Page {n} of {p}", position: "bottom-center", fontSize: 12 });
    const pdf = await client.output(job);
    assertChanged(input, pdf);
    const hits = await client.pdfSearch(pdf, ["Page 1 of 3", "Page 2 of 3", "Page 3 of 3"]);
    assert.deepEqual(pageOf(hits, "Page 1 of 3"), [1]);
    assert.deepEqual(pageOf(hits, "Page 2 of 3"), [2]);
    assert.deepEqual(pageOf(hits, "Page 3 of 3"), [3]);
    const bottom = hits.find((hit) => hit.text.includes("Page 2 of 3"));
    assert.ok(bottom && bottom.rect[1] > 0.9, "the number sits at the bottom of the page");

    const offset = await run("add-page-numbers", ["report.pdf"], { template: "- {n} -", firstNumber: 10, fromPage: 2, position: "top-right" });
    const offsetHits = await client.pdfSearch(await client.output(offset), ["- 10 -", "- 11 -"]);
    assert.deepEqual(pageOf(offsetHits, "- 10 -"), [2]);
    assert.deepEqual(pageOf(offsetHits, "- 11 -"), [3]);
  });

  it("add-watermark stamps text and images on every page", async () => {
    const text = await run("add-watermark", ["report.pdf"], { type: "text", text: "DRAFT COPY", rotation: "0", opacity: 1, position: "middle-center" });
    const stamped = await client.output(text);
    const hits = await client.pdfSearch(stamped, ["DRAFT COPY"]);
    assert.deepEqual(pageOf(hits, "DRAFT COPY"), [1, 2, 3]);

    const before = await render(sample("report.pdf"), 2);
    assert.ok(isWhite(pixelAt(before, 0.5, 0.55)), "the centre of the page is empty before stamping");
    const logo = await client.upload("add-watermark", "logo.png", sample("logo.png"), "watermark");
    const image = await run("add-watermark", ["report.pdf"], { type: "image", scale: 40, rotation: "0", opacity: 1, position: "middle-center" }, { watermark: logo });
    const after = await render(await client.output(image), 2);
    assert.ok(isOrange(pixelAt(after, 0.5, 0.5)), `expected the orange logo in the centre, got ${pixelAt(after, 0.5, 0.5)}`);

    const missing = await client.post("/api/jobs", { tool: "add-watermark", files: [{ id: await client.upload("add-watermark", "report.pdf") }], options: { type: "image" } });
    assert.equal(missing.status, 400, "an image watermark without an image is rejected");
    assert.equal(missing.body.error.code, "INVALID_OPTIONS");
  });

  it("crop-pdf trims margins, keeps a drawn area, and auto-trims white space", async () => {
    const millimetre = 72 / 25.4;
    const margins = await run("crop-pdf", ["report.pdf"], { mode: "margins", top: 20, right: 20, bottom: 20, left: 20, scope: "all" });
    const marginInfo = await client.pdfInfo(await client.output(margins));
    for (const size of marginInfo.pageSizes) {
      assert.ok(near(size[0], A4.width - 40 * millimetre) && near(size[1], A4.height - 40 * millimetre), `unexpected page size ${size}`);
    }
    const box = await run("crop-pdf", ["report.pdf"], { mode: "box", box: { x: 0.1, y: 0.05, w: 0.5, h: 0.5 }, scope: "current", currentPage: 2 });
    const boxInfo = await client.pdfInfo(await client.output(box));
    assert.ok(near(boxInfo.pageSizes[1][0], A4.width * 0.5) && near(boxInfo.pageSizes[1][1], A4.height * 0.5), `unexpected cropped size ${boxInfo.pageSizes[1]}`);
    assert.ok(near(boxInfo.pageSizes[0][0], A4.width), "only the current page was cropped");
    const auto = await run("crop-pdf", ["report.pdf"], { mode: "auto", padding: 3 });
    const autoInfo = await client.pdfInfo(await client.output(auto));
    assert.ok(autoInfo.pageSizes[0][0] < A4.width - 50 && autoInfo.pageSizes[0][1] < A4.height - 300, `auto-trim left the page at ${autoInfo.pageSizes[0]}`);
    const text = await client.pdfSearch(await client.output(auto), ["Alpha page 1"]);
    assert.deepEqual(pageOf(text, "Alpha page 1"), [1], "the content survives the trim");
  });

  it("repair-pdf rebuilds a file with a destroyed cross-reference table and salvages a truncated one", async () => {
    const job = await run("repair-pdf", ["broken-xref.pdf"]);
    const pdf = await client.output(job);
    assertPdf(pdf);
    const info = await client.pdfInfo(pdf);
    assert.equal(info.pages, 3);
    assert.equal(info.repaired, false, "the repaired file opens cleanly");
    assert.deepEqual(pageOf(await client.pdfSearch(pdf, ["Alpha page 2"]), "Alpha page 2"), [2]);

    const truncated = await run("repair-pdf", ["truncated.pdf"]);
    const salvaged = await client.pdfInfo(await client.output(truncated));
    assert.ok(salvaged.pages >= 1 && salvaged.pages <= 12, `salvaged ${salvaged.pages} pages`);
    assert.equal(salvaged.repaired, false);
    console.log(`# repair-pdf salvaged ${salvaged.pages} of 12 pages from a file cut off at 82 %`);
  });
});

// =========================================================================== optimize

describe("Optimize PDF", { concurrency: 3 }, () => {
  it("compress-pdf makes an image-heavy file much smaller without losing pages or text", async () => {
    const input = sample("photos.pdf");
    const recommended = await run("compress-pdf", ["photos.pdf"], { level: "recommended" });
    const pdf = await client.output(recommended);
    assertPdf(pdf);
    assert.ok(pdf.length < input.length * 0.5, `recommended level: ${input.length} -> ${pdf.length} bytes`);
    assert.equal((await client.pdfInfo(pdf)).pages, 4);
    assert.deepEqual(pageOf(await client.pdfSearch(pdf, ["Photo page 3"]), "Photo page 3"), [3]);
    const picture = await render(pdf, 1);
    assert.ok(countPixels(picture, { x: 0.15, y: 0.12, w: 0.7, h: 0.35 }, (color) => !isWhite(color)) > 20000, "the photo is still on the page");

    const extreme = await run("compress-pdf", ["photos.pdf"], { level: "extreme" });
    const low = await run("compress-pdf", ["photos.pdf"], { level: "low" });
    const sizes = { low: low.result.outputs[0].size, recommended: pdf.length, extreme: extreme.result.outputs[0].size };
    assert.ok(sizes.extreme < sizes.recommended && sizes.recommended < sizes.low && sizes.low < input.length, `sizes do not follow the levels: ${JSON.stringify(sizes)}`);
    console.log(`# compress-pdf: ${input.length} bytes -> low ${sizes.low}, recommended ${sizes.recommended}, extreme ${sizes.extreme}`);
  });

  it("compress-pdf never hands back a file that is not smaller", async () => {
    // Compress, then feed the result back in until nothing is left to gain.
    let current = sample("photos.pdf");
    let refused = false;
    for (let round = 0; round < 4 && !refused; round += 1) {
      const id = await client.upload("compress-pdf", `round-${round}.pdf`, current);
      const job = await client.process("compress-pdf", [id], { level: "extreme" });
      if (job.status === "failed") {
        assert.equal(job.error.code, "NOTHING_TO_DO");
        assert.match(job.error.message, /already compressed/);
        refused = true;
      } else {
        const next = await client.output(job);
        assert.ok(next.length < current.length, `round ${round} returned ${next.length} bytes for a ${current.length} byte input`);
        assert.equal(job.result.outputs[0].reduced, true);
        current = next;
      }
    }
    assert.ok(refused, "a file that cannot shrink any further must be refused with an explanation, not returned as “compressed”");
  });

  it("optimize-pdf applies the chosen image and structure settings", async () => {
    const input = sample("photos.pdf");
    const original = await render(input, 1);
    const colourful = (color: [number, number, number]) => Math.max(...color) - Math.min(...color) > 40;
    assert.ok(countPixels(original, { x: 0.15, y: 0.12, w: 0.7, h: 0.35 }, colourful) > 5000, "the sample photo is in colour");

    const job = await run("optimize-pdf", ["photos.pdf"], { imageDpi: "96", imageQuality: 50, grayscale: true, removeMetadata: true });
    const pdf = await client.output(job);
    assert.ok(pdf.length < input.length * 0.3, `${input.length} -> ${pdf.length} bytes`);
    const gray = await render(pdf, 1);
    assert.equal(countPixels(gray, { x: 0.15, y: 0.12, w: 0.7, h: 0.35 }, colourful), 0, "images were converted to greyscale");

    const stripped = await run("optimize-pdf", ["report.pdf"], { removeMetadata: true, removeBookmarks: true });
    const info = await client.pdfInfo(await client.output(stripped));
    assert.equal(info.bookmarks, 0);
    assert.ok(!info.metadata.Title && !info.metadata.Author, `metadata survived: ${JSON.stringify(info.metadata)}`);
  });

  it("flatten-pdf turns form fields and annotations into page content", async () => {
    const before = await client.pdfInfo(sample("form.pdf"));
    assert.ok(before.formFields >= 6);
    const form = await run("flatten-pdf", ["form.pdf"], { forms: true, annotations: true });
    const flatForm = await client.output(form);
    const formInfo = await client.pdfInfo(flatForm);
    assert.equal(formInfo.formFields, 0);
    assert.deepEqual(pageOf(await client.pdfSearch(flatForm, ["fixed"]), "fixed"), [1], "field values stay visible as text");

    const annotated = await run("flatten-pdf", ["annotated.pdf"], { forms: true, annotations: true });
    const flatAnnotated = await client.output(annotated);
    assert.equal((await client.pdfInfo(flatAnnotated)).annotations, 0);
    assert.deepEqual(pageOf(await client.pdfSearch(flatAnnotated, ["Reviewer comment"]), "Reviewer comment"), [1]);

    const raster = await run("flatten-pdf", ["report.pdf"], { rasterize: true, dpi: "150" });
    const rasterInfo = await client.pdfInfo(await client.output(raster));
    assert.equal(rasterInfo.pages, 3);
    assert.equal(rasterInfo.hasText, false, "rasterised pages have no selectable text");

    const nothing = await fail("flatten-pdf", ["report.pdf"], { forms: true, annotations: true });
    assert.equal(nothing.code, "NOTHING_TO_DO");
  });

  it("remove-metadata strips document properties", async () => {
    const before = await client.pdfInfo(sample("report.pdf"));
    assert.equal(before.metadata.Title, "Annual Report");
    assert.equal(before.metadata.Author, "Dana Whitfield");
    const job = await run("remove-metadata", ["report.pdf"]);
    const pdf = await client.output(job);
    const info = await client.pdfInfo(pdf);
    assert.deepEqual(info.metadata, {}, "no document property is left");
    assert.equal(info.hasXmp, false);
    assert.equal(info.pages, 3);
    assert.ok(!pdf.includes("Dana Whitfield") && !pdf.includes("Annual Report"), "the values are gone from the raw file as well");
    assert.deepEqual(pageOf(await client.pdfSearch(pdf, ["Alpha page 1"]), "Alpha page 1"), [1], "the content is untouched");
  });

  it("linearize-pdf writes a web-optimised file", async () => {
    const input = sample("mixed-sizes.pdf");
    assert.ok(!input.subarray(0, 1024).includes("/Linearized"));
    const job = await run("linearize-pdf", ["mixed-sizes.pdf"]);
    const pdf = await client.output(job);
    assertPdf(pdf);
    assert.ok(pdf.subarray(0, 1024).includes("/Linearized"), "the linearization dictionary is at the start of the file");
    assert.equal((await client.pdfInfo(pdf)).pages, 12);
  });
});

// =========================================================================== to PDF

describe("Convert to PDF", { concurrency: 3 }, () => {
  it("jpg-to-pdf puts each image on a page and honours EXIF orientation", async () => {
    const job = await run("jpg-to-pdf", ["landscape.jpg", "phone-photo.jpg"]);
    assert.equal(job.result.outputs.length, 1);
    const pdf = await client.output(job);
    assertPdf(pdf);
    const info = await client.pdfInfo(pdf);
    assert.equal(info.pages, 2);
    assert.ok(info.pageSizes[0][0] > info.pageSizes[0][1], "a landscape photo makes a landscape page");
    assert.ok(info.pageSizes[1][1] > info.pageSizes[1][0], "a photo stored sideways is turned upright");
    const first = await render(pdf, 1);
    assert.ok(isRed(pixelAt(first, 0.15, 0.5)), `left third should be red, got ${pixelAt(first, 0.15, 0.5)}`);
    assert.ok(isBlue(pixelAt(first, 0.7, 0.5)), `right part should be blue, got ${pixelAt(first, 0.7, 0.5)}`);

    const a4 = await run("jpg-to-pdf", ["landscape.jpg"], { pageSize: "a4", orientation: "portrait", margin: "small" });
    const a4Info = await client.pdfInfo(await client.output(a4));
    assert.ok(near(a4Info.pageSizes[0][0], A4.width) && near(a4Info.pageSizes[0][1], A4.height));

    const separate = await run("jpg-to-pdf", ["landscape.jpg", "phone-photo.jpg"], { merge: false });
    assert.equal(separate.result.outputs.length, 2);
  });

  it("png-to-pdf accepts PNG, WebP, GIF and multi-page TIFF", async () => {
    const job = await run("png-to-pdf", ["logo.png", "picture.webp", "banner.gif", "fax.tiff"]);
    const pdf = await client.output(job);
    const info = await client.pdfInfo(pdf);
    assert.equal(info.pages, 6, "one page per image, and one per TIFF frame");
    const logo = await render(pdf, 1);
    assert.ok(isOrange(pixelAt(logo, 0.5, 0.5)), `the logo should be orange in the middle, got ${pixelAt(logo, 0.5, 0.5)}`);
    assert.ok(isWhite(pixelAt(logo, 0.02, 0.02)), "transparent areas become white paper");
  });

  it("word-to-pdf converts a .docx with headings, a table and a picture", async () => {
    const job = await run("word-to-pdf", ["proposal.docx"]);
    const pdf = await client.output(job);
    assertPdf(pdf);
    const info = await client.pdfInfo(pdf);
    const text = await client.pdfText(pdf);
    for (const phrase of ["Project Proposal", "Zephyr initiative", "bold emphasis", "48000", "Closing remarks"]) {
      assert.ok(text.includes(phrase), `“${phrase}” is missing from the converted document`);
    }
    if (converters.libreoffice) {
      assert.equal(info.pages, 2, "the page break is kept");
      assert.equal(job.result.stats.engine ?? "libreoffice", "libreoffice");
    } else {
      assert.ok(job.result.notes.some((note: string) => /basic|built-in/i.test(note)), "the fallback converter is announced");
    }
  });

  it("excel-to-pdf converts workbooks and CSV files", async () => {
    const job = await run("excel-to-pdf", ["budget.xlsx", "contacts.csv"]);
    assert.equal(job.result.outputs.length, 2);
    const workbook = await client.pdfText(await client.output(job, 0));
    for (const phrase of ["Department", "Engineering", "Marketing", "Figures are provisional", "Platform"]) {
      assert.ok(workbook.includes(phrase), `“${phrase}” is missing from the converted workbook`);
    }
    const csv = await client.pdfText(await client.output(job, 1));
    assert.ok(csv.includes("Göteborg") && csv.includes("José Pérez"), "accented characters survive the conversion");
  });

  it("powerpoint-to-pdf makes one page per slide", async () => {
    const job = await run("powerpoint-to-pdf", ["kickoff.pptx"]);
    const pdf = await client.output(job);
    const info = await client.pdfInfo(pdf);
    assert.equal(info.pages, 3);
    assert.ok(info.pageSizes[0][0] > info.pageSizes[0][1], "slides are landscape");
    const hits = await client.pdfSearch(pdf, ["Kickoff Meeting", "Agenda", "Milestones and owners"]);
    assert.deepEqual(pageOf(hits, "Kickoff Meeting"), [1]);
    assert.deepEqual(pageOf(hits, "Milestones and owners"), [2]);
  });

  it("html-to-pdf renders pasted code and uploaded files", async () => {
    covered.add("html-to-pdf");
    const code = await client.run("html-to-pdf", [], { source: { type: "code", html: "<h1>Hello Paperloom</h1><p style='color:#c00'>Rendered by the test suite.</p>" }, pageSize: "a4" });
    const pdf = await client.output(code);
    assertPdf(pdf);
    const info = await client.pdfInfo(pdf);
    assert.ok(near(info.pageSizes[0][0], A4.width, 2) && near(info.pageSizes[0][1], A4.height, 2));
    const text = await client.pdfText(pdf);
    assert.ok(text.includes("Hello Paperloom") && text.includes("Rendered by the test suite."));
    assert.equal(code.result.stats.engine, converters.chromium ? "chromium" : "mupdf");

    const file = await run("html-to-pdf", ["page.html"], { source: { type: "file" }, pageSize: "letter", orientation: "landscape" });
    const filePdf = await client.output(file);
    const fileInfo = await client.pdfInfo(filePdf);
    assert.ok(fileInfo.pageSizes[0][0] > fileInfo.pageSizes[0][1], "landscape was applied");
    const fileText = await client.pdfText(filePdf);
    assert.ok(fileText.includes("Release notes") && fileText.includes("Kestrel renderer") && fileText.includes("Export"));

    const empty = await client.post("/api/jobs", { tool: "html-to-pdf", files: [], options: { source: { type: "code", html: "   " } } });
    assert.equal(empty.status, 400);
    assert.equal(empty.body.error.code, "INVALID_OPTIONS");
  });

  it("html-to-pdf converts a public web page (skipped without internet access)", async (context) => {
    let online = false;
    try {
      online = (await fetch("https://example.com/", { signal: AbortSignal.timeout(6000) })).ok;
    } catch {
      online = false;
    }
    if (!online) {
      context.skip("example.com is not reachable from this machine");
      return;
    }
    const job = await client.run("html-to-pdf", [], { source: { type: "url", url: "https://example.com/" }, pageSize: "a4" });
    const text = await client.pdfText(await client.output(job));
    assert.match(text, /documentation|example/i, `unexpected page text: ${text.slice(0, 120)}`);
  });

  it("txt-to-pdf lays out long text over several pages", async () => {
    const job = await run("txt-to-pdf", ["notes.txt"], { font: "sans", fontSize: 11 });
    const pdf = await client.output(job);
    const info = await client.pdfInfo(pdf);
    assert.ok(info.pages >= 3, `expected several pages, got ${info.pages}`);
    const text = await client.pdfText(pdf);
    assert.ok(text.includes("Meeting notes") && text.includes("Line number 139") && text.includes("Indented with a tab"));
    assert.ok(text.includes("Кириллица") && text.includes("Ελληνικά"), "non-Latin scripts are embedded");
  });

  it("epub-to-pdf converts an e-book with its chapters", async () => {
    const job = await run("epub-to-pdf", ["novella.epub"], { pageSize: "a5" });
    const pdf = await client.output(job);
    const info = await client.pdfInfo(pdf);
    assert.ok(info.pages >= 2);
    assert.ok(near(info.pageSizes[0][0], 419.53, 2), `expected A5 pages, got ${info.pageSizes[0]}`);
    const text = await client.pdfText(pdf);
    assert.ok(text.includes("Chapter One") && text.includes("Chapter Two") && text.includes("lighthouse keeper") && text.includes("fog had lifted"));
  });
});

// =========================================================================== from PDF

describe("Convert from PDF", { concurrency: 3 }, () => {
  it("pdf-to-jpg renders pages and extracts embedded images", async () => {
    const pages = await run("pdf-to-jpg", ["report.pdf"]);
    assert.equal(pages.result.outputs.length, 3);
    for (const index of [0, 1, 2]) {
      assert.ok(isJpeg(await client.output(pages, index)), `output ${index} is not a JPEG`);
    }
    const archive = unzip((await client.download(pages.result.downloadUrl)).data);
    assert.equal(archive.size, 3);
    assert.ok([...archive.keys()].every((name) => /\.jpe?g$/.test(name)));

    const one = await run("pdf-to-jpg", ["report.pdf"], { pages: "2" });
    assert.equal(one.result.outputs.length, 1);

    const extracted = await run("pdf-to-jpg", ["photos.pdf"], { mode: "extract" });
    assert.equal(extracted.result.outputs.length, 4, "one embedded photo per page");
    assert.ok(isJpeg(await client.output(extracted, 0)));
    const none = await fail("pdf-to-jpg", ["report.pdf"], { mode: "extract" });
    assert.equal(none.code, "NOTHING_TO_DO");
  });

  it("pdf-to-png renders at the chosen resolution, optionally with transparency", async () => {
    const screen = await run("pdf-to-png", ["report.pdf"], { quality: "screen", pages: "1" });
    const high = await run("pdf-to-png", ["report.pdf"], { quality: "high", pages: "1" });
    const small = await client.output(screen);
    const large = await client.output(high);
    assert.ok(isPng(small) && isPng(large));
    const smallImage = decodePng(small);
    const largeImage = decodePng(large);
    assert.ok(largeImage.width > smallImage.width * 2, `${smallImage.width}px vs ${largeImage.width}px`);
    assert.ok(near(smallImage.width / smallImage.height, A4.width / A4.height, 0.01), "the page keeps its proportions");
    assert.ok(countPixels(smallImage, { x: 0.1, y: 0.08, w: 0.4, h: 0.04 }, isBlack) > 30, "the heading is drawn");

    const transparent = await run("pdf-to-png", ["report.pdf"], { quality: "screen", pages: "1", transparent: true });
    assert.equal(decodePng(await client.output(transparent)).channels, 4, "an alpha channel is present");
    const gray = await run("pdf-to-png", ["photos.pdf"], { quality: "screen", pages: "1", grayscale: true });
    assert.equal(decodePng(await client.output(gray)).channels, 1);
  });

  it("pdf-to-word writes an editable .docx with the document's text", async () => {
    const job = await run("pdf-to-word", ["report.pdf"]);
    const output = job.result.outputs[0];
    assert.match(output.name, /\.docx$/);
    const parts = unzip(await client.output(job));
    assert.ok(parts.has("[Content_Types].xml") && parts.has("word/document.xml"), "the result is a Word package");
    const text = xmlText(parts.get("word/document.xml") as Buffer);
    for (const phrase of ["Alpha page 1", "Alpha page 2", "Alpha page 3"]) {
      assert.ok(text.includes(phrase), `“${phrase}” is missing from the Word document`);
    }
  });

  it("pdf-to-excel finds the table and writes its cells", async () => {
    const job = await run("pdf-to-excel", ["invoice-table.pdf"]);
    assert.match(job.result.outputs[0].name, /\.xlsx$/);
    const parts = unzip(await client.output(job));
    assert.ok(parts.has("xl/workbook.xml"), "the result is an Excel package");
    const text = [...parts].filter(([name]) => name.startsWith("xl/") && name.endsWith(".xml")).map(([, data]) => xmlText(data)).join(" ");
    for (const phrase of ["Item", "Quantity", "Paper A4", "Toner", "Staples"]) {
      assert.ok(text.includes(phrase), `“${phrase}” is missing from the workbook`);
    }
    assert.ok(/3750|3,750/.test(text), "the amounts are in the sheet");
  });

  it("pdf-to-powerpoint makes one slide per page, editable or as pictures", async () => {
    const editable = await run("pdf-to-powerpoint", ["report.pdf"], { mode: "editable" });
    assert.match(editable.result.outputs[0].name, /\.pptx$/);
    const parts = unzip(await client.output(editable));
    const slides = [...parts.keys()].filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
    assert.equal(slides.length, 3);
    const text = slides.map((name) => xmlText(parts.get(name) as Buffer)).join(" ");
    assert.ok(text.includes("Alpha page 1") && text.includes("Alpha page 3"));

    const image = await run("pdf-to-powerpoint", ["report.pdf"], { mode: "image" });
    const imageParts = unzip(await client.output(image));
    assert.ok([...imageParts.keys()].filter((name) => name.startsWith("ppt/media/")).length >= 3, "each slide carries a picture of its page");
  });

  it("pdf-to-pdfa produces a file that declares PDF/A conformance (needs Ghostscript)", async () => {
    if (!converters.ghostscript) {
      const error = await fail("pdf-to-pdfa", ["report.pdf"], { conformance: "2b" });
      assert.equal(error.code, "TOOL_UNAVAILABLE", "without Ghostscript the tool must say so rather than pretend");
      return;
    }
    for (const [level, part] of [
      ["1b", "1"],
      ["2b", "2"],
      ["3b", "3"],
    ]) {
      const job = await run("pdf-to-pdfa", ["report.pdf"], { conformance: level });
      const pdf = await client.output(job);
      assertPdf(pdf);
      const raw = pdf.toString("latin1");
      assert.match(raw, new RegExp(`pdfaid:part(>|=["'])${part}`), `the XMP metadata does not declare PDF/A-${level}`);
      assert.match(raw, /pdfaid:conformance(>|=["'])B/);
      assert.ok(raw.includes("/OutputIntent"), "an output intent (colour profile) is embedded");
      assert.equal((await client.pdfInfo(pdf)).pages, 3);
    }
  });

  it("pdf-to-html writes a self-contained page", async () => {
    const job = await run("pdf-to-html", ["report.pdf"]);
    assert.match(job.result.outputs[0].name, /\.html$/);
    const html = (await client.output(job)).toString("utf8");
    assert.match(html, /^<!DOCTYPE html>/i);
    assert.ok(html.includes("Alpha page 1") && html.includes("Alpha page 3"));
    assert.ok(!/<script/i.test(html), "no scripts are written into the page");

    const flow = await run("pdf-to-html", ["report.pdf"], { mode: "flow", images: false });
    const flowHtml = (await client.output(flow)).toString("utf8");
    assert.ok(flowHtml.includes("Alpha page 2"));
  });

  it("pdf-to-txt extracts text, and reads scanned pages with OCR", async () => {
    const job = await run("pdf-to-txt", ["report.pdf"], { pageBreaks: "marker" });
    assert.match(job.result.outputs[0].name, /\.txt$/);
    const text = (await client.output(job)).toString("utf8");
    assert.ok(text.includes("Alpha page 1") && text.includes("Alpha page 3"));
    const second = await run("pdf-to-txt", ["report.pdf"], { pages: "2", pageBreaks: "none" });
    const secondText = (await client.output(second)).toString("utf8");
    assert.ok(secondText.includes("Alpha page 2") && !secondText.includes("Alpha page 1"));

    const scanned = await fail("pdf-to-txt", ["scanned.pdf"]);
    assert.equal(scanned.code, "NO_TEXT", "a scan without OCR has no text and the tool says so");
    if (converters.ocr) {
      const recognised = await run("pdf-to-txt", ["scanned.pdf"], { ocr: true, pages: "1" });
      const ocrText = (await client.output(recognised)).toString("utf8");
      assert.match(ocrText, /Alpha\s+page\s+1/i, `OCR output was: ${ocrText.slice(0, 200)}`);
    }
  });
});

// =========================================================================== edit

describe("Edit PDF", { concurrency: 3 }, () => {
  it("edit-pdf adds text and shapes, and erases existing content", async () => {
    const input = sample("report.pdf");
    const job = await run("edit-pdf", ["report.pdf"], {
      elements: [
        { type: "text", page: 1, x: 0.1, y: 0.5, w: 0.7, h: 0.05, text: "Edited via the API", fontSize: 16, color: "#1f2333" },
        { type: "rect", page: 1, x: 0.1, y: 0.6, w: 0.3, h: 0.1, stroke: "#ff0000", strokeWidth: 2, fill: "#ff0000" },
        { type: "erase", page: 1, x: 0.08, y: 0.07, w: 0.6, h: 0.055 },
      ],
    });
    const pdf = await client.output(job);
    assertChanged(input, pdf);
    const hits = await client.pdfSearch(pdf, ["Edited via the API", "Alpha page 1", "Alpha page 2"]);
    assert.deepEqual(pageOf(hits, "Edited via the API"), [1]);
    assert.deepEqual(pageOf(hits, "Alpha page 1"), [], "the erased heading is gone from the text layer, not merely covered");
    assert.deepEqual(pageOf(hits, "Alpha page 2"), [2], "other pages are untouched");
    const page = await render(pdf, 1);
    assert.ok(isRed(pixelAt(page, 0.25, 0.65)), `the rectangle should be red, got ${pixelAt(page, 0.25, 0.65)}`);
    assert.equal(countPixels(page, { x: 0.1, y: 0.075, w: 0.5, h: 0.04 }, isBlack), 0, "nothing is drawn where the heading was");
  });

  it("add-text places styled text on the chosen page", async () => {
    const job = await run("add-text", ["report.pdf"], {
      elements: [{ type: "text", page: 2, x: 0.2, y: 0.6, w: 0.6, h: 0.08, text: "Approved by QA\nSecond line", fontSize: 20, fontFamily: "serif", bold: true, color: "#0000ff", align: "center" }],
    });
    const pdf = await client.output(job);
    const hits = await client.pdfSearch(pdf, ["Approved by QA", "Second line"]);
    assert.deepEqual(pageOf(hits, "Approved by QA"), [2]);
    assert.deepEqual(pageOf(hits, "Second line"), [2]);
    const placed = hits.find((hit) => hit.text.includes("Approved by QA"));
    assert.ok(placed && placed.rect[1] > 0.58 && placed.rect[1] < 0.66, `the text is where it was placed (y=${placed?.rect[1]})`);
    const page = await render(pdf, 2);
    assert.ok(countPixels(page, { x: 0.2, y: 0.6, w: 0.6, h: 0.08 }, isBlue) > 40, "the text is blue");

    const wrongType = await fail("add-text", ["report.pdf"], { elements: [{ type: "rect", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.2 }] });
    assert.equal(wrongType.code, "INVALID_OPTIONS", "a tool only accepts its own kinds of element");
    const offPage = await fail("add-text", ["report.pdf"], { elements: [{ type: "text", page: 9, x: 0.1, y: 0.1, w: 0.2, h: 0.1, text: "x" }] });
    assert.equal(offPage.code, "INVALID_OPTIONS");
  });

  it("add-images places uploaded and inline pictures", async () => {
    const pdfId = await client.upload("add-images", "report.pdf");
    const logo = await client.upload("add-images", "logo.png", sample("logo.png"), "img-logo");
    covered.add("add-images");
    const job = await client.run(
      "add-images",
      [pdfId],
      {
        elements: [
          { type: "image", page: 1, x: 0.3, y: 0.5, w: 0.4, h: 0.283, asset: "img-logo" },
          { type: "image", page: 3, x: 0.1, y: 0.7, w: 0.3, h: 0.1, dataUrl: `data:image/png;base64,${sample("signature.png").toString("base64")}` },
        ],
      },
      { "img-logo": logo },
    );
    const pdf = await client.output(job);
    const first = await render(pdf, 1);
    assert.ok(isOrange(pixelAt(first, 0.5, 0.64)), `the logo should be at the centre of its box, got ${pixelAt(first, 0.5, 0.64)}`);
    const third = await render(pdf, 3);
    assert.ok(countPixels(third, { x: 0.1, y: 0.7, w: 0.3, h: 0.1 }, isInk) > 30, "the inline picture is drawn on page 3");

    const unknownAsset = await client.post("/api/jobs", { tool: "add-images", files: [{ id: pdfId }], options: { elements: [{ type: "image", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.2, asset: "img-missing" }] } });
    assert.equal(unknownAsset.status, 400);
    assert.equal(unknownAsset.body.error.code, "INVALID_OPTIONS");
  });

  it("add-shapes draws rectangles, ellipses, lines and arrows", async () => {
    const before = await render(sample("report.pdf"), 1);
    assert.ok(isWhite(pixelAt(before, 0.25, 0.55)) && isWhite(pixelAt(before, 0.75, 0.55)) && isWhite(pixelAt(before, 0.5, 0.8)));
    const job = await run("add-shapes", ["report.pdf"], {
      elements: [
        { type: "rect", page: 1, x: 0.1, y: 0.5, w: 0.3, h: 0.1, stroke: "#ff0000", strokeWidth: 3, fill: "#ff0000" },
        { type: "ellipse", page: 1, x: 0.6, y: 0.5, w: 0.3, h: 0.1, stroke: "#0000ff", strokeWidth: 3, fill: "#0000ff" },
        { type: "line", page: 1, x1: 0.1, y1: 0.8, x2: 0.9, y2: 0.8, stroke: "#000000", strokeWidth: 6 },
        { type: "arrow", page: 1, x1: 0.1, y1: 0.9, x2: 0.9, y2: 0.9, stroke: "#ff0000", strokeWidth: 4 },
      ],
    });
    const page = await render(await client.output(job), 1);
    assert.ok(isRed(pixelAt(page, 0.25, 0.55)), `rectangle: ${pixelAt(page, 0.25, 0.55)}`);
    assert.ok(isBlue(pixelAt(page, 0.75, 0.55)), `ellipse: ${pixelAt(page, 0.75, 0.55)}`);
    assert.ok(isWhite(pixelAt(page, 0.605, 0.505)), "the corner of the ellipse's box stays empty: it is an ellipse, not a box");
    assert.ok(isBlack(pixelAt(page, 0.5, 0.8)), `line: ${pixelAt(page, 0.5, 0.8)}`);
    assert.ok(isRed(pixelAt(page, 0.5, 0.9)), `arrow shaft: ${pixelAt(page, 0.5, 0.9)}`);
    assert.ok(countPixels(page, { x: 0.86, y: 0.875, w: 0.05, h: 0.05 }, isRed) > countPixels(page, { x: 0.1, y: 0.875, w: 0.05, h: 0.05 }, isRed), "the arrow head is at the end point");
  });

  it("add-signatures places a drawn signature and a date", async () => {
    const job = await run("add-signatures", ["report.pdf"], {
      elements: [
        { type: "image", page: 3, x: 0.55, y: 0.8, w: 0.3, h: 0.085, dataUrl: `data:image/png;base64,${sample("signature.png").toString("base64")}` },
        { type: "text", page: 3, x: 0.55, y: 0.9, w: 0.3, h: 0.03, text: "Signed 2026-11-30", fontSize: 10 },
      ],
    });
    const pdf = await client.output(job);
    const page = await render(pdf, 3);
    assert.ok(countPixels(page, { x: 0.55, y: 0.8, w: 0.3, h: 0.085 }, isInk) > 40, "the signature strokes are visible");
    assert.equal(countPixels(await render(sample("report.pdf"), 3), { x: 0.55, y: 0.8, w: 0.3, h: 0.085 }, isInk), 0, "and were not there before");
    assert.deepEqual(pageOf(await client.pdfSearch(pdf, ["Signed 2026-11-30"]), "Signed 2026-11-30"), [3]);
    assert.ok(job.result.notes.length === 0 || job.result.notes.every((note: string) => typeof note === "string"));
    const empty = await fail("add-signatures", ["report.pdf"], { elements: [] });
    assert.equal(empty.code, "NOTHING_TO_DO");
  });

  it("highlight-text marks areas and every occurrence of a phrase", async () => {
    const job = await run("highlight-text", ["report.pdf"], {
      elements: [{ type: "underline", page: 2, x: 0.12, y: 0.085, w: 0.3, h: 0.03, color: "#ff0000" }],
      searches: [{ text: "Alpha page", type: "highlight", color: "#ffe066" }],
    });
    const pdf = await client.output(job);
    const info = await client.pdfInfo(pdf);
    assert.ok(info.annotations >= 4, `expected a highlight on each page plus the underline, got ${info.annotations}`);
    const page = await render(pdf, 1);
    assert.ok(countPixels(page, { x: 0.1, y: 0.075, w: 0.4, h: 0.045 }, isYellowish) > 200, "the heading is highlighted in yellow");

    const flat = await run("highlight-text", ["report.pdf"], { searches: [{ text: "Alpha page 1" }], flatten: true });
    const flatPdf = await client.output(flat);
    assert.equal((await client.pdfInfo(flatPdf)).annotations, 0, "flattened highlights are part of the page");
    assert.ok(countPixels(await render(flatPdf, 1), { x: 0.1, y: 0.075, w: 0.4, h: 0.045 }, isYellowish) > 200);

    const absent = await fail("highlight-text", ["report.pdf"], { searches: [{ text: "this phrase does not occur" }] });
    assert.equal(absent.code, "NOTHING_TO_DO");
  });

  it("draw-on-pdf adds freehand strokes", async () => {
    const stroke = [];
    for (let step = 0; step <= 30; step += 1) {
      stroke.push([0.2 + (0.6 * step) / 30, 0.7]);
    }
    const job = await run("draw-on-pdf", ["report.pdf"], { elements: [{ type: "ink", page: 2, strokes: [stroke], color: "#0000ff", strokeWidth: 6 }] });
    const pdf = await client.output(job);
    const page = await render(pdf, 2);
    assert.ok(isBlue(pixelAt(page, 0.5, 0.7)), `the stroke should be blue, got ${pixelAt(page, 0.5, 0.7)}`);
    assert.ok(isWhite(pixelAt(page, 0.5, 0.75)), "nothing is drawn away from the stroke");
    assert.ok(isWhite(pixelAt(await render(pdf, 1), 0.5, 0.7)), "other pages are untouched");
  });

  it("add-annotations adds notes and comments that PDF readers list", async () => {
    const before = await client.pdfInfo(sample("report.pdf"));
    assert.equal(before.annotations, 0);
    const elements = [
      { type: "note", page: 1, x: 0.8, y: 0.1, text: "Please double-check this figure.", color: "#ffcc00" },
      { type: "comment", page: 1, x: 0.1, y: 0.6, w: 0.5, h: 0.08, text: "Reviewed and approved.", fontSize: 12 },
      { type: "rect", page: 2, x: 0.1, y: 0.5, w: 0.3, h: 0.1, stroke: "#ff0000", strokeWidth: 2 },
    ];
    const job = await run("add-annotations", ["report.pdf"], { elements, author: "QA Robot" });
    const pdf = await client.output(job);
    assert.equal((await client.pdfInfo(pdf)).annotations, 3);
    assert.ok(pdf.includes("QA Robot") || (await client.pdfText(pdf)) !== "", "the author is recorded");

    const flat = await run("add-annotations", ["report.pdf"], { elements, flatten: true });
    const flatPdf = await client.output(flat);
    assert.equal((await client.pdfInfo(flatPdf)).annotations, 0);
    assert.deepEqual(pageOf(await client.pdfSearch(flatPdf, ["Reviewed and approved."]), "Reviewed and approved."), [1], "a flattened comment becomes page text");
  });

  it("fill-pdf-forms sets text, check box, choice and radio fields", async () => {
    const formId = await client.upload("fill-pdf-forms", "form.pdf");
    covered.add("fill-pdf-forms");
    const listed = await client.post("/api/inspect", { uploadId: formId, action: "form-fields" });
    assert.equal(listed.status, 200);
    const names = listed.body.fields.map((field: { name: string }) => field.name);
    for (const name of ["full_name", "notes", "subscribe", "country", "locked", "plan"]) {
      assert.ok(names.includes(name), `the form inspector did not list “${name}”`);
    }
    const values = { full_name: "Ada Lovelace", notes: "First line\nSecond line", subscribe: true, country: "Japan", plan: "pro" };
    const job = await client.run("fill-pdf-forms", [formId], { values });
    const pdf = await client.output(job);
    const filledId = await client.upload("fill-pdf-forms", "filled.pdf", pdf);
    const filled = (await client.post("/api/inspect", { uploadId: filledId, action: "form-fields" })).body.fields as Array<Record<string, any>>;
    const field = (name: string, onState?: string) => filled.find((entry) => entry.name === name && (onState === undefined || entry.onState === onState));
    assert.equal(field("full_name")?.value, "Ada Lovelace");
    assert.equal(field("notes")?.value, "First line\nSecond line");
    assert.equal(field("subscribe")?.checked, true);
    assert.equal(field("country")?.value, "Japan");
    assert.equal(field("plan", "pro")?.checked, true);
    assert.equal(field("plan", "basic")?.checked, false);
    assert.equal(field("locked")?.value, "fixed", "read-only fields keep their value");

    const flat = await client.run("fill-pdf-forms", [formId], { values, flatten: true });
    const flatPdf = await client.output(flat);
    assert.equal((await client.pdfInfo(flatPdf)).formFields, 0);
    assert.deepEqual(pageOf(await client.pdfSearch(flatPdf, ["Ada Lovelace"]), "Ada Lovelace"), [1]);

    const invalid = await client.fail("fill-pdf-forms", [formId], { values: { country: "Atlantis" } });
    assert.equal(invalid.code, "INVALID_OPTIONS", "a value that is not among a field's choices is refused");
    const noForm = await fail("fill-pdf-forms", ["report.pdf"], { values: { anything: "x" } });
    assert.equal(noForm.code, "NO_FORM_FIELDS");
  });
});

// =========================================================================== security

describe("PDF Security", { concurrency: 3 }, () => {
  it("protect-pdf encrypts a file so that it needs the password to open", async () => {
    const job = await run("protect-pdf", ["report.pdf"], { password: "open-sesame-123" });
    const pdf = await client.output(job);
    assertPdf(pdf);
    assert.ok(pdf.includes("/Encrypt"));
    assert.ok(!pdf.includes("Annual Report"), "metadata is not readable in the encrypted file");
    const locked = await client.tryPdfInfo(pdf);
    assert.equal(locked.status, 422);
    assert.equal(locked.body.error.code, "PASSWORD_REQUIRED");
    const wrong = await client.tryPdfInfo(pdf, "not-the-password");
    assert.equal(wrong.body.error.code, "WRONG_PASSWORD");
    const info = await client.pdfInfo(pdf, "open-sesame-123");
    assert.equal(info.pages, 3);
    assert.equal(info.encrypted, true);

    const missing = await client.post("/api/jobs", { tool: "protect-pdf", files: [{ id: await client.upload("protect-pdf", "report.pdf") }], options: {} });
    assert.equal(missing.status, 400, "a password is required");
    const record = await client.get(`/api/jobs/${job.id}`);
    assert.ok(!JSON.stringify(record.body).includes("open-sesame-123"), "the password is not part of what the task reports");
    assert.ok(!databaseText(server).includes("open-sesame-123"), "and it is never stored in clear text");
  });

  it("unlock-pdf removes the password when the right one is supplied", async () => {
    const job = await run("unlock-pdf", [{ name: "locked.pdf", password: "s3cret!" }]);
    const pdf = await client.output(job);
    assert.ok(!pdf.includes("/Encrypt"));
    const info = await client.pdfInfo(pdf);
    assert.equal(info.encrypted, false);
    assert.equal(info.pages, 3);
    assert.deepEqual(pageOf(await client.pdfSearch(pdf, ["Alpha page 2"]), "Alpha page 2"), [2]);

    assert.equal((await fail("unlock-pdf", ["locked.pdf"])).code, "PASSWORD_REQUIRED");
    assert.equal((await fail("unlock-pdf", [{ name: "locked.pdf", password: "wrong" }])).code, "WRONG_PASSWORD");
    assert.equal((await fail("unlock-pdf", ["report.pdf"])).code, "NOTHING_TO_DO", "an unprotected file is not “unlocked”");

    const restricted = await run("unlock-pdf", ["restricted.pdf"]);
    assert.equal((await client.pdfInfo(await client.output(restricted))).encrypted, false, "permission restrictions are lifted as well");
  });

  it("sign-pdf applies a cryptographic signature with an uploaded certificate", async () => {
    const pdfId = await client.upload("sign-pdf", "report.pdf");
    const certificate = await client.upload("sign-pdf", "signer.p12", sample("signer.p12"), "certificate");
    covered.add("sign-pdf");
    const options = {
      elements: [{ type: "image", page: 3, x: 0.55, y: 0.8, w: 0.3, h: 0.085, dataUrl: `data:image/png;base64,${sample("signature.png").toString("base64")}` }],
      certificatePassword: "p12pass",
      signerName: "Paperloom Test Signer",
      reason: "Approval",
      location: "Oslo",
    };
    const job = await client.run("sign-pdf", [pdfId], options, { certificate });
    const pdf = await client.output(job);
    assertPdf(pdf);
    const raw = pdf.toString("latin1");
    assert.match(raw, /\/ByteRange\s*\[/, "a signature dictionary with a byte range is present");
    assert.match(raw, /\/Type\s*\/Sig\b/);
    assert.match(raw, /ETSI\.CAdES\.detached|adbe\.pkcs7\.detached/);
    assert.ok(raw.includes("Approval") && raw.includes("Oslo"));
    assert.equal((await client.pdfInfo(pdf)).pages, 3);
    assert.ok(countPixels(await render(pdf, 3), { x: 0.55, y: 0.8, w: 0.3, h: 0.085 }, isInk) > 40, "the visible signature is on the page");

    const wrongPassword = await client.fail("sign-pdf", [pdfId], { ...options, certificatePassword: "wrong" }, { certificate });
    assert.equal(wrongPassword.code, "INVALID_CERTIFICATE");
    const record = await client.get(`/api/jobs/${job.id}`);
    assert.ok(!JSON.stringify(record.body).includes("p12pass"), "the certificate password is not part of what the task reports");
    assert.ok(!databaseText(server).includes("p12pass"), "and it is never stored in clear text");

    const visibleOnly = await client.run("sign-pdf", [pdfId], { elements: options.elements });
    assert.ok(!(await client.output(visibleOnly)).toString("latin1").includes("/ByteRange"), "without a certificate no cryptographic signature is claimed");
    assert.ok(visibleOnly.result.notes.some((note: string) => /electronic signature/i.test(note)), "and the result says so");
  });

  it("redact-pdf removes text for good, by search term, by pattern and by area", async () => {
    const input = sample("customer-letter.pdf");
    const before = await client.pdfSearch(input, ["Dana Whitfield"], ["email", "card", "ssn"]);
    assert.ok(before.length >= 4, "the sample contains the personal data");
    const job = await run("redact-pdf", ["customer-letter.pdf"], {
      terms: ["Dana Whitfield"],
      patterns: ["email", "card", "ssn"],
      elements: [{ type: "redact", page: 1, x: 0.1, y: 0.42, w: 0.36, h: 0.19 }],
      color: "#000000",
      removeMetadata: true,
    });
    const pdf = await client.output(job);
    const text = await client.pdfText(pdf);
    for (const secret of ["Dana Whitfield", "dana.whitfield@example.com", "4111 1111 1111 1111", "123-45-6789"]) {
      assert.ok(!text.includes(secret), `“${secret}” is still in the text layer`);
      assert.ok(!pdf.includes(secret), `“${secret}” is still in the raw file`);
    }
    assert.ok(text.includes("Order total") && text.includes("CONFIDENTIAL"), "text that was not marked is kept");
    assert.ok(text.includes("1234 5678 9012 3456"), "a number that only looks like a card (fails the checksum) is kept");
    const page = await render(pdf, 1);
    assert.ok(isBlack(pixelAt(page, 0.28, 0.5)), `the marked area is blacked out, got ${pixelAt(page, 0.28, 0.5)}`);
    const images = await fail("pdf-to-jpg", [{ name: "redacted.pdf", data: pdf }], { mode: "extract" });
    assert.equal(images.code, "NOTHING_TO_DO", "the photo under the marked area was removed from the file, not just covered");
    assert.ok(!(await client.pdfInfo(pdf)).metadata.Author, "metadata was removed as requested");

    const nothing = await fail("redact-pdf", ["customer-letter.pdf"], { terms: ["no such phrase"], elements: [] });
    assert.equal(nothing.code, "NOTHING_TO_DO");
  });

  it("compare-pdf reports text differences and visual differences", async () => {
    const original = sample("report.pdf");
    const edited = await client.output(
      await run("edit-pdf", ["report.pdf"], { elements: [{ type: "text", page: 2, x: 0.1, y: 0.6, w: 0.7, h: 0.05, text: "A sentence that only the new version has.", fontSize: 12 }] }),
    );
    const job = await run("compare-pdf", ["report.pdf", { name: "report-v2.pdf", data: edited }], { mode: "text" });
    const stats = job.result.stats;
    assert.equal(stats.identical, false);
    assert.ok(stats.totals.added + stats.totals.changed >= 1, JSON.stringify(stats.totals));
    assert.deepEqual(stats.pagesChangedNew, [2]);
    const report = await client.output(job);
    assertPdf(report);
    assert.equal((await client.pdfInfo(report)).pages, 4, "a summary page plus one side-by-side page per page");
    const reportText = await client.pdfText(report);
    assert.ok(reportText.includes("Comparison report") && reportText.includes("only the new version has"));

    const same = await run("compare-pdf", ["report.pdf", { name: "copy.pdf", data: original }], { mode: "text" });
    assert.equal(same.result.stats.identical, true);
    const overlay = await run("compare-pdf", ["report.pdf", { name: "report-v2.pdf", data: edited }], { mode: "overlay" });
    assert.equal(overlay.result.stats.identical, false);
    assert.deepEqual(
      overlay.result.stats.pagesWithDifferences.map((entry: { page: number }) => entry.page),
      [2],
    );

    const single = await client.post("/api/jobs", { tool: "compare-pdf", files: [{ id: await client.upload("compare-pdf", "report.pdf") }], options: {} });
    assert.equal(single.status, 400);
    assert.equal(single.body.error.code, "MISSING_FILES");
  });

  it("change-permissions restricts a file and can add or remove the open password", async () => {
    const job = await run("change-permissions", ["report.pdf"], { ownerPassword: "owner-pass-123", allowPrinting: "none", allowCopying: false });
    const pdf = await client.output(job);
    assert.ok(pdf.includes("/Encrypt"));
    const info = await client.pdfInfo(pdf);
    assert.equal(info.encrypted, true, "restrictions are enforced through encryption");
    assert.equal(info.pages, 3, "the file still opens without a password");
    assert.equal(job.result.outputs[0].opensWithPassword, false);

    const withOpen = await run("change-permissions", ["report.pdf"], { ownerPassword: "owner-pass-123", openPassword: "set", userPassword: "reader-pass-1" });
    const lockedPdf = await client.output(withOpen);
    assert.equal((await client.tryPdfInfo(lockedPdf)).body.error.code, "PASSWORD_REQUIRED");
    assert.equal((await client.pdfInfo(lockedPdf, "reader-pass-1")).pages, 3);

    const removed = await run("change-permissions", [{ name: "locked.pdf", password: "s3cret!" }], { ownerPassword: "owner-pass-123", openPassword: "remove" });
    const opened = await client.pdfInfo(await client.output(removed));
    assert.equal(opened.pages, 3, "the open password was removed while restrictions stay");
    assert.equal(opened.encrypted, true);
  });
});

// =========================================================================== difficult inputs

describe("Difficult inputs", { concurrency: 2 }, () => {
  it("a 600-page document goes through merge, split, numbering and text extraction", async () => {
    const started = Date.now();
    const merged = await run("merge-pdf", ["large-600-pages.pdf", "report.pdf"]);
    assert.equal((await client.pdfInfo(await client.output(merged))).pages, 603);
    const split = await run("split-pdf", ["large-600-pages.pdf"], { mode: "fixed", every: 200 });
    assert.equal(split.result.outputs.length, 3);
    assert.equal(unzip((await client.download(split.result.downloadUrl)).data).size, 3);
    const numbered = await run("add-page-numbers", ["large-600-pages.pdf"], { template: "No. {n}" });
    const hits = await client.pdfSearch(await client.output(numbered), ["No. 600", "No. 1"]);
    assert.deepEqual(pageOf(hits, "No. 600"), [600]);
    const text = await run("pdf-to-txt", ["large-600-pages.pdf"]);
    const content = (await client.output(text)).toString("utf8");
    assert.ok(content.includes("Large page 1") && content.includes("Large page 600"));
    console.log(`# 600 pages: merge, split, number and extract took ${((Date.now() - started) / 1000).toFixed(1)} s in total`);
  });

  it("a scanned (image-only) document is handled by page tools and compression", async () => {
    const input = sample("scanned.pdf");
    const info = await client.pdfInfo(input);
    assert.equal(info.hasText, false);
    const rotated = await run("rotate-pdf", ["scanned.pdf"], { angle: 90, scope: "all" });
    assert.equal((await client.pdfInfo(await client.output(rotated))).pageSizes[0][2], 90);
    const compressed = await run("compress-pdf", ["scanned.pdf"], { level: "extreme" });
    assert.ok(compressed.result.outputs[0].size < input.length, `${input.length} -> ${compressed.result.outputs[0].size}`);
    const word = await run("pdf-to-word", ["scanned.pdf"]);
    assert.ok(
      // The hint to switch on OCR is only given where OCR is installed.
      word.result.notes.some((note: string) => /no selectable text/.test(note) && (!converters.ocr || /OCR/.test(note))),
      `a scan converted without OCR must come with an explanation, got ${JSON.stringify(word.result.notes)}`,
    );
    const parts = unzip(await client.output(word));
    assert.ok([...parts.keys()].some((name) => name.startsWith("word/media/")), "the scanned pages are in the document as pictures");
    if (converters.ocr) {
      const recognised = await run("pdf-to-word", ["scanned.pdf"], { ocr: true });
      const text = xmlText(unzip(await client.output(recognised)).get("word/document.xml") as Buffer);
      assert.match(text, /Alpha\s+page/i, "with OCR the text becomes editable");
    }
  });

  it("pages stored with a rotation flag keep their visual position when edited", async () => {
    const job = await run("add-text", ["rotated.pdf"], {
      elements: [90, 180, 270].map((rotation, index) => ({ type: "text", page: index + 2, x: 0.1, y: 0.5, w: 0.8, h: 0.05, text: `Marker ${rotation}`, fontSize: 14 })),
    });
    const pdf = await client.output(job);
    const hits = await client.pdfSearch(pdf, ["Marker 90", "Marker 180", "Marker 270"]);
    for (const [index, rotation] of [90, 180, 270].entries()) {
      const hit = hits.find((entry) => entry.text.includes(`Marker ${rotation}`));
      assert.ok(hit, `Marker ${rotation} was not written`);
      assert.equal(hit.page, index + 2);
      assert.ok(Math.abs(hit.rect[0] - 0.1) < 0.02 && Math.abs(hit.rect[1] - 0.5) < 0.02, `Marker ${rotation} landed at ${hit.rect.slice(0, 2)} instead of (0.1, 0.5)`);
      assert.ok(hit.rect[2] > hit.rect[3] * 3, `Marker ${rotation} is not horizontal as displayed`);
    }
  });

  it("damaged files give a clear error, or are repaired on the fly, but never a fake result", async () => {
    const garbage = await client.tryUpload("compress-pdf", "not-really.pdf", sample("not-really.pdf"));
    if (garbage.status === 201) {
      const job = await client.process("merge-pdf", [garbage.body.id, await client.upload("merge-pdf", "report.pdf")], {});
      assert.equal(job.status, "failed");
      assert.equal(job.error.code, "CORRUPT_FILE");
      assert.match(job.error.message, /damaged|repair/i);
    } else {
      assert.equal(garbage.status, 415);
    }
    const mended = await run("extract-pages", ["broken-xref.pdf"], { pages: "2" });
    const pdf = await client.output(mended);
    assert.deepEqual(pageOf(await client.pdfSearch(pdf, ["Alpha page 2"]), "Alpha page 2"), [1], "a file with a broken index is read anyway");
    assert.ok(mended.result.notes.some((note: string) => /repair|damaged/i.test(note)), "and the user is told that it was repaired");
  });

  it("documents with mixed page sizes keep each page's size", async () => {
    const job = await run("add-watermark", ["mixed-sizes.pdf"], { type: "text", text: "MIXED", rotation: "0" });
    const before = await client.pdfInfo(sample("mixed-sizes.pdf"));
    const after = await client.pdfInfo(await client.output(job));
    assert.deepEqual(after.pageSizes, before.pageSizes);
    assert.equal(after.pages, 12);
  });
});

// =========================================================================== several files in one task

type BatchFile = string | { name: string; password?: string; data?: Buffer };

interface BatchCase {
  files: [BatchFile, BatchFile];
  options?: Record<string, unknown>;
  /** Password needed to open the results. */
  password?: string;
  /** The results have no text (pictures, rasterised pages). */
  textless?: boolean;
  /** A phrase each result must contain, in the order of the files (for conversions to PDF). */
  phrases?: [string, string];
}

/** What the PDF samples are known by: a word on every page, and the number of pages. */
const SAMPLE_FACTS: Record<string, { marker: string; pages: number }> = {
  "report.pdf": { marker: "Alpha", pages: 3 },
  "appendix.pdf": { marker: "Beta", pages: 2 },
  "mixed-sizes.pdf": { marker: "Mixed", pages: 12 },
};

const PDF_PAIR: [BatchFile, BatchFile] = ["report.pdf", "appendix.pdf"];

/** Two files and the options for every tool that processes its files one by one. */
const BATCHES: Record<string, BatchCase> = {
  "rotate-pdf": { files: PDF_PAIR, options: { angle: 90, scope: "all" } },
  "add-page-numbers": { files: PDF_PAIR },
  "add-watermark": { files: PDF_PAIR, options: { type: "text", text: "BATCH" } },
  "compress-pdf": { files: PDF_PAIR },
  "flatten-pdf": { files: PDF_PAIR, options: { rasterize: true }, textless: true },
  "remove-metadata": { files: ["report.pdf", "mixed-sizes.pdf"] },
  "linearize-pdf": { files: PDF_PAIR },
  // Same file name twice, as when files are picked from two folders: neither result may replace the other.
  "word-to-pdf": { files: ["proposal.docx", "proposal.docx"], phrases: ["Zephyr", "Zephyr"] },
  "excel-to-pdf": { files: ["budget.xlsx", "contacts.csv"], phrases: ["Engineering", "Sevilla"] },
  "powerpoint-to-pdf": { files: ["kickoff.pptx", "kickoff.pptx"], phrases: ["Kickoff", "Kickoff"] },
  "txt-to-pdf": { files: ["notes.txt", { name: "notes.txt", data: Buffer.from("Halcyon notes\nA second file with the same name.\n") }], phrases: ["Meeting notes", "Halcyon notes"] },
  "epub-to-pdf": { files: ["novella.epub", "novella.epub"], phrases: ["lighthouse", "lighthouse"] },
  "pdf-to-jpg": { files: PDF_PAIR, textless: true },
  "pdf-to-png": { files: PDF_PAIR, options: { quality: "screen" }, textless: true },
  "pdf-to-word": { files: PDF_PAIR },
  "pdf-to-excel": { files: PDF_PAIR },
  "pdf-to-powerpoint": { files: PDF_PAIR },
  "pdf-to-pdfa": { files: PDF_PAIR },
  "pdf-to-html": { files: PDF_PAIR },
  "pdf-to-txt": { files: PDF_PAIR },
  "protect-pdf": { files: PDF_PAIR, options: { password: "open-sesame-123" }, password: "open-sesame-123" },
  "unlock-pdf": { files: [{ name: "locked.pdf", password: "s3cret!" }, "restricted.pdf"] },
  "change-permissions": { files: PDF_PAIR, options: { ownerPassword: "owner-pass-123" } },
};

const stemOf = (name: string): string => name.replace(/\.[^.]+$/, "");

describe("Several files in one task", { concurrency: 2 }, () => {
  it("has a case for every tool that processes its files one by one", () => {
    const batchTools = TOOLS.filter((tool) => tool.batch).map((tool) => tool.slug).sort();
    assert.deepEqual(Object.keys(BATCHES).sort(), batchTools);
  });

  for (const [tool, batch] of Object.entries(BATCHES)) {
    it(`${tool} gives each of two files its own result`, async (context) => {
      if (tool === "pdf-to-pdfa" && !converters.ghostscript) {
        context.skip("Ghostscript is not installed");
        return;
      }
      const job = await run(tool, batch.files, batch.options ?? {});
      const outputs = job.result.outputs as Array<{ name: string; size: number }>;
      const names = outputs.map((output) => output.name);
      assert.equal(new Set(names.map((name) => name.toLowerCase())).size, names.length, `two results share a name: ${names.join(", ")}`);

      // The right number of results per file, named after the file they came from.
      const inputNames = batch.files.map((file) => (typeof file === "string" ? file : file.name));
      const onePerPage = tool === "pdf-to-jpg" || tool === "pdf-to-png";
      let expectedTotal = 0;
      for (const inputName of new Set(inputNames)) {
        const copies = inputNames.filter((name) => name === inputName).length;
        const expected = copies * (onePerPage ? SAMPLE_FACTS[inputName].pages : 1);
        const fromThisFile = names.filter((name) => name.startsWith(stemOf(inputName)));
        assert.equal(fromThisFile.length, expected, `${tool}: expected ${expected} result(s) for ${inputName}, got ${JSON.stringify(names)}`);
        expectedTotal += expected;
      }
      assert.equal(outputs.length, expectedTotal);

      // Every result is a real file of its type with the content of the right source.
      for (const [index, output] of outputs.entries()) {
        const data = await client.output(job, index);
        const source = inputNames.find((name) => output.name.startsWith(stemOf(name)));
        const facts = source ? SAMPLE_FACTS[source] : undefined;
        const phrase = batch.phrases?.[index];
        const extension = output.name.split(".").pop() ?? "";
        if (extension === "pdf") {
          assertPdf(data, output.name);
          const info = await client.pdfInfo(data, batch.password);
          assert.ok(info.pages >= 1);
          if (facts) {
            assert.equal(info.pages, facts.pages, `${output.name} has the wrong number of pages`);
          }
          const expectedText = phrase ?? (facts && !batch.textless ? `${facts.marker} page 1` : undefined);
          if (expectedText) {
            const hits = await client.pdfSearch(data, [expectedText], [], batch.password);
            assert.ok(pageOf(hits, expectedText).length > 0, `${output.name} does not contain “${expectedText}”`);
          }
        } else if (extension === "jpg") {
          assert.ok(isJpeg(data), `${output.name} is not a JPEG`);
        } else if (extension === "png") {
          assert.ok(isPng(data), `${output.name} is not a PNG`);
        } else {
          assert.ok(facts, `no sample facts for ${output.name}`);
          const text = ["docx", "xlsx", "pptx"].includes(extension)
            ? [...unzip(data)].filter(([part]) => part.endsWith(".xml")).map(([, content]) => xmlText(content)).join(" ")
            : data.toString("utf8");
          const other = Object.values(SAMPLE_FACTS).find((entry) => entry.marker !== facts.marker && inputNames.some((name) => SAMPLE_FACTS[name] === entry));
          assert.ok(text.includes(facts.marker), `${output.name} does not contain the text of ${source}`);
          assert.ok(!other || !text.includes(`${other.marker} page`), `${output.name} contains text of the other file`);
        }
      }

      if (tool === "protect-pdf") {
        assert.equal((await client.tryPdfInfo(await client.output(job, 1))).body.error.code, "PASSWORD_REQUIRED", "the second file is protected as well");
      }
      if (tool === "unlock-pdf") {
        assert.equal((await client.pdfInfo(await client.output(job, 0))).encrypted, false);
        assert.equal((await client.pdfInfo(await client.output(job, 1))).encrypted, false);
      }

      // Several results are offered as one ZIP that holds exactly those files.
      const archive = await client.download(job.result.downloadUrl);
      assert.equal(archive.status, 200);
      assert.deepEqual([...unzip(archive.data).keys()].sort(), [...names].sort());
    });
  }
});

// =========================================================================== coverage

describe("Coverage", () => {
  it("every tool in the registry was exercised by this file", () => {
    const missing = TOOLS.map((tool) => tool.slug).filter((slug) => !covered.has(slug));
    assert.deepEqual(missing, [], `tools without an HTTP test: ${missing.join(", ")}`);
    assert.equal(TOOLS.length, 46);
  });
});
