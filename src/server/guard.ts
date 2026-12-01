/** The checks every API handler starts with. */
import type { NextRequest } from "next/server";

import { startBackground } from "./background";
import { getConfig } from "./config";
import { assertSameOrigin, clientIp, rateLimit } from "./http";
import { getVisitor, type KnownVisitor, type Visitor } from "./visitor";

export type Scope = "read" | "uploads" | "jobs";

/**
 * Origin check, rate limit and visitor for one request.
 * ``scope`` selects the rate-limit bucket; reads share a generous general bucket.
 * With ``createVisitor`` the caller is given a visitor cookie if it has none.
 */
export async function enter(request: NextRequest, scope: Scope, options: { createVisitor: true }): Promise<{ visitor: KnownVisitor }>;
export async function enter(request: NextRequest, scope: Scope, options?: { createVisitor?: boolean }): Promise<{ visitor: Visitor }>;
export async function enter(request: NextRequest, scope: Scope, options: { createVisitor?: boolean } = {}): Promise<{ visitor: Visitor }> {
  startBackground();
  assertSameOrigin(request);
  const limits = getConfig().rateLimits;
  const ip = clientIp(request);
  rateLimit("api", ip, limits.apiPerMinute, 60_000);
  if (scope === "uploads") {
    rateLimit("uploads", ip, limits.uploadsPerMinute, 60_000);
  } else if (scope === "jobs") {
    rateLimit("jobs", ip, limits.jobsPerMinute, 60_000);
  }
  return { visitor: await getVisitor({ create: options.createVisitor }) };
}
