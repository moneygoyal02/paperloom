import type { NextRequest } from "next/server";

import { enter } from "@/server/guard";
import { json, route } from "@/server/http";
import { publicLimits } from "@/server/limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/session - the limits and optional converters of this installation. */
export const GET = route(async (request: NextRequest) => {
  await enter(request, "read");
  return json({ limits: publicLimits() });
});

/**
 * POST /api/session - make sure the caller has a visitor identity.
 *
 * The website calls this once before it starts uploading. Several files are
 * uploaded in parallel; without an identity each of those first requests would
 * be given a different visitor cookie and the files would end up with different
 * owners. Asking for the cookie first gives them all the same one.
 */
export const POST = route(async (request: NextRequest) => {
  await enter(request, "read", { createVisitor: true });
  return json({ ready: true });
});
