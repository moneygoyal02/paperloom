/** Row types and every SQL statement the application runs. */
import { getDb } from "./index";

// --------------------------------------------------------------------------- uploads

export interface UploadRow {
  id: string;
  /** The browser that uploaded the file. */
  visitor_id: string;
  name: string;
  extension: string;
  kind: string;
  size: number;
  created_at: number;
  expires_at: number;
  deleted_at: number | null;
}

export function insertUpload(upload: Omit<UploadRow, "created_at" | "deleted_at">): void {
  getDb()
    .prepare("INSERT INTO uploads (id, visitor_id, name, extension, kind, size, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(upload.id, upload.visitor_id, upload.name, upload.extension, upload.kind, upload.size, Date.now(), upload.expires_at);
}

export function findUpload(id: string): UploadRow | undefined {
  return getDb().prepare("SELECT * FROM uploads WHERE id = ?").get(id) as UploadRow | undefined;
}

export function markUploadDeleted(id: string): void {
  getDb().prepare("UPDATE uploads SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL").run(Date.now(), id);
}

export function expiredUploads(limit = 500): UploadRow[] {
  return getDb().prepare("SELECT * FROM uploads WHERE deleted_at IS NULL AND expires_at <= ? LIMIT ?").all(Date.now(), limit) as UploadRow[];
}

// --------------------------------------------------------------------------- jobs

export type JobStatus = "queued" | "processing" | "done" | "failed";

export interface JobRow {
  id: string;
  /** The browser that started the task. */
  visitor_id: string;
  tool: string;
  status: JobStatus;
  progress: number;
  message: string | null;
  options_json: string;
  secrets_encrypted: string | null;
  inputs_json: string;
  result_json: string | null;
  error_code: string | null;
  error_message: string | null;
  error_detail_json: string | null;
  input_bytes: number;
  output_bytes: number | null;
  worker: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  expires_at: number;
  files_deleted_at: number | null;
}

export interface NewJob {
  id: string;
  visitorId: string;
  tool: string;
  optionsJson: string;
  secretsEncrypted: string | null;
  inputsJson: string;
  inputBytes: number;
  expiresAt: number;
}

export function insertJob(job: NewJob): void {
  getDb()
    .prepare(
      `INSERT INTO jobs (id, visitor_id, tool, options_json, secrets_encrypted, inputs_json, input_bytes, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(job.id, job.visitorId, job.tool, job.optionsJson, job.secretsEncrypted, job.inputsJson, job.inputBytes, Date.now(), job.expiresAt);
}

export function findJob(id: string): JobRow | undefined {
  return getDb().prepare("SELECT * FROM jobs WHERE id = ?").get(id) as JobRow | undefined;
}

/** Atomically take the task that has waited longest. */
export function claimNextJob(worker: string): JobRow | undefined {
  const db = getDb();
  const claim = db.transaction((): JobRow | undefined => {
    const next = db.prepare("SELECT id FROM jobs WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1").get() as { id: string } | undefined;
    if (!next) {
      return undefined;
    }
    const changed = db.prepare("UPDATE jobs SET status = 'processing', started_at = ?, worker = ?, message = 'Starting' WHERE id = ? AND status = 'queued'").run(Date.now(), worker, next.id);
    return changed.changes === 1 ? (db.prepare("SELECT * FROM jobs WHERE id = ?").get(next.id) as JobRow) : undefined;
  });
  return claim.immediate();
}

export function updateJobProgress(id: string, progress: number, message: string | null): void {
  getDb().prepare("UPDATE jobs SET progress = ?, message = COALESCE(?, message) WHERE id = ? AND status = 'processing'").run(progress, message, id);
}

export function completeJob(id: string, resultJson: string, outputBytes: number): void {
  getDb()
    .prepare("UPDATE jobs SET status = 'done', progress = 1, message = 'Done', result_json = ?, output_bytes = ?, secrets_encrypted = NULL, finished_at = ? WHERE id = ?")
    .run(resultJson, outputBytes, Date.now(), id);
}

export function failJob(id: string, code: string, message: string, detail: unknown): void {
  getDb()
    .prepare("UPDATE jobs SET status = 'failed', error_code = ?, error_message = ?, error_detail_json = ?, secrets_encrypted = NULL, finished_at = ? WHERE id = ?")
    .run(code, message, JSON.stringify(detail ?? {}), Date.now(), id);
}

/** Jobs that were running when their worker disappeared. */
export function failStaleJobs(startedBefore: number, message: string): number {
  return getDb()
    .prepare("UPDATE jobs SET status = 'failed', error_code = 'INTERRUPTED', error_message = ?, secrets_encrypted = NULL, finished_at = ? WHERE status = 'processing' AND started_at <= ?")
    .run(message, Date.now(), startedBefore).changes;
}

/** How many waiting tasks will be started before this one. */
export function queuePosition(job: JobRow): number {
  const row = getDb().prepare("SELECT COUNT(*) AS ahead FROM jobs WHERE status = 'queued' AND created_at < ?").get(job.created_at) as { ahead: number };
  return row.ahead;
}

export function queueDepth(): { queued: number; processing: number } {
  const rows = getDb().prepare("SELECT status, COUNT(*) AS total FROM jobs WHERE status IN ('queued', 'processing') GROUP BY status").all() as Array<{ status: string; total: number }>;
  return {
    queued: rows.find((row) => row.status === "queued")?.total ?? 0,
    processing: rows.find((row) => row.status === "processing")?.total ?? 0,
  };
}

export function expiredJobs(limit = 500): JobRow[] {
  return getDb().prepare("SELECT * FROM jobs WHERE files_deleted_at IS NULL AND expires_at <= ? AND status IN ('done', 'failed') LIMIT ?").all(Date.now(), limit) as JobRow[];
}

export function markJobFilesDeleted(id: string): void {
  getDb().prepare("UPDATE jobs SET files_deleted_at = ? WHERE id = ? AND files_deleted_at IS NULL").run(Date.now(), id);
}

/**
 * Forget tasks and uploads once their files have been gone for ``keepMs``. Until then a
 * browser that still shows a result is told that it has expired, not that it never
 * existed. Files are never touched here.
 */
export function pruneOldRows(keepMs: number): { jobs: number; uploads: number } {
  const db = getDb();
  const cutoff = Date.now() - keepMs;
  const jobs = db.prepare("DELETE FROM jobs WHERE files_deleted_at IS NOT NULL AND files_deleted_at <= ?").run(cutoff).changes;
  const uploads = db.prepare("DELETE FROM uploads WHERE deleted_at IS NOT NULL AND deleted_at <= ?").run(cutoff).changes;
  return { jobs, uploads };
}
