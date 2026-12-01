import type { NextRequest } from "next/server";

import { requireUser } from "@/server/auth";
import { createCheckoutUrl } from "@/server/billing";
import { enter } from "@/server/guard";
import { json, readJson, route } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/billing/checkout { plan: "pro" | "business", interval: "month" | "year" } -> { url } */
export const POST = route(async (request: NextRequest) => {
  await enter(request, "auth");
  const identity = await requireUser(request);
  const body = await readJson(request, 16 * 1024);
  return json({ url: await createCheckoutUrl(identity.user, body.plan, body.interval) });
});
