/**
 * Where each tool runs (docs/09-phase-2-plan.md, section 3.3, docs/12-phase-3-plan.md and
 * docs/17-phase-4-plan.md): the registry says it in one place, a static build can only hold
 * local tools, and three tools never become local.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { ENGINE_MANIFEST } from "../../src/engine/generated/manifest";
import { ocrLanguageNames, ocrLanguageOf, ocrLanguages } from "../../src/engine/languages";
import { MEMORY_MODELS } from "../../src/engine/limits";
import { EDITOR_TOOLS, EngineError, engineKindOf, ENGINE_QUESTIONS, ENGINE_TOOLS, LOCAL_TOOLS as ENGINE_LOCAL_TOOLS, needsPages, OFFICE_TOOLS as ENGINE_OFFICE_TOOLS } from "../../src/engine/protocol";
import { ALL_TOOLS, LOCAL_TOOLS, NEVER_LOCAL_TOOLS, registryProblems, staticBuildProblems, TOOLS } from "../../src/lib/tools/registry";

/** The 16 tools of phase 2, in the order of the plan. They are local since step 2b. */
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

const LOCAL_NOW = [...PHASE_2, ...STEP_3A, ...STEP_3B, ...STEP_3C, ...STEP_4A];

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

test("every tool says where it runs, and the answer comes from one place", () => {
  assert.equal(ALL_TOOLS.length, 46);
  for (const tool of ALL_TOOLS) {
    assert.equal(tool.execution, LOCAL_TOOLS.has(tool.slug) ? "local" : "server", tool.slug);
    assert.equal(tool.neverLocal, NEVER_LOCAL_TOOLS.has(tool.slug), tool.slug);
  }
  assert.deepEqual(registryProblems(), []);
});

test("PDF to Word, PDF to Excel and PDF to PDF/A never become local", () => {
  assert.deepEqual([...NEVER_LOCAL_TOOLS].sort(), ["pdf-to-excel", "pdf-to-pdfa", "pdf-to-word"]);
  for (const slug of NEVER_LOCAL_TOOLS) {
    const tool = ALL_TOOLS.find((candidate) => candidate.slug === slug);
    assert.ok(tool, `${slug} is still a tool of the development build`);
    assert.equal(tool.execution, "server");
    assert.equal(tool.neverLocal, true);
    assert.ok(!LOCAL_TOOLS.has(slug));
    assert.ok(!LOCAL_NOW.includes(slug));
  }
  // The final local version has 43 tools.
  assert.equal(ALL_TOOLS.filter((tool) => !tool.neverLocal).length, 43);
});

test("step 4a adds three tools to the 35 before it: 38 are local, the other 8 still use the server", () => {
  assert.equal(LOCAL_NOW.length, 38);
  assert.equal(new Set(LOCAL_NOW).size, 38);
  assert.deepEqual([...LOCAL_TOOLS].sort(), [...LOCAL_NOW].sort());
  assert.equal(TOOLS.length, 46, "the tests run as a build with a server");
  assert.deepEqual(
    TOOLS.filter((tool) => tool.execution === "local").map((tool) => tool.slug).sort(),
    [...LOCAL_NOW].sort(),
  );
  assert.equal(TOOLS.filter((tool) => tool.execution === "server").length, 8);
  // What still uses the server: the five tools of the rest of phase 4 - two conversions that need
  // a reader of their own or the browser's print dialog, pages as slides, a certificate, and a
  // tool of its own for what Optimize PDF already does - and the three that never move.
  assert.deepEqual(
    TOOLS.filter((tool) => tool.execution === "server").map((tool) => tool.slug).sort(),
    ["epub-to-pdf", "html-to-pdf", "linearize-pdf", "pdf-to-excel", "pdf-to-pdfa", "pdf-to-powerpoint", "pdf-to-word", "sign-pdf"],
  );
  // The three kinds of Office document are converted on the device, each by its own tool.
  assert.deepEqual([...ENGINE_OFFICE_TOOLS].sort(), [...STEP_4A].sort());
  assert.deepEqual(
    ALL_TOOLS.filter((tool) => tool.accepts.some((kind) => kind === "word" || kind === "excel" || kind === "powerpoint")).map((tool) => tool.slug).sort(),
    [...STEP_4A].sort(),
  );
  // The whole category "Edit PDF" is local.
  const editing = ALL_TOOLS.filter((tool) => tool.category === "edit").map((tool) => tool.slug);
  assert.deepEqual([...editing].sort(), [...EDITORS, "fill-pdf-forms"].sort());
  assert.deepEqual([...EDITOR_TOOLS].sort(), [...EDITORS].sort());
});

