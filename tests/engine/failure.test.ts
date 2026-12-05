/**
 * The two ways the engine stops instead of answering, each in a process of its own (an engine
 * that stopped cannot be used again): its memory limit, and a defect. And what it answers
 * instead of stopping, where it can see beforehand that something will not fit.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";

import { PROJECT_ROOT } from "./node-host";

function scenario(name: string): { code: string; message?: string; detail: Record<string, unknown>; fatal: boolean; after?: string; loaded?: string[] } {
  const completed = spawnSync(process.execPath, ["--import", "tsx", join(PROJECT_ROOT, "tests", "engine", "failure-scenario.ts"), name], { cwd: PROJECT_ROOT, encoding: "utf8" });
  const line = completed.stdout.trim().split("\n").pop() ?? "";
  assert.ok(line.startsWith("{"), `the scenario "${name}" printed no result: ${completed.stdout}\n${completed.stderr}`);
  return JSON.parse(line);
}

test("a job that needs more than its limit ends as OUT_OF_MEMORY, refused by the engine", () => {
  const result = scenario("limit");
  assert.equal(result.code, "OUT_OF_MEMORY");
  assert.equal(result.fatal, true);
  assert.equal(result.detail.refusedBy, "engine limit");
  assert.equal(result.detail.limit, 16 * 1024 * 1024);
  assert.ok((result.detail.used as number) <= 16 * 1024 * 1024, "the engine never held more than its limit");
});

test("the same job with a limit that is large enough gives its result", () => {
  const result = scenario("limit-large-enough");
  assert.equal(result.code, "OK");
});

test("a page that cannot fit is an answer of the engine before it is drawn, and the engine goes on", () => {
  const result = scenario("page-too-large");
  assert.equal(result.code, "TOO_LARGE_FOR_DEVICE");
  assert.equal(result.fatal, false);
  assert.equal(result.detail.page, 1);
  assert.equal(result.detail.file, "report.pdf");
  assert.equal(result.after, "OK");
  // With room for the page the same job gives its pictures.
  assert.equal(scenario("page-fits").code, "OK");
});

test("the limit holds in the module that draws pages as well", () => {
  const result = scenario("limit-while-drawing");
  assert.equal(result.code, "OUT_OF_MEMORY");
  assert.equal(result.fatal, true);
  assert.equal(result.detail.refusedBy, "engine limit");
  assert.equal(result.detail.limit, 12 * 1024 * 1024);
  assert.ok((result.detail.used as number) <= 12 * 1024 * 1024, "the engine never held more than its limit");
});

test("a defect in the engine ends as ENGINE_FAILURE with its message, not as a wrong result", () => {
  const result = scenario("panic");
  assert.equal(result.code, "ENGINE_FAILURE");
  assert.equal(result.fatal, true);
  assert.match(String(result.detail.panic), /a failure made on purpose/);
});

test("a file that can no longer be read is an answer, and the engine goes on", () => {
  const result = scenario("unreadable");
  assert.equal(result.code, "FILE_UNREADABLE");
  assert.equal(result.fatal, false);
  assert.equal(result.after, "OK");
});

// --------------------------------------------------------------------------- the Office module

test("the Office module holds no more than it is allowed, and the task ends as OUT_OF_MEMORY of that document", () => {
  const result = scenario("office-limit");
  assert.equal(result.code, "OUT_OF_MEMORY");
  assert.equal(result.fatal, true, "a module that stopped is not used again");
  assert.equal(result.detail.refusedBy, "engine limit");
  assert.equal(result.detail.limit, 12 * 1024 * 1024);
  assert.ok((result.detail.used as number) <= 12 * 1024 * 1024, "the module never held more than its limit");
  // The visitor is told which document it was.
  assert.equal(result.detail.file, "word-fonts.docx");
  assert.match(result.message ?? "", /^“word-fonts\.docx”: This task needs more memory than it was given on this device\./);
  // With room for it the same document is converted.
  assert.equal(scenario("office-limit-large-enough").code, "OK");
});

test("a document the converter stops on ends the task with what can be said of that document, and its reason", () => {
  const result = scenario("office-defect");
  assert.equal(result.code, "CONVERSION_FAILED");
  assert.equal(result.fatal, true, "a module that stopped is not used again");
  assert.equal(result.detail.file, "broken.xlsx");
  assert.match(result.message ?? "", /^“broken\.xlsx” could not be converted: the converter stopped on something in this document\./);
  // What the module said before it stopped is kept for whoever looks into it.
  assert.match(String(result.detail.panic), /workbook\.rs/);
});

test("a damaged document is an answer given before the module is fetched, and the next document is converted", () => {
  const result = scenario("office-damaged");
  assert.equal(result.code, "CORRUPT_FILE");
  assert.equal(result.fatal, false);
  assert.equal(result.detail.part, "word/document.xml");
  assert.equal(result.after, "OK");
  // The module was fetched for the document after it, not for the damaged one.
  assert.deepEqual(result.loaded, ["brotli", "helper:office", "helper:office-fonts"]);
});
