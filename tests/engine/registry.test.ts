/**
 * What does the work of each tool (docs/09-phase-2-plan.md, section 3.3, docs/12-phase-3-plan.md
 * and docs/17-phase-4-plan.md): the engine in the visitor's browser, for all tools but the one
 * the browser prints itself. There is no server, so nothing else could; the three tools that left
 * with step 4b do not come back.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ENGINE_MANIFEST } from "../../src/engine/generated/manifest";
import { ocrLanguageNames, ocrLanguageOf, ocrLanguages } from "../../src/engine/languages";
import { estimatePeakBytes, MEMORY_MODELS, pageBytes, resultBytes } from "../../src/engine/limits";
import { BOOK_PAPER } from "../../src/engine/book";
import { BOOK_TOOL, EDITOR_TOOLS, EngineError, engineKindOf, ENGINE_QUESTIONS, ENGINE_TOOLS, LOCAL_TOOLS as ENGINE_LOCAL_TOOLS, needsPages, OFFICE_TOOLS as ENGINE_OFFICE_TOOLS, usesOfficeModule, WORKER_TOOLS } from "../../src/engine/protocol";
import { CATEGORIES, getTool, PRINTED_TOOLS, registryProblems, REMOVED_TOOLS, TOOLS, toolsInCategory } from "../../src/lib/tools/registry";
import type { ToolDefinition } from "../../src/lib/tools/types";

/** The 16 tools of phase 2, in the order of the plan: the first the engine did. */
const PHASE_2 = [
  "merge-pdf",
  "split-pdf",
  "remove-pages",
  "extract-pages",
  "organize-pdf",
  "rotate-pdf",
  "add-page-numbers",
  "add-watermark",
  "crop-pdf",
  "repair-pdf",
  "remove-metadata",
  "jpg-to-pdf",
  "png-to-pdf",
  "protect-pdf",
  "unlock-pdf",
  "change-permissions",
];

/** The tools of step 3a: they draw pages or read their text. */
const STEP_3A = ["pdf-to-jpg", "pdf-to-png", "pdf-to-txt"];

/** The tools of step 3b: they put something on the pages of a PDF. */
const EDITORS = ["edit-pdf", "add-text", "add-images", "add-shapes", "add-signatures", "highlight-text", "draw-on-pdf", "add-annotations"];
const STEP_3B = [...EDITORS, "fill-pdf-forms", "flatten-pdf"];

/** The tools of step 3c: the last six of phase 3. All but TXT to PDF have to see the pages. */
const STEP_3C_SEEING = ["pdf-to-html", "compress-pdf", "optimize-pdf", "compare-pdf", "redact-pdf"];
const STEP_3C = ["txt-to-pdf", ...STEP_3C_SEEING];

/** The tools of step 4a: Office documents, converted by a module of their own. */
const STEP_4A = ["word-to-pdf", "excel-to-pdf", "powerpoint-to-pdf"];

/**
 * The tools of step 4b: built around what was there. Linearize PDF hands its files to qpdf, a
 * helper from other authors; PDF to PowerPoint puts the pictures of the pages into a
 * presentation; Sign PDF places a mark with the editor, and signs with a certificate in a module
 * of its own.
 */
const STEP_4B = ["linearize-pdf", "pdf-to-powerpoint", "sign-pdf"];

/**
 * The tool of step 4c: the worker reads an e-book and writes it as a Word document, and the
 * module of the Office tools sets that document on pages.
 */
const STEP_4C = ["epub-to-pdf"];

/** The tools the engine works for. */
const ENGINE_NOW = [...PHASE_2, ...STEP_3A, ...STEP_3B, ...STEP_3C, ...STEP_4A, ...STEP_4B, ...STEP_4C];

/** No work of the engine: the browser itself prints the document, through its print dialog. */
const PRINTED = ["html-to-pdf"];

const ALL_NOW = [...ENGINE_NOW, ...PRINTED];

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Everything a visitor reads on the page of a tool. */
const textsOf = (tool: ToolDefinition): string =>
  [tool.title, tool.tagline, tool.description, tool.actionLabel, tool.doneTitle, ...tool.steps, ...(tool.notes ?? []), ...tool.faq.flatMap((entry) => [entry.question, entry.answer]), ...tool.fields.flatMap((field) => [field.label, field.help ?? ""])].join(" ");

