import type { NextRequest } from "next/server";

import { checkNewPassword, normalizeEmail, publicUser, startSession } from "@/server/auth";
import { getConfig } from "@/server/config";
import { hashPassword, newId } from "@/server/crypto";
import { findUserByEmail, findUserById, insertUser } from "@/server/db/records";
import { enter } from "@/server/guard";
import { ApiError, json, readJson, route } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/auth/register { email, password, name? } */
export const POST = route(async (request: NextRequest) => {
  await enter(request, "auth");
  if (!getConfig().allowRegistration) {
    throw new ApiError(403, "REGISTRATION_CLOSED", "New accounts cannot be created on this server.");
  }
  const body = await readJson(request, 16 * 1024);
  const email = normalizeEmail(body.email);
  const password = checkNewPassword(body.password);
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 80) : "";
  if (findUserByEmail(email)) {
    throw new ApiError(409, "EMAIL_IN_USE", "An account with this e-mail address already exists. Log in instead.");
  }
  const id = newId();
  insertUser({ id, email, name, passwordHash: await hashPassword(password) });
  await startSession(id, request);
  const user = findUserById(id)!;
  return json({ user: publicUser(user, user.plan) }, 201);
});
