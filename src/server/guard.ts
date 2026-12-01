/** The checks every API handler starts with. */
import type { NextRequest } from "next/server";

import { getIdentity, type Identity } from "./auth";
import { startBackground } from "./background";
import { getConfig } from "./config";
import { assertSameOrigin, clientIp, rateLimit } from "./http";

export type Scope = "read" | "uploads" | "jobs" | "auth";

/**
 * Origin check, rate limit and identity for one request.
 * ``scope`` selects the rate-limit bucket; reads share a generous general bucket.
 */
export async function enter(request: NextRequest, scope: Scope, options: { createVisitor?: boolean } = {}): Promise<{ identity: Identity; ip: string }> {
  startBackground();
  assertSameOrigin(request);
  const limits = getConfig().rateLimits;
  const ip = clientIp(request);
  rateLimit("api", ip, limits.apiPerMinute, 60_000);
  if (scope === "uploads") {
    rateLimit("uploads", ip, limits.uploadsPerMinute, 60_000);
  } else if (scope === "jobs") {
    rateLimit("jobs", ip, limits.jobsPerMinute, 60_000);
  } else if (scope === "auth") {
    rateLimit("auth", ip, limits.authPerQuarterHour, 15 * 60_000);
  }
  const identity = await getIdentity(request, options);
  return { identity, ip };
}
