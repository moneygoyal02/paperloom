import type { NextRequest } from "next/server";

import { publicUser } from "@/server/auth";
import { availablePrices } from "@/server/billing";
import { billingEnabled, getConfig } from "@/server/config";
import { enter } from "@/server/guard";
import { json, route } from "@/server/http";
import { publicLimits } from "@/server/plans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/me - who the caller is and which limits apply to them. */
export const GET = route(async (request: NextRequest) => {
  const { identity, ip } = await enter(request, "read");
  const config = getConfig();
  return json({
    user: identity.user ? publicUser(identity.user, identity.plan) : null,
    limits: publicLimits(identity.plan, identity.owner, ip),
    billing: { enabled: billingEnabled(config), prices: billingEnabled(config) ? availablePrices() : [], currency: config.stripe.currency },
    registrationOpen: config.allowRegistration,
  });
});
