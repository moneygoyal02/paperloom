import type { NextRequest } from "next/server";

import { endSession, normalizeEmail, publicUser, requireUser } from "@/server/auth";
import { verifyPassword } from "@/server/crypto";
import { deleteJobsForUser, deleteUser, findUserByEmail, findUserById, listActiveJobsForUser, listSessions } from "@/server/db/records";
import { updateUser } from "@/server/db/records";
import { enter } from "@/server/guard";
import { ApiError, json, readJson, route } from "@/server/http";
import { effectivePlan } from "@/server/plans";
import { removeJobFiles } from "@/server/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/account - profile and active sessions. */
export const GET = route(async (request: NextRequest) => {
  await enter(request, "read");
  const identity = await requireUser(request);
  const sessions = listSessions(identity.user.id).map((session) => ({
    id: session.id,
    current: session.id === identity.sessionId,
    createdAt: session.created_at,
    lastSeenAt: session.last_seen_at,
    userAgent: session.user_agent,
  }));
  return json({ user: publicUser(identity.user, identity.plan), sessions });
});

/** PATCH /api/account { name?, email?, currentPassword? } - changing the e-mail needs the current password. */
export const PATCH = route(async (request: NextRequest) => {
  await enter(request, "auth");
  const identity = await requireUser(request);
  const body = await readJson(request, 16 * 1024);
  const changes: { name?: string; email?: string } = {};
  if (typeof body.name === "string") {
    changes.name = body.name.trim().slice(0, 80);
  }
  if (typeof body.email === "string" && body.email.trim().toLowerCase() !== identity.user.email) {
    const email = normalizeEmail(body.email);
    if (typeof body.currentPassword !== "string" || !(await verifyPassword(body.currentPassword, identity.user.password_hash))) {
      throw new ApiError(403, "INVALID_CREDENTIALS", "Enter your current password to change the e-mail address.");
    }
    if (findUserByEmail(email)) {
      throw new ApiError(409, "EMAIL_IN_USE", "Another account already uses this e-mail address.");
    }
    changes.email = email;
  }
  updateUser(identity.user.id, changes);
  const user = findUserById(identity.user.id)!;
  return json({ user: publicUser(user, effectivePlan(user)) });
});

/** DELETE /api/account { password } - delete the account, its history and its files. */
export const DELETE = route(async (request: NextRequest) => {
  await enter(request, "auth");
  const identity = await requireUser(request);
  const body = await readJson(request, 16 * 1024);
  if (typeof body.password !== "string" || !(await verifyPassword(body.password, identity.user.password_hash))) {
    throw new ApiError(403, "INVALID_CREDENTIALS", "The password is not correct.");
  }
  if (identity.user.plan_source === "stripe" && identity.user.subscription_status && !["canceled", "incomplete_expired"].includes(identity.user.subscription_status)) {
    throw new ApiError(409, "ACTIVE_SUBSCRIPTION", "Cancel your subscription before deleting the account.");
  }
  for (const job of listActiveJobsForUser(identity.user.id)) {
    await removeJobFiles(job);
  }
  deleteJobsForUser(identity.user.id);
  deleteUser(identity.user.id);
  await endSession();
  return json({ deleted: true });
});
