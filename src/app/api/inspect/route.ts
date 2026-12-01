import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import type { NextRequest } from "next/server";

import { REDACTION_PATTERNS } from "@/lib/tools/validate";
import { ownedBy } from "@/server/auth";
import { isId, newId } from "@/server/crypto";
import { findUpload } from "@/server/db/records";
import { EngineFailure, runEngineInspection } from "@/server/engine";
import { enter } from "@/server/guard";
import { ApiError, json, readJson, route } from "@/server/http";
import { jobDirectory, uploadPath } from "@/server/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ACTIONS = new Set(["info", "form-fields", "search"]);

/**
 * POST /api/inspect
 * { "uploadId": "...", "password": "optional", "action": "info" | "form-fields" | "search", "terms": [...], "patterns": [...] }
 * Answers questions about an uploaded PDF before a task is started.
 */
export const POST = route(async (request: NextRequest) => {
  const { identity } = await enter(request, "jobs");
  const body = await readJson(request, 64 * 1024);
  const action = String(body.action ?? "");
  if (!ACTIONS.has(action)) {
    throw new ApiError(400, "INVALID_REQUEST", "Unknown inspection.");
  }
  const upload = isId(body.uploadId) ? findUpload(body.uploadId) : undefined;
  if (!upload || !ownedBy(upload, identity.owner) || upload.deleted_at || upload.expires_at <= Date.now()) {
    throw new ApiError(404, "FILE_NOT_FOUND", "This file could not be found. Please upload it again.");
  }
  if (upload.kind !== "pdf") {
    throw new ApiError(400, "WRONG_FILE_TYPE", "Only PDF files can be inspected.");
  }

  const options: Record<string, unknown> = {};
  if (action === "search") {
    const terms = Array.isArray(body.terms) ? body.terms.filter((term): term is string => typeof term === "string" && term.trim().length >= 2).slice(0, 50) : [];
    const patterns = Array.isArray(body.patterns) ? body.patterns.filter((name): name is string => (REDACTION_PATTERNS as readonly string[]).includes(String(name))) : [];
    if (terms.some((term) => term.length > 200)) {
      throw new ApiError(400, "INVALID_REQUEST", "A search phrase is too long.");
    }
    if (terms.length === 0 && patterns.length === 0) {
      throw new ApiError(400, "INVALID_REQUEST", "Type at least two characters to search for, or choose a pattern.");
    }
    options.terms = terms;
    options.patterns = patterns;
  }

  const scratch = path.join(path.dirname(jobDirectory(newId())), `inspect-${newId()}`);
  await mkdir(scratch, { recursive: true });
  try {
    const data = await runEngineInspection({
      inspect: action,
      inputs: [{ path: uploadPath(upload), name: upload.name, kind: upload.kind, role: "main", password: typeof body.password === "string" && body.password ? body.password.slice(0, 200) : null }],
      options,
      outputDir: scratch,
    });
    return json(data);
  } catch (error) {
    if (error instanceof EngineFailure) {
      const status = error.code === "PASSWORD_REQUIRED" || error.code === "WRONG_PASSWORD" ? 422 : error.code === "TIMEOUT" ? 504 : 400;
      throw new ApiError(status, error.code, error.message, error.detail);
    }
    throw error;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
