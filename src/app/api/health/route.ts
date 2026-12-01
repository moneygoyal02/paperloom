import { capabilities, getConfig } from "@/server/config";
import { startBackground } from "@/server/background";
import { queueDepth } from "@/server/db/records";
import { json, route } from "@/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/health - liveness plus which optional converters this server has. */
export const GET = route(async () => {
  startBackground();
  const config = getConfig();
  return json({
    status: config.tools.python ? "ok" : "degraded",
    engine: Boolean(config.tools.python),
    converters: capabilities(config),
    queue: { mode: config.queueMode, ...queueDepth() },
    retentionMinutes: config.retentionMinutes,
  });
});
