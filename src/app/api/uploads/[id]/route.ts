import type { NextRequest } from "next/server";

import { ownedBy } from "@/server/auth";
import { isId } from "@/server/crypto";
import { findUpload } from "@/server/db/records";
import { enter } from "@/server/guard";
import { ApiError, json, route } from "@/server/http";
import { removeUploadFile } from "@/server/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

/** DELETE /api/uploads/:id - remove an uploaded file right away. */
export const DELETE = route<Context>(async (request: NextRequest, context) => {
  const { identity } = await enter(request, "read");
  const { id } = await context.params;
  const upload = isId(id) ? findUpload(id) : undefined;
  if (!upload || !ownedBy(upload, identity.owner)) {
    throw new ApiError(404, "NOT_FOUND", "This file does not exist or belongs to someone else.");
  }
  if (!upload.deleted_at) {
    await removeUploadFile(upload);
  }
  return json({ deleted: true });
});
