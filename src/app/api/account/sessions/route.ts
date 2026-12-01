import type { NextRequest } from "next/server";

import { requireUser } from "@/server/auth";
import { deleteSessionsForUser, listSessions } from "@/server/db/records";
import { enter } from "@/server/guard";
import { ApiError, json, route } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** DELETE /api/account/sessions - sign out every other device; the current session stays. */
export const DELETE = route(async (request: NextRequest) => {
  await enter(request, "auth");
  const identity = await requireUser(request);
  if (!identity.sessionId) {
    throw new ApiError(403, "FORBIDDEN", "Sessions can only be managed from a browser session.");
  }
  const before = listSessions(identity.user.id).length;
  deleteSessionsForUser(identity.user.id, identity.sessionId);
  return json({ signedOut: Math.max(0, before - 1) });
});
