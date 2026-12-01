/** Who is making this request: a signed-in user, an API key holder or an anonymous visitor. */
import { cookies } from "next/headers";
import type { NextRequest } from "next/server";

import type { PlanId } from "@/lib/plans";

import { getConfig } from "./config";
import { hashToken, newId, newToken } from "./crypto";
import { deleteSessionByToken, findApiKey, findSession, findUserById, insertSession, touchApiKey, touchSession, type Owner, type UserRow } from "./db/records";
import { ApiError, clientIp } from "./http";
import { effectivePlan, limitsFor } from "./plans";

export const SESSION_COOKIE = "pl_session";
export const VISITOR_COOKIE = "pl_visitor";
const SESSION_DAYS = 30;
const VISITOR_DAYS = 365;

export interface Identity {
  user: UserRow | null;
  /** Session row id when signed in with a cookie. */
  sessionId: string | null;
  visitorId: string | null;
  viaApiKey: boolean;
  plan: PlanId;
  owner: Owner;
}

function cookieOptions(maxAgeDays: number) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: getConfig().appUrl.startsWith("https://"),
    path: "/",
    maxAge: maxAgeDays * 24 * 60 * 60,
  };
}

/**
 * Resolve the caller. With ``createVisitor`` an anonymous caller is given a
 * visitor cookie so their uploads and results stay private to their browser.
 */
export async function getIdentity(request: NextRequest | null, options: { createVisitor?: boolean } = {}): Promise<Identity> {
  const jar = await cookies();

  const authorization = request?.headers.get("authorization") ?? "";
  if (authorization.startsWith("Bearer ")) {
    const key = findApiKey(hashToken(authorization.slice(7).trim()));
    const user = key ? findUserById(key.user_id) : undefined;
    if (!key || !user) {
      throw new ApiError(401, "INVALID_API_KEY", "The API key is not valid or has been revoked.");
    }
    const plan = effectivePlan(user);
    if (!limitsFor(plan).apiAccess) {
      throw new ApiError(403, "API_ACCESS_REQUIRED", "API access is part of the Business plan.");
    }
    touchApiKey(key.id);
    return { user, sessionId: null, visitorId: null, viaApiKey: true, plan, owner: { userId: user.id, visitorId: null } };
  }

  let user: UserRow | null = null;
  let sessionId: string | null = null;
  const sessionToken = jar.get(SESSION_COOKIE)?.value;
  if (sessionToken) {
    const session = findSession(hashToken(sessionToken));
    const found = session ? findUserById(session.user_id) : undefined;
    if (session && found) {
      user = found;
      sessionId = session.id;
      if (Date.now() - session.last_seen_at > 5 * 60 * 1000) {
        touchSession(session.id);
      }
    }
  }

  let visitorId = jar.get(VISITOR_COOKIE)?.value ?? null;
  if (visitorId && !/^[a-f0-9]{32}$/.test(visitorId)) {
    visitorId = null;
  }
  if (!visitorId && options.createVisitor) {
    visitorId = newId();
    jar.set(VISITOR_COOKIE, visitorId, cookieOptions(VISITOR_DAYS));
  }
  return { user, sessionId, visitorId, viaApiKey: false, plan: effectivePlan(user), owner: { userId: user?.id ?? null, visitorId } };
}

export async function requireUser(request: NextRequest | null): Promise<Identity & { user: UserRow }> {
  const identity = await getIdentity(request);
  if (!identity.user) {
    throw new ApiError(401, "SIGN_IN_REQUIRED", "Please log in to continue.");
  }
  return identity as Identity & { user: UserRow };
}

export async function startSession(userId: string, request: NextRequest): Promise<void> {
  const token = newToken();
  insertSession({
    id: newId(),
    tokenHash: hashToken(token),
    userId,
    expiresAt: Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000,
    userAgent: (request.headers.get("user-agent") ?? "").slice(0, 300) || null,
    ip: clientIp(request),
  });
  (await cookies()).set(SESSION_COOKIE, token, cookieOptions(SESSION_DAYS));
}

export async function endSession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) {
    deleteSessionByToken(hashToken(token));
  }
  jar.set(SESSION_COOKIE, "", { ...cookieOptions(0), maxAge: 0 });
}

/** True when the row belongs to the caller: same account, or same anonymous browser. */
export function ownedBy(row: { user_id: string | null; visitor_id: string | null }, owner: Owner): boolean {
  if (row.user_id) {
    return row.user_id === owner.userId;
  }
  return Boolean(row.visitor_id) && row.visitor_id === owner.visitorId;
}

export function publicUser(user: UserRow, plan: PlanId) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    plan,
    ownPlan: user.plan,
    planSource: user.plan_source,
    planInterval: user.plan_interval,
    planRenewsAt: user.plan_renews_at,
    subscriptionStatus: user.subscription_status,
    createdAt: user.created_at,
  };
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

export function normalizeEmail(value: unknown): string {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!EMAIL.test(email) || email.length > 254) {
    throw new ApiError(400, "INVALID_EMAIL", "Enter a valid e-mail address.");
  }
  return email;
}

export function checkNewPassword(value: unknown): string {
  const password = typeof value === "string" ? value : "";
  if (password.length < 10) {
    throw new ApiError(400, "WEAK_PASSWORD", "Choose a password of at least 10 characters.");
  }
  if (password.length > 200) {
    throw new ApiError(400, "WEAK_PASSWORD", "Passwords can be at most 200 characters long.");
  }
  if (/^(.)\1+$/.test(password) || ["password12", "1234567890", "qwertyuiop"].some((common) => password.toLowerCase().startsWith(common))) {
    throw new ApiError(400, "WEAK_PASSWORD", "That password is too easy to guess. Choose a different one.");
  }
  return password;
}
