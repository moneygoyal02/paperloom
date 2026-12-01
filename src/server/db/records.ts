/** Row types and every SQL statement the application runs. */
import type { PlanId } from "@/lib/plans";

import { getDb } from "./index";

// --------------------------------------------------------------------------- users

export interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  plan: Exclude<PlanId, "guest">;
  plan_source: "default" | "manual" | "stripe";
  plan_interval: "month" | "year" | null;
  plan_renews_at: number | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  subscription_status: string | null;
  created_at: number;
  updated_at: number;
  last_login_at: number | null;
}

export function insertUser(user: { id: string; email: string; name: string; passwordHash: string }): void {
  const now = Date.now();
  getDb()
    .prepare("INSERT INTO users (id, email, name, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(user.id, user.email, user.name, user.passwordHash, now, now);
}

export function findUserByEmail(email: string): UserRow | undefined {
  return getDb().prepare("SELECT * FROM users WHERE email = ? COLLATE NOCASE").get(email) as UserRow | undefined;
}

export function findUserById(id: string): UserRow | undefined {
  return getDb().prepare("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined;
}

export function findUserByStripeCustomer(customerId: string): UserRow | undefined {
  return getDb().prepare("SELECT * FROM users WHERE stripe_customer_id = ?").get(customerId) as UserRow | undefined;
}

const USER_COLUMNS = new Set([
  "email",
  "name",
  "password_hash",
  "plan",
  "plan_source",
  "plan_interval",
  "plan_renews_at",
  "stripe_customer_id",
  "stripe_subscription_id",
  "subscription_status",
  "last_login_at",
]);

export function updateUser(id: string, changes: Partial<Omit<UserRow, "id" | "created_at" | "updated_at">>): void {
  const entries = Object.entries(changes).filter(([column]) => USER_COLUMNS.has(column));
  if (entries.length === 0) {
    return;
  }
  const assignments = entries.map(([column]) => `${column} = ?`).join(", ");
  getDb()
    .prepare(`UPDATE users SET ${assignments}, updated_at = ? WHERE id = ?`)
    .run(...entries.map(([, value]) => value), Date.now(), id);
}

export function deleteUser(id: string): void {
  getDb().prepare("DELETE FROM users WHERE id = ?").run(id);
}

// --------------------------------------------------------------------------- sessions

export interface SessionRow {
  id: string;
  token_hash: string;
  user_id: string;
  created_at: number;
  expires_at: number;
  last_seen_at: number;
  user_agent: string | null;
  ip: string | null;
}

export function insertSession(session: { id: string; tokenHash: string; userId: string; expiresAt: number; userAgent: string | null; ip: string | null }): void {
  const now = Date.now();
  getDb()
    .prepare("INSERT INTO sessions (id, token_hash, user_id, created_at, expires_at, last_seen_at, user_agent, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(session.id, session.tokenHash, session.userId, now, session.expiresAt, now, session.userAgent, session.ip);
}

export function findSession(tokenHash: string): SessionRow | undefined {
  return getDb().prepare("SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?").get(tokenHash, Date.now()) as SessionRow | undefined;
}

export function touchSession(id: string): void {
  getDb().prepare("UPDATE sessions SET last_seen_at = ? WHERE id = ?").run(Date.now(), id);
}

export function deleteSessionByToken(tokenHash: string): void {
  getDb().prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
}

export function deleteSessionsForUser(userId: string, exceptId?: string): void {
  getDb()
    .prepare("DELETE FROM sessions WHERE user_id = ? AND id != ?")
    .run(userId, exceptId ?? "");
}

export function listSessions(userId: string): SessionRow[] {
  return getDb().prepare("SELECT * FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC").all(userId, Date.now()) as SessionRow[];
}

// --------------------------------------------------------------------------- password resets

export interface PasswordResetRow {
  id: string;
  token_hash: string;
  user_id: string;
  created_at: number;
  expires_at: number;
  used_at: number | null;
}

export function insertPasswordReset(reset: { id: string; tokenHash: string; userId: string; expiresAt: number }): void {
  const db = getDb();
  db.prepare("DELETE FROM password_resets WHERE user_id = ?").run(reset.userId);
  db.prepare("INSERT INTO password_resets (id, token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)").run(reset.id, reset.tokenHash, reset.userId, Date.now(), reset.expiresAt);
}

export function findPasswordReset(tokenHash: string): PasswordResetRow | undefined {
  return getDb().prepare("SELECT * FROM password_resets WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?").get(tokenHash, Date.now()) as PasswordResetRow | undefined;
}

export function markPasswordResetUsed(id: string): void {
  getDb().prepare("UPDATE password_resets SET used_at = ? WHERE id = ?").run(Date.now(), id);
}

// --------------------------------------------------------------------------- uploads

export interface UploadRow {
  id: string;
  user_id: string | null;
  visitor_id: string | null;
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
    .prepare("INSERT INTO uploads (id, user_id, visitor_id, name, extension, kind, size, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(upload.id, upload.user_id, upload.visitor_id, upload.name, upload.extension, upload.kind, upload.size, Date.now(), upload.expires_at);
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
  user_id: string | null;
  visitor_id: string | null;
  ip: string | null;
  tool: string;
  status: JobStatus;
  priority: number;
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
  userId: string | null;
  visitorId: string | null;
  ip: string | null;
  tool: string;
  priority: number;
  optionsJson: string;
  secretsEncrypted: string | null;
  inputsJson: string;
  inputBytes: number;
  expiresAt: number;
}

export function insertJob(job: NewJob): void {
  getDb()
    .prepare(
      `INSERT INTO jobs (id, user_id, visitor_id, ip, tool, priority, options_json, secrets_encrypted, inputs_json, input_bytes, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(job.id, job.userId, job.visitorId, job.ip, job.tool, job.priority, job.optionsJson, job.secretsEncrypted, job.inputsJson, job.inputBytes, Date.now(), job.expiresAt);
}

export function findJob(id: string): JobRow | undefined {
  return getDb().prepare("SELECT * FROM jobs WHERE id = ?").get(id) as JobRow | undefined;
}

/** Atomically take the best waiting job: highest priority first, then oldest. */
export function claimNextJob(worker: string): JobRow | undefined {
  const db = getDb();
  const claim = db.transaction((): JobRow | undefined => {
    const next = db.prepare("SELECT id FROM jobs WHERE status = 'queued' ORDER BY priority DESC, created_at ASC LIMIT 1").get() as { id: string } | undefined;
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

export function queuePosition(job: JobRow): number {
  const row = getDb()
    .prepare("SELECT COUNT(*) AS ahead FROM jobs WHERE status = 'queued' AND (priority > ? OR (priority = ? AND created_at < ?))")
    .get(job.priority, job.priority, job.created_at) as { ahead: number };
  return row.ahead;
}

export function queueDepth(): { queued: number; processing: number } {
  const rows = getDb().prepare("SELECT status, COUNT(*) AS total FROM jobs WHERE status IN ('queued', 'processing') GROUP BY status").all() as Array<{ status: string; total: number }>;
  return {
    queued: rows.find((row) => row.status === "queued")?.total ?? 0,
    processing: rows.find((row) => row.status === "processing")?.total ?? 0,
  };
}

export interface Owner {
  userId: string | null;
  visitorId: string | null;
}

/** Tasks started since ``since`` by this owner. Guests are also counted by address so clearing cookies does not reset the quota. */
export function countJobsSince(owner: Owner, ip: string | null, since: number): number {
  const db = getDb();
  if (owner.userId) {
    return (db.prepare("SELECT COUNT(*) AS total FROM jobs WHERE user_id = ? AND created_at >= ?").get(owner.userId, since) as { total: number }).total;
  }
  const byVisitor = owner.visitorId
    ? (db.prepare("SELECT COUNT(*) AS total FROM jobs WHERE visitor_id = ? AND user_id IS NULL AND created_at >= ?").get(owner.visitorId, since) as { total: number }).total
    : 0;
  const byAddress = ip ? (db.prepare("SELECT COUNT(*) AS total FROM jobs WHERE ip = ? AND user_id IS NULL AND created_at >= ?").get(ip, since) as { total: number }).total : 0;
  return Math.max(byVisitor, byAddress);
}

export function listJobsForUser(userId: string, limit: number, offset: number): JobRow[] {
  return getDb().prepare("SELECT * FROM jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?").all(userId, limit, offset) as JobRow[];
}

export function listJobsForVisitor(visitorId: string, limit: number): JobRow[] {
  return getDb().prepare("SELECT * FROM jobs WHERE visitor_id = ? AND user_id IS NULL ORDER BY created_at DESC LIMIT ?").all(visitorId, limit) as JobRow[];
}

export function countJobsForUser(userId: string): number {
  return (getDb().prepare("SELECT COUNT(*) AS total FROM jobs WHERE user_id = ?").get(userId) as { total: number }).total;
}

export function expiredJobs(limit = 500): JobRow[] {
  return getDb().prepare("SELECT * FROM jobs WHERE files_deleted_at IS NULL AND expires_at <= ? AND status IN ('done', 'failed') LIMIT ?").all(Date.now(), limit) as JobRow[];
}

export function markJobFilesDeleted(id: string): void {
  getDb().prepare("UPDATE jobs SET files_deleted_at = ? WHERE id = ? AND files_deleted_at IS NULL").run(Date.now(), id);
}

/** Remove the history of a user who is deleting their account (files are removed separately). */
export function listActiveJobsForUser(userId: string): JobRow[] {
  return getDb().prepare("SELECT * FROM jobs WHERE user_id = ? AND files_deleted_at IS NULL").all(userId) as JobRow[];
}

export function deleteJobsForUser(userId: string): void {
  getDb().prepare("DELETE FROM jobs WHERE user_id = ?").run(userId);
}

// --------------------------------------------------------------------------- API keys

export interface ApiKeyRow {
  id: string;
  user_id: string;
  name: string;
  prefix: string;
  key_hash: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

export function insertApiKey(key: { id: string; userId: string; name: string; prefix: string; keyHash: string }): void {
  getDb().prepare("INSERT INTO api_keys (id, user_id, name, prefix, key_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(key.id, key.userId, key.name, key.prefix, key.keyHash, Date.now());
}

export function findApiKey(keyHash: string): ApiKeyRow | undefined {
  return getDb().prepare("SELECT * FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL").get(keyHash) as ApiKeyRow | undefined;
}

export function touchApiKey(id: string): void {
  getDb().prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").run(Date.now(), id);
}

export function listApiKeys(userId: string): ApiKeyRow[] {
  return getDb().prepare("SELECT * FROM api_keys WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC").all(userId) as ApiKeyRow[];
}

export function revokeApiKey(id: string, userId: string): boolean {
  return getDb().prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL").run(Date.now(), id, userId).changes === 1;
}

// --------------------------------------------------------------------------- teams

export interface TeamRow {
  id: string;
  owner_id: string;
  name: string;
  created_at: number;
}

export interface TeamMemberView {
  user_id: string;
  email: string;
  name: string;
  role: string;
  created_at: number;
}

export function findTeamByOwner(ownerId: string): TeamRow | undefined {
  return getDb().prepare("SELECT * FROM teams WHERE owner_id = ?").get(ownerId) as TeamRow | undefined;
}

export function insertTeam(team: { id: string; ownerId: string; name: string }): void {
  getDb().prepare("INSERT INTO teams (id, owner_id, name, created_at) VALUES (?, ?, ?, ?)").run(team.id, team.ownerId, team.name, Date.now());
}

/** The team a user belongs to as a member, with its owner. */
export function findMembership(userId: string): { team_id: string; owner_id: string; team_name: string } | undefined {
  return getDb()
    .prepare("SELECT teams.id AS team_id, teams.owner_id AS owner_id, teams.name AS team_name FROM team_members JOIN teams ON teams.id = team_members.team_id WHERE team_members.user_id = ?")
    .get(userId) as { team_id: string; owner_id: string; team_name: string } | undefined;
}

export function listTeamMembers(teamId: string): TeamMemberView[] {
  return getDb()
    .prepare("SELECT users.id AS user_id, users.email, users.name, team_members.role, team_members.created_at FROM team_members JOIN users ON users.id = team_members.user_id WHERE team_members.team_id = ? ORDER BY team_members.created_at")
    .all(teamId) as TeamMemberView[];
}

export function addTeamMember(teamId: string, userId: string): void {
  getDb().prepare("INSERT INTO team_members (team_id, user_id, created_at) VALUES (?, ?, ?)").run(teamId, userId, Date.now());
}

export function removeTeamMember(teamId: string, userId: string): boolean {
  return getDb().prepare("DELETE FROM team_members WHERE team_id = ? AND user_id = ?").run(teamId, userId).changes === 1;
}

// --------------------------------------------------------------------------- billing events

/** Returns false when the event was already recorded (a webhook retry). */
export function recordBillingEvent(id: string, type: string): boolean {
  return getDb().prepare("INSERT OR IGNORE INTO billing_events (id, type, created_at) VALUES (?, ?, ?)").run(id, type, Date.now()).changes === 1;
}

/**
 * Keep the database small: forget anonymous tasks and upload records once their
 * files are gone (two days are kept for the daily quota), and trim account history
 * to the configured number of days. Files are never touched here.
 */
export function pruneOldRows(historyDays: number): { jobs: number; uploads: number } {
  const db = getDb();
  const now = Date.now();
  const guestCutoff = now - 2 * 24 * 60 * 60 * 1000;
  const historyCutoff = now - historyDays * 24 * 60 * 60 * 1000;
  const guestJobs = db.prepare("DELETE FROM jobs WHERE user_id IS NULL AND files_deleted_at IS NOT NULL AND files_deleted_at <= ?").run(guestCutoff).changes;
  const userJobs = db.prepare("DELETE FROM jobs WHERE user_id IS NOT NULL AND files_deleted_at IS NOT NULL AND created_at <= ?").run(historyCutoff).changes;
  const uploads = db.prepare("DELETE FROM uploads WHERE deleted_at IS NOT NULL AND deleted_at <= ?").run(guestCutoff).changes;
  db.prepare("DELETE FROM billing_events WHERE created_at <= ?").run(now - 90 * 24 * 60 * 60 * 1000);
  return { jobs: guestJobs + userJobs, uploads };
}

export function pruneExpiredAuthRows(): void {
  const db = getDb();
  const now = Date.now();
  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);
  db.prepare("DELETE FROM password_resets WHERE expires_at <= ?").run(now);
}
