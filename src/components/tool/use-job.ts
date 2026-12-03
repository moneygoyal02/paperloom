"use client";

/**
 * Starts a task and follows it until it has finished.
 *
 * A tool either works on this device, with the local engine (src/engine), or uses the server of a
 * development build; its entry in the registry says which. Both ways report the same states to
 * the page, so the screens for progress, results and errors do not have to know which it was.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import type { JobFacts } from "@/engine/limits";
import { EngineError, isLocalTool, LOCAL_CODES } from "@/engine/protocol";
import { pdfDate } from "@/lib/format";
import { needsServer } from "@/lib/tools/registry";
import type { ToolDefinition } from "@/lib/tools/types";

import { api, RequestError } from "../providers";
import { engineClient, roundedSize } from "./local-engine";
import { sendFile, type UploadItem } from "./use-uploads";

export interface JobOutput {
  index: number;
  name: string;
  size: number;
  mime: string;
  url: string;
  /** The file itself, for a result that was made on this device. */
  blob?: Blob;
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
  /** True for a task that ran on this device: its files exist in this tab only. */
  local?: boolean;
  result: {
    outputs: JobOutput[];
    stats: Record<string, unknown>;
    notes: string[];
    downloadUrl: string | null;
    /** The name the download gets, where the address does not carry one. */
    downloadName?: string;
  } | null;
  error: { code: string; message: string; detail: Record<string, unknown> } | null;
}

export interface JobFailure {
  code: string;
  message: string;
  detail: Record<string, unknown>;
}

export interface JobRequest {
  tool: ToolDefinition;
  /** The files to work on, in their order. */
  files: UploadItem[];
  /** Files that are used, not worked on, by the name the engine looks them up by: the picture of a watermark. */
  assets: Record<string, UploadItem>;
  /** Attachments a view has uploaded itself (server path only), by the name the engine looks them up by. */
  uploadedAssets: Record<string, string>;
  options: Record<string, unknown>;
  /** What the page knows besides the sizes of the files - their pages, the pixels of the pictures: for the estimate of a task on this device. */
  facts?: JobFacts;
  /** The visitor has confirmed a task that is large for this device. */
  accepted?: boolean;
}

export type JobState =
  | { phase: "idle" }
  | { phase: "starting"; message?: string }
  /** The task is large for this device: it runs when the visitor says so. */
  | { phase: "confirm"; request: JobRequest; estimateBytes: number; budgetBytes: number }
  | { phase: "running"; job: JobView }
  | { phase: "done"; job: JobView }
  | { phase: "failed"; error: JobFailure };

/** A task that runs on this device, as the page shows it. */
function localView(tool: string, files: UploadItem[], began: number, progress: number, message: string | null): JobView {
  return {
    id: `local-${began}`,
    tool,
    status: "processing",
    progress,
    message,
    queuePosition: null,
    inputs: files.map((item) => ({ name: item.name, size: item.size, kind: item.kind ?? "" })),
    createdAt: began,
    startedAt: began,
    finishedAt: null,
    expiresAt: 0,
    filesAvailable: true,
    local: true,
    result: null,
    error: null,
  };
}

const failed = (code: string, message: string, detail: Record<string, unknown> = {}): JobState => ({ phase: "failed", error: { code, message, detail } });

/**
 * The tools that can leave remarks on a page - marks, notes, comments. A remark says when it was
 * made, and the engine has no clock: the time of this device is handed to it with the task.
 */
const MAKES_REMARKS: ReadonlySet<string> = new Set(["edit-pdf", "highlight-text", "add-annotations"]);

