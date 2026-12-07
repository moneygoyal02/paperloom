/**
 * Linearize PDF (src/engine/web-view.ts): what cannot be compared byte for byte, and the rule by
 * which a file is said to be arranged for fast web view already.
 *
 * The cases of the reference (scripts/engine-check-cases.mjs, "linearize") hold the results of
 * unprotected files to their bytes. A protected file keeps its protection, and qpdf draws the
 * random values of an encrypted file anew every time: its results are looked at here - with the
 * engine, which had no part in them.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { knownFailure } from "../../src/engine/failures";
import { runJob } from "../../src/engine/jobs";
import type { JobRequest, JobResult } from "../../src/engine/protocol";
import { arrangedFacts } from "../../src/engine/web-view";
import { CHECK_FOLDER, nodeEngine, sampleFile, sha256 } from "./node-host";

const engine = nodeEngine();

const job = (tool: JobRequest["tool"], files: JobRequest["files"], options: Record<string, unknown> = {}): JobRequest => ({ tool, files, options, memoryLimit: 0, seed: "web-view" });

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

/** What the engine says about a result: it opens it, counts its pages, and says whether it is protected. */
async function described(result: JobResult, index: number, password?: string): Promise<Record<string, unknown>> {
  const output = result.outputs[index];
  return (await runJob(job("describe-pdf", [{ blob: output.blob, name: output.name, password }]), engine.host)).stats;
}

const head = (text: string): Uint8Array => Uint8Array.from(Buffer.from(text, "latin1"));

test("a file is arranged for fast web view when its first object says so, and says it for the length the file has", () => {
  const says = (length: number, more = "") => `%PDF-1.7\n%\xbf\xf7\xa2\xfe\n6 0 obj\n<< /Linearized 1 /L ${length} /H [ 687 152 ] /O 8 /E 2456 /N 3 /T 3973${more} >>\nendobj\n`;
  assert.deepEqual(arrangedFacts(head(says(4208)), 4208), { pages: 3 });
  // Arranged once, and added to since: the length it names is not its length any more.
  assert.equal(arrangedFacts(head(says(4208)), 4468), null);
  // Versions of the arrangement are written as numbers: 1 and 1.0 are the same one.
  assert.deepEqual(arrangedFacts(head(says(100).replace("/Linearized 1 ", "/Linearized 1.0 ")), 100), { pages: 3 });
  assert.equal(arrangedFacts(head(says(100).replace("/Linearized 1 ", "/Linearized 0 ")), 100), null);
  assert.equal(arrangedFacts(head(says(100).replace("/Linearized 1 ", "/Linearised 1 ")), 100), null);
  // Without a length to compare, the word of the file is taken - as qpdf takes it.
  assert.deepEqual(arrangedFacts(head("%PDF-1.4\n1 0 obj\n<</Linearized 1/N 12>>\nendobj\n"), 999), { pages: 12 });
  assert.deepEqual(arrangedFacts(head("%PDF-1.4\n1 0 obj\n<</Linearized 1/L 999>>\nendobj\n"), 999), { pages: null });
  // Only the first object counts, and only within the first 1024 bytes.
  assert.equal(arrangedFacts(head("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n2 0 obj\n<< /Linearized 1 /L 90 /N 1 >>\nendobj\n"), 90), null);
  assert.equal(arrangedFacts(head(`%PDF-1.7\n${"% a comment\n".repeat(100)}6 0 obj\n<< /Linearized 1 /L 5000 /N 3 >>\nendobj\n`), 5000), null);
  // What is no PDF at all, and nothing at all.
  assert.equal(arrangedFacts(head("This is just a text file that somebody renamed to .pdf"), 54), null);
  assert.equal(arrangedFacts(new Uint8Array(0), 0), null);
  // A key that only begins like the length is not the length.
  assert.deepEqual(arrangedFacts(head("%PDF-1.4\n1 0 obj\n<</Linearized 1/Lx 5/L 77/N 2>>\nendobj\n"), 77), { pages: 2 });
});

