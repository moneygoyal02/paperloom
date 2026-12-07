/**
 * Sign PDF, as the worker runs it.
 *
 * That the WebAssembly module signs exactly as the native program does is the business of the
 * engine check (conformance.test.ts): the same bytes, case by case. That those bytes are valid
 * signatures is judged by programs that had no part in making them - pyHanko, OpenSSL, qpdf and
 * MuPDF, in the engine's own test suite (tests/native/test_security.py) and in
 * docs/19-phase-4b-verification.md. What is looked at here is what only the worker does: which
 * module a task fetches, how the certificate reaches it, and what is said of a mark that comes
 * without a certificate.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { knownFailure } from "../../src/engine/failures";
import { runJob } from "../../src/engine/jobs";
import type { JobRequest, JobResult } from "../../src/engine/protocol";
import { CERTIFICATE, ONLY_A_MARK, bringsCertificate, carriesSignature, earlierSignatureNote, runMarkJob } from "../../src/engine/sign";
import { sniffHead } from "../../src/lib/sniff-content";
import { nodeEngine, sampleFile } from "./node-host";

const NOW = "D:20261206205053+05'30'";
const PASSWORD = "p12-PASSWORD-7f3a";
const A_TEXT = [{ type: "text", page: 1, x: 0.12, y: 0.86, text: "Signed by Dana Whitfield", fontSize: 10 }];

function job(file: string, parts: { certificate?: string; password?: string; options?: Record<string, unknown>; filePassword?: string } = {}): JobRequest {
  return {
    tool: "sign-pdf",
    files: [sampleFile(file, parts.filePassword)],
    assets: parts.certificate ? [{ key: CERTIFICATE, name: parts.certificate, blob: sampleFile(parts.certificate).blob }] : [],
    options: { now: NOW, ...(parts.certificate ? { certificatePassword: parts.password ?? PASSWORD } : {}), ...parts.options },
    memoryLimit: 0,
    seed: "sign-test",
  };
}

const bytesOf = async (blob: Blob): Promise<Buffer> => Buffer.from(await blob.arrayBuffer());

/**
 * What the last signature of a file says it covers, and the digest it names - read from the
 * bytes of the file, as a reader finds them, and with the hash of this runtime, not the engine's.
 */
function lastSignature(file: Buffer): { range: number[]; coversWholeFile: boolean; digestNamed: string; digestOfRange: string } {
  const text = file.toString("latin1");
  const at = text.lastIndexOf("/ByteRange [");
  assert.ok(at >= 0, "the file names no range of a signature");
  const range = text
    .slice(at + 12, text.indexOf("]", at))
    .trim()
    .split(/\s+/)
    .map(Number);
  assert.equal(range.length, 4);
  const [start, length, resume, rest] = range;
  assert.equal(text[start + length], "<", "the room of the signature starts where the range stops");
  assert.equal(text[resume - 1], ">", "and ends where the range goes on");
  const message = Buffer.from(text.slice(start + length + 1, resume - 1), "hex");
  // The statement "the digest of the document is ...": its name, then a set with one octet string of 32 bytes.
  const named = message.indexOf(Buffer.from("06092a864886f70d010904" + "3122" + "0420", "hex"));
  assert.ok(named >= 0, "the signed message names no digest");
  return {
    range,
    coversWholeFile: start === 0 && resume + rest === file.length,
    digestNamed: message.subarray(named + 15, named + 47).toString("hex"),
    digestOfRange: createHash("sha256")
      .update(file.subarray(start, start + length))
      .update(file.subarray(resume, resume + rest))
      .digest("hex"),
  };
}

