import type { NextRequest } from "next/server";

import { publicUser, startSession } from "@/server/auth";
import { hashPassword, verifyPassword } from "@/server/crypto";
import { findUserByEmail, updateUser } from "@/server/db/records";
import { enter } from "@/server/guard";
import { ApiError, json, rateLimit, readJson, route } from "@/server/http";
import { effectivePlan } from "@/server/plans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Used to spend the same time on unknown addresses as on known ones.
let decoyHash: Promise<string> | null = null;

/** POST /api/auth/login { email, password } */
export const POST = route(async (request: NextRequest) => {
  await enter(request, "auth");
  const body = await readJson(request, 16 * 1024);
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || !password || password.length > 200) {
    throw new ApiError(400, "INVALID_REQUEST", "Enter your e-mail address and password.");
  }
  // Slow down guessing against a single account, whatever address the attempts come from.
  rateLimit("login-account", email, 10, 15 * 60_000);

  const user = findUserByEmail(email);
  if (!user) {
    decoyHash ??= hashPassword("decoy-password-for-timing");
    await verifyPassword(password, await decoyHash);
    throw new ApiError(401, "INVALID_CREDENTIALS", "The e-mail address or password is not correct.");
  }
  if (!(await verifyPassword(password, user.password_hash))) {
    throw new ApiError(401, "INVALID_CREDENTIALS", "The e-mail address or password is not correct.");
  }
  updateUser(user.id, { last_login_at: Date.now() });
  await startSession(user.id, request);
  return json({ user: publicUser(user, effectivePlan(user)) });
});
