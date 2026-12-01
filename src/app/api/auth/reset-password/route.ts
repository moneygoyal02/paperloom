import type { NextRequest } from "next/server";

import { checkNewPassword } from "@/server/auth";
import { hashPassword, hashToken } from "@/server/crypto";
import { deleteSessionsForUser, findPasswordReset, markPasswordResetUsed, updateUser } from "@/server/db/records";
import { enter } from "@/server/guard";
import { ApiError, json, readJson, route } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/auth/reset-password { token, password } */
export const POST = route(async (request: NextRequest) => {
  await enter(request, "auth");
  const body = await readJson(request, 16 * 1024);
  const token = typeof body.token === "string" ? body.token : "";
  const password = checkNewPassword(body.password);
  const reset = token ? findPasswordReset(hashToken(token)) : undefined;
  if (!reset) {
    throw new ApiError(400, "INVALID_TOKEN", "This reset link is not valid any more. Request a new one.");
  }
  updateUser(reset.user_id, { password_hash: await hashPassword(password) });
  markPasswordResetUsed(reset.id);
  // A password reset signs the account out everywhere.
  deleteSessionsForUser(reset.user_id);
  return json({ reset: true });
});
