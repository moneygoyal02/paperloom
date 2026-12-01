/** Creating jobs (validation, plan limits, quotas) and presenting them to clients. */
import { FILE_KINDS, type FileKind } from "@/lib/file-kinds";
import { nextPlan, type PlanId } from "@/lib/plans";
import { getTool } from "@/lib/tools/registry";
import type { ToolDefinition } from "@/lib/tools/types";
import { OptionError, validateOptions } from "@/lib/tools/validate";

import { ownedBy, type Identity } from "./auth";
import { getConfig } from "./config";
import { encryptSecrets, isId, newId } from "./crypto";
import { countJobsSince, findJob, findUpload, insertJob, queuePosition, type JobRow, type UploadRow } from "./db/records";
import { ApiError } from "./http";
import { getPlans, limitsFor, maxFileBytes, maxFilesFor, startOfUtcDay } from "./plans";
import { kickQueue, type StoredInput, type StoredSecrets } from "./queue";

const IMAGE_ASSET_KEY = /^img-[a-z0-9]{1,24}$/;

export function requireTool(slug: unknown): ToolDefinition {
  const tool = typeof slug === "string" ? getTool(slug) : undefined;
  if (!tool) {
    throw new ApiError(404, "UNKNOWN_TOOL", "This tool does not exist.");
  }
  return tool;
}

/** Plans can reserve tools (PRO_ONLY_TOOLS). Throws when the caller's plan does not include the tool. */
export function assertToolAllowed(tool: ToolDefinition, plan: PlanId): void {
  if (getConfig().proOnlyTools.includes(tool.slug) && (plan === "guest" || plan === "free")) {
    throw new ApiError(402, "PLAN_REQUIRED", `${tool.title} is part of the Pro plan.`, { requiredPlan: "pro" });
  }
}

function upgradeHint(plan: PlanId): string {
  const next = nextPlan(plan);
  if (!next) {
    return "";
  }
  return plan === "guest" ? " Create a free account for higher limits." : ` The ${getPlans()[next].name} plan raises this limit.`;
}

/** The kinds of file a tool accepts as an accompanying asset under the given key. */
export function assetKinds(tool: ToolDefinition, key: string): FileKind[] | null {
  for (const field of tool.fields) {
    if (field.type === "asset" && field.assetKey === key) {
      return field.kinds;
    }
  }
  if (tool.workspace.type === "editor" && tool.workspace.tools.includes("image") && IMAGE_ASSET_KEY.test(key)) {
    return ["image"];
  }
  return null;
}

function loadOwnedUpload(id: unknown, identity: Identity): UploadRow {
  const upload = isId(id) ? findUpload(id) : undefined;
  if (!upload || !ownedBy(upload, identity.owner)) {
    throw new ApiError(404, "FILE_NOT_FOUND", "One of the files could not be found. Please upload it again.");
  }
  if (upload.deleted_at || upload.expires_at <= Date.now()) {
    throw new ApiError(410, "FILE_EXPIRED", `“${upload.name}” has expired and was deleted. Please upload it again.`);
  }
  return upload;
}