test("a certificate alone: the module that signs, the file as it came, and a signature over all of it", async () => {
  const engine = nodeEngine();
  const original = await bytesOf(sampleFile("report.pdf").blob);
  const result = await runJob(job("report.pdf", { certificate: "signer.p12", options: { reason: "Approval" } }), engine.host);
  // The certificate is handed over as the file it is: nothing tried to read it as a picture.
  assert.deepEqual(engine.loaded, ["sign"]);
  assert.equal(result.outputs.length, 1);
  assert.equal(result.outputs[0].name, "report-signed.pdf");
  assert.equal(result.outputs[0].mime, "application/pdf");
  assert.deepEqual(result.outputs[0].facts, { pages: 3 });
  const file = await bytesOf(result.outputs[0].blob);
  assert.equal(file.length, result.outputs[0].size);
  assert.ok(file.subarray(0, original.length).equals(original), "what was there stays, byte for byte");
  const signature = lastSignature(file);
  assert.ok(signature.coversWholeFile);
  assert.ok(signature.range[1] > original.length, "the signature covers everything that was there");
  assert.equal(signature.digestNamed, signature.digestOfRange, "the digest the signature names is the digest of the file around it");
  assert.deepEqual(result.stats, {
    pages: 3,
    elements: {},
    digitalSignature: { subject: "Common Name: Paperloom Test Signer, Organization: Paperloom QA, Country: NO", field: "Signature1", locked: false, certificateExpires: "2046-01-01T00:00:00+00:00" },
  });
  assert.deepEqual(result.notes, ["The document carries a cryptographic signature. Any later change to the file will invalidate it."]);
  assert.ok(file.includes(`/M (${NOW})`), "the signature says when it was made, by the clock it was given");
  assert.equal(engine.reports.panic, null);

  // The same task gives the same file; another time gives another one.
  const again = await bytesOf((await runJob(job("report.pdf", { certificate: "signer.p12", options: { reason: "Approval" } }), engine.host)).outputs[0].blob);
  assert.ok(again.equals(file));
  const later = await bytesOf((await runJob(job("report.pdf", { certificate: "signer.p12", options: { reason: "Approval", now: "D:20270101000000Z" } }), engine.host)).outputs[0].blob);
  assert.ok(!later.equals(file));
  // Without a time the signature names none.
  const timeless = await bytesOf((await runJob({ ...job("report.pdf", { certificate: "signer.p12" }), options: { certificatePassword: PASSWORD } }, engine.host)).outputs[0].blob);
  assert.ok(!timeless.subarray(original.length).includes("/M ("));
  assert.equal(lastSignature(timeless).digestNamed, lastSignature(timeless).digestOfRange);
});

test("a mark with a certificate: one module, the file written anew, and signed", async () => {
  const engine = nodeEngine();
  const original = await bytesOf(sampleFile("report.pdf").blob);
  const result = await runJob(job("report.pdf", { certificate: "signer-p256.p12", password: "p256-pass", options: { elements: A_TEXT, lockDocument: true } }), engine.host);
  assert.deepEqual(engine.loaded, ["sign"], "the module that signs holds the editor: no second module is fetched");
  const file = await bytesOf(result.outputs[0].blob);
  assert.ok(!file.subarray(0, 400).equals(original.subarray(0, 400)));
  const signature = lastSignature(file);
  assert.ok(signature.coversWholeFile);
  assert.equal(signature.digestNamed, signature.digestOfRange);
  assert.deepEqual(result.stats.elements, { text: 1 });
  assert.deepEqual(result.stats.digitalSignature, {
    subject: "Common Name: Paperloom P-256 Signer, Organization: Paperloom QA, Country: NO",
    field: "Signature1",
    locked: true,
    certificateExpires: "2046-01-01T00:00:00+00:00",
  });
});

test("a second signature is added after the first, which keeps its bytes", async () => {
  const engine = nodeEngine();
  for (const name of ["signed-by-another.pdf", "signed-with-object-streams.pdf", "locked-and-signed.pdf"]) {
    const original = await bytesOf(sampleFile(name).blob);
    const result = await runJob(job(name, { certificate: "signer.p12", filePassword: name.startsWith("locked") ? "s3cret!" : undefined }), engine.host);
    const file = await bytesOf(result.outputs[0].blob);
    assert.ok(file.subarray(0, original.length).equals(original), name);
    const signature = lastSignature(file);
    assert.ok(signature.coversWholeFile, name);
    assert.equal(signature.digestNamed, signature.digestOfRange, name);
    assert.equal((result.stats.digitalSignature as { field: string }).field, "Signature2", name);
    assert.ok(result.notes.some((note) => note.startsWith("The file already carried 1 digital signature.")), name);
  }
});

