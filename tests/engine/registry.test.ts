/**
 * Where each tool runs (docs/09-phase-2-plan.md, section 3.3, and docs/12-phase-3-plan.md): the
 * registry says it in one place, a static build can only hold local tools, and three tools never
 * become local.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { MEMORY_MODELS } from "../../src/engine/limits";
import { EDITOR_TOOLS, engineKindOf, ENGINE_QUESTIONS, ENGINE_TOOLS, LOCAL_TOOLS as ENGINE_LOCAL_TOOLS, needsPages } from "../../src/engine/protocol";
import { ALL_TOOLS, LOCAL_TOOLS, needsServer, NEVER_LOCAL_TOOLS, registryProblems, staticBuildProblems, TOOLS } from "../../src/lib/tools/registry";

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

const LOCAL_NOW = [...PHASE_2, ...STEP_3A, ...STEP_3B];

/** The kinds of element an editor places, and whether one has to read the text of the page. */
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

test("step 3b adds ten tools to the 19 before it: 29 are local, the other 17 still use the server", () => {
  assert.equal(LOCAL_NOW.length, 29);
  assert.equal(new Set(LOCAL_NOW).size, 29);
  assert.deepEqual([...LOCAL_TOOLS].sort(), [...LOCAL_NOW].sort());
  assert.equal(TOOLS.length, 46, "the tests run as a build with a server");
  assert.deepEqual(
    TOOLS.filter((tool) => tool.execution === "local").map((tool) => tool.slug).sort(),
    [...LOCAL_NOW].sort(),
  );
  assert.equal(TOOLS.filter((tool) => tool.execution === "server").length, 17);
  // The whole category "Edit PDF" is local now.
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
  for (const tool of STEP_3A) {
    assert.equal(engineKindOf(tool, {}), "render", tool);
  }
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

test("one task of a local tool still goes to the server: recognising the text of scans", () => {
  assert.equal(needsServer("pdf-to-txt", { ocr: true }), true);
  assert.equal(needsServer("pdf-to-txt", { ocr: false }), false);
  assert.equal(needsServer("pdf-to-txt", {}), false);
  assert.equal(needsServer("pdf-to-jpg", { ocr: true }), false);
  // This build has a server, so the choice is offered; a static build leaves it out (scripts/harden-static.ts checks the built pages).
  const toText = ALL_TOOLS.find((tool) => tool.slug === "pdf-to-txt");
  assert.ok(toText?.fields.some((field) => field.key === "ocr"));
});

test("another one is the eraser of Edit PDF, which takes content out of a page", () => {
  assert.equal(needsServer("edit-pdf", { elements: [{ type: "text" }, { type: "erase" }] }), true);
  assert.equal(needsServer("edit-pdf", { elements: [{ type: "text" }, { type: "rect" }] }), false);
  assert.equal(needsServer("edit-pdf", { elements: [] }), false);
  assert.equal(needsServer("edit-pdf", {}), false);
  assert.equal(needsServer("edit-pdf", { elements: "erase" }), false);
  assert.equal(needsServer("edit-pdf", { elements: [null, "erase", ["erase"]] }), false);
  // Only Edit PDF has an eraser; the engine refuses the element everywhere else.
  for (const tool of STEP_3B) {
    if (tool !== "edit-pdf") {
      assert.equal(needsServer(tool, { elements: [{ type: "erase" }], rasterize: true, flatten: true, ocr: true }), false, tool);
    }
  }
  // This build has a server, so the eraser is in the toolbar; a static build leaves it out (scripts/harden-static.ts checks the built pages).
  const editor = ALL_TOOLS.find((tool) => tool.slug === "edit-pdf");
  assert.ok(editor?.workspace?.type === "editor" && editor.workspace.tools.includes("erase"));
  for (const tool of ALL_TOOLS) {
    if (tool.slug !== "edit-pdf" && tool.workspace?.type === "editor") {
      assert.ok(!(tool.workspace.tools as readonly string[]).includes("erase"), tool.slug);
    }
  }
});

test("trimming white margins automatically is local since step 3a", () => {
  assert.equal(needsServer("crop-pdf", { mode: "auto" }), false);
  assert.equal(needsServer("crop-pdf", { mode: "box" }), false);
  assert.equal(needsServer("crop-pdf", { mode: "margins" }), false);
  assert.equal(needsServer("merge-pdf", { mode: "auto" }), false);
  const crop = ALL_TOOLS.find((tool) => tool.slug === "crop-pdf");
  const mode = crop?.fields.find((field) => field.key === "mode");
  assert.ok(mode && (mode.type === "segmented" || mode.type === "select"));
  assert.deepEqual(mode.choices.map((choice) => choice.value), ["box", "margins", "auto"]);
});

test("a static build refuses a tool that needs the server, and the three tools in any case", () => {
  assert.deepEqual(staticBuildProblems([]), []);
  assert.deepEqual(staticBuildProblems([{ slug: "merge-pdf", execution: "local", neverLocal: false }]), []);
  assert.deepEqual(staticBuildProblems([{ slug: "compress-pdf", execution: "server", neverLocal: false }]), ["compress-pdf still needs the server and must not be in a static build."]);
  // Even if someone marked one of the three as local by mistake.
  assert.deepEqual(staticBuildProblems([{ slug: "pdf-to-word", execution: "local", neverLocal: true }]), ["pdf-to-word never becomes local and must not be in a static build."]);
  // What a static build is given - the local tools - is fine; all 46 would not be.
  assert.deepEqual(staticBuildProblems(ALL_TOOLS.filter((tool) => tool.execution === "local")), []);
  assert.equal(staticBuildProblems(ALL_TOOLS).length, 17);
  assert.equal(staticBuildProblems(ALL_TOOLS).filter((problem) => problem.includes("never becomes local")).length, 3);
});