test("the rule agrees with qpdf itself on the sample files: only the file it arranged is arranged", () => {
  const arranged = new Set(["linearized.pdf"]);
  for (const name of ["report.pdf", "mixed-sizes.pdf", "large-600-pages.pdf", "locked.pdf", "restricted.pdf", "form-kinds.pdf", "photos.pdf", "truncated.pdf", "linearized.pdf", "linearized-and-added-to.pdf", "small-fault.pdf"]) {
    const bytes = readFileSync(join(CHECK_FOLDER, "files", name));
    assert.equal(arrangedFacts(bytes.subarray(0, 1024), bytes.length) !== null, arranged.has(name), name);
  }
  const bytes = readFileSync(join(CHECK_FOLDER, "files", "linearized.pdf"));
  assert.deepEqual(arrangedFacts(bytes.subarray(0, 1024), bytes.length), { pages: 3 });
});

test("a protected file stays protected exactly as it was: the same password opens it, and nothing else does", async () => {
  const before = (await runJob(job("describe-pdf", [sampleFile("locked.pdf", "s3cret!")]), engine.host)).stats;
  const result = await runJob(job("linearize-pdf", [sampleFile("locked.pdf", "s3cret!")]), engine.host);
  assert.deepEqual(result.outputs.map((output) => [output.name, output.mime, output.facts]), [["locked-web.pdf", "application/pdf", { pages: 3, wasLinearized: false }]]);
  assert.deepEqual(result.stats, { files: 1, linearized: true });
  assert.deepEqual(result.notes, []);
  assert.equal(result.metrics.enginePeakBytes, 0, "no module of the engine took part");

  const opened = await described(result, 0, "s3cret!");
  assert.deepEqual(opened, before, "the engine reads of the result what it read of the file");
  assert.equal(opened.protected, true);
  const output = result.outputs[0];
  assert.equal((await refused(job("describe-pdf", [{ blob: output.blob, name: output.name }]))).code, "PASSWORD_REQUIRED");
  assert.equal((await refused(job("describe-pdf", [{ blob: output.blob, name: output.name, password: "nope" }]))).code, "WRONG_PASSWORD");
  // And it is arranged: its first object says so, for the length it has.
  const first = new Uint8Array(await output.blob.slice(0, 1024).arrayBuffer());
  assert.deepEqual(arrangedFacts(first, output.size), { pages: 3 });
  // The text of the pages is the text that went in.
  const text = async (file: { blob: Blob; name: string }) => (await runJob(job("pdf-to-txt", [{ ...file, password: "s3cret!" }]), engine.host)).outputs[0].blob.text();
  assert.equal(await text(output), await text(sampleFile("locked.pdf")));
});

test("so does a file that opens freely and only restricts what may be done with it", async () => {
  const result = await runJob(job("linearize-pdf", [sampleFile("restricted.pdf")]), engine.host);
  assert.deepEqual(result.outputs.map((output) => [output.name, output.facts]), [["restricted-web.pdf", { pages: 3, wasLinearized: false }]]);
  // What the engine reads of the result is what it read of the file: still encrypted, the same pages, the same details.
  for (const question of ["describe-pdf", "document-info"] as const) {
    const before = (await runJob(job(question, [sampleFile("restricted.pdf")]), engine.host)).stats;
    const after = (await runJob(job(question, [{ blob: result.outputs[0].blob, name: "restricted.pdf" }]), engine.host)).stats;
    assert.deepEqual(after, before, question);
  }
  assert.equal((await described(result, 0)).protected, true);
});

test("files protected by other programs are arranged as well, each in the way it was protected", async () => {
  for (const name of ["locked-by-mupdf.pdf", "locked-by-mupdf-aes128.pdf", "locked-by-ghostscript.pdf", "locked-by-libreoffice.pdf"]) {
    const before = (await runJob(job("describe-pdf", [sampleFile(name, "s3cret!")]), engine.host)).stats;
    const result = await runJob(job("linearize-pdf", [sampleFile(name, "s3cret!")]), engine.host);
    assert.deepEqual(await described(result, 0, "s3cret!"), before, name);
    assert.equal((await refused(job("describe-pdf", [{ blob: result.outputs[0].blob, name }]))).code, "PASSWORD_REQUIRED", name);
  }
});

test("a result with a protected file in it is not the same file twice, and an unprotected one always is", async () => {
  const twice = async (name: string, password?: string) => {
    const first = await runJob(job("linearize-pdf", [sampleFile(name, password)]), engine.host);
    const second = await runJob(job("linearize-pdf", [sampleFile(name, password)]), engine.host);
    return [await sha256(first.outputs[0].blob), await sha256(second.outputs[0].blob), first.outputs[0].size, second.outputs[0].size] as const;
  };
  const plain = await twice("report.pdf");
  assert.equal(plain[0], plain[1], "the identifier of an unprotected file is made from its content");
  const locked = await twice("locked.pdf", "s3cret!");
  assert.notEqual(locked[0], locked[1], "qpdf draws new random values for a protected file");
  assert.equal(locked[2], locked[3]);
});

