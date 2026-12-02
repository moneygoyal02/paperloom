import type { NextRequest } from "next/server";

import { enter } from "@/server/guard";
import { json, readJson, route } from "@/server/http";
import { createJob, serializeJob } from "@/server/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/jobs
 * { "tool": "merge-pdf", "files": [{ "id": "...", "password": "optional" }], "assets": { "watermark": "..." }, "options": { ... } }
 */
export const POST = route(async (request: NextRequest) => {
  const { visitor } = await enter(request, "jobs", { createVisitor: true });
  const body = await readJson(request);
  const job = createJob(visitor, body);
  return json(serializeJob(job), 202);
});
