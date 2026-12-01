import type { NextRequest } from "next/server";

import { fileResponse } from "@/server/downloads";
import { enter } from "@/server/guard";
import { ApiError, route } from "@/server/http";
import { loadOwnedJob } from "@/server/jobs";
import { jobOutputPath } from "@/server/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string; index: string }> };

/** GET /api/jobs/:id/files/:index - download one result file. */
export const GET = route<Context>(async (request: NextRequest, context) => {
  const { identity } = await enter(request, "read");
  const { id, index } = await context.params;
  const job = loadOwnedJob(id, identity);
  if (job.status !== "done" || !job.result_json) {
    throw new ApiError(409, "NOT_READY", "This task has no result yet.");
  }
  if (job.files_deleted_at || job.expires_at <= Date.now()) {
    throw new ApiError(410, "FILE_EXPIRED", "These files have expired and were deleted.");
  }
  const outputs = (JSON.parse(job.result_json) as { outputs: Array<{ file: string; name: string; mime: string }> }).outputs;
  const position = Number(index);
  const output = Number.isInteger(position) ? outputs[position] : undefined;
  if (!output) {
    throw new ApiError(404, "NOT_FOUND", "This file does not exist.");
  }
  return fileResponse(jobOutputPath(job.id, output.file), output.name, output.mime);
});
