/**
 * Where each tool runs (docs/09-phase-2-plan.md, section 3.3, and docs/12-phase-3-plan.md): the
 * registry says it in one place, a static build can only hold local tools, and three tools never
 * become local.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { MEMORY_MODELS } from "../../src/engine/limits";
import { engineKindOf, ENGINE_QUESTIONS, ENGINE_TOOLS, LOCAL_TOOLS as ENGINE_LOCAL_TOOLS } from "../../src/engine/protocol";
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

const LOCAL_NOW = [...PHASE_2, ...STEP_3A];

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

test("step 3a adds three tools to the 16 of phase 2: 19 are local, the other 27 still use the server", () => {
  assert.equal(LOCAL_NOW.length, 19);
  assert.deepEqual([...LOCAL_TOOLS].sort(), [...LOCAL_NOW].sort());
  assert.equal(TOOLS.length, 46, "the tests run as a build with a server");
  assert.deepEqual(
    TOOLS.filter((tool) => tool.execution === "local").map((tool) => tool.slug).sort(),
    [...LOCAL_NOW].sort(),
  );
  assert.equal(TOOLS.filter((tool) => tool.execution === "server").length, 27);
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
    assert.equal(engineKindOf(tool as (typeof ENGINE_TOOLS)[number], {}), "render", tool);
  }
  assert.equal(engineKindOf("crop-pdf", { mode: "auto" }), "render");
  assert.equal(engineKindOf("crop-pdf", { mode: "box" }), "core");
  assert.equal(engineKindOf("crop-pdf", { mode: "margins" }), "core");
  assert.equal(engineKindOf("crop-pdf", {}), "core");
  for (const tool of [...PHASE_2, ...ENGINE_QUESTIONS]) {
    if (tool !== "crop-pdf") {
      // Whatever the options say: `mode` means something else to other tools.
      assert.equal(engineKindOf(tool as (typeof ENGINE_TOOLS)[number], { mode: "auto" }), "core", tool);
    }
  }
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
  assert.equal(staticBuildProblems(ALL_TOOLS).length, 27);
  assert.equal(staticBuildProblems(ALL_TOOLS).filter((problem) => problem.includes("never becomes local")).length, 3);
});
