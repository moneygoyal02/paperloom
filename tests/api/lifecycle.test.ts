/**
 * What happens over time: automatic deletion after the retention period,
 * separate worker processes, and recovery after the server was stopped mid-task.
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";

import { Client, newDataDir, registered, sleep, spawnScript, startServer, stopProcess, type TestServer } from "./harness";

const servers: TestServer[] = [];

after(async () => {
  for (const server of servers) {
    await server.stop();
  }
});

describe("Automatic deletion", () => {
  it("removes uploads and results when the retention period ends, and keeps the history entry", async () => {
    const server = await startServer("retention", { FILE_RETENTION_MINUTES: "1", JANITOR_INTERVAL_SECONDS: "5" });
    servers.push(server);
    const { client } = await registered(server, "retention");
    const health = await client.get("/api/health");
    assert.equal(health.body.retentionMinutes, 1);

    const upload = await client.upload("linearize-pdf", "report.pdf");
    const lonely = await client.upload("merge-pdf", "appendix.pdf");
    const job = await client.run("linearize-pdf", [upload]);
    const lifetime = job.expiresAt - job.createdAt;
    assert.ok(lifetime > 55_000 && lifetime < 65_000, `the result is scheduled to live ${lifetime} ms`);
    assert.equal((await client.download(job.result.downloadUrl)).status, 200);

    const storage = path.join(server.dataDir, "storage");
    const jobDirectory = path.join(storage, "jobs", job.id);
    assert.ok(existsSync(jobDirectory));
    assert.equal(readdirSync(path.join(storage, "uploads")).length, 2);

    const deadline = Date.now() + 100_000;
    while (existsSync(jobDirectory) || readdirSync(path.join(storage, "uploads")).length > 0) {
      assert.ok(Date.now() < deadline, "the files were still on disk 100 seconds after upload, with a retention of one minute");
      await sleep(2000);
    }
    assert.ok(Date.now() >= job.expiresAt, "nothing was deleted before its time");

    const expired = await client.download(job.result.downloadUrl);
    assert.equal(expired.status, 410);
    assert.equal(JSON.parse(expired.data.toString("utf8")).error.code, "FILE_EXPIRED");
    assert.equal((await client.download(job.result.outputs[0].url)).status, 410);
    const reuse = await client.post("/api/jobs", { tool: "merge-pdf", files: [{ id: upload }, { id: lonely }], options: {} });
    assert.equal(reuse.status, 410);
    assert.equal(reuse.body.error.code, "FILE_EXPIRED");

    const history = await client.get("/api/jobs");
    assert.equal(history.body.jobs.length, 1, "the account still shows that the task was run");
    assert.equal(history.body.jobs[0].filesAvailable, false);
    assert.equal(history.body.jobs[0].result.downloadUrl, null);
  });
});

describe("Separate worker processes (QUEUE_MODE=external)", () => {
  it("leaves tasks in the queue until a worker picks them up", async () => {
    const server = await startServer("external", { QUEUE_MODE: "external" });
    servers.push(server);
    const client = new Client(server.url);
    assert.equal((await client.get("/api/health")).body.queue.mode, "external");
    const created = await client.post("/api/jobs", { tool: "linearize-pdf", files: [{ id: await client.upload("linearize-pdf", "report.pdf") }], options: {} });
    assert.equal(created.status, 202);
    const second = await client.post("/api/jobs", { tool: "linearize-pdf", files: [{ id: await client.upload("linearize-pdf", "appendix.pdf") }], options: {} });
    await sleep(3000);
    const waiting = await client.get(`/api/jobs/${created.body.id}`);
    assert.equal(waiting.body.status, "queued", "the web server does not process tasks itself in this mode");
    assert.equal(waiting.body.queuePosition, 0);
    assert.equal((await client.get(`/api/jobs/${second.body.id}`)).body.queuePosition, 1);
    assert.equal((await client.get("/api/health")).body.queue.queued, 2);

    const worker = spawnScript(server, "scripts/worker.ts");
    let workerLog = "";
    worker.stdout?.on("data", (chunk: Buffer) => {
      workerLog += chunk.toString("utf8");
    });
    worker.stderr?.on("data", (chunk: Buffer) => {
      workerLog += chunk.toString("utf8");
    });
    try {
      const done = await client.wait(created.body.id, 90_000);
      assert.equal(done.status, "done", workerLog);
      assert.equal((await client.wait(second.body.id, 90_000)).status, "done");
      const file = await client.output(done);
      assert.ok(file.subarray(0, 1024).includes("/Linearized"), "the worker really processed the file");
      assert.match(workerLog, /\[worker\] .* started/);
    } finally {
      await stopProcess(worker);
    }
  });
});

describe("Restart during a task", () => {
  it("marks the interrupted task as failed instead of leaving it running forever", async () => {
    const dataDir = newDataDir("restart");
    const first = await startServer("restart", { WORKER_CONCURRENCY: "1" }, { dataDir, keepData: true });
    const client = new Client(first.url);
    const created = await client.post("/api/jobs", { tool: "pdf-to-jpg", files: [{ id: await client.upload("pdf-to-jpg", "large-600-pages.pdf") }], options: { quality: "high" } });
    assert.equal(created.status, 202);
    const deadline = Date.now() + 30_000;
    for (;;) {
      const state = await client.get(`/api/jobs/${created.body.id}`);
      if (state.body.status === "processing") {
        break;
      }
      assert.ok(state.body.status === "queued" && Date.now() < deadline, `unexpected state before the restart: ${state.body.status}`);
      await sleep(100);
    }
    await first.stop(); // the server and its engine process are killed mid-task

    const second = await startServer("restart", { WORKER_CONCURRENCY: "1" }, { dataDir });
    servers.push(second);
    const revived = new Client(second.url);
    for (const [name, value] of client.cookies) {
      revived.cookies.set(name, value);
    }
    const state = await revived.get(`/api/jobs/${created.body.id}`);
    assert.equal(state.status, 200, "the task is still known after the restart");
    assert.equal(state.body.status, "failed");
    assert.equal(state.body.error.code, "INTERRUPTED");
    assert.match(state.body.error.message, /restarted/);
    const retry = await revived.run("linearize-pdf", [await revived.upload("linearize-pdf", "report.pdf")]);
    assert.equal(retry.status, "done", "the server works normally after the restart");
  });
});
