/**
 * Limits, the order of the queue, rate limiting, and the absence of accounts.
 * Each group runs against a server configured for exactly what it tests.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { REMOVED_TOOLS } from "../../src/lib/tools/registry";
import { Client, sample, startServer, type TestServer } from "./harness";

function megabytes(count: number, base = "report.pdf"): Buffer {
  // A real file followed by padding: still valid for the content check, but as large as needed.
  return Buffer.concat([sample(base), Buffer.alloc(Math.round(count * 1024 * 1024), 0x20)]);
}

describe("Limits, the same for every visitor", () => {
  let server: TestServer;

  before(async () => {
    server = await startServer("limits", {
      WORKER_CONCURRENCY: "1",
      MAX_FILE_MB: "2",
      MAX_OFFICE_FILE_MB: "1",
      MAX_FILES_PER_TASK: "3",
      MAX_BATCH_FILES: "2",
    });
  });

  after(async () => {
    await server?.stop();
  });

  it("reports the configured limits to the client, and nothing about a person or a plan", async () => {
    const visitor = new Client(server.url);
    const session = await visitor.get("/api/session");
    assert.equal(session.status, 200);
    assert.deepEqual(Object.keys(session.body), ["limits"]);
    const { capabilities, ...limits } = session.body.limits;
    assert.deepEqual(limits, { maxFileMb: 2, maxOfficeFileMb: 1, maxFilesPerTask: 3, maxBatchFiles: 2, retentionMinutes: 120 });
    assert.deepEqual(Object.keys(capabilities).sort(), ["chromium", "ghostscript", "libreoffice", "ocr"]);
    assert.equal(session.headers.getSetCookie().length, 0, "asking for the limits sets no cookie");
  });

  it("enforces the file size, the files per task and the batch size", async () => {
    const visitor = new Client(server.url);
    const large = await visitor.tryUpload("merge-pdf", "large.pdf", megabytes(2.5));
    assert.equal(large.status, 413);
    assert.equal(large.body.error.code, "FILE_TOO_LARGE");
    assert.match(large.body.error.message, /2 MB/);
    assert.doesNotMatch(large.body.error.message, /plan|account|upgrade/i, "there is nothing to upgrade to");
    assert.equal((await visitor.tryUpload("merge-pdf", "medium.pdf", megabytes(1.4))).status, 201, "1.4 MB is within the 2 MB limit");

    const office = await visitor.tryUpload("word-to-pdf", "long.docx", megabytes(1.4, "proposal.docx"));
    assert.equal(office.status, 413, "Office conversions have their own, lower limit");
    assert.match(office.body.error.message, /1 MB/);

    const ids = [];
    for (let index = 0; index < 4; index += 1) {
      ids.push({ id: await visitor.upload("merge-pdf", `part-${index}.pdf`, sample("report.pdf")) });
    }
    const tooMany = await visitor.post("/api/jobs", { tool: "merge-pdf", files: ids, options: {} });
    assert.equal(tooMany.status, 400);
    assert.equal(tooMany.body.error.code, "TOO_MANY_FILES");
    assert.match(tooMany.body.error.message, /up to 3 files/);
    assert.doesNotMatch(tooMany.body.error.message, /plan|account|upgrade/i);
    assert.equal((await visitor.run("merge-pdf", ids.slice(0, 3).map((file) => file.id))).status, "done", "three files are within the limit");

    const rotated = [];
    for (let index = 0; index < 3; index += 1) {
      rotated.push(await visitor.upload("rotate-pdf", `turn-${index}.pdf`, sample("report.pdf")));
    }
    const batch = await visitor.post("/api/jobs", { tool: "rotate-pdf", files: rotated.map((id) => ({ id })), options: { angle: 90 } });
    assert.equal(batch.status, 400, "tools that process each file on its own follow the batch limit");
    assert.equal(batch.body.error.code, "TOO_MANY_FILES");
    assert.equal((await visitor.run("rotate-pdf", rotated.slice(0, 2), { angle: 90 })).result.outputs.length, 2);
  });

  it("has no daily quota and reserves no tool", async () => {
    const visitor = new Client(server.url);
    const upload = await visitor.upload("linearize-pdf", "report.pdf");
    for (let task = 1; task <= 8; task += 1) {
      assert.equal((await visitor.run("linearize-pdf", [upload])).status, "done", `task ${task} of the same visitor`);
    }
    const first = await visitor.upload("compare-pdf", "report.pdf");
    const second = await visitor.upload("compare-pdf", "appendix.pdf");
    assert.equal((await visitor.run("compare-pdf", [first, second])).result.stats.identical, false, "a tool that used to be reserved for paid plans");
  });

  it("starts waiting tasks in the order they arrived, whoever sent them", async () => {
    const anna = new Client(server.url);
    const ben = new Client(server.url);

    // One worker. A long task occupies it while three more tasks queue up behind it.
    const big = await anna.upload("pdf-to-jpg", "large-600-pages.pdf");
    const blocker = await anna.post("/api/jobs", { tool: "pdf-to-jpg", files: [{ id: big }], options: { quality: "high", pages: "1-80" } });
    assert.equal(blocker.status, 202);

    const waiting: Array<{ client: Client; id: string }> = [];
    for (const client of [anna, ben, anna]) {
      const created = await client.post("/api/jobs", { tool: "linearize-pdf", files: [{ id: await client.upload("linearize-pdf", "report.pdf") }], options: {} });
      assert.equal(created.status, 202);
      assert.equal(created.body.status, "queued");
      assert.equal(created.body.queuePosition, waiting.length, "each task queues behind the ones that arrived before it");
      waiting.push({ client, id: created.body.id });
    }

    const finished = [];
    for (const task of waiting) {
      finished.push(await task.client.wait(task.id));
    }
    for (let index = 0; index < finished.length; index += 1) {
      assert.equal(finished[index].status, "done");
      if (index > 0) {
        assert.ok(finished[index - 1].startedAt <= finished[index].startedAt, "tasks start in arrival order");
      }
    }
    assert.equal((await anna.wait(blocker.body.id)).status, "done");
  });
});

describe("No accounts", () => {
  let server: TestServer;

  before(async () => {
    server = await startServer("no-accounts");
  });

  after(async () => {
    await server?.stop();
  });

  it("has no sign-in, account, billing, API-key or history endpoints", async () => {
    const client = new Client(server.url);
    const removed: Array<[string, string]> = [
      ["POST", "/api/auth/login"],
      ["POST", "/api/auth/register"],
      ["POST", "/api/auth/logout"],
      ["POST", "/api/auth/forgot-password"],
      ["POST", "/api/auth/reset-password"],
      ["GET", "/api/me"],
      ["GET", "/api/account"],
      ["GET", "/api/account/sessions"],
      ["POST", "/api/account/api-keys"],
      ["GET", "/api/account/team"],
      ["POST", "/api/billing/checkout"],
      ["POST", "/api/billing/portal"],
      ["POST", "/api/billing/webhook"],
    ];
    for (const [method, target] of removed) {
      const response = await client.raw(method, target, method === "POST" ? { body: "{}", headers: { "Content-Type": "application/json" } } : {});
      await response.arrayBuffer();
      assert.equal(response.status, 404, `${method} ${target}`);
    }
    const history = await client.raw("GET", "/api/jobs");
    await history.arrayBuffer();
    assert.equal(history.status, 405, "tasks can be started, but there is no list of past tasks");
  });

  it("has no login, registration, account, pricing or API pages, and no links to them", async () => {
    const client = new Client(server.url);
    for (const page of ["/login", "/register", "/forgot-password", "/reset-password", "/account", "/pricing", "/api-docs"]) {
      const response = await client.raw("GET", page);
      await response.arrayBuffer();
      assert.equal(response.status, 404, page);
    }
    for (const page of ["/", "/tools", "/merge-pdf", "/security", "/privacy", "/terms"]) {
      const response = await client.raw("GET", page);
      const html = await response.text();
      assert.equal(response.status, 200, page);
      for (const link of ['href="/login"', 'href="/register"', 'href="/account"', 'href="/pricing"', 'href="/api-docs"']) {
        assert.ok(!html.includes(link), `${page} still links to ${link}`);
      }
      assert.doesNotMatch(html, />\s*(Log in|Sign up|Pricing)\s*</, `${page} still shows an account or pricing button`);
    }
  });

  it("has no PDF to Word, PDF to Excel or PDF to PDF/A: no page, no upload, no task and no link", async () => {
    const client = new Client(server.url);
    assert.deepEqual([...REMOVED_TOOLS].sort(), ["pdf-to-excel", "pdf-to-pdfa", "pdf-to-word"]);
    for (const slug of REMOVED_TOOLS) {
      const page = await client.raw("GET", `/${slug}`);
      await page.arrayBuffer();
      assert.equal(page.status, 404, `/${slug}`);
      const upload = await client.tryUpload(slug, "report.pdf", sample("report.pdf"));
      assert.equal(upload.status, 404, `an upload for ${slug}`);
      assert.equal(upload.body.error.code, "UNKNOWN_TOOL");
      const task = await client.post("/api/jobs", { tool: slug, files: [], options: {} });
      assert.equal(task.status, 404, `a task for ${slug}`);
      assert.equal(task.body.error.code, "UNKNOWN_TOOL");
    }
    for (const page of ["/", "/tools", "/pdf-to-jpg", "/word-to-pdf", "/security", "/privacy", "/terms"]) {
      const response = await client.raw("GET", page);
      const html = await response.text();
      assert.equal(response.status, 200, page);
      for (const slug of REMOVED_TOOLS) {
        assert.ok(!html.includes(`/${slug}`), `${page} still links to /${slug}`);
      }
      assert.doesNotMatch(html, /PDF to Word|PDF to Excel|PDF\/A/, `${page} still names a tool that left`);
    }
  });

  it("treats a request with an API key like any other visitor", async () => {
    const withKey = new Client(server.url, { Authorization: "Bearer pl_live_0123456789abcdef0123456789abcdef" });
    const upload = await withKey.tryUpload("merge-pdf", "report.pdf", sample("report.pdf"));
    assert.equal(upload.status, 201, "the header is ignored, not rejected");
    assert.ok(withKey.cookies.has("pl_visitor"), "the caller is an anonymous visitor like everyone else");

    const forged = await withKey.raw("POST", "/api/jobs", {
      body: JSON.stringify({ tool: "merge-pdf", files: [], options: {} }),
      headers: { "Content-Type": "application/json", Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" },
    });
    await forged.arrayBuffer();
    assert.equal(forged.status, 403, "an Authorization header no longer exempts a request from the cross-site check");
  });
});

describe("Rate limiting", () => {
  let server: TestServer;

  before(async () => {
    server = await startServer("ratelimit", {
      RATE_LIMIT_UPLOADS_PER_MINUTE: "5",
      RATE_LIMIT_JOBS_PER_MINUTE: "4",
      RATE_LIMIT_API_PER_MINUTE: "1000",
    });
  });

  after(async () => {
    await server?.stop();
  });

  it("limits uploads per address, and a forged X-Forwarded-For header does not help", async () => {
    const client = new Client(server.url);
    for (let index = 0; index < 5; index += 1) {
      assert.equal((await client.tryUpload("merge-pdf", `file-${index}.pdf`, sample("report.pdf"))).status, 201);
    }
    const limited = await client.tryUpload("merge-pdf", "one-too-many.pdf", sample("report.pdf"));
    assert.equal(limited.status, 429);
    assert.equal(limited.body.error.code, "RATE_LIMITED");
    const retryAfter = Number(limited.headers.get("retry-after"));
    assert.ok(retryAfter >= 1 && retryAfter <= 60, `Retry-After was ${limited.headers.get("retry-after")}`);

    for (const forged of ["203.0.113.7", "10.1.2.3, 198.51.100.4", "unknown", "::1"]) {
      const spoofed = await new Client(server.url, { "X-Forwarded-For": forged, "X-Real-IP": "203.0.113.8" }).tryUpload("merge-pdf", "spoof.pdf", sample("report.pdf"));
      assert.equal(spoofed.status, 429, `X-Forwarded-For: ${forged} must not reset the limit`);
    }
    assert.equal((await client.get("/api/session")).status, 200, "other requests are still served");
  });

  it("limits task creation", async () => {
    const client = new Client(server.url);
    const statuses = [];
    for (let index = 0; index < 6; index += 1) {
      statuses.push((await client.post("/api/jobs", { tool: "merge-pdf", files: [], options: {} })).status);
    }
    assert.deepEqual(statuses, [400, 400, 400, 400, 429, 429]);
  });
});

describe("Behind a reverse proxy (TRUST_PROXY=true)", () => {
  let server: TestServer;

  before(async () => {
    server = await startServer("proxy", { TRUST_PROXY: "true", TRUSTED_PROXY_HOPS: "1", RATE_LIMIT_UPLOADS_PER_MINUTE: "3" });
  });

  after(async () => {
    await server?.stop();
  });

  it("limits each real client separately, using the address the proxy appended", async () => {
    // The test plays the proxy: the last X-Forwarded-For entry is what a proxy would have written.
    const alice = new Client(server.url, { "X-Forwarded-For": "203.0.113.10" });
    const bob = new Client(server.url, { "X-Forwarded-For": "203.0.113.11" });
    for (let index = 0; index < 3; index += 1) {
      assert.equal((await alice.tryUpload("merge-pdf", `a-${index}.pdf`, sample("report.pdf"))).status, 201);
    }
    assert.equal((await alice.tryUpload("merge-pdf", "a-4.pdf", sample("report.pdf"))).status, 429);
    assert.equal((await bob.tryUpload("merge-pdf", "b-1.pdf", sample("report.pdf"))).status, 201, "another client is not affected");

    // Alice prepends a made-up address; the proxy appends her real one, which is the one that counts.
    const disguised = new Client(server.url, { "X-Forwarded-For": "198.51.100.99, 203.0.113.10" });
    assert.equal((await disguised.tryUpload("merge-pdf", "a-5.pdf", sample("report.pdf"))).status, 429);
  });
});