test("a mark alone: the editor's module, the editor's file, and the words of Sign PDF", async () => {
  const engine = nodeEngine();
  const result = await runJob(job("report.pdf", { options: { elements: A_TEXT } }), engine.host);
  assert.deepEqual(engine.loaded, ["edit"], "the module that signs is not fetched for a mark");
  assert.equal(result.outputs[0].name, "report-signed.pdf");
  assert.deepEqual(result.stats, { pages: 3, elements: { text: 1 }, digitalSignature: null });
  assert.deepEqual(result.notes, [ONLY_A_MARK]);
  // The file is the one Add signatures writes for the same task.
  const byTheEditor = await runJob({ ...job("report.pdf", { options: { elements: A_TEXT } }), tool: "add-signatures" }, engine.host);
  assert.ok((await bytesOf(result.outputs[0].blob)).equals(await bytesOf(byTheEditor.outputs[0].blob)));

  // A file that is signed digitally: written anew, and the visitor is told what that means.
  const signed = await runJob(job("signed-by-another.pdf", { options: { elements: A_TEXT } }), engine.host);
  assert.deepEqual(signed.notes, [ONLY_A_MARK, earlierSignatureNote("signed-by-another.pdf")]);
  // A protected one: what the editor says of it stays, after what Sign PDF says.
  const locked = await runJob(job("locked.pdf", { filePassword: "s3cret!", options: { elements: A_TEXT } }), engine.host);
  assert.deepEqual(locked.notes, [ONLY_A_MARK, "The result is protected with the same password as the original file."]);
});

test("nothing placed and no certificate: nothing to do, and nothing is fetched", async () => {
  const engine = nodeEngine();
  for (const options of [{}, { elements: [] }, { elements: null }]) {
    const failure = knownFailure(await runJob(job("report.pdf", { options }), engine.host).catch((error: unknown) => error));
    assert.equal(failure?.code, "NOTHING_TO_DO");
    assert.equal(failure?.message, "Place your signature on a page, or add a digital certificate, before signing.");
  }
  assert.deepEqual(engine.loaded, []);
});

test("certificates that cannot be used are answered in words, and never with the password", async () => {
  const engine = nodeEngine();
  const refusal = async (certificate: string, password: string) => knownFailure(await runJob(job("report.pdf", { certificate, password }), engine.host).catch((error: unknown) => error));
  const expected: Array<[string, string, string, RegExp]> = [
    ["signer.p12", "not-the-PASSWORD", "wrong-password", /^The certificate could not be opened: the password for “signer\.p12” is not correct\.$/],
    ["signer.p12", "", "password-required", /^“signer\.p12” is protected with a password\. Enter the certificate password to sign with it\.$/],
    ["report.pdf", "x", "not-pkcs12", /^“report\.pdf” is not a certificate file this tool can read\./],
    ["logo.png", "x", "not-pkcs12", /^“logo\.png” is not a certificate file this tool can read\./],
    ["landscape.jpg", "x", "not-pkcs12", /^“landscape\.jpg” is not a certificate file this tool can read\./],
    ["certificate-without-key.p12", PASSWORD, "no-key", /holds no private key/],
    ["signer-ed25519.p12", "ed-pass", "unsupported-key", /holds an Ed25519 key, which this tool cannot sign with/],
    ["signer-p521.p12", "p521-pass", "unsupported-key", /holds an elliptic-curve key on P-521, which this tool cannot sign with/],
  ];
  for (const [certificate, password, reason, words] of expected) {
    const failure = await refusal(certificate, password);
    assert.equal(failure?.code, "INVALID_CERTIFICATE", certificate);
    assert.equal(failure?.detail.reason, reason, certificate);
    assert.match(failure?.message ?? "", words, certificate);
    if (password.length > 1) {
      assert.ok(!JSON.stringify(failure).includes(password), `${certificate}: the answer repeats the password`);
    }
  }
  // A picture in the place of a certificate is not unpacked to find that out.
  assert.deepEqual(engine.loaded, ["sign"]);
  assert.equal(engine.reports.panic, null);
  assert.equal(engine.reports.outOfMemory, null);
});

test("whether a task brings a certificate is read from its files, not from its options", () => {
  const blob = new Blob(["x"]);
  assert.equal(bringsCertificate({ tool: "sign-pdf", assets: [{ key: "certificate", name: "a.p12", blob }] }), true);
  assert.equal(bringsCertificate({ tool: "sign-pdf", assets: [{ key: "inline-1", name: "image", blob }] }), false);
  assert.equal(bringsCertificate({ tool: "sign-pdf", assets: [] }), false);
  assert.equal(bringsCertificate({ tool: "sign-pdf" }), false);
  // Another tool may call a picture what it likes.
  assert.equal(bringsCertificate({ tool: "add-images", assets: [{ key: "certificate", name: "a.png", blob }] }), false);
});

