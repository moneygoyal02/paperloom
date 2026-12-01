import type { NextRequest } from "next/server";

import { checkNewPassword, requireUser } from "@/server/auth";
import { hashPassword, verifyPassword } from "@/server/crypto";
import { deleteSessionsForUser, updateUser } from "@/server/db/records";
import { enter } from "@/server/guard";
import { ApiError, json, readJson, route } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/account/password { currentPassword, newPassword } */
export const POST = route(async (request: NextRequest) => {
  await enter(request, "auth");
  const identity = await requireUser(request);
  const body = await readJson(request, 16 * 1024);
  if (typeof body.currentPassword !== "string" || !(await verifyPassword(body.currentPassword, identity.user.password_hash))) {
    throw new ApiError(403, "INVALID_CREDENTIALS", "Your current password is not correct.");
  }
  const password = checkNewPassword(body.newPassword);
  updateUser(identity.user.id, { password_hash: await hashPassword(password) });
  // Other devices are signed out; this one stays signed in.
  deleteSessionsForUser(identity.user.id, identity.sessionId ?? undefined);
  return json({ changed: true });
});
