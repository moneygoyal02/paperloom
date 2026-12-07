/**
 * Input validation and the protections around uploaded files:
 * content sniffing, ownership, path traversal, SSRF, cross-site requests and response headers.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import { Client, sample, startServer, type TestServer } from "./harness";

let server: TestServer;
let client: Client;

before(async () => {
  server = await startServer("security", { MAX_BATCH_FILES: "3", MAX_FILES_PER_TASK: "4", MAX_FILE_MB: "20" });
  client = new Client(server.url);
});

after(async () => {
  await server?.stop();
});

describe("Upload validation", () => {
  it("rejects a file whose extension the tool does not accept", async () => {
    const result = await client.tryUpload("merge-pdf", "notes.txt", sample("notes.txt"));
    assert.equal(result.status, 415);
    assert.equal(result.body.error.code, "UNSUPPORTED_FILE_TYPE");
    assert.match(result.body.error.message, /\.pdf/);
  });

  it("rejects a text file that was renamed to .pdf (content is checked, not the name)", async () => {
    const result = await client.tryUpload("merge-pdf", "renamed-text.pdf", sample("renamed-text.pdf"));
    assert.equal(result.status, 415);
    assert.equal(result.body.error.code, "CONTENT_MISMATCH");
  });

  it("rejects mismatched content for every family of file", async () => {
    const cases: Array<[string, string, Buffer]> = [
      ["jpg-to-pdf", "photo.jpg", sample("report.pdf")],
      ["png-to-pdf", "picture.png", Buffer.from("<html><body>not an image</body></html>")],
      ["word-to-pdf", "letter.docx", sample("budget.xlsx")],
      ["excel-to-pdf", "table.xlsx", sample("proposal.docx")],
      ["powerpoint-to-pdf", "deck.pptx", sample("report.pdf")],
      ["epub-to-pdf", "book.epub", sample("proposal.docx")],
      ["word-to-pdf", "macro.doc", Buffer.from("MZ\x90\x00 this is an executable, not a document".padEnd(600, "\0"), "latin1")],
      ["txt-to-pdf", "binary.txt", Buffer.from([0, 1, 2, 3, 0, 255, 254, 0, 0, 7, 8, 0, 0, 0, 1, 2])],
    ];
    for (const [tool, name, data] of cases) {
      const result = await client.tryUpload(tool, name, data);
      assert.equal(result.status, 415, `${name} for ${tool} should be refused, got ${result.status} ${JSON.stringify(result.body)}`);
      assert.equal(result.body.error.code, "CONTENT_MISMATCH");
    }
  });

  it("rejects empty uploads, missing names and unknown tools", async () => {
    const empty = await client.tryUpload("merge-pdf", "empty.pdf", Buffer.alloc(0));
    assert.equal(empty.status, 400);
    assert.equal(empty.body.error.code, "EMPTY_FILE");

    const nameless = await client.raw("POST", "/api/uploads?tool=merge-pdf", { body: new Uint8Array(sample("report.pdf")), headers: { "Content-Type": "application/octet-stream" } });
    assert.equal(nameless.status, 400);
    assert.equal((await nameless.json()).error.code, "MISSING_FILE_NAME");

    const unknown = await client.tryUpload("launch-rockets", "report.pdf", sample("report.pdf"));
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.error.code, "UNKNOWN_TOOL");

    const asset = await client.tryUpload("merge-pdf", "logo.png", sample("logo.png"), { asset: "watermark" });
    assert.equal(asset.status, 400, "a tool without attachments does not accept one");
  });

  it("cuts off uploads that exceed the size limit, whatever Content-Length says", async () => {
    const tooLarge = Buffer.concat([sample("report.pdf"), Buffer.alloc(21 * 1024 * 1024, 0x20)]);
    const result = await client.tryUpload("merge-pdf", "huge.pdf", tooLarge);
    assert.equal(result.status, 413);
    assert.equal(result.body.error.code, "FILE_TOO_LARGE");
    assert.match(result.body.error.message, /20 MB/);
    const uploads = path.join(server.dataDir, "storage", "uploads");
    const leftovers = existsSync(uploads) ? readdirSync(uploads).filter((name) => name.endsWith(".pdf")).length : 0;
    const accepted = await client.upload("merge-pdf", "report.pdf");
    assert.ok(accepted);
    assert.equal(readdirSync(uploads).filter((name) => name.endsWith(".pdf")).length, leftovers + 1, "the rejected upload left no partial file behind");
  });

  it("stores files under generated names, never under the name the client sent", async () => {
    const evil = ["..\\..\\..\\windows\\system32\\evil.pdf", "../../../etc/cron.d/evil.pdf", "C:\\temp\\evil.pdf", "/abs/olute.pdf", "nul.pdf", "a\u0000b.pdf"];
    for (const name of evil) {
      const result = await client.tryUpload("merge-pdf", name, sample("report.pdf"));
      assert.equal(result.status, 201, `${JSON.stringify(name)} -> ${JSON.stringify(result.body)}`);
      assert.ok(!/[\\/\u0000]/.test(result.body.name), `the display name still contains a path: ${JSON.stringify(result.body.name)}`);
    }
    const stored = readdirSync(path.join(server.dataDir, "storage", "uploads"));
    assert.ok(stored.length > 0);
    for (const name of stored) {
      assert.match(name, /^[a-f0-9]{32}\.[a-z0-9]{1,8}$/, `unexpected file name in storage: ${name}`);
    }
    assert.ok(!existsSync(path.join(server.dataDir, "evil.pdf")) && !existsSync(path.join(server.dataDir, "..", "evil.pdf")));
  });
});

describe("Task validation", () => {
  it("rejects missing files, too many files and files of the wrong kind", async () => {
    const one = await client.upload("merge-pdf", "report.pdf");
    const missing = await client.post("/api/jobs", { tool: "merge-pdf", files: [{ id: one }], options: {} });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.code, "MISSING_FILES");

    const many = [];
    for (let index = 0; index < 5; index += 1) {
      many.push({ id: await client.upload("merge-pdf", `part-${index}.pdf`, sample("report.pdf")) });
    }
    const tooMany = await client.post("/api/jobs", { tool: "merge-pdf", files: many, options: {} });
    assert.equal(tooMany.status, 400);
    assert.equal(tooMany.body.error.code, "TOO_MANY_FILES");
    assert.match(tooMany.body.error.message, /up to 4 files/);

    const image = await client.upload("jpg-to-pdf", "landscape.jpg");
    const wrongKind = await client.post("/api/jobs", { tool: "merge-pdf", files: [{ id: one }, { id: image }], options: {} });
    assert.equal(wrongKind.status, 400);
    assert.equal(wrongKind.body.error.code, "WRONG_FILE_TYPE");

    const unknownFile = await client.post("/api/jobs", { tool: "merge-pdf", files: [{ id: one }, { id: "0".repeat(32) }], options: {} });
    assert.equal(unknownFile.status, 404);
    assert.equal(unknownFile.body.error.code, "FILE_NOT_FOUND");
    const malformedId = await client.post("/api/jobs", { tool: "merge-pdf", files: [{ id: one }, { id: "../../etc/passwd" }], options: {} });
    assert.equal(malformedId.status, 404);
  });

  it("rejects invalid option values with a message that names the option", async () => {
    const file = { id: await client.upload("compress-pdf", "photos.pdf") };
    const cases: Array<[string, Record<string, unknown>, RegExp]> = [
      ["compress-pdf", { level: "ludicrous" }, /Compression level/],
      ["add-page-numbers", { fontSize: 9000 }, /Size/],
      ["add-page-numbers", { color: "red" }, /Colour/],
      ["add-page-numbers", { position: "middle-of-nowhere" }, /position/i],
      ["add-watermark", { type: "text", text: "" }, /required/],
      ["split-pdf", { mode: "ranges", ranges: "1-3; DROP TABLE" }, /page numbers/],
      ["rotate-pdf", { angle: 45 }, /90, 180 or 270/],
      ["organize-pdf", { pages: [{ source: 7, page: 1 }] }, /page order/],
      ["remove-pages", {}, /Select the pages/],
      ["edit-pdf", { elements: [{ type: "script", page: 1 }] }, /not a supported element/],
      ["edit-pdf", { elements: [{ type: "text", page: 1, x: 99, y: 0, w: 0.1, h: 0.1, text: "x" }] }, /invalid position/],
    ];
    for (const [tool, options, pattern] of cases) {
      const result = await client.post("/api/jobs", { tool, files: [file], options });
      assert.equal(result.status, 400, `${tool} ${JSON.stringify(options)} -> ${JSON.stringify(result.body)}`);
      assert.equal(result.body.error.code, "INVALID_OPTIONS");
      assert.match(result.body.error.message, pattern);
    }
    const unknownTool = await client.post("/api/jobs", { tool: "format-disk", files: [file], options: {} });
    assert.equal(unknownTool.status, 404);
    const notJson = await client.raw("POST", "/api/jobs", { body: "tool=merge-pdf", headers: { "Content-Type": "application/json" } });
    assert.equal(notJson.status, 400);
  });

  it("ignores options a tool does not declare instead of passing them to the engine", async () => {
    const file = { id: await client.upload("linearize-pdf", "report.pdf") };
    const created = await client.post("/api/jobs", { tool: "linearize-pdf", files: [file], options: { outputName: "../../escape", html: "<script>", __proto__: { polluted: true } } });
    assert.equal(created.status, 202);
    const job = await client.wait(created.body.id);
    assert.equal(job.status, "done");
    assert.ok(!/escape/.test(job.result.outputs[0].name));
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });
});

describe("Ownership and downloads", () => {
  it("keeps one visitor's uploads, tasks and results away from another visitor", async () => {
    const alice = new Client(server.url);
    const mallory = new Client(server.url);
    const first = await alice.upload("merge-pdf", "report.pdf");
    const second = await alice.upload("merge-pdf", "appendix.pdf");
    const job = await alice.run("merge-pdf", [first, second]);
    assert.equal((await alice.download(job.result.downloadUrl)).status, 200);
    await mallory.ensureVisitor();

    const stolenJob = await mallory.post("/api/jobs", { tool: "merge-pdf", files: [{ id: first }, { id: second }], options: {} });
    assert.equal(stolenJob.status, 404, "someone else's upload cannot be used in a task");
    assert.equal((await mallory.get(`/api/jobs/${job.id}`)).status, 404);
    assert.equal((await mallory.download(job.result.downloadUrl)).status, 404);
    assert.equal((await mallory.download(job.result.outputs[0].url)).status, 404);
    assert.equal((await mallory.call("DELETE", `/api/jobs/${job.id}`)).status, 404);
    assert.equal((await mallory.call("DELETE", `/api/uploads/${first}`)).status, 404);
    assert.equal((await mallory.post("/api/inspect", { uploadId: first, action: "info" })).status, 404);
    assert.equal((await mallory.get("/api/jobs")).status, 405, "and there is no list of tasks to look through");

    const anonymous = new Client(server.url);
    assert.equal((await anonymous.download(job.result.downloadUrl)).status, 404, "a download link is useless without the owner's cookie");
    assert.equal((await alice.download(job.result.downloadUrl)).status, 200, "the owner still has access");
  });

  it("serves results as attachments that browsers will not execute", async () => {
    const html = await client.run("pdf-to-html", [await client.upload("pdf-to-html", "report.pdf")]);
    const file = await client.download(html.result.outputs[0].url);
    assert.equal(file.status, 200);
    assert.match(file.headers.get("content-disposition") ?? "", /^attachment; filename="/);
    assert.equal(file.headers.get("x-content-type-options"), "nosniff");
    assert.match(file.headers.get("content-security-policy") ?? "", /sandbox/);
    assert.match(file.headers.get("cache-control") ?? "", /no-store/);
  });

  it("refuses path tricks in download addresses", async () => {
    const job = await client.run("linearize-pdf", [await client.upload("linearize-pdf", "report.pdf")]);
    for (const target of [
      `/api/jobs/${job.id}/files/1`,
      `/api/jobs/${job.id}/files/-1`,
      `/api/jobs/${job.id}/files/0.5`,
      `/api/jobs/${job.id}/files/..%2F..%2Fpaperloom.db`,
      `/api/jobs/${job.id}/files/%2e%2e%2f%2e%2e%2fpaperloom.db`,
      `/api/jobs/..%2F..%2F/download`,
      `/api/jobs/${"a".repeat(32)}/download`,
      `/api/jobs/${job.id}%00/download`,
    ]) {
      const response = await client.raw("GET", target);
      assert.ok([400, 404].includes(response.status), `${target} answered ${response.status}`);
      await response.arrayBuffer();
    }
    for (const target of ["/data/paperloom.db", "/..%2Fdata%2Fpaperloom.db", "/engine/pdfengine/core.py", "/.env", "/package.json", "/db/migrations/001_initial.sql"]) {
      const response = await client.raw("GET", target);
      assert.equal(response.status, 404, `${target} must not be served`);
      await response.arrayBuffer();
    }
  });

  it("deletes results and uploads on request, after which they are gone from disk", async () => {
    const upload = await client.upload("linearize-pdf", "report.pdf");
    const job = await client.run("linearize-pdf", [upload]);
    const jobDirectory = path.join(server.dataDir, "storage", "jobs", job.id);
    const uploadFile = path.join(server.dataDir, "storage", "uploads", `${upload}.pdf`);
    assert.ok(existsSync(jobDirectory) && existsSync(uploadFile));
    const deleted = await client.call("DELETE", `/api/jobs/${job.id}`);
    assert.equal(deleted.status, 200);
    assert.ok(!existsSync(jobDirectory), "the result folder was removed");
    assert.ok(!existsSync(uploadFile), "the uploaded input was removed");
    const download = await client.download(job.result.downloadUrl);
    assert.equal(download.status, 410);
    const status = await client.get(`/api/jobs/${job.id}`);
    assert.equal(status.body.filesAvailable, false);
    assert.equal(status.body.result.downloadUrl, null);

    const lonely = await client.upload("merge-pdf", "appendix.pdf");
    assert.equal((await client.call("DELETE", `/api/uploads/${lonely}`)).status, 200);
    assert.ok(!existsSync(path.join(server.dataDir, "storage", "uploads", `${lonely}.pdf`)));
    const reuse = await client.post("/api/jobs", { tool: "linearize-pdf", files: [{ id: lonely }], options: {} });
    assert.equal(reuse.status, 410);
    assert.equal(reuse.body.error.code, "FILE_EXPIRED");
  });

  it("answers 409 for a download before the task has finished", async () => {
    // Six hundred pages drawn as pictures: long enough for the two requests that follow.
    const created = await client.post("/api/jobs", { tool: "pdf-to-jpg", files: [{ id: await client.upload("pdf-to-jpg", "large-600-pages.pdf") }], options: { quality: "screen" } });
    assert.equal(created.status, 202);
    const early = await client.download(`/api/jobs/${created.body.id}/download`);
    assert.equal(early.status, 409);
    const running = await client.call("DELETE", `/api/jobs/${created.body.id}`);
    assert.equal(running.status, 409, "a running task cannot be deleted");
    const finished = await client.wait(created.body.id, 400_000);
    assert.ok(["done", "failed"].includes(finished.status));
  });
});

describe("Server-side request forgery (HTML to PDF)", () => {
  let internal: Server;
  let internalPort = 0;
  let internalHits = 0;

  before(async () => {
    internal = createServer((_request, response) => {
      internalHits += 1;
      response.setHeader("Content-Type", "text/html");
      response.end("<h1>INTERNAL ADMIN PANEL - secret-token-42</h1>");
    });
    await new Promise<void>((resolve) => internal.listen(0, "127.0.0.1", resolve));
    const address = internal.address();
    internalPort = typeof address === "object" && address ? address.port : 0;
  });

  after(() => {
    internal?.close();
  });

  it("refuses addresses that point at the server itself or a private network", async () => {
    const targets = [
      `http://127.0.0.1:${internalPort}/`,
      `http://localhost:${internalPort}/`,
      `http://[::1]:${internalPort}/`,
      `http://2130706433:${internalPort}/`,
      `http://0x7f.0.0.1:${internalPort}/`,
      `http://127.1:${internalPort}/`,
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.1/",
      "http://192.168.1.1/",
      "http://[::ffff:127.0.0.1]/",
      `${server.url}/api/health`,
    ];
    for (const url of targets) {
      const error = await client.fail("html-to-pdf", [], { source: { type: "url", url } });
      assert.equal(error.code, "URL_BLOCKED", `${url} -> ${JSON.stringify(error)}`);
    }
    assert.equal(internalHits, 0, "the internal service never received a request");
  });

  it("refuses non-web schemes", async () => {
    for (const url of ["file:///etc/passwd", "file:///C:/Windows/win.ini", "ftp://example.com/x", "javascript:alert(1)", "data:text/html,<h1>x</h1>", "chrome://settings"]) {
      const result = await client.post("/api/jobs", { tool: "html-to-pdf", files: [], options: { source: { type: "url", url } } });
      assert.equal(result.status, 400, `${url} -> ${result.status}`);
      assert.equal(result.body.error.code, "INVALID_OPTIONS");
    }
  });

  it("blocks private addresses referenced from inside a page, and local files", async () => {
    const html = [
      "<h1>Outer page</h1>",
      `<img src="http://127.0.0.1:${internalPort}/pixel.png">`,
      `<iframe src="http://127.0.0.1:${internalPort}/"></iframe>`,
      `<link rel="stylesheet" href="http://localhost:${internalPort}/style.css">`,
      '<iframe src="file:///C:/Windows/win.ini"></iframe><iframe src="file:///etc/passwd"></iframe>',
      `<script>fetch("http://127.0.0.1:${internalPort}/steal").then(r => r.text()).then(t => document.body.append(t)).catch(() => {});</script>`,
    ].join("");
    const job = await client.run("html-to-pdf", [], { source: { type: "code", html } });
    const text = await client.pdfText(await client.output(job));
    assert.ok(text.includes("Outer page"));
    assert.ok(!text.includes("secret-token-42") && !text.includes("INTERNAL ADMIN"), "content of the internal service leaked into the PDF");
    assert.ok(!/\[fonts\]|root:.*:0:0/.test(text), "a local file leaked into the PDF");
    assert.equal(internalHits, 0, "the internal service never received a request");
    const health = await client.get("/api/health");
    if (health.body.converters.chromium) {
      assert.ok(job.result.stats.blockedRequests >= 3, `blocked requests: ${job.result.stats.blockedRequests}`);
      assert.ok(job.result.notes.some((note: string) => /blocked/.test(note)));
    }
  });
});

describe("Browser protections", () => {
  it("rejects state-changing requests that come from another site", async () => {
    const victim = new Client(server.url);
    await victim.ensureVisitor();
    const forged = await victim.call("POST", "/api/session", {}, { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" });
    assert.equal(forged.status, 403);
    assert.equal(forged.body.error.code, "CROSS_SITE_REQUEST");
    const originOnly = await victim.call("POST", "/api/jobs", { tool: "merge-pdf", files: [] }, { Origin: "https://evil.example" });
    assert.equal(originOnly.status, 403);
    const sameOrigin = await victim.call("POST", "/api/session", {}, { Origin: server.url, "Sec-Fetch-Site": "same-origin" });
    assert.equal(sameOrigin.status, 200);
    const read = await victim.call("GET", "/api/session", undefined, { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" });
    assert.equal(read.status, 200, "reads carry no side effects");
    assert.equal(read.headers.get("access-control-allow-origin"), null, "and other origins are not allowed to read the answer");
  });

  it("sends security headers on pages and API answers", async () => {
    for (const target of ["/", "/merge-pdf", "/api/session"]) {
      const response = await client.raw("GET", target);
      await response.arrayBuffer();
      const policy = response.headers.get("content-security-policy") ?? "";
      assert.match(policy, /default-src 'self'/, target);
      assert.match(policy, /frame-ancestors 'none'/);
      assert.match(policy, /object-src 'none'/);
      assert.ok(!/unsafe-eval'/.test(policy.replace("'wasm-unsafe-eval'", "")), "eval is not allowed in production");
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      assert.equal(response.headers.get("x-frame-options"), "DENY");
      assert.match(response.headers.get("strict-transport-security") ?? "", /max-age=\d+/);
      assert.equal(response.headers.get("x-powered-by"), null);
    }
    const api = await client.raw("GET", "/api/session");
    await api.arrayBuffer();
    assert.match(api.headers.get("cache-control") ?? "", /no-store/);
  });

  it("sets one cookie, which scripts cannot read and which does not outlive a week", async () => {
    const fresh = new Client(server.url);
    const response = await fresh.raw("POST", "/api/uploads?tool=merge-pdf", { body: new Uint8Array(sample("report.pdf")), headers: { "X-File-Name": "report.pdf" } });
    await response.arrayBuffer();
    const cookie = response.headers.getSetCookie().find((line) => line.startsWith("pl_visitor="));
    assert.ok(cookie, "a visitor cookie is issued with the first upload");
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Lax/i);
    assert.match(cookie, /Path=\//i);
    assert.match(cookie, /Max-Age=604800/i, "seven days");
    assert.deepEqual(
      response.headers.getSetCookie().map((line) => line.split("=")[0]),
      ["pl_visitor"],
      "no session, tracking or preference cookie is set",
    );
  });
});