export function createJob(identity: Identity, ip: string, body: Record<string, unknown>): JobRow {
  const config = getConfig();
  const tool = requireTool(body.tool);
  const plan = identity.plan;
  assertToolAllowed(tool, plan);

  const limits = limitsFor(plan);
  const usedToday = countJobsSince(identity.owner, ip, startOfUtcDay());
  if (usedToday >= limits.dailyTasks) {
    throw new ApiError(429, "DAILY_LIMIT_REACHED", `You have used all ${limits.dailyTasks} tasks included in your plan for today.${upgradeHint(plan)}`, {
      limit: limits.dailyTasks,
      plan,
      nextPlan: nextPlan(plan),
    });
  }

  const requested = Array.isArray(body.files) ? body.files : [];
  if (requested.length < tool.minFiles) {
    const needed = tool.minFiles === 1 ? "a file" : `${tool.minFiles} files`;
    throw new ApiError(400, "MISSING_FILES", `${tool.title} needs ${needed}.`);
  }
  const maxFiles = maxFilesFor(plan, tool);
  if (requested.length > maxFiles) {
    const raised = maxFiles < tool.maxFiles ? upgradeHint(plan) : "";
    throw new ApiError(400, "TOO_MANY_FILES", `${tool.title} accepts up to ${maxFiles} file${maxFiles === 1 ? "" : "s"} per task on your plan.${raised}`, { maxFiles, plan });
  }

  const inputs: StoredInput[] = [];
  const filePasswords: Record<string, string> = {};
  const sizeLimit = maxFileBytes(plan, tool);
  let inputBytes = 0;
  for (const entry of requested) {
    const reference = (typeof entry === "string" ? { id: entry } : (entry ?? {})) as { id?: unknown; password?: unknown };
    const upload = loadOwnedUpload(reference.id, identity);
    if (!tool.accepts.includes(upload.kind as FileKind)) {
      const expected = tool.accepts.map((kind) => FILE_KINDS[kind].label).join(" or ");
      throw new ApiError(400, "WRONG_FILE_TYPE", `“${upload.name}” is not a ${expected} file.`);
    }
    if (upload.size > sizeLimit) {
      throw new ApiError(413, "FILE_TOO_LARGE", `“${upload.name}” is larger than the ${Math.round(sizeLimit / 1024 / 1024)} MB allowed on your plan.${upgradeHint(plan)}`);
    }
    if (typeof reference.password === "string" && reference.password) {
      if (reference.password.length > 200) {
        throw new ApiError(400, "INVALID_OPTIONS", "A file password is too long.");
      }
      filePasswords[upload.id] = reference.password;
    }
    inputs.push({ uploadId: upload.id, extension: upload.extension, name: upload.name, kind: upload.kind, size: upload.size, role: "main", key: null });
    inputBytes += upload.size;
  }

  const assetKeys: string[] = [];
  const assets = typeof body.assets === "object" && body.assets !== null && !Array.isArray(body.assets) ? (body.assets as Record<string, unknown>) : {};
  if (Object.keys(assets).length > 200) {
    throw new ApiError(400, "TOO_MANY_FILES", "Too many attached files.");
  }
  for (const [key, uploadId] of Object.entries(assets)) {
    const kinds = assetKinds(tool, key);
    if (!kinds) {
      throw new ApiError(400, "INVALID_OPTIONS", `This tool does not accept an attached file named “${key}”.`);
    }
    const upload = loadOwnedUpload(uploadId, identity);
    if (!kinds.includes(upload.kind as FileKind)) {
      throw new ApiError(400, "WRONG_FILE_TYPE", `“${upload.name}” is not a ${kinds.map((kind) => FILE_KINDS[kind].label).join(" or ")} file.`);
    }
    inputs.push({ uploadId: upload.id, extension: upload.extension, name: upload.name, kind: upload.kind, size: upload.size, role: "asset", key });
    inputBytes += upload.size;
    assetKeys.push(key);
  }

  let validated;
  try {
    validated = validateOptions(tool, body.options, { fileCount: requested.length, assetKeys });
  } catch (error) {
    if (error instanceof OptionError) {
      throw new ApiError(400, "INVALID_OPTIONS", error.message);
    }
    throw error;
  }

  const secrets: StoredSecrets = {};
  if (Object.keys(validated.secrets).length) {
    secrets.fields = validated.secrets;
  }
  if (Object.keys(filePasswords).length) {
    secrets.filePasswords = filePasswords;
  }
  if (needsFullOptions(validated.options)) {
    secrets.fullOptions = validated.options;
  }
  const id = newId();
  insertJob({
    id,
    userId: identity.user?.id ?? null,
    visitorId: identity.visitorId,
    ip,
    tool: tool.slug,
    priority: limits.priority,
    optionsJson: JSON.stringify(summarizeOptions(validated.options)),
    secretsEncrypted: encryptSecrets({ ...secrets }),
    inputsJson: JSON.stringify(inputs),
    inputBytes,
    expiresAt: Date.now() + config.retentionMinutes * 60 * 1000,
  });
  kickQueue();
  return findJobOrThrow(id);
}