/** The kinds of element an editor places, and whether one has to see the page: to read its text, or to take something out of it. */
const ELEMENT_KINDS: Array<[string, boolean]> = [
  ["text", false],
  ["image", false],
  ["signature", false],
  ["rect", false],
  ["ellipse", false],
  ["line", false],
  ["arrow", false],
  ["ink", false],
  ["note", false],
  ["highlight", true],
  ["underline", true],
  ["strikeout", true],
  ["erase", true],
];

test("the 43 tools, in six categories, each complete", () => {
  assert.equal(TOOLS.length, 43);
  assert.equal(new Set(TOOLS.map((tool) => tool.slug)).size, 43, "slugs are unique");
  const counts = Object.fromEntries(CATEGORIES.map((category) => [category.id, toolsInCategory(category.id).length]));
  assert.deepEqual(counts, { organize: 10, optimize: 5, "to-pdf": 8, "from-pdf": 5, edit: 9, security: 6 });
  // The other addresses of the site, and one that only a server would have.
  const reserved = new Set(["api", "tools", "security", "privacy", "terms", "pdfjs", "_next", "engine", "engine-check", "check-samples"]);
  const icons = readFileSync(path.join(ROOT, "src", "components", "tool-icon.tsx"), "utf8");
  for (const tool of TOOLS) {
    assert.match(tool.slug, /^[a-z][a-z-]+[a-z]$/);
    assert.ok(!reserved.has(tool.slug), `${tool.slug} collides with a page`);
    assert.ok(tool.title && tool.tagline && tool.description.length > 30 && tool.actionLabel && tool.busyLabel && tool.doneTitle, tool.slug);
    assert.equal(tool.steps.length, 3);
    assert.ok(tool.faq.length >= 1, `${tool.slug} has no FAQ`);
    assert.ok(tool.accepts.length >= 1 && tool.maxFiles >= Math.max(1, tool.minFiles));
    assert.ok(new RegExp(`\\b${tool.icon === "Image" ? "ImageIcon" : tool.icon}\\b`).test(icons), `${tool.slug}: icon ${tool.icon} is not registered`);
    for (const next of tool.next ?? []) {
      assert.ok(getTool(next), `${tool.slug} suggests the unknown tool ${next}`);
    }
    const keys = tool.fields.map((field) => field.key);
    assert.equal(new Set(keys).size, keys.length, `${tool.slug} has duplicate option keys`);
    for (const field of tool.fields) {
      if (field.showWhen) {
        assert.ok(keys.includes(field.showWhen.field), `${tool.slug}.${field.key} depends on an unknown field`);
      }
    }
  }
});

test("every tool is the work of the engine or of the browser's printing: nothing else could do it", () => {
  assert.deepEqual(registryProblems(), []);
  assert.deepEqual(TOOLS.map((tool) => tool.slug).sort(), [...ALL_NOW].sort());
  // What the check is for: a tool that nothing does, an engine tool without a page, a tool listed twice.
  assert.deepEqual(registryProblems([...TOOLS, { slug: "a-tool-of-a-server" }]), ["a-tool-of-a-server is neither a tool of the engine nor printed by the browser: nothing would do its work."]);
  assert.deepEqual(registryProblems(TOOLS.filter((tool) => tool.slug !== "merge-pdf")), ["merge-pdf is the work of the engine or of the browser, but is not a tool of the registry."]);
  assert.ok(registryProblems([...TOOLS, { slug: "merge-pdf" }]).includes("Two tools share an address."));
  assert.ok(registryProblems([...TOOLS, { slug: "pdf-to-word" }]).includes("pdf-to-word was removed and is a tool again."));
});

test("PDF to Word, PDF to Excel and PDF to PDF/A left with step 4b and do not come back", () => {
  assert.deepEqual([...REMOVED_TOOLS].sort(), ["pdf-to-excel", "pdf-to-pdfa", "pdf-to-word"]);
  for (const slug of REMOVED_TOOLS) {
    assert.equal(getTool(slug), undefined, `${slug} is a tool again`);
    assert.ok(!(ENGINE_LOCAL_TOOLS as readonly string[]).includes(slug));
    assert.ok(!ALL_NOW.includes(slug));
    // No other tool sends its visitor on to one of them.
    for (const tool of TOOLS) {
      assert.ok(!(tool.next ?? []).includes(slug), `${tool.slug} still points at ${slug}`);
    }
  }
  // Nothing of them is left in what a visitor reads on a tool's page.
  for (const tool of TOOLS) {
    assert.ok(!/PDF to Word|PDF to Excel|PDF\/A/i.test(textsOf(tool)), tool.slug);
  }
});