test("what is refused is refused in the words of the other tools, and names the file", async () => {
  const none = await refused(job("linearize-pdf", [sampleFile("report.pdf"), sampleFile("locked.pdf")]));
  assert.deepEqual(none, { code: "PASSWORD_REQUIRED", message: "“locked.pdf” is password protected. Enter its password to continue.", detail: { file: "locked.pdf", index: 1 } });
  const wrong = await refused(job("linearize-pdf", [sampleFile("locked.pdf", "nope")]));
  assert.deepEqual(wrong, { code: "WRONG_PASSWORD", message: "The password for “locked.pdf” is not correct.", detail: { file: "locked.pdf", index: 0 } });
  // The same two answers as the engine gives for the same file.
  for (const [password, answer] of [[undefined, none], ["nope", wrong]] as const) {
    const byEngine = await refused(job("rotate-pdf", [sampleFile("locked.pdf", password)], { angle: 90 }));
    assert.equal(byEngine.code, answer.code);
    assert.equal(byEngine.message, answer.message);
  }

  const cut = await refused(job("linearize-pdf", [sampleFile("truncated.pdf")]));
  assert.equal(cut.code, "CORRUPT_FILE");
  assert.equal(cut.message, "“truncated.pdf” cannot be linearized as it is: its structure could not be read. Repair PDF writes a clean copy of it, which can be linearized.");
  assert.equal(cut.detail.file, "truncated.pdf");
  assert.equal(typeof cut.detail.reason, "string");
  // What does not even begin like a PDF gets the answer of every other tool, word for word.
  const text = await refused(job("linearize-pdf", [sampleFile("renamed-text.pdf")]));
  const byEngine = await refused(job("rotate-pdf", [sampleFile("renamed-text.pdf")], { angle: 90 }));
  assert.equal(text.code, "CORRUPT_FILE");
  assert.equal(text.message, byEngine.message);
});

test("the advice that is given holds: what Repair PDF writes of a faulty file is arranged", async () => {
  for (const name of ["truncated.pdf", "broken-xref.pdf", "brotli-objects.pdf"]) {
    assert.equal((await refused(job("linearize-pdf", [sampleFile(name)]))).code, "CORRUPT_FILE", name);
    const repaired = await runJob(job("repair-pdf", [sampleFile(name)]), engine.host);
    const result = await runJob(job("linearize-pdf", [{ blob: repaired.outputs[0].blob, name: repaired.outputs[0].name }]), engine.host);
    assert.equal(result.outputs.length, 1, name);
    assert.equal(result.outputs[0].facts.pages, repaired.outputs[0].facts.pages, name);
    assert.deepEqual(await described(result, 0), { ...(await described(repaired, 0)) }, name);
  }
});

test("a file that is given twice in one task is read twice, and the task tells how far it is", async () => {
  const seen: Array<[number, string]> = [];
  const host = { ...engine.host, progress: (fraction: number, message: string) => void seen.push([fraction, message]) };
  const result = await runJob(job("linearize-pdf", [sampleFile("report.pdf"), sampleFile("report.pdf"), sampleFile("mixed-sizes.pdf")]), host);
  assert.deepEqual(result.outputs.map((output) => output.name), ["report-web.pdf", "report-web (2).pdf", "mixed-sizes-web.pdf"]);
  assert.deepEqual(seen.map(([, message]) => message), ["Linearizing file 1 of 3", "Linearizing file 2 of 3", "Linearizing file 3 of 3", "Done"]);
  const fractions = seen.map(([fraction]) => fraction);
  assert.deepEqual(fractions, [...fractions].sort((a, b) => a - b));
  assert.equal(fractions[fractions.length - 1], 1);
  assert.equal(result.metrics.inputBytes, 2 * sampleFile("report.pdf").blob.size + sampleFile("mixed-sizes.pdf").blob.size);
  assert.equal(result.metrics.outputBytes, result.outputs.reduce((sum, output) => sum + output.size, 0));
});