test("a signature is found in the bytes of a file, wherever a piece of it ends", async () => {
  assert.equal(await carriesSignature(sampleFile("signed-by-another.pdf").blob), true);
  assert.equal(await carriesSignature(sampleFile("locked-and-signed.pdf").blob), true);
  assert.equal(await carriesSignature(sampleFile("report.pdf").blob), false);
  assert.equal(await carriesSignature(sampleFile("form-kinds.pdf").blob), false, "a field for a signature that nobody has signed");
  assert.equal(await carriesSignature(new Blob([])), false);
  // Files are read in pieces of 4 MB: the word may lie across the end of one, at any of its letters.
  const piece = 4 * 1024 * 1024;
  const word = "/ByteRange";
  for (let before = 0; before <= word.length; before += 1) {
    const filler = new Uint8Array(piece - before).fill(0x2f);
    assert.equal(await carriesSignature(new Blob([filler, word, "[0 1 2 3]"])), true, `${before} letters before the end of a piece`);
  }
  let signs = 0;
  assert.equal(await carriesSignature(new Blob([new Uint8Array(2 * piece + 5).fill(0x2f), "/ByteRang"]), () => (signs += 1)), false);
  assert.equal(signs, 3, "a sign of life for every piece");
});

test("a mark alone is the editor's job, said in the words of Sign PDF", async () => {
  const asked: JobRequest[] = [];
  const editor = async (inner: JobRequest): Promise<JobResult> => {
    asked.push(inner);
    return {
      outputs: [],
      stats: { pages: 2, elements: { image: 1 }, searchMatches: 0, applied: 1 },
      notes: ["The result is protected with the same password as the original file.", "“a.pdf” had a damaged structure and was repaired automatically while being read. Check that the result is complete."],
      metrics: {} as JobResult["metrics"],
    };
  };
  const request: JobRequest = { tool: "sign-pdf", files: [{ name: "a.pdf", blob: new Blob(["%PDF-1.7 nothing signed"]) }], options: { elements: [{ type: "image" }] }, memoryLimit: 0 };
  const result = await runMarkJob(request, () => undefined, editor);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].tool, "add-signatures");
  assert.deepEqual(asked[0].options, request.options);
  assert.deepEqual(result.stats, { pages: 2, elements: { image: 1 }, digitalSignature: null });
  assert.deepEqual(result.notes, [ONLY_A_MARK, ...(await editor(request)).notes]);

  // Nothing to place: the editor is not asked - unless there is no file either, which is the editor's answer to give.
  asked.length = 0;
  await assert.rejects(runMarkJob({ ...request, options: {} }, () => undefined, editor), { code: "NOTHING_TO_DO" });
  assert.equal(asked.length, 0);
  await runMarkJob({ ...request, files: [], options: {} }, () => undefined, editor);
  assert.equal(asked.length, 1);
  // Elements that are no list are the engine's to turn away, in its words.
  await runMarkJob({ ...request, options: { elements: "all" } }, () => undefined, editor);
  assert.equal(asked.length, 2);
});

test("a certificate file is known by how it begins, whatever its name", async () => {
  const head = async (name: string): Promise<Uint8Array> => new Uint8Array(await sampleFile(name).blob.slice(0, 4096).arrayBuffer());
  const certificates = ["signer.p12", "signer-3des.p12", "signer-rc2.p12", "signer-pbmac1.p12", "signer-unprotected.p12", "signer-ber.p12", "signer-chain.p12", "signer-p384.p12", "signer-ed25519.p12", "certificate-without-key.p12"];
  for (const name of certificates) {
    assert.equal(sniffHead(await head(name), ["certificate"]), "certificate", name);
    // Where a PDF is asked for, a certificate is none.
    assert.equal(sniffHead(await head(name), ["pdf"]), null, name);
    assert.equal(sniffHead(await head(name), ["image", "text", "html"]), null, name);
  }
  for (const name of ["report.pdf", "logo.png", "landscape.jpg", "notes.txt", "word-tables.docx"]) {
    assert.equal(sniffHead(await head(name), ["certificate"]), null, name);
  }
  // Something that only begins like one: a sequence, but not of this kind.
  assert.equal(sniffHead(new Uint8Array([0x30, 0x82, 0x01, 0x00, 0x02, 0x01, 0x01, 0x30, 0x00, 0x00]), ["certificate"]), null);
  assert.equal(sniffHead(new Uint8Array([0x30, 0x80, 0x02, 0x01, 0x03, 0x30, 0x80, 0x00, 0x00, 0x00]), ["certificate"]), "certificate");
  assert.equal(sniffHead(new Uint8Array([0x30, 0x03]), ["certificate"]), null);
});