test("no tool speaks of a server that takes files, of uploading, of a queue or of files that are kept", () => {
  // The first version of the site sent files to a server. What a visitor reads on a tool's page
  // must not say so any more - and where a tool does speak of a server or of uploading, it says
  // that there is none.
  const denies = /not (sent|uploaded)|never uploaded|nothing is (uploaded|asked)|not the \w+ to a server|from a web server/i;
  for (const tool of TOOLS) {
    for (const sentence of textsOf(tool).split(/(?<=[.?!])\s+/)) {
      if (/\bupload|\bserver\b|\bqueue|deleted (automatically|after)|retention/i.test(sentence)) {
        assert.match(sentence, denies, `${tool.slug}: “${sentence}”`);
      }
    }
  }
});

test("the tools by kind: Office documents, the editors, and what a tool takes", () => {
  assert.equal(new Set(ALL_NOW).size, ALL_NOW.length);
  assert.equal(ALL_NOW.length, 43);
  // The three kinds of Office document are converted each by its own tool.
  assert.deepEqual([...ENGINE_OFFICE_TOOLS].sort(), [...STEP_4A].sort());
  assert.deepEqual(
    TOOLS.filter((tool) => tool.accepts.some((kind) => kind === "word" || kind === "excel" || kind === "powerpoint")).map((tool) => tool.slug).sort(),
    [...STEP_4A].sort(),
  );
  // The whole category "Edit PDF".
  const editing = TOOLS.filter((tool) => tool.category === "edit").map((tool) => tool.slug);
  assert.deepEqual([...editing].sort(), [...EDITORS, "fill-pdf-forms"].sort());
  assert.deepEqual([...EDITOR_TOOLS].sort(), [...EDITORS].sort());
});

test("the registry and the engine name the same tools - but for the one the browser prints -, and every one has a memory model", () => {
  assert.deepEqual([...PRINTED_TOOLS], PRINTED);
  assert.deepEqual([...ENGINE_LOCAL_TOOLS, ...PRINTED_TOOLS].sort(), TOOLS.map((tool) => tool.slug).sort());
  assert.deepEqual([...ENGINE_LOCAL_TOOLS].sort(), [...ENGINE_NOW].sort());
  assert.deepEqual([...ENGINE_TOOLS].sort(), [...ENGINE_NOW, ...ENGINE_QUESTIONS].sort());
  for (const tool of ENGINE_TOOLS) {
    const model = MEMORY_MODELS[tool];
    assert.ok(model && model.perTotal + model.perLargest > 0 && model.fixedBytes > 0, `${tool} has no memory model`);
  }
});

test("Linearize PDF is the work of qpdf alone: a tool of the worker, counted like the fast web view of Optimize PDF", () => {
  assert.deepEqual([...WORKER_TOOLS], ["linearize-pdf", "pdf-to-powerpoint"]);
  // Three and a half times the largest file, and what qpdf itself takes: no module of the engine holds anything beside it.
  assert.deepEqual(MEMORY_MODELS["linearize-pdf"], { perTotal: 0, perLargest: 3.5, fixedBytes: 24 * 1024 * 1024 });
  const tool = TOOLS.find((candidate) => candidate.slug === "linearize-pdf");
  assert.ok(tool && tool.batch && tool.maxFiles === 20);
  // Nothing to choose: the file is arranged, and everything else about it stays.
  assert.deepEqual(tool.fields, []);
  assert.ok(tool.notes?.some((note) => /stays protected exactly as it was/.test(note)));
  assert.ok(tool.notes?.some((note) => /Repair PDF/.test(note)));
});

