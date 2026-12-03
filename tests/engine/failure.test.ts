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

function scenario(name: string): { code: string; detail: Record<string, unknown>; fatal: boolean; after?: string } {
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