/**
 * Options are kept in the history, so bulky or private payloads (inline signature
 * images, pasted HTML, form answers) are not stored there in clear text. The full
 * options travel with the encrypted secrets instead and vanish when the job ends.
 */
function needsFullOptions(options: Record<string, unknown>): boolean {
  return "elements" in options || "values" in options || "source" in options || "terms" in options;
}

function summarizeOptions(options: Record<string, unknown>): Record<string, unknown> {
  if (!needsFullOptions(options)) {
    return options;
  }
  const summary: Record<string, unknown> = { ...options };
  if (Array.isArray(options.elements)) {
    summary.elements = { count: options.elements.length };
  }
  if (options.values && typeof options.values === "object") {
    summary.values = { count: Object.keys(options.values as object).length };
  }
  if (options.source && typeof options.source === "object") {
    const source = options.source as Record<string, unknown>;
    summary.source = source.type === "url" ? { type: "url", url: source.url } : { type: source.type };
  }
  if (Array.isArray(options.terms)) {
    summary.terms = { count: options.terms.length };
  }
  return summary;
}

function findJobOrThrow(id: string): JobRow {
  const job = findJob(id);
  if (!job) {
    throw new ApiError(500, "INTERNAL", "The task could not be created.");
  }
  return job;
}

export function loadOwnedJob(id: unknown, identity: Identity): JobRow {
  const job = isId(id) ? findJob(id) : undefined;
  if (!job || !ownedBy(job, identity.owner)) {
    throw new ApiError(404, "NOT_FOUND", "This task does not exist or belongs to someone else.");
  }
  return job;
}

export interface PublicOutput {
  index: number;
  name: string;
  size: number;
  mime: string;
  url: string;
  [extra: string]: unknown;
}

export function serializeJob(job: JobRow) {
  const filesAvailable = job.status === "done" && !job.files_deleted_at && job.expires_at > Date.now();
  let result: { outputs: PublicOutput[]; stats: Record<string, unknown>; notes: string[]; downloadUrl: string | null } | null = null;
  if (job.status === "done" && job.result_json) {
    const stored = JSON.parse(job.result_json) as { outputs: Array<Record<string, unknown>>; stats: Record<string, unknown>; notes: string[] };
    result = {
      outputs: stored.outputs.map((output, index) => {
        const { file: _file, ...rest } = output;
        return { ...rest, index, name: String(output.name), size: Number(output.size), mime: String(output.mime), url: `/api/jobs/${job.id}/files/${index}` };
      }),
      stats: stored.stats ?? {},
      notes: stored.notes ?? [],
      downloadUrl: filesAvailable ? `/api/jobs/${job.id}/download` : null,
    };
  }
  const inputs = (JSON.parse(job.inputs_json) as StoredInput[]).filter((input) => input.role === "main").map((input) => ({ name: input.name, size: input.size, kind: input.kind }));
  return {
    id: job.id,
    tool: job.tool,
    status: job.status,
    progress: job.status === "done" ? 1 : job.progress,
    message: job.message,
    queuePosition: job.status === "queued" ? queuePosition(job) : null,
    inputs,
    createdAt: job.created_at,
    startedAt: job.started_at,
    finishedAt: job.finished_at,
    expiresAt: job.expires_at,
    filesAvailable,
    result,
    error: job.status === "failed" ? { code: job.error_code ?? "INTERNAL", message: job.error_message ?? "Processing failed.", detail: job.error_detail_json ? JSON.parse(job.error_detail_json) : {} } : null,
  };
}