test("Sign PDF signs on the device: a mark with the editor, a certificate with the module that signs", () => {
  const tool = TOOLS.find((candidate) => candidate.slug === "sign-pdf");
  assert.ok(tool && !tool.batch && tool.maxFiles === 1);
  // What a job of the tool takes: the editor's elements, a certificate with its password, what the signature says of itself, and whether it certifies.
  assert.deepEqual(tool.fields.map((field) => field.key), ["certificate", "certificatePassword", "signerName", "reason", "location", "lockDocument"]);
  const certificate = tool.fields[0];
  assert.ok(certificate.type === "asset" && certificate.assetKey === "certificate");
  assert.deepEqual(certificate.kinds, ["certificate"]);
  assert.match(certificate.help ?? "", /read on this device and go nowhere/);
  // Whether a job brings a certificate is not among its options: the options alone never name the module that signs.
  assert.equal(engineKindOf("sign-pdf", { certificatePassword: "x", lockDocument: true }), "core");
  assert.ok(!(WORKER_TOOLS as readonly string[]).includes("sign-pdf") && !EDITOR_TOOLS.has("sign-pdf"));
  // The page says what the tool does with the file, and what it does not do.
  assert.ok(tool.notes?.some((note) => /added to your file as it is/.test(note) && /stays valid/.test(note)));
  assert.ok(tool.notes?.some((note) => /time of this device/.test(note) && /time-stamping service is not added/.test(note)));
  const answers = tool.faq.map((entry) => entry.answer).join(" ");
  assert.match(answers, /RSA key of 2048 bits or more/);
  assert.match(answers, /P-256 or P-384/);
  assert.match(answers, /neither the file nor its password is sent anywhere/);
  assert.ok(!/deleted|server|upload/i.test(answers), "nothing is uploaded, so nothing has to be deleted");
  // One file: read and added to where it lies - twice the file -, or, with something placed on
  // its pages, written anew and read once more - three times.
  assert.deepEqual(MEMORY_MODELS["sign-pdf"], { perTotal: 0, perLargest: 3.25, fixedBytes: 24 * 1024 * 1024 });
  const megabyte = 1024 * 1024;
  assert.equal(estimatePeakBytes("sign-pdf", [64 * megabyte], {}), (64 * 2.25 + 24) * megabyte);
  assert.equal(estimatePeakBytes("sign-pdf", [64 * megabyte], { elements: [] }), (64 * 2.25 + 24) * megabyte);
  assert.equal(estimatePeakBytes("sign-pdf", [64 * megabyte], { elements: [{ type: "text", page: 1 }] }), (64 * 3.25 + 24) * megabyte);
});

test("PDF to PowerPoint makes slides that are pictures of the pages, and has nothing to choose", () => {
  const tool = TOOLS.find((candidate) => candidate.slug === "pdf-to-powerpoint");
  assert.ok(tool && tool.batch && tool.maxFiles === 5);
  // The choice between text boxes and pictures is gone: text boxes made of a PDF are not the page.
  assert.deepEqual(tool.fields, []);
  assert.ok(!/editable/i.test(`${tool.tagline} ${tool.description}`));
  assert.ok(tool.notes?.some((note) => /Every slide is a picture of its page/.test(note) && /cannot be changed/.test(note)));
  // Drawn like the pages of PDF to PNG, at 200 dots per inch, and the pictures are kept until the presentation is written.
  assert.deepEqual(MEMORY_MODELS["pdf-to-powerpoint"], MEMORY_MODELS["pdf-to-png"]);
  assert.equal(pageBytes("pdf-to-powerpoint"), pageBytes("pdf-to-png", { dpi: 200 }));
  assert.equal(pageBytes("pdf-to-powerpoint", { dpi: 72, quality: "screen" }), pageBytes("pdf-to-png", { dpi: 200 }), "whatever is asked");
  assert.equal(resultBytes("pdf-to-powerpoint", {}, 0), 0);
  assert.equal(resultBytes("pdf-to-powerpoint", {}, 10), 10 * resultBytes("pdf-to-powerpoint", {}, 1));
  // A sheet of A4 at 200 dots per inch has 3.9 million pixels; a quarter of a byte for each is 1 MB a slide.
  assert.ok(resultBytes("pdf-to-powerpoint", {}, 1) > 0.9e6 && resultBytes("pdf-to-powerpoint", {}, 1) < 1.1e6);
  assert.ok(estimatePeakBytes("pdf-to-powerpoint", [10e6], {}, { pages: 100 }) > estimatePeakBytes("pdf-to-png", [10e6], { dpi: 200 }) + 90e6);
});

