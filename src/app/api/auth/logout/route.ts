import type { NextRequest } from "next/server";

import { endSession } from "@/server/auth";
import { enter } from "@/server/guard";
import { json, route } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/auth/logout */
export const POST = route(async (request: NextRequest) => {
  await enter(request, "read");
  await endSession();
  return json({ loggedOut: true });
});
