import type { NextRequest } from "next/server";

import { startBackground } from "@/server/background";
import { handleWebhook } from "@/server/billing";
import { json, route } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/billing/webhook - called by Stripe. Authenticated by its signature
 * over the raw body, so the usual origin check does not apply here.
 */
export const POST = route(async (request: NextRequest) => {
  startBackground();
  const rawBody = await request.text();
  const outcome = await handleWebhook(rawBody, request.headers.get("stripe-signature"));
  return json({ received: true, ...outcome });
});