test("EPUB to PDF is local since step 4c: the worker writes the book as a document, and the module of the Office tools sets it on pages", () => {
  const tool = TOOLS.find((candidate) => candidate.slug === "epub-to-pdf");
  assert.ok(tool && tool.batch && tool.maxFiles === 5);
  assert.deepEqual(tool.accepts, ["epub"]);
  // What a task of the tool takes: the paper, how it is turned, the size of the letters, the margin.
  assert.deepEqual(tool.fields.map((field) => field.key), ["pageSize", "orientation", "fontSize", "margin"]);
  const paper = tool.fields[0];
  assert.ok(paper.type === "select" && paper.default === "a5");
  // Every paper the page offers is one the worker knows.
  assert.deepEqual(paper.choices.map((choice) => choice.value), ["a5", "a4", "letter"]);
  for (const choice of paper.choices) {
    assert.ok(Object.hasOwn(BOOK_PAPER, choice.value), choice.value);
  }
  // It is no Office tool - it takes no Office document -, and it fetches the same module.
  assert.ok(!(ENGINE_OFFICE_TOOLS as readonly string[]).includes(BOOK_TOOL) && !(WORKER_TOOLS as readonly string[]).includes(BOOK_TOOL));
  assert.equal(BOOK_TOOL, "epub-to-pdf");
  assert.ok(usesOfficeModule(BOOK_TOOL));
  for (const slug of STEP_4A) {
    assert.ok(usesOfficeModule(slug), slug);
  }
  assert.deepEqual(TOOLS.filter((candidate) => usesOfficeModule(candidate.slug)).map((candidate) => candidate.slug).sort(), [...STEP_4A, ...STEP_4C].sort());
  assert.deepEqual(MEMORY_MODELS["epub-to-pdf"], MEMORY_MODELS["word-to-pdf"]);
  // The first thing the page says, in one sentence: links inside the book - those of its table
  // of contents, those to its footnotes - are plain text in the PDF (decided for version 1,
  // docs/08-local-processing-plan.md, section 10).
  const first = tool.notes?.[0] ?? "";
  assert.match(first, /^Links inside the book/);
  assert.ok(/table of contents/.test(first) && /footnote/.test(first) && /are plain text in the PDF, not links\.$/.test(first), first);
  assert.equal(first.split(/(?<=[.?!])\s+/).length, 1, "one sentence");
  // The page says what is kept and what is not, and that a protected book is turned away.
  assert.ok(tool.notes?.some((note) => /headings of the book become the bookmarks/.test(note) && /how many links inside the book became plain text/.test(note)));
  assert.ok(tool.notes?.some((note) => /^Not kept: the fonts and the colours/.test(note)));
  assert.ok(tool.notes?.some((note) => /WebP, SVG/.test(note) && /are left out/.test(note)));
  assert.ok(tool.notes?.some((note) => /protected against copying \(DRM\)/.test(note) && /turned away/.test(note)));
  const answers = tool.faq.map((entry) => entry.answer).join(" ");
  assert.match(answers, /Your book is not sent anywhere/);
  assert.ok(!/deleted|uploaded/i.test(answers), "nothing is uploaded, so nothing has to be deleted");
});

test("HTML to PDF is printed by the browser: no task of the engine, no web address, nothing fetched", () => {
  const tool = TOOLS.find((candidate) => candidate.slug === "html-to-pdf");
  assert.ok(tool && tool.workspace.type === "html");
  assert.ok(PRINTED_TOOLS.has("html-to-pdf") && !(ENGINE_LOCAL_TOOLS as readonly string[]).includes("html-to-pdf"));
  // What the print engine of a browser can be told: the paper, how it lies, its margins, and backgrounds.
  assert.deepEqual(tool.fields.map((field) => field.key), ["pageSize", "orientation", "margin", "printBackground"]);
  // "Screen width" and "one long page" left with the server's browser: a print dialog knows neither.
  const size = tool.fields.find((field) => field.key === "pageSize");
  assert.ok(size && size.type === "select" && !size.choices.some((choice) => choice.value === "single"));
  assert.equal(tool.actionLabel, "Print to PDF");
  const said = [tool.tagline, tool.description, ...tool.steps, ...(tool.notes ?? [])].join(" ");
  assert.ok(!/web address or|Enter a web address|Convert a web address/i.test(said), "a web address is not offered any more");
  assert.ok(/Save as PDF/.test(said) && /not fetched/.test(said) && /Scripts in the document are not run/.test(said));
});

