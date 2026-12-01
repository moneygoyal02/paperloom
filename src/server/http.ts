/** Shared plumbing for API route handlers: errors, JSON responses, client address, origin checks, rate limits. */
import { NextResponse, type NextRequest } from "next/server";

import { getConfig } from "./config";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly detail: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): NextResponse {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

export function errorResponse(error: ApiError, headers: Record<string, string> = {}): NextResponse {
  return json({ error: { code: error.code, message: error.message, ...(Object.keys(error.detail).length ? { detail: error.detail } : {}) } }, error.status, headers);
}

type Handler<Context> = (request: NextRequest, context: Context) => Promise<Response> | Response;

/** Wraps a route handler so every failure becomes a JSON error with a stable code. */
export function route<Context = unknown>(handler: Handler<Context>): Handler<Context> {
  return async (request, context) => {
    try {
      return await handler(request, context);
    } catch (error) {
      if (error instanceof ApiError) {
        const headers: Record<string, string> = {};
        if (error.status === 429 && typeof error.detail.retryAfter === "number") {
          headers["Retry-After"] = String(error.detail.retryAfter);
        }
        return errorResponse(error, headers);
      }
      console.error(`[api] ${request.method} ${new URL(request.url).pathname} failed:`, error);
      return errorResponse(new ApiError(500, "INTERNAL", "Something went wrong on the server. Please try again."));
    }
  };
}

/**
 * Pick the client's address out of an X-Forwarded-For chain.
 *
 * Entries are appended by each hop, so only the right-hand end can be trusted:
 * everything further left may have been written by the client itself.
 *
 * - ``socketAppended``: the production server (server.mjs) wrote the address of the
 *   connecting socket as the last entry.
 * - Without a trusted proxy the client is that last entry.
 * - With ``hops`` trusted proxies the client is the entry written by the outermost
 *   proxy: ``hops`` places before the socket entry.
 */
export function pickClientAddress(header: string | null, options: { trustProxy: boolean; hops: number; socketAppended: boolean }): string | null {
  const chain = (header ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (chain.length === 0) {
    return null;
  }
  if (!options.trustProxy) {
    return chain[chain.length - 1];
  }
  const index = chain.length - options.hops - (options.socketAppended ? 1 : 0);
  // A chain shorter than the configured hops means the request did not come through the proxies.
  return chain[Math.max(0, index)];
}

/**
 * The client's address, used for rate limits and guest quotas. See server.mjs for
 * how the header is prepared; with plain ``next start`` or ``next dev`` the header
 * can be forged by clients, which is why production uses server.mjs.
 */
export function clientIp(request: NextRequest): string {
  const config = getConfig();
  const chosen = pickClientAddress(request.headers.get("x-forwarded-for"), {
    trustProxy: config.trustProxy,
    hops: config.trustedProxyHops,
    socketAppended: process.env.PAPERLOOM_SOCKET_ADDRESS === "1",
  });
  return (chosen ?? "unknown").replace(/^::ffff:/, "").slice(0, 64);
}

/**
 * Reject state-changing requests that come from another site. Together with
 * SameSite=Lax cookies this closes cross-site request forgery. Requests that
 * authenticate with an API key carry no ambient credentials and are exempt.
 */
export function assertSameOrigin(request: NextRequest): void {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) {
    return;
  }
  if (request.headers.get("authorization")?.startsWith("Bearer ")) {
    return;
  }
  if (request.headers.get("sec-fetch-site") === "cross-site") {
    throw new ApiError(403, "CROSS_SITE_REQUEST", "This request was blocked because it came from another site.");
  }
  const origin = request.headers.get("origin");
  if (!origin) {
    return; // non-browser clients (curl, tests) send no Origin and have no cookies to abuse
  }
  const allowed = new Set<string>([new URL(getConfig().appUrl).host]);
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (host) {
    allowed.add(host);
  }
  let originHost = "";
  try {
    originHost = new URL(origin).host;
  } catch {
    originHost = "";
  }
  if (!allowed.has(originHost)) {
    throw new ApiError(403, "CROSS_SITE_REQUEST", "This request was blocked because it came from another site.");
  }
}

export async function readJson(request: NextRequest, maxBytes = 16 * 1024 * 1024): Promise<Record<string, unknown>> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > maxBytes) {
    throw new ApiError(413, "REQUEST_TOO_LARGE", "The request is too large.");
  }
  let text: string;
  try {
    text = await request.text();
  } catch {
    throw new ApiError(400, "INVALID_REQUEST", "The request body could not be read.");
  }
  if (text.length > maxBytes) {
    throw new ApiError(413, "REQUEST_TOO_LARGE", "The request is too large.");
  }
  try {
    const parsed = JSON.parse(text || "{}");
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new ApiError(400, "INVALID_REQUEST", "The request body must be a JSON object.");
  }
}

// --------------------------------------------------------------------------- rate limiting

interface Bucket {
  count: number;
  resetAt: number;
}

const globalStore = globalThis as unknown as { __paperloomRateLimits?: Map<string, Bucket>; __paperloomRateSweep?: number };

function buckets(): Map<string, Bucket> {
  if (!globalStore.__paperloomRateLimits) {
    globalStore.__paperloomRateLimits = new Map();
  }
  return globalStore.__paperloomRateLimits;
}

/**
 * Fixed-window counter kept in memory. Good for one server process; put a shared
 * limiter (for example at the reverse proxy) in front when running several.
 */
export function rateLimit(scope: string, key: string, limit: number, windowMs: number): void {
  const store = buckets();
  const now = Date.now();
  if (!globalStore.__paperloomRateSweep || now - globalStore.__paperloomRateSweep > 60_000) {
    globalStore.__paperloomRateSweep = now;
    for (const [name, bucket] of store) {
      if (bucket.resetAt <= now) {
        store.delete(name);
      }
    }
  }
  const name = `${scope}:${key}`;
  const bucket = store.get(name);
  if (!bucket || bucket.resetAt <= now) {
    store.set(name, { count: 1, resetAt: now + windowMs });
    return;
  }
  bucket.count += 1;
  if (bucket.count > limit) {
    const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    throw new ApiError(429, "RATE_LIMITED", `Too many requests. Please wait ${retryAfter} seconds and try again.`, { retryAfter });
  }
}
