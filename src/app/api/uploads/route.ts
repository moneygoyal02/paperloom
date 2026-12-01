import { rm } from "node:fs/promises";
import type { NextRequest } from "next/server";

import { FILE_KINDS, kindForExtension } from "@/lib/file-kinds";
import { fileExtension } from "@/lib/format";
import { getConfig } from "@/server/config";
import { newId } from "@/server/crypto";
import { insertUpload } from "@/server/db/records";
import { enter } from "@/server/guard";
import { ApiError, json, route } from "@/server/http";
import { assertToolAllowed, assetKinds, requireTool } from "@/server/jobs";
import { maxFileBytes } from "@/server/plans";
import { sniffFile } from "@/server/sniff";
import { saveStream, uploadPath } from "@/server/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function readFileName(request: NextRequest): string {
  const raw = request.headers.get("x-file-name") ?? "";
  let name = raw;
  try {
    name = decodeURIComponent(raw);
  } catch {
    name = raw;
  }
  // Keep only the last path segment and drop control characters; the name is for display, never a path.
  name = (name.split(/[\\/]/).pop() ?? "").replace(/[\x00-\x1f\x7f]/g, "").trim();
  if (!name) {
    throw new ApiError(400, "MISSING_FILE_NAME", "The upload is missing its file name.");
  }
  return name.slice(0, 200);
}

/**
 * POST /api/uploads?tool=<slug>[&asset=<key>]
 * The request body is the raw file. The name travels in the X-File-Name header (URL-encoded).
 */
export const POST = route(async (request: NextRequest) => {
  const { identity } = await enter(request, "uploads", { createVisitor: true });
  const query = new URL(request.url).searchParams;
  const tool = requireTool(query.get("tool"));
  assertToolAllowed(tool, identity.plan);

  const assetKey = query.get("asset");
  const candidates = assetKey ? assetKinds(tool, assetKey) : tool.accepts;
  if (!candidates) {
    throw new ApiError(400, "INVALID_REQUEST", "This tool does not accept that kind of attachment.");
  }

  const name = readFileName(request);
  const extension = fileExtension(name);
  if (!kindForExtension(extension, candidates)) {
    const expected = candidates.flatMap((kind) => FILE_KINDS[kind].extensions.map((item) => `.${item}`)).join(", ");
    throw new ApiError(415, "UNSUPPORTED_FILE_TYPE", `“${name}” is not a supported file type here. Accepted: ${expected}.`);
  }

  const limit = maxFileBytes(identity.plan, assetKey ? { sizeClass: "office" } : tool);
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > limit) {
    throw new ApiError(413, "FILE_TOO_LARGE", `“${name}” is larger than the ${Math.round(limit / 1024 / 1024)} MB allowed on your plan.`, { maxBytes: limit });
  }
  if (!request.body) {
    throw new ApiError(400, "EMPTY_FILE", `“${name}” is empty.`);
  }

  const id = newId();
  const destination = uploadPath({ id, extension });
  const size = await saveStream(request.body, destination, limit);
  if (size === 0) {
    await rm(destination, { force: true });
    throw new ApiError(400, "EMPTY_FILE", `“${name}” is empty.`);
  }

  const kind = await sniffFile(destination, size, extension, candidates);
  if (!kind) {
    await rm(destination, { force: true });
    const expected = candidates.map((candidate) => FILE_KINDS[candidate].label).join(" or ");
    throw new ApiError(415, "CONTENT_MISMATCH", `“${name}” does not contain a valid ${expected}. The file may be damaged or have the wrong extension.`);
  }

  const expiresAt = Date.now() + getConfig().retentionMinutes * 60 * 1000;
  insertUpload({ id, user_id: identity.user?.id ?? null, visitor_id: identity.visitorId, name, extension, kind, size, expires_at: expiresAt });
  return json({ id, name, size, kind, expiresAt }, 201);
});
