/**
 * The job queue.
 *
 * Jobs wait in the database. A runner claims them in priority order (paid plans
 * first, then oldest), runs each in its own engine process with a time limit,
 * relays progress and records the result. The same runner works inside the web
 * server (QUEUE_MODE=inline, the default) or in separate worker processes
 * started with `npm run worker` (QUEUE_MODE=external).
 */
import { mkdir, rm, stat } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";

import { getConfig } from "./config";
import { decryptSecrets, newId } from "./crypto";
import { claimNextJob, completeJob, failJob, failStaleJobs, updateJobProgress, type JobRow } from "./db/records";
import { EngineFailure, runEngineTool, type EngineInput, type EngineResult } from "./engine";
import { htmlToPdf } from "./processors/html-to-pdf";
import { jobDirectory, jobOutputDirectory, uploadPath } from "./storage";

export interface StoredInput {
  uploadId: string;
  extension: string;
  name: string;
  kind: string;
  size: number;
  role: "main" | "asset";
  key: string | null;
}

export interface StoredSecrets {
  /** Password-type option values. */
  fields?: Record<string, string>;
  /** Passwords of protected input files, by upload id. */
  filePasswords?: Record<string, string>;
  /** Complete options when the stored history copy is only a summary. */
  fullOptions?: Record<string, unknown>;
}

const MAX_OUTPUT_FILES = 2500;

export class QueueRunner {
  readonly workerId = `${hostname()}:${process.pid}:${newId().slice(0, 6)}`;
  private active = 0;
  private timer: NodeJS.Timeout | null = null;
  private stopping = false;

  constructor(
    private readonly concurrency: number,
    private readonly pollMs: number,
  ) {}

  start(): void {
    const config = getConfig();
    // In inline mode this process is the only worker, so anything still marked as
    // processing was interrupted by a restart. With external workers only jobs far
    // past the time limit are considered lost.
    const cutoff = config.queueMode === "inline" ? Date.now() : Date.now() - (config.jobTimeoutSeconds + 120) * 1000;
    const failed = failStaleJobs(cutoff, "The server restarted while this task was running. Please run it again.");
    if (failed > 0) {
      console.warn(`[queue] marked ${failed} interrupted job(s) as failed`);
    }
    this.timer = setInterval(() => this.tick(), this.pollMs);
    this.timer.unref();
    this.tick();
  }

  /** Call after inserting a job so it starts without waiting for the next poll. */
  kick(): void {
    setImmediate(() => this.tick());
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) {
      clearInterval(this.timer);
    }
    while (this.active > 0) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  get running(): number {
    return this.active;
  }

  private tick(): void {
    while (!this.stopping && this.active < this.concurrency) {
      let job: JobRow | undefined;
      try {
        job = claimNextJob(this.workerId);
      } catch (error) {
        console.error("[queue] could not claim a job:", error);
        return;
      }
      if (!job) {
        return;
      }
      this.active += 1;
      this.process(job)
        .catch((error) => console.error(`[queue] job ${job?.id} crashed:`, error))
        .finally(() => {
          this.active -= 1;
          this.kick();
        });
    }
  }

  private async process(job: JobRow): Promise<void> {
    const config = getConfig();
    const outputDir = jobOutputDirectory(job.id);
    const workDir = path.join(jobDirectory(job.id), "work");
    const started = Date.now();
    let lastWrite = 0;
    const onProgress = (value: number, message: string | null) => {
      const now = Date.now();
      if (now - lastWrite < 250 && value < 1) {
        return;
      }
      lastWrite = now;
      try {
        updateJobProgress(job.id, Math.min(0.99, Math.max(0, value)), message);
      } catch {
        // progress is best effort
      }
    };

    try {
      const stored = JSON.parse(job.inputs_json) as StoredInput[];
      const secrets = decryptSecrets(job.secrets_encrypted) as StoredSecrets;
      const inputs: EngineInput[] = [];
      for (const input of stored) {
        const file = uploadPath({ id: input.uploadId, extension: input.extension });
        try {
          await stat(file);
        } catch {
          throw new EngineFailure("FILES_EXPIRED", "The uploaded files are no longer available. Please upload them again.");
        }
        inputs.push({ path: file, name: input.name, kind: input.kind, role: input.role, key: input.key, password: secrets.filePasswords?.[input.uploadId] ?? null });
      }
      await mkdir(outputDir, { recursive: true });
      await mkdir(workDir, { recursive: true });
      const options = { ...(secrets.fullOptions ?? (JSON.parse(job.options_json) as Record<string, unknown>)), ...(secrets.fields ?? {}) };
      const timeoutMs = config.jobTimeoutSeconds * 1000;

      let result: EngineResult;
      if (job.tool === "html-to-pdf") {
        result = await htmlToPdf({ inputs, options, outputDir, workDir }, onProgress, timeoutMs);
      } else {
        result = await runEngineTool({ tool: job.tool, inputs, options, outputDir, workDir }, { onProgress, timeoutMs });
      }

      if (result.outputs.length === 0 || result.outputs.length > MAX_OUTPUT_FILES) {
        throw new EngineFailure("INTERNAL", "The task finished without a usable result.");
      }
      let outputBytes = 0;
      for (const output of result.outputs) {
        if (output.file !== path.basename(output.file)) {
          throw new EngineFailure("INTERNAL", "The task produced an invalid file name.");
        }
        const size = (await stat(path.join(outputDir, output.file))).size;
        output.size = size;
        outputBytes += size;
      }
      completeJob(job.id, JSON.stringify(result), outputBytes);
      console.info(`[queue] ${job.tool} ${job.id} done in ${Date.now() - started} ms (${result.outputs.length} file(s), ${outputBytes} bytes)`);
    } catch (error) {
      await rm(outputDir, { recursive: true, force: true });
      if (error instanceof EngineFailure) {
        failJob(job.id, error.code, error.message, error.detail);
        console.info(`[queue] ${job.tool} ${job.id} failed: ${error.code}`);
      } else {
        console.error(`[queue] ${job.tool} ${job.id} failed unexpectedly:`, error);
        failJob(job.id, "INTERNAL", "Something went wrong while processing this file. Please try again.", {});
      }
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }
}

const globalStore = globalThis as unknown as { __paperloomQueue?: QueueRunner };

/** Start the in-process runner once (no-op when workers run externally). */
export function ensureQueue(): QueueRunner | null {
  const config = getConfig();
  if (config.queueMode !== "inline") {
    return null;
  }
  if (!globalStore.__paperloomQueue) {
    globalStore.__paperloomQueue = new QueueRunner(config.workerConcurrency, 1000);
    globalStore.__paperloomQueue.start();
  }
  return globalStore.__paperloomQueue;
}

export function kickQueue(): void {
  ensureQueue()?.kick();
}
