"use client";

/** Starts a job and follows it until it has finished. */
import { useCallback, useEffect, useRef, useState } from "react";

import { api, RequestError } from "../providers";

export interface JobOutput {
  index: number;
  name: string;
  size: number;
  mime: string;
  url: string;
  [extra: string]: unknown;
}

export interface JobView {
  id: string;
  tool: string;
  status: "queued" | "processing" | "done" | "failed";
  progress: number;
  message: string | null;
  queuePosition: number | null;
  inputs: Array<{ name: string; size: number; kind: string }>;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  expiresAt: number;
  filesAvailable: boolean;
  result: { outputs: JobOutput[]; stats: Record<string, unknown>; notes: string[]; downloadUrl: string | null } | null;
  error: { code: string; message: string; detail: Record<string, unknown> } | null;
}

export interface JobFailure {
  code: string;
  message: string;
  detail: Record<string, unknown>;
}

export type JobState =
  | { phase: "idle" }
  | { phase: "starting" }
  | { phase: "running"; job: JobView }
  | { phase: "done"; job: JobView }
  | { phase: "failed"; error: JobFailure };

export interface JobRequest {
  tool: string;
  files: Array<{ id: string; password?: string }>;
  assets?: Record<string, string>;
  options: Record<string, unknown>;
}

export function useJob() {
  const [state, setState] = useState<JobState>({ phase: "idle" });
  const run = useRef(0);

  useEffect(
    () => () => {
      run.current += 1; // stop polling when the page is left
    },
    [],
  );

  const start = useCallback(async (request: JobRequest) => {
    const token = (run.current += 1);
    setState({ phase: "starting" });
    try {
      let job = await api<JobView>("/api/jobs", { body: request });
      const began = Date.now();
      let failures = 0;
      while (run.current === token) {
        if (job.status === "done") {
          setState({ phase: "done", job });
          return;
        }
        if (job.status === "failed") {
          setState({ phase: "failed", error: job.error ?? { code: "INTERNAL", message: "Processing failed.", detail: {} } });
          return;
        }
        setState({ phase: "running", job });
        // Poll quickly at first, then ease off for long conversions.
        await new Promise((resolve) => setTimeout(resolve, Date.now() - began < 15_000 ? 500 : 1200));
        try {
          job = await api<JobView>(`/api/jobs/${job.id}`);
          failures = 0;
        } catch (error) {
          failures += 1;
          const status = error instanceof RequestError ? error.status : 0;
          if (status === 404 || failures > 20) {
            throw error;
          }
        }
      }
    } catch (error) {
      if (run.current !== token) {
        return;
      }
      if (error instanceof RequestError) {
        setState({ phase: "failed", error: { code: error.code, message: error.message, detail: error.detail } });
      } else {
        setState({ phase: "failed", error: { code: "INTERNAL", message: "Something went wrong. Please try again.", detail: {} } });
      }
    }
  }, []);

  const reset = useCallback(() => {
    run.current += 1;
    setState({ phase: "idle" });
  }, []);

  return { state, start, reset };
}
