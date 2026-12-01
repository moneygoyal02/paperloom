import type { NextRequest } from "next/server";

import { findUpload } from "@/server/db/records";
import { enter } from "@/server/guard";
import { ApiError, json, route } from "@/server/http";
import { loadOwnedJob, serializeJob } from "@/server/jobs";
import type { StoredInput } from "@/server/queue";
import { removeJobFiles, removeUploadFile } from "@/server/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

/** GET /api/jobs/:id - status, progress and, when finished, the result or the error. */
export const GET = route<Context>(async (request: NextRequest, context) => {
  const { identity } = await enter(request, "read");
  const { id } = await context.params;
  return json(serializeJob(loadOwnedJob(id, identity)));
});

/** DELETE /api/jobs/:id - delete the results and the uploaded inputs immediately. */
export const DELETE = route<Context>(async (request: NextRequest, context) => {
  const { identity } = await enter(request, "read");
  const { id } = await context.params;
  const job = loadOwnedJob(id, identity);
  if (job.status === "queued" || job.status === "processing") {
    throw new ApiError(409, "JOB_RUNNING", "This task is still running. Wait until it has finished.");
  }
  await removeJobFiles(job);
  for (const input of JSON.parse(job.inputs_json) as StoredInput[]) {
    const upload = findUpload(input.uploadId);
    if (upload && !upload.deleted_at) {
      await removeUploadFile(upload);
    }
  }
  return json({ deleted: true });
});
