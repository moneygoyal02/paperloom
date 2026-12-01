import type { NextRequest } from "next/server";

import { requireUser } from "@/server/auth";
import { hashToken, newId, newToken } from "@/server/crypto";
import { insertApiKey, listApiKeys } from "@/server/db/records";
import { enter } from "@/server/guard";
import { ApiError, json, readJson, route } from "@/server/http";
import { limitsFor } from "@/server/plans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_KEYS = 20;

/** GET /api/account/api-keys */
export const GET = route(async (request: NextRequest) => {
  await enter(request, "read");
  const identity = await requireUser(request);
  const keys = listApiKeys(identity.user.id).map((key) => ({ id: key.id, name: key.name, prefix: key.prefix, createdAt: key.created_at, lastUsedAt: key.last_used_at }));
  return json({ keys, apiAccess: limitsFor(identity.plan).apiAccess });
});

/** POST /api/account/api-keys { name } - the key itself is returned once and never stored. */
export const POST = route(async (request: NextRequest) => {
  await enter(request, "auth");
  const identity = await requireUser(request);
  if (identity.viaApiKey) {
    throw new ApiError(403, "FORBIDDEN", "API keys cannot create other API keys.");
  }
  if (!limitsFor(identity.plan).apiAccess) {
    throw new ApiError(402, "PLAN_REQUIRED", "API access is part of the Business plan.", { requiredPlan: "business" });
  }
  if (listApiKeys(identity.user.id).length >= MAX_KEYS) {
    throw new ApiError(400, "TOO_MANY_KEYS", `An account can have at most ${MAX_KEYS} active API keys.`);
  }
  const body = await readJson(request, 16 * 1024);
  const name = (typeof body.name === "string" ? body.name.trim() : "").slice(0, 60) || "API key";
  const key = `pl_live_${newToken(30)}`;
  const id = newId();
  insertApiKey({ id, userId: identity.user.id, name, prefix: key.slice(0, 14), keyHash: hashToken(key) });
  return json({ id, name, key, prefix: key.slice(0, 14) }, 201);
});