test("only a job that has to see the pages fetches the module that draws them", () => {
  for (const tool of [...STEP_3A, ...STEP_3C_SEEING, "find-text"]) {
    assert.equal(engineKindOf(tool, {}), "render", tool);
  }
  // TXT to PDF writes pages and looks at none: it is a tool of the module that puts something on pages.
  assert.equal(engineKindOf("txt-to-pdf", {}), "edit");
  assert.equal(engineKindOf("txt-to-pdf", { mode: "auto", rasterize: true, elements: [{ type: "erase" }] }), "edit");
  assert.equal(engineKindOf("crop-pdf", { mode: "auto" }), "render");
  assert.equal(engineKindOf("crop-pdf", { mode: "box" }), "core");
  assert.equal(engineKindOf("crop-pdf", { mode: "margins" }), "core");
  assert.equal(engineKindOf("crop-pdf", {}), "core");
  for (const tool of [...PHASE_2, "describe-pdf", "document-info"]) {
    if (tool !== "crop-pdf") {
      // Whatever the options say: `mode`, `rasterize` and `elements` mean something to other tools only.
      assert.equal(engineKindOf(tool, { mode: "auto", rasterize: true, elements: [{ type: "highlight" }], searches: [{ text: "a" }] }), "core", tool);
    }
  }
});

test("the tools that put something on pages have a module of their own", () => {
  for (const tool of [...STEP_3B, "form-fields"]) {
    assert.equal(engineKindOf(tool, {}), "edit", tool);
    assert.equal(needsPages(tool, {}), false, tool);
    // `mode` belongs to Crop PDF.
    assert.equal(engineKindOf(tool, { mode: "auto" }), "edit", tool);
  }
  for (const tool of EDITORS) {
    for (const [type, readsText] of ELEMENT_KINDS) {
      const options = { elements: [{ type: "rect" }, { type }] };
      assert.equal(needsPages(tool, options), readsText, `${tool}: ${type}`);
      assert.equal(engineKindOf(tool, options), readsText ? "render" : "edit", `${tool}: ${type}`);
    }
    // What is not a list of elements, or not an element, asks for nothing.
    for (const elements of [undefined, null, "highlight", { type: "highlight" }, [], ["highlight"], [null], [[{ type: "highlight" }]], [{ kind: "highlight" }]]) {
      assert.equal(engineKindOf(tool, { elements }), "edit", `${tool}: ${JSON.stringify(elements)}`);
    }
  }
});

test("only Highlight text looks for phrases, and only Flatten PDF turns pages into pictures", () => {
  assert.equal(engineKindOf("highlight-text", { searches: [{ text: "invoice" }] }), "render");
  assert.equal(engineKindOf("highlight-text", { searches: [] }), "edit");
  assert.equal(engineKindOf("highlight-text", { searches: "invoice" }), "edit");
  for (const tool of EDITORS) {
    if (tool !== "highlight-text") {
      assert.equal(engineKindOf(tool, { searches: [{ text: "invoice" }] }), "edit", tool);
    }
  }
  // The engine reads a yes/no option leniently (`opt_bool`), and the interface decides the same way.
  for (const on of [true, 1, "1", "true", "yes", "on", " On ", [0], { a: 1 }]) {
    assert.equal(engineKindOf("flatten-pdf", { rasterize: on }), "render", JSON.stringify(on));
  }
  for (const off of [false, 0, "", "0", "false", "no", "off", null, undefined, [], {}]) {
    assert.equal(engineKindOf("flatten-pdf", { rasterize: off }), "edit", JSON.stringify(off));
  }
  for (const tool of [...EDITORS, "fill-pdf-forms", "form-fields"]) {
    assert.equal(engineKindOf(tool, { rasterize: true }), "edit", tool);
  }
  assert.equal(engineKindOf("fill-pdf-forms", { flatten: true, values: { name: "Ada" } }), "edit");
});

test("a tool works with everything it offers: recognising the text of scans is a choice of PDF to TXT", () => {
  const toText = TOOLS.find((tool) => tool.slug === "pdf-to-txt");
  const switched = toText?.fields.find((field) => field.key === "ocr");
  assert.ok(switched && switched.type === "toggle" && switched.default === false, "the choice is offered, and off until it is asked for");
  // The same module reads the text of a page and draws the page for the reader of scans.
  assert.equal(engineKindOf("pdf-to-txt", { ocr: true }), "render");
  assert.equal(engineKindOf("pdf-to-txt", { ocr: false }), "render");
});

