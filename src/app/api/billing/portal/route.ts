import type { NextRequest } from "next/server";

import { requireUser } from "@/server/auth";
import { createPortalUrl } from "@/server/billing";
import { enter } from "@/server/guard";
import { json, route } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/billing/portal -> { url } to the provider's page for invoices, cards and cancellation. */
export const POST = route(async (request: NextRequest) => {
  await enter(request, "auth");
  const identity = await requireUser(request);
  return json({ url: await createPortalUrl(identity.user) });
});
