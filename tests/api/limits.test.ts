/**
 * Plans, quotas, tool gating, queue priority and rate limiting.
 * Each group runs against a server configured for exactly what it tests.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Client, GOOD_PASSWORD, registered, runScript, sample, startServer, uniqueEmail, type TestServer } from "./harness";

function megabytes(count: number): Buffer {
  // A real PDF followed by padding: still a valid PDF for the content check, but as large as needed.
  return Buffer.concat([sample("report.pdf"), Buffer.alloc(Math.round(count * 1024 * 1024), 0x20)]);
}

describe("Plan limits and quotas", () => {
  let server: TestServer;

  before(async () => {
    server = await startServer("limits", {
      WORKER_CONCURRENCY: "1",
      PRO_ONLY_TOOLS: "compare-pdf, pdf-to-pdfa",
      PLAN_OVERRIDES: JSON.stringify({
        guest: { limits: { dailyTasks: 3, maxFileMb: 1, maxFilesPerTask: 2, maxBatchFiles: 1 } },
        free: { limits: { dailyTasks: 5, maxFileMb: 2, maxFilesPerTask: 3, maxBatchFiles: 2 } },
        pro: { priceMonthly: 12, priceYearly: 108, limits: { dailyTasks: 50, maxFileMb: 30 } },
      }),
    });
  });

  after(async () => {
    await server?.stop();
  });

  it("reports the configured limits to the client", async () => {
    const guest = new Client(server.url);
    const me = await guest.get("/api/me");
    assert.equal(me.status, 200);
    assert.equal(me.body.user, null);
    assert.equal(me.body.limits.plan, "guest");
    assert.equal(me.body.limits.dailyTasks, 3);
    assert.equal(me.body.limits.maxFileMb, 1);
    assert.equal(me.body.limits.maxFilesPerTask, 2);
    assert.equal(me.body.limits.usedToday, 0);
    assert.deepEqual(me.body.limits.proOnlyTools, ["compare-pdf", "pdf-to-pdfa"]);
    assert.equal(me.body.billing.enabled, false, "billing is off without payment credentials");

    const pricing = await guest.raw("GET", "/pricing");
    const html = await pricing.text();
    assert.equal(pricing.status, 200);
    assert.ok(html.includes("Online payments are not enabled"), "the pricing page says that plans cannot be bought here");
    assert.ok(html.includes("$108") && html.includes("$9"), "prices follow PLAN_OVERRIDES (108 a year is 9 a month)");
    assert.ok(html.includes("Files up to 30 MB"), "the feature list is written from the configured limits");
  });

  it("enforces the guest file size, files per task and batch size", async () => {
    const guest = new Client(server.url);
    const large = await guest.tryUpload("merge-pdf", "large.pdf", megabytes(1.4));
    assert.equal(large.status, 413);
    assert.equal(large.body.error.code, "FILE_TOO_LARGE");
    assert.match(large.body.error.message, /1 MB/);

    const ids = [];
    for (let index = 0; index < 3; index += 1) {
      ids.push({ id: await guest.upload("merge-pdf", `part-${index}.pdf`, sample("report.pdf")) });
    }
    const tooMany = await guest.post("/api/jobs", { tool: "merge-pdf", files: ids, options: {} });
    assert.equal(tooMany.status, 400);
    assert.equal(tooMany.body.error.code, "TOO_MANY_FILES");
    assert.match(tooMany.body.error.message, /up to 2 files/);
    assert.match(tooMany.body.error.message, /free account/, "the message says how to lift the limit");

    const batch = await guest.post("/api/jobs", { tool: "rotate-pdf", files: ids.slice(0, 2), options: { angle: 90 } });
    assert.equal(batch.status, 400, "guests process one file at a time in batch tools");
    assert.equal(batch.body.error.code, "TOO_MANY_FILES");
  });

  it("reserves the configured tools for paid plans", async () => {
    const guest = new Client(server.url);
    const upload = await guest.tryUpload("compare-pdf", "report.pdf", sample("report.pdf"));
    assert.equal(upload.status, 402);
    assert.equal(upload.body.error.code, "PLAN_REQUIRED");
    assert.equal(upload.body.error.detail.requiredPlan, "pro");
    const normal = { id: await guest.upload("merge-pdf", "report.pdf") };
    const job = await guest.post("/api/jobs", { tool: "compare-pdf", files: [normal, normal], options: {} });
    assert.equal(job.status, 402);

    const { client: member, email } = await registered(server, "gated");
    assert.equal((await member.tryUpload("compare-pdf", "report.pdf", sample("report.pdf"))).status, 402, "a free account is not enough either");

    const promoted = runScript(server, "scripts/set-plan.ts", [email, "pro"]);
    assert.equal(promoted.status, 0, promoted.output);
    const me = await member.get("/api/me");
    assert.equal(me.body.user.plan, "pro");
    assert.equal(me.body.user.planSource, "manual");
    assert.equal(me.body.limits.maxFileMb, 30);
    const first = await member.upload("compare-pdf", "report.pdf");
    const second = await member.upload("compare-pdf", "appendix.pdf");
    const compared = await member.run("compare-pdf", [first, second]);
    assert.equal(compared.result.stats.identical, false);

    assert.notEqual(runScript(server, "scripts/set-plan.ts", ["nobody@paperloom.test", "pro"]).status, 0);
    assert.notEqual(runScript(server, "scripts/set-plan.ts", [email, "platinum"]).status, 0);
  });

  it("gives a registered account its own, higher limits", async () => {
    const { client } = await registered(server, "sizes");
    const me = await client.get("/api/me");
    assert.equal(me.body.limits.plan, "free");
    assert.equal(me.body.limits.maxFileMb, 2);
    const accepted = await client.tryUpload("merge-pdf", "medium.pdf", megabytes(1.4));
    assert.equal(accepted.status, 201, "1.4 MB is within the free plan's 2 MB");
    const refused = await client.tryUpload("merge-pdf", "big.pdf", megabytes(2.5));
    assert.equal(refused.status, 413);
    const batch = await client.run("rotate-pdf", [await client.upload("rotate-pdf", "report.pdf"), await client.upload("rotate-pdf", "appendix.pdf")], { angle: 90 });
    assert.equal(batch.result.outputs.length, 2, "two files at once are allowed on the free plan");
  });

  it("serves paid plans first when the queue is busy", async () => {
    const { client: slow } = await registered(server, "slow");
    const { client: fast, email } = await registered(server, "fast");
    assert.equal(runScript(server, "scripts/set-plan.ts", [email, "pro"]).status, 0);

    // One worker. A long task occupies it while three more tasks queue up; the Pro task was queued last.
    const big = await slow.upload("pdf-to-jpg", "large-600-pages.pdf");
    const blocker = await slow.post("/api/jobs", { tool: "pdf-to-jpg", files: [{ id: big }], options: { quality: "high", pages: "1-80" } });
    assert.equal(blocker.status, 202);
    const waiting = [];
    for (let index = 0; index < 2; index += 1) {
      const created = await slow.post("/api/jobs", { tool: "linearize-pdf", files: [{ id: await slow.upload("linearize-pdf", "report.pdf") }], options: {} });
      assert.equal(created.status, 202);
      waiting.push(created.body.id);
    }
    const priority = await fast.post("/api/jobs", { tool: "linearize-pdf", files: [{ id: await fast.upload("linearize-pdf", "report.pdf") }], options: {} });
    assert.equal(priority.status, 202);
    assert.equal(priority.body.status, "queued");
    assert.equal(priority.body.queuePosition, 0, "the Pro task is at the head of the queue although it arrived last");
    const behind = await slow.get(`/api/jobs/${waiting[1]}`);
    assert.ok(behind.body.status !== "queued" || behind.body.queuePosition >= 1);

    const proJob = await fast.wait(priority.body.id);
    const freeJobs = [await slow.wait(waiting[0]), await slow.wait(waiting[1])];
    assert.equal(proJob.status, "done");
    for (const job of freeJobs) {
      assert.equal(job.status, "done");
      assert.ok(proJob.startedAt <= job.startedAt, `the Pro task started at ${proJob.startedAt}, a free task that was queued earlier at ${job.startedAt}`);
    }
    assert.equal((await slow.wait(blocker.body.id)).status, "done");
  });

  it("counts tasks per day and stops at the plan's quota", async () => {
    const guest = new Client(server.url);
    const upload = await guest.upload("linearize-pdf", "report.pdf");
    for (let task = 1; task <= 3; task += 1) {
      const job = await guest.run("linearize-pdf", [upload]);
      assert.equal(job.status, "done");
      assert.equal((await guest.get("/api/me")).body.limits.usedToday, task);
    }
    const over = await guest.post("/api/jobs", { tool: "linearize-pdf", files: [{ id: upload }], options: {} });
    assert.equal(over.status, 429);
    assert.equal(over.body.error.code, "DAILY_LIMIT_REACHED");
    assert.equal(over.body.error.detail.limit, 3);
    assert.match(over.body.error.message, /free account/);

    const freshBrowser = new Client(server.url);
    const again = await freshBrowser.post("/api/jobs", { tool: "linearize-pdf", files: [{ id: await freshBrowser.upload("linearize-pdf", "report.pdf") }], options: {} });
    assert.equal(again.status, 429, "clearing cookies does not reset a guest's quota");

    const { client: member } = await registered(server, "quota");
    const own = await member.upload("linearize-pdf", "report.pdf");
    for (let task = 1; task <= 5; task += 1) {
      assert.equal((await member.run("linearize-pdf", [own])).status, "done", "an account has its own counter");
    }
    const exhausted = await member.post("/api/jobs", { tool: "linearize-pdf", files: [{ id: own }], options: {} });
    assert.equal(exhausted.status, 429);
    assert.match(exhausted.body.error.message, /Pro plan/);
    assert.equal(exhausted.body.error.detail.nextPlan, "pro");
    const inspect = await member.post("/api/inspect", { uploadId: own, action: "info" });
    assert.equal(inspect.status, 200, "looking at a file does not count as a task");
  });

  it("says honestly that password recovery is unavailable without a mail server", async () => {
    const client = new Client(server.url);
    const result = await client.post("/api/auth/forgot-password", { email: uniqueEmail("nomail") });
    assert.equal(result.status, 503);
    assert.equal(result.body.error.code, "MAIL_NOT_CONFIGURED");
  });
});

describe("Rate limiting", () => {
  let server: TestServer;

  before(async () => {
    server = await startServer("ratelimit", {
      RATE_LIMIT_UPLOADS_PER_MINUTE: "5",
      RATE_LIMIT_JOBS_PER_MINUTE: "4",
      RATE_LIMIT_AUTH_PER_15_MINUTES: "4",
      RATE_LIMIT_API_PER_MINUTE: "1000",
      ALLOW_REGISTRATION: "false",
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
    assert.equal((await client.get("/api/me")).status, 200, "other requests are still served");
  });

  it("limits task creation and sign-in attempts", async () => {
    const client = new Client(server.url);
    const statuses = [];
    for (let index = 0; index < 6; index += 1) {
      statuses.push((await client.post("/api/jobs", { tool: "merge-pdf", files: [], options: {} })).status);
    }
    assert.deepEqual(statuses, [400, 400, 400, 400, 429, 429]);

    const attempts = [];
    for (let index = 0; index < 6; index += 1) {
      attempts.push((await client.post("/api/auth/login", { email: "someone@paperloom.test", password: "wrong-password-123" })).status);
    }
    assert.deepEqual(attempts, [401, 401, 401, 401, 429, 429], "password guessing is throttled");
  });

  it("can close registration", async () => {
    const client = new Client(server.url);
    assert.equal((await client.get("/api/me")).body.registrationOpen, false);
    // The sign-in bucket above is exhausted for this address, so the answer is 429 or the explicit refusal.
    const result = await client.post("/api/auth/register", { email: uniqueEmail("closed"), password: GOOD_PASSWORD });
    assert.ok(result.status === 403 || result.status === 429);
    if (result.status === 403) {
      assert.equal(result.body.error.code, "REGISTRATION_CLOSED");
    }
  });
});

describe("Behind a reverse proxy (TRUST_PROXY=true)", () => {
  let server: TestServer;

  before(async () => {
    server = await startServer("proxy", { TRUST_PROXY: "true", TRUSTED_PROXY_HOPS: "1", RATE_LIMIT_UPLOADS_PER_MINUTE: "3", ALLOW_REGISTRATION: "false" });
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

  it("refuses sign-ups when registration is closed", async () => {
    const client = new Client(server.url, { "X-Forwarded-For": "203.0.113.50" });
    const result = await client.post("/api/auth/register", { email: uniqueEmail("closed"), password: GOOD_PASSWORD });
    assert.equal(result.status, 403);
    assert.equal(result.body.error.code, "REGISTRATION_CLOSED");
  });
});