test("and so is the eraser of Edit PDF, which takes content out of a page", () => {
  assert.equal(engineKindOf("edit-pdf", { elements: [{ type: "text" }, { type: "erase" }] }), "render");
  assert.equal(engineKindOf("edit-pdf", { elements: [{ type: "text" }, { type: "rect" }] }), "edit");
  assert.equal(engineKindOf("edit-pdf", { elements: [] }), "edit");
  assert.equal(engineKindOf("edit-pdf", { elements: "erase" }), "edit");
  assert.equal(engineKindOf("edit-pdf", { elements: [null, "erase", ["erase"]] }), "edit");
  // Only Edit PDF has an eraser in its toolbar; the engine refuses the element everywhere else.
  const editor = TOOLS.find((tool) => tool.slug === "edit-pdf");
  assert.ok(editor?.workspace?.type === "editor" && editor.workspace.tools.includes("erase"));
  for (const tool of TOOLS) {
    if (tool.slug !== "edit-pdf" && tool.workspace?.type === "editor") {
      assert.ok(!(tool.workspace.tools as readonly string[]).includes("erase"), tool.slug);
    }
  }
});

test("Optimize PDF offers only what the engine acts on", () => {
  const optimize = TOOLS.find((tool) => tool.slug === "optimize-pdf");
  const keys = optimize?.fields.map((field) => field.key) ?? [];
  // Fonts are not cut down, and unused objects and object streams are not a choice: see the entry.
  for (const gone of ["subsetFonts", "removeUnused", "objectStreams"]) {
    assert.ok(!keys.includes(gone), gone);
  }
  assert.deepEqual(keys, ["imageDpi", "imageQuality", "grayscale", "compressStreams", "linearize", "removeThumbnails", "removeMetadata", "removeBookmarks", "removeJavascript", "removeAttachments"]);
  assert.ok(!/subset/i.test(optimize?.description ?? ""));
});

test("trimming white margins automatically is local since step 3a", () => {
  const crop = TOOLS.find((tool) => tool.slug === "crop-pdf");
  const mode = crop?.fields.find((field) => field.key === "mode");
  assert.ok(mode && (mode.type === "segmented" || mode.type === "select"));
  assert.deepEqual(mode.choices.map((choice) => choice.value), ["box", "margins", "auto"]);
});

test("text recognition reads the languages of the build - English only - and the tool says so", () => {
  // English and nothing else in the first version: decided (docs/16-two-faults-closed.md,
  // section 4). This test and the browser test (tests/ui/smoke.mjs) are the two places that hold
  // the decision; who adds a language to scripts/engine-helpers.mjs tells them, and nothing else.
  assert.deepEqual(ocrLanguages.map((language) => language.code), ["eng"]);
  assert.equal(ocrLanguageNames(), "English");
  // Every language is a file of language data that the manifest of the build records as that language's.
  for (const language of ocrLanguages) {
    const entry: { file: string; language?: { code: string; name: string } } = ENGINE_MANIFEST.helpers[language.helper];
    assert.ok(entry.file.endsWith(".traineddata"), language.helper);
    assert.deepEqual(entry.language, { code: language.code, name: language.name });
  }
  const toText = TOOLS.find((tool) => tool.slug === "pdf-to-txt");
  assert.match(toText?.fields.find((field) => field.key === "ocr")?.help ?? "", /It reads English only,/);
  // With one language there is nothing to choose. A second one in the list of the build brings
  // the choice with it: nothing else has to be written for it.
  assert.equal(toText?.fields.some((field) => field.key === "ocrLanguage"), ocrLanguages.length > 1);
});

test("a job is read in the language it names, in the first of the build when it names none, and refused for one the build lacks", () => {
  // Nothing here names a language of its own: the test holds for whatever list a build has.
  const [first] = ocrLanguages;
  assert.equal(ocrLanguageOf({}), first);
  assert.equal(ocrLanguageOf({ ocrLanguage: "" }), first);
  for (const language of ocrLanguages) {
    assert.equal(ocrLanguageOf({ ocrLanguage: language.code }), language);
    assert.equal(language.helper, `tesseract-${language.code}`);
  }
  // "zzz" is no language Tesseract has data for, and never will be.
  assert.throws(
    () => ocrLanguageOf({ ocrLanguage: "zzz" }),
    (error: unknown) => error instanceof EngineError && error.code === "INVALID_OPTIONS" && error.message.includes(`reads ${ocrLanguageNames()} in this application`),
  );
});
