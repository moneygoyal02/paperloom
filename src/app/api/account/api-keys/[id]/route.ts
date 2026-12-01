import type { NextRequest } from "next/server";

import { requireUser } from "@/server/auth";
import { revokeApiKey } from "@/server/db/records";
import { enter } from "@/server/guard";
import { ApiError, json, route } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

/** DELETE /api/account/api-keys/:id - revoke a key. */
export const DELETE = route<Context>(async (request: NextRequest, context) => {
  await enter(request, "auth");
  const identity = await requireUser(request);
  const { id } = await context.params;
  if (!revokeApiKey(id, identity.user.id)) {
    throw new ApiError(404, "NOT_FOUND", "This API key does not exist.");
  }
  return json({ revoked: true });
});
