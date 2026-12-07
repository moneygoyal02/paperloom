"use client";

/**
 * Starts a task and follows it until it has finished. A task is the work of the engine
 * (src/engine): it runs in a worker of this page, on the visitor's device, and its result exists
 * in this tab only.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import type { JobFacts } from "@/engine/limits";
import { EngineError, isLocalTool, LOCAL_CODES } from "@/engine/protocol";
import { pdfDate } from "@/lib/format";
import type { ToolDefinition } from "@/lib/tools/types";

import { engineClient, roundedSize } from "./local-engine";
import type { ChosenFile } from "./use-chosen-files";

export interface JobOutput {
  index: number;
  name: string;
  size: number;
  mime: string;
  /** An address of this tab for the file ("blob:..."): it is given back when the result goes. */
  url: string;
  /** The file itself. */
  blob: Blob;
  [extra: string]: unknown;
}

/** A task as the page shows it. */
export interface JobView {
  tool: string;
  status: "processing" | "done";
  progress: number;
  message: string | null;
  result: {
    outputs: JobOutput[];
    stats: Record<string, unknown>;
    notes: string[];
    /** What the large button downloads: the one file, or an archive of all of them. */
    downloadUrl: string | null;
    /** The name the download gets: an address of this tab does not carry one. */
    downloadName?: string;
  } | null;
}

export interface JobFailure {
  code: string;
  message: string;
  detail: Record<string, unknown>;
}

export interface JobRequest {
  tool: ToolDefinition;
  /** The files to work on, in their order. */
  files: ChosenFile[];
  /** Files that are used, not worked on, by the name the engine looks them up by: the picture of a watermark, the pictures placed on pages. */
  assets: Record<string, ChosenFile>;
  options: Record<string, unknown>;
  /** What the page knows besides the sizes of the files - their pages, the pixels of the pictures: for the estimate of the task. */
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

/** A task that is running, as the page shows it. */
function inProgress(tool: string, progress: number, message: string | null): JobView {
  return { tool, status: "processing", progress, message, result: null };
}

const failed = (code: string, message: string, detail: Record<string, unknown> = {}): JobState => ({ phase: "failed", error: { code, message, detail } });

/**
 * The tools that write down when something was made: those that can leave remarks on a page -
 * marks, notes, comments -, the report of a comparison, and a digital signature, which says
 * when it was made. The engine has no clock: the time of this device is handed to it with the task.
 */
const TELLS_THE_TIME: ReadonlySet<string> = new Set(["edit-pdf", "highlight-text", "add-annotations", "compare-pdf", "sign-pdf"]);

export function useJob() {
  const [state, setState] = useState<JobState>({ phase: "idle" });
  const run = useRef(0);
  /** Stops the task that is running, by ending its worker. */
  const cancelTask = useRef<(() => void) | null>(null);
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
      cancelTask.current?.();
      cancelTask.current = null;
      forgetResults();
    },
    [forgetResults],
  );

  // ------------------------------------------------------------------------- the work

  const startTask = useCallback(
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
            `This task is too large to be processed safely on this device. It would need about ${roundedSize(admission.estimateBytes)} of memory; this device is given ${roundedSize(admission.budgetBytes)}. Try fewer or smaller files, or a computer with more memory.`,
            { ...admission },
          ),
        );
        return;
      }
      if (admission.verdict === "warn" && !request.accepted) {
        setState({ phase: "confirm", request, estimateBytes: admission.estimateBytes, budgetBytes: admission.budgetBytes });
        return;
      }

      setState({ phase: "running", job: inProgress(tool.slug, 0, "Starting") });
      const options = TELLS_THE_TIME.has(tool.slug) ? { ...request.options, now: pdfDate(new Date(began)) } : request.options;
      const running = client.run(tool.slug, jobFiles, options, {
        assets,
        facts: request.facts,
        accepted: true,
        onProgress: (fraction, message) => {
          if (run.current === token) {
            setState({ phase: "running", job: inProgress(tool.slug, fraction, message) });
          }
        },
      });
      cancelTask.current = running.cancel;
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
          setState({ phase: "running", job: inProgress(tool.slug, 1, "Packing the files") });
          const packing = client.zip(result.outputs.map((output) => ({ name: output.name, blob: output.blob })));
          cancelTask.current = packing.cancel;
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
          job: { ...inProgress(tool.slug, 1, "Done"), status: "done", result: { outputs, stats: result.stats, notes: result.notes, downloadUrl, downloadName } },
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
        cancelTask.current = null;
      }
    },
    [],
  );

  // ------------------------------------------------------------------------- the task

  const start = useCallback(
    async (request: JobRequest) => {
      const token = (run.current += 1);
      cancelTask.current?.();
      cancelTask.current = null;
      forgetResults();
      setState({ phase: "starting" });
      try {
        await startTask(request, token);
      } catch (error) {
        if (run.current === token) {
          // The engine's own script could not be fetched, or a defect of this page.
          setState(failed("ENGINE_UNAVAILABLE", "The processing engine could not be loaded. Check your connection and try again.", { reason: error instanceof Error ? error.message : String(error) }));
        }
      }
    },
    [forgetResults, startTask],
  );

  /** Stop the task that is running: its worker is ended, and what it held is given back. */
  const cancel = useCallback(() => {
    run.current += 1;
    cancelTask.current?.();
    cancelTask.current = null;
    setState({ phase: "idle" });
  }, []);

  const reset = useCallback(() => {
    run.current += 1;
    cancelTask.current?.();
    cancelTask.current = null;
    forgetResults();
    setState({ phase: "idle" });
  }, [forgetResults]);

  return { state, start, cancel, reset };
}
