import type { NextRequest } from "next/server";

import { fileResponse, zipResponse } from "@/server/downloads";
import { enter } from "@/server/guard";
import { ApiError, route } from "@/server/http";
import { loadOwnedJob } from "@/server/jobs";
import { jobOutputPath } from "@/server/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

/** GET /api/jobs/:id/download - the result: the file itself, or a ZIP when there are several. */
export const GET = route<Context>(async (request: NextRequest, context) => {
  const { identity } = await enter(request, "read");
  const { id } = await context.params;
  const job = loadOwnedJob(id, identity);
  if (job.status !== "done" || !job.result_json) {
    throw new ApiError(409, "NOT_READY", "This task has no result yet.");
  }
  if (job.files_deleted_at || job.expires_at <= Date.now()) {
    throw new ApiError(410, "FILE_EXPIRED", "These files have expired and were deleted.");
  }
  const outputs = (JSON.parse(job.result_json) as { outputs: Array<{ file: string; name: string; mime: string }> }).outputs;
  if (outputs.length === 1) {
    return fileResponse(jobOutputPath(job.id, outputs[0].file), outputs[0].name, outputs[0].mime);
  }
  return zipResponse(
    outputs.map((output) => ({ path: jobOutputPath(job.id, output.file), name: output.name })),
    `${job.tool}-${job.id.slice(0, 8)}.zip`,
  );
});
