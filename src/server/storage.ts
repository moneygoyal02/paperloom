/**
 * Temporary file storage.
 *
 * Everything lives under DATA_DIR/storage, outside the web root. Paths are built
 * only from server-generated identifiers and a whitelisted extension, never from
 * a name supplied by a user, so path traversal is impossible by construction.
 */
import { createWriteStream } from "node:fs";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import { getConfig } from "./config";
import { isId } from "./crypto";
import { expiredJobs, expiredUploads, markJobFilesDeleted, markUploadDeleted, pruneOldRows, type JobRow, type UploadRow } from "./db/records";
import { ApiError } from "./http";

const SAFE_EXTENSION = /^[a-z0-9]{1,8}$/;
/** How long the record of a task is kept after its files were deleted. */
const RECORD_RETENTION_MS = 24 * 60 * 60 * 1000;

function assertId(id: string): void {
  if (!isId(id)) {
    throw new Error("Invalid storage identifier.");
  }
}

export function uploadPath(upload: Pick<UploadRow, "id" | "extension">): string {
  assertId(upload.id);
  const extension = SAFE_EXTENSION.test(upload.extension) ? upload.extension : "bin";
  return path.join(getConfig().storageDir, "uploads", `${upload.id}.${extension}`);
}

export function jobDirectory(jobId: string): string {
  assertId(jobId);
  return path.join(getConfig().storageDir, "jobs", jobId);
}

export function jobOutputDirectory(jobId: string): string {
  return path.join(jobDirectory(jobId), "out");
}

/** Resolve an output recorded by the engine, refusing anything that is not a plain file name. */
export function jobOutputPath(jobId: string, fileName: string): string {
  if (!fileName || fileName !== path.basename(fileName) || fileName.includes("..") || /[\\/\0]/.test(fileName)) {
    throw new ApiError(404, "NOT_FOUND", "This file does not exist.");
  }
  return path.join(jobOutputDirectory(jobId), fileName);
}

/**
 * Stream a request body to disk without buffering it in memory. The transfer is
 * cut off as soon as it exceeds ``maxBytes``, whatever Content-Length claimed.
 */
export async function saveStream(body: ReadableStream<Uint8Array>, destination: string, maxBytes: number): Promise<number> {
  await mkdir(path.dirname(destination), { recursive: true });
  let received = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      if (received > maxBytes) {
        callback(new ApiError(413, "FILE_TOO_LARGE", `This file is larger than the limit of ${Math.round(maxBytes / 1024 / 1024)} MB.`, { maxBytes }));
        return;
      }
      callback(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]), meter, createWriteStream(destination, { flags: "wx" }));
  } catch (error) {
    await rm(destination, { force: true });
    if (error instanceof ApiError) {
      throw error;
    }
    throw new ApiError(400, "UPLOAD_INTERRUPTED", "The upload was interrupted. Please try again.");
  }
  return received;
}

export async function removeUploadFile(upload: Pick<UploadRow, "id" | "extension">): Promise<void> {
  await rm(uploadPath(upload), { force: true });
  markUploadDeleted(upload.id);
}

export async function removeJobFiles(job: Pick<JobRow, "id">): Promise<void> {
  await rm(jobDirectory(job.id), { recursive: true, force: true });
  markJobFilesDeleted(job.id);
}

export async function fileSize(file: string): Promise<number | null> {
  try {
    return (await stat(file)).size;
  } catch {
    return null;
  }
}

/** Delete everything past its retention period. Safe to run from several processes. */
export async function sweepExpired(): Promise<{ uploads: number; jobs: number }> {
  let uploads = 0;
  let jobs = 0;
  for (const upload of expiredUploads()) {
    await removeUploadFile(upload);
    uploads += 1;
  }
  for (const job of expiredJobs()) {
    await removeJobFiles(job);
    jobs += 1;
  }
  pruneOldRows(RECORD_RETENTION_MS);
  await sweepScratchProfiles();
  return { uploads, jobs };
}

/**
 * LibreOffice and Chromium get throw-away profiles named paperloom-* in the system
 * temp folder (short paths, see Job.short_scratch in the engine). They are removed
 * when a conversion ends; this removes what a killed conversion left behind.
 */
async function sweepScratchProfiles(): Promise<void> {
  const maxAgeMs = Math.max(2 * getConfig().jobTimeoutSeconds * 1000, 60 * 60 * 1000);
  let entries: string[] = [];
  try {
    entries = await readdir(tmpdir());
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!/^paperloom-(lo|cr)-/.test(entry)) {
      continue;
    }
    const full = path.join(tmpdir(), entry);
    try {
      if (Date.now() - (await stat(full)).mtimeMs > maxAgeMs) {
        await rm(full, { recursive: true, force: true });
      }
    } catch {
      // already gone, or still in use: try again on the next sweep
    }
  }
}

const globalStore = globalThis as unknown as { __paperloomJanitor?: NodeJS.Timeout };

export function startJanitor(intervalMs = getConfig().janitorIntervalSeconds * 1000): void {
  if (globalStore.__paperloomJanitor) {
    return;
  }
  const run = () => {
    sweepExpired().catch((error) => console.error("[janitor] sweep failed:", error));
  };
  globalStore.__paperloomJanitor = setInterval(run, intervalMs);
  globalStore.__paperloomJanitor.unref();
  run();
}
