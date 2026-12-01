import type { NextRequest } from "next/server";

import { countJobsForUser, listJobsForUser, listJobsForVisitor } from "@/server/db/records";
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
  const { identity, ip } = await enter(request, "jobs", { createVisitor: true });
  const body = await readJson(request);
  const job = createJob(identity, ip, body);
  return json(serializeJob(job), 202);
});

/** GET /api/jobs?limit=20&offset=0 - the caller's processing history, newest first. */
export const GET = route(async (request: NextRequest) => {
  const { identity } = await enter(request, "read");
  const query = new URL(request.url).searchParams;
  const limit = Math.min(100, Math.max(1, Number(query.get("limit")) || 20));
  const offset = Math.max(0, Number(query.get("offset")) || 0);
  if (identity.user) {
    const rows = listJobsForUser(identity.user.id, limit, offset);
    return json({ jobs: rows.map(serializeJob), total: countJobsForUser(identity.user.id), limit, offset });
  }
  const rows = identity.visitorId ? listJobsForVisitor(identity.visitorId, limit) : [];
  return json({ jobs: rows.map(serializeJob), total: rows.length, limit, offset: 0 });
});