test("the registry and the engine name the same local tools, and every one has a memory model", () => {
  assert.deepEqual([...ENGINE_LOCAL_TOOLS].sort(), [...LOCAL_TOOLS].sort());
  assert.deepEqual([...ENGINE_TOOLS].sort(), [...LOCAL_NOW, ...ENGINE_QUESTIONS].sort());
  for (const tool of ENGINE_TOOLS) {
    const model = MEMORY_MODELS[tool];
    assert.ok(model && model.perTotal + model.perLargest > 0 && model.fixedBytes > 0, `${tool} has no memory model`);
  }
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

test("no task of a local tool goes to the server: recognising the text of scans is on the device", () => {
  const toText = ALL_TOOLS.find((tool) => tool.slug === "pdf-to-txt");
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
  const editor = ALL_TOOLS.find((tool) => tool.slug === "edit-pdf");
  assert.ok(editor?.workspace?.type === "editor" && editor.workspace.tools.includes("erase"));
  for (const tool of ALL_TOOLS) {
    if (tool.slug !== "edit-pdf" && tool.workspace?.type === "editor") {
      assert.ok(!(tool.workspace.tools as readonly string[]).includes("erase"), tool.slug);
    }
  }
});

test("Optimize PDF offers only what the engine acts on", () => {
  const optimize = ALL_TOOLS.find((tool) => tool.slug === "optimize-pdf");
  const keys = optimize?.fields.map((field) => field.key) ?? [];
  // Fonts are not cut down, and unused objects and object streams are not a choice: see the entry.
  for (const gone of ["subsetFonts", "removeUnused", "objectStreams"]) {
    assert.ok(!keys.includes(gone), gone);
  }
  assert.deepEqual(keys, ["imageDpi", "imageQuality", "grayscale", "compressStreams", "linearize", "removeThumbnails", "removeMetadata", "removeBookmarks", "removeJavascript", "removeAttachments"]);
  assert.ok(!/subset/i.test(optimize?.description ?? ""));
});

test("trimming white margins automatically is local since step 3a", () => {
  const crop = ALL_TOOLS.find((tool) => tool.slug === "crop-pdf");
  const mode = crop?.fields.find((field) => field.key === "mode");
  assert.ok(mode && (mode.type === "segmented" || mode.type === "select"));
  assert.deepEqual(mode.choices.map((choice) => choice.value), ["box", "margins", "auto"]);
});

test("a static build refuses a tool that needs the server, and the three tools in any case", () => {
  assert.deepEqual(staticBuildProblems([]), []);
  assert.deepEqual(staticBuildProblems([{ slug: "merge-pdf", execution: "local", neverLocal: false }]), []);
  assert.deepEqual(staticBuildProblems([{ slug: "epub-to-pdf", execution: "server", neverLocal: false }]), ["epub-to-pdf still needs the server and must not be in a static build."]);
  // Even if someone marked one of the three as local by mistake.
  assert.deepEqual(staticBuildProblems([{ slug: "pdf-to-word", execution: "local", neverLocal: true }]), ["pdf-to-word never becomes local and must not be in a static build."]);
  // What a static build is given - the local tools - is fine; all 46 would not be.
  assert.deepEqual(staticBuildProblems(ALL_TOOLS.filter((tool) => tool.execution === "local")), []);
  assert.equal(staticBuildProblems(ALL_TOOLS).length, 8);
  assert.equal(staticBuildProblems(ALL_TOOLS).filter((problem) => problem.includes("never becomes local")).length, 3);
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
  const toText = ALL_TOOLS.find((tool) => tool.slug === "pdf-to-txt");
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
