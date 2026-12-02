/**
 * Where each tool runs (docs/09-phase-2-plan.md, section 3.3): the registry says it in one place,
 * a static build can only hold local tools, and three tools never become local.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { ENGINE_TOOLS } from "../../src/engine/protocol";
import { ALL_TOOLS, LOCAL_TOOLS, NEVER_LOCAL_TOOLS, registryProblems, staticBuildProblems, TOOLS } from "../../src/lib/tools/registry";

/** The 16 tools of phase 2, in the order of the plan. Step 2b makes them local. */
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
    assert.ok(!PHASE_2.includes(slug));
  }
  // The final local version has 43 tools.
  assert.equal(ALL_TOOLS.filter((tool) => !tool.neverLocal).length, 43);
});

test("step 2a moves no tool: this build with a server shows all 46 through the server", () => {
  assert.equal(LOCAL_TOOLS.size, 0);
  assert.equal(TOOLS.length, 46, "the tests run as a build with a server");
  assert.ok(TOOLS.every((tool) => tool.execution === "server"));
});

test("the tools the engine can already run are among the 16 of phase 2", () => {
  for (const slug of PHASE_2) {
    assert.ok(ALL_TOOLS.some((tool) => tool.slug === slug), `${slug} is not in the registry`);
  }
  for (const tool of ENGINE_TOOLS.filter((name) => name !== "describe-pdf")) {
    assert.ok(PHASE_2.includes(tool), `${tool} is not a tool of phase 2`);
  }
});

test("a static build refuses a tool that needs the server, and the three tools in any case", () => {
  assert.deepEqual(staticBuildProblems([]), []);
  assert.deepEqual(staticBuildProblems([{ slug: "merge-pdf", execution: "local", neverLocal: false }]), []);
  assert.deepEqual(staticBuildProblems([{ slug: "compress-pdf", execution: "server", neverLocal: false }]), ["compress-pdf still needs the server and must not be in a static build."]);
  // Even if someone marked one of the three as local by mistake.
  assert.deepEqual(staticBuildProblems([{ slug: "pdf-to-word", execution: "local", neverLocal: true }]), ["pdf-to-word never becomes local and must not be in a static build."]);
  // What a static build of today's registry would be asked to hold, if it took every tool:
  assert.equal(staticBuildProblems(ALL_TOOLS).length, 46);
  assert.equal(staticBuildProblems(ALL_TOOLS).filter((problem) => problem.includes("never becomes local")).length, 3);
});
