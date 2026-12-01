"use client";

/** A list of processed tasks with their downloads. Used for the account history and for guests' recent files. */
import { Download, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { formatBytes, formatDateTime, formatRetention, plural } from "@/lib/format";
import { getTool } from "@/lib/tools/registry";

import { buttonClass } from "../button-class";
import { api } from "../providers";
import { ToolIcon } from "../tool-icon";
import type { JobView } from "../tool/use-job";
import { Badge, IconButton } from "../ui";

function describeInputs(job: JobView): string {
  if (job.inputs.length === 0) {
    return job.tool === "html-to-pdf" ? "Web page or HTML" : "No files";
  }
  const first = job.inputs[0].name;
  return job.inputs.length === 1 ? first : `${first} and ${plural(job.inputs.length - 1, "other file")}`;
}

function StatusBadge({ job }: { job: JobView }) {
  if (job.status === "done") {
    return <Badge tone="emerald">Done</Badge>;
  }
  if (job.status === "failed") {
    return <Badge tone="red">Failed</Badge>;
  }
  return <Badge tone="amber">{job.status === "queued" ? "Waiting" : "Processing"}</Badge>;
}

function timeLeft(expiresAt: number, now: number): string {
  const minutes = Math.max(1, Math.round((expiresAt - now) / 60_000));
  return minutes >= 60 && minutes % 60 !== 0 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : formatRetention(minutes);
}

export function JobList({ jobs, onChanged, now }: { jobs: JobView[]; onChanged: () => void; now: number }) {
  const [deleting, setDeleting] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const remove = async (job: JobView) => {
    setDeleting(job.id);
    setProblem(null);
    try {
      await api(`/api/jobs/${job.id}`, { method: "DELETE" });
      onChanged();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "The files could not be deleted.");
    } finally {
      setDeleting(null);
    }
  };

  return (
    <div>
      {problem ? <p className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{problem}</p> : null}
      <ul className="divide-y divide-slate-100">
        {jobs.map((job) => {
          const tool = getTool(job.tool);
          const outputs = job.result?.outputs ?? [];
          const totalSize = outputs.reduce((sum, output) => sum + output.size, 0);
          return (
            <li key={job.id} className="flex flex-col gap-3 py-3.5 sm:flex-row sm:items-center">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                {tool ? <ToolIcon icon={tool.icon} category={tool.category} size="md" /> : <span className="size-11 shrink-0 rounded-xl bg-slate-100" />}
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    {tool ? (
                      <Link href={`/${tool.slug}`} className="font-semibold text-slate-900 hover:text-brand-700 hover:underline">
                        {tool.title}
                      </Link>
                    ) : (
                      <span className="font-semibold text-slate-900">{job.tool}</span>
                    )}
                    <StatusBadge job={job} />
                  </p>
                  <p className="truncate text-sm text-slate-600" title={job.inputs.map((input) => input.name).join(", ")}>
                    {describeInputs(job)}
                  </p>
                  <p className="text-xs text-slate-500">
                    {formatDateTime(job.createdAt)}
                    {job.status === "done" && outputs.length ? ` · ${plural(outputs.length, "file")}, ${formatBytes(totalSize)}` : ""}
                    {job.status === "failed" && job.error ? ` · ${job.error.message}` : ""}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2 sm:justify-end">
                {job.filesAvailable && job.result?.downloadUrl ? (
                  <>
                    <span className="hidden text-xs text-slate-500 md:inline">Deleted in {timeLeft(job.expiresAt, now)}</span>
                    <a href={job.result.downloadUrl} download className={buttonClass("secondary", "sm")}>
                      <Download className="size-4" aria-hidden /> Download
                    </a>
                    <IconButton label="Delete these files now" disabled={deleting === job.id} onClick={() => remove(job)}>
                      <Trash2 className="size-4" />
                    </IconButton>
                  </>
                ) : job.status === "done" ? (
                  <span className="text-xs text-slate-500">Files deleted</span>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