export function useJob() {
  const [state, setState] = useState<JobState>({ phase: "idle" });
  const run = useRef(0);
  /** Stops the task that runs on this device, by ending its worker. */
  const cancelLocal = useRef<(() => void) | null>(null);
  /** Addresses that were made for results in this tab; they are given back when the results go. */
  const addresses = useRef<string[]>([]);

  const forgetResults = useCallback(() => {
    for (const address of addresses.current) {
      URL.revokeObjectURL(address);
    }
    addresses.current = [];
  }, []);

  useEffect(
    () => () => {
      run.current += 1; // stop following the task when the page is left
      cancelLocal.current?.();
      cancelLocal.current = null;
      forgetResults();
    },
    [forgetResults],
  );

  // ------------------------------------------------------------------------- on this device

  const startLocal = useCallback(
    async (request: JobRequest, token: number) => {
      const { tool, files } = request;
      const began = Date.now();
      const client = await engineClient();
      if (run.current !== token) {
        return;
      }
      if (!isLocalTool(tool.slug)) {
        setState(failed("INTERNAL", "This tool is not part of the local engine."));
        return;
      }
      const jobFiles = files.map((item) => ({ blob: item.file as Blob, name: item.name, password: item.password ?? undefined }));
      const assets = Object.entries(request.assets).map(([key, item]) => ({ key, blob: item.file as Blob, name: item.name }));

      // Does the task fit this device? Up to half of what the device may give it runs; up to the
      // whole the visitor decides; above that it is refused before anything is read.
      const admission = client.admit(tool.slug, jobFiles, request.options, request.facts);
      if (admission.verdict === "refuse") {
        setState(
          failed(
            LOCAL_CODES.tooLarge,
            `These files are too large to be processed safely on this device. This task would need about ${roundedSize(admission.estimateBytes)} of memory; this device is given ${roundedSize(admission.budgetBytes)}. Try fewer or smaller files, or a computer with more memory.`,
            { ...admission },
          ),
        );
        return;
      }
      if (admission.verdict === "warn" && !request.accepted) {
        setState({ phase: "confirm", request, estimateBytes: admission.estimateBytes, budgetBytes: admission.budgetBytes });
        return;
      }

      setState({ phase: "running", job: localView(tool.slug, files, began, 0, "Starting") });
      const options = MAKES_REMARKS.has(tool.slug) ? { ...request.options, now: pdfDate(new Date(began)) } : request.options;
      const running = client.run(tool.slug, jobFiles, options, {
        assets,
        facts: request.facts,
        accepted: true,
        onProgress: (fraction, message) => {
          if (run.current === token) {
            setState({ phase: "running", job: localView(tool.slug, files, began, fraction, message) });
          }
        },
      });
      cancelLocal.current = running.cancel;
      try {
        const result = await running.done;
        if (run.current !== token) {
          return;
        }
        const outputs: JobOutput[] = result.outputs.map((output, index) => {
          const url = URL.createObjectURL(output.blob);
          addresses.current.push(url);
          return { ...output.facts, index, name: output.name, size: output.size, mime: output.mime, url, blob: output.blob };
        });
        let downloadUrl = outputs[0]?.url ?? null;
        let downloadName = outputs[0]?.name;
        if (outputs.length > 1) {
          // Several results travel as one archive. It is put together from the files as they
          // are, in the worker; nothing is compressed again and nothing is copied.
          setState({ phase: "running", job: localView(tool.slug, files, began, 1, "Packing the files") });
          const packing = client.zip(result.outputs.map((output) => ({ name: output.name, blob: output.blob })));
          cancelLocal.current = packing.cancel;
          const archive = await packing.done;
          if (run.current !== token) {
            return;
          }
          downloadUrl = URL.createObjectURL(archive);
          addresses.current.push(downloadUrl);
          downloadName = `${tool.slug}-results.zip`;
        }
        setState({
          phase: "done",
          job: { ...localView(tool.slug, files, began, 1, "Done"), status: "done", finishedAt: Date.now(), result: { outputs, stats: result.stats, notes: result.notes, downloadUrl, downloadName } },
        });
      } catch (error) {
        if (run.current !== token) {
          return;
        }
        if (error instanceof EngineError) {
          if (error.code === LOCAL_CODES.cancelled) {
            setState({ phase: "idle" });
          } else {
            setState(failed(error.code, error.message, error.detail));
          }
        } else {
          setState(failed("INTERNAL", "Something went wrong. Please try again.", { reason: error instanceof Error ? error.message : String(error) }));
        }
      } finally {
        cancelLocal.current = null;
      }
    },
    [],
  );

  // ------------------------------------------------------------------------- on the server

  const startOnServer = useCallback(async (request: JobRequest, token: number) => {
    const { tool } = request;
    try {
      // A task of a local tool that has to go to the server brings files that were never
      // uploaded: they are sent now.
      const ids = new Map<string, string>();
      const late = [...request.files, ...Object.values(request.assets)].filter((item) => !item.uploadId);
      for (const [position, item] of late.entries()) {
        const assetKey = Object.entries(request.assets).find(([, asset]) => asset === item)?.[0];
        const describe = (fraction: number): void => {
          if (run.current === token) {
            setState({ phase: "starting", message: `Uploading ${late.length > 1 ? `file ${position + 1} of ${late.length}` : `“${item.name}”`} (${Math.round(fraction * 100)}%)` });
          }
        };
        describe(0);
        const sent = await sendFile(item.file, { toolSlug: tool.slug }, assetKey, describe).done;
        if (run.current !== token) {
          return;
        }
        ids.set(item.localId, sent.id);
      }
      const idOf = (item: UploadItem): string | null => item.uploadId ?? ids.get(item.localId) ?? null;
      const files = request.files.flatMap((item) => {
        const id = idOf(item);
        return id ? [{ id, ...(item.password ? { password: item.password } : {}) }] : [];
      });
      const assets: Record<string, string> = { ...request.uploadedAssets };
      for (const [key, item] of Object.entries(request.assets)) {
        const id = idOf(item);
        if (id) {
          assets[key] = id;
        }
      }

      let job = await api<JobView>("/api/jobs", { body: { tool: tool.slug, files, assets, options: request.options } });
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
      } else if (error instanceof Error && error.message && error.message !== "aborted") {
        // An upload that failed says why in its own words.
        setState(failed("UPLOAD_FAILED", error.message));
      } else {
        setState(failed("INTERNAL", "Something went wrong. Please try again."));
      }
    }
  }, []);

  // ------------------------------------------------------------------------- the task

  const start = useCallback(
    async (request: JobRequest) => {
      const token = (run.current += 1);
      cancelLocal.current?.();
      cancelLocal.current = null;
      forgetResults();
      setState({ phase: "starting" });
      const local = request.tool.execution === "local" && !needsServer(request.tool.slug, request.options);
      try {
        await (local ? startLocal(request, token) : startOnServer(request, token));
      } catch (error) {
        if (run.current === token) {
          // The engine's own script could not be fetched, or a defect of this page.
          setState(failed("ENGINE_UNAVAILABLE", "The processing engine could not be loaded. Check your connection and try again.", { reason: error instanceof Error ? error.message : String(error) }));
        }
      }
    },
    [forgetResults, startLocal, startOnServer],
  );

  /** Stop a task that runs on this device. A task on the server runs to its end; the page only stops waiting. */
  const cancel = useCallback(() => {
    run.current += 1;
    cancelLocal.current?.();
    cancelLocal.current = null;
    setState({ phase: "idle" });
  }, []);

  const reset = useCallback(() => {
    run.current += 1;
    cancelLocal.current?.();
    cancelLocal.current = null;
    forgetResults();
    setState({ phase: "idle" });
  }, [forgetResults]);

  return { state, start, cancel, reset };
}
