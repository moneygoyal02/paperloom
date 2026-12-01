"use client";

/**
 * The interactive part of every tool page: upload, preview, options, processing and result.
 * The tool's registry entry decides which workspace view and which option fields are shown.
 */
import clsx from "clsx";
import { ArrowRight, FileUp, Info, LockKeyhole } from "lucide-react";
import Link from "next/link";
import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { formatRetention, plural } from "@/lib/format";
import type { AssetField, ToolDefinition } from "@/lib/tools/types";

import { PdfViewerModal } from "../pdf/pdf-viewer-modal";
import { api, usePendingFiles, useSession } from "../providers";
import { Alert, Button, ProgressBar, Spinner } from "../ui";
import { CropView } from "./crop-view";
import { Dropzone } from "./dropzone";
import { EditorView } from "./editor-view";
import { FilesView } from "./files-view";
import { FormsView } from "./forms-view";
import { HtmlSource } from "./html-source";
import { defaultValues, formProblem, OptionsForm, submittedValues, type AssetItems, type FieldValues } from "./options-form";
import { PagesView } from "./pages-view";
import { PasswordPrompt } from "./password-prompt";
import { ResultPanel } from "./result-panel";
import { useJob } from "./use-job";
import { usePdfDocuments } from "./use-pdf-documents";
import { kindLabel, uploadRules, useUploads } from "./use-uploads";
import { EMPTY_PAYLOAD, samePayload, type WorkspacePayload } from "./workspace-types";

const UPGRADE_CODES = new Set(["DAILY_LIMIT_REACHED", "PLAN_REQUIRED", "TOO_MANY_FILES", "FILE_TOO_LARGE"]);

function selectLabel(tool: ToolDefinition, many: boolean): string {
  if (tool.accepts.length === 1 && tool.accepts[0] === "pdf") {
    return many ? "Select PDF files" : "Select PDF file";
  }
  return `Select ${kindLabel(tool.accepts, many ? 2 : 1)}`;
}
const GENTLE_CODES = new Set(["NOTHING_TO_DO", "NO_TEXT", "NO_FORM_FIELDS"]);

export function ToolWorkspace({ tool }: { tool: ToolDefinition }) {
  const session = useSession();
  const { limits } = session;
  const pending = usePendingFiles();
  const workspace = tool.workspace;
  const isHtml = workspace.type === "html";

  const rules = useMemo(() => uploadRules(tool, limits), [tool, limits]);
  const uploads = useUploads(rules);
  const pdfStates = usePdfDocuments(uploads.items, tool.accepts.includes("pdf"));

  const assetField = useMemo(() => tool.fields.find((field): field is AssetField => field.type === "asset"), [tool]);
  const assetRules = useMemo(
    () => ({ toolSlug: tool.slug, kinds: assetField?.kinds ?? [], maxFiles: 1, maxBytes: limits.maxOfficeFileMb * 1024 * 1024, assetKey: assetField?.assetKey }),
    [tool.slug, assetField, limits.maxOfficeFileMb],
  );
  const assetUploads = useUploads(assetRules);
  const assetItem = assetUploads.items[0];
  const assets: AssetItems = useMemo(() => (assetField && assetItem ? { [assetField.key]: assetItem } : {}), [assetField, assetItem]);

  const [values, setValues] = useState<FieldValues>(() => defaultValues(tool));
  const [payload, setPayloadState] = useState<WorkspacePayload>(EMPTY_PAYLOAD);
  const latestPayload = useRef<WorkspacePayload>(EMPTY_PAYLOAD);
  /**
   * The views report what they contribute to the task from an effect, after each of their own
   * renders. The newest value is kept in a ref (what a submit uses) and copied into state as a
   * transition: an urgent update here would follow every keystroke with a second synchronous
   * render, and React aborts ("Maximum update depth exceeded") when fifty of those pile up
   * during very fast input.
   */
  const setPayload = useCallback((next: WorkspacePayload) => {
    if (samePayload(latestPayload.current, next)) {
      return;
    }
    latestPayload.current = next;
    startTransition(() => setPayloadState(next));
  }, []);
  const job = useJob();
  const [dismissedPrompts, setDismissedPrompts] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<{ localId: string; page: number; rotation: number } | null>(null);
  const [draggingOver, setDraggingOver] = useState(false);
  const [metadata, setMetadata] = useState<Record<string, string> | null>(null);
  const dragDepth = useRef(0);

  const items = uploads.items;
  const phase = job.state.phase;
  const busy = phase === "starting" || phase === "running";
  const hasFiles = items.length > 0;

  // Files handed over from the homepage or from another tool's result.
  useEffect(() => {
    const files = pending.take();
    if (files.length) {
      uploads.add(tool.maxFiles === 1 ? files.slice(0, 1) : files);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per visit
  }, []);

  // Warn before leaving while work would be lost.
  useEffect(() => {
    if (!uploads.uploading && !busy) {
      return;
    }
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [uploads.uploading, busy]);

  // Dropping files anywhere on the page adds them.
  const canAddMore = !isHtml && !busy && phase !== "done" && items.length < rules.maxFiles;
  useEffect(() => {
    if (!canAddMore) {
      return;
    }
    const hasFilesInDrag = (event: DragEvent) => Boolean(event.dataTransfer?.types.includes("Files"));
    const onEnter = (event: DragEvent) => {
      if (hasFilesInDrag(event)) {
        dragDepth.current += 1;
        setDraggingOver(true);
      }
    };
    const onLeave = () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) {
        setDraggingOver(false);
      }
    };
    const onOver = (event: DragEvent) => {
      if (hasFilesInDrag(event)) {
        event.preventDefault();
      }
    };
    const onDrop = (event: DragEvent) => {
      if (!hasFilesInDrag(event)) {
        return;
      }
      event.preventDefault();
      dragDepth.current = 0;
      setDraggingOver(false);
      const files = [...(event.dataTransfer?.files ?? [])];
      if (files.length) {
        uploads.add(files);
      }
    };
    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("dragover", onOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("drop", onDrop);
      dragDepth.current = 0;
      setDraggingOver(false);
    };
  }, [canAddMore, uploads]);

  // Password prompts for protected PDFs.
  const lockedItems = items.filter((item) => pdfStates[item.localId]?.status === "locked");
  const promptItem = lockedItems.find((item) => !dismissedPrompts.has(item.localId)) ?? null;

  // Remove metadata shows what it found before anything is changed.
  const firstItem = items[0];
  const firstState = firstItem ? pdfStates[firstItem.localId] : undefined;
  const wantsInfo = workspace.type === "files" && workspace.showDocumentInfo === true;
  useEffect(() => {
    setMetadata(null);
    if (!wantsInfo || !firstItem?.uploadId || firstState?.status !== "ready") {
      return;
    }
    let cancelled = false;
    api<{ metadata: Record<string, string>; hasXmp: boolean }>("/api/inspect", { body: { uploadId: firstItem.uploadId, password: firstItem.password ?? undefined, action: "info" } })
      .then((info) => {
        if (!cancelled) {
          setMetadata({ ...info.metadata, ...(info.hasXmp ? { "XMP metadata": "present" } : {}) });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [wantsInfo, firstItem?.uploadId, firstItem?.password, firstState?.status]);

  // When the engine reports a password problem, ask again for that file.
  useEffect(() => {
    if (job.state.phase !== "failed") {
      return;
    }
    const { code, detail } = job.state.error;
    if ((code === "PASSWORD_REQUIRED" || code === "WRONG_PASSWORD") && typeof detail.index === "number") {
      const target = items[detail.index];
      if (target) {
        setDismissedPrompts((current) => {
          const next = new Set(current);
          next.delete(target.localId);
          return next;
        });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reacts to the job result only
  }, [job.state]);

  useEffect(() => {
    if (phase === "done") {
      void session.refresh();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refresh usage once per finished job
  }, [phase]);

  // ------------------------------------------------------------------ readiness

  let fileProblem: string | null = null;
  if (!isHtml) {
    if (items.length < tool.minFiles) {
      fileProblem = workspace.type === "compare" ? "Add the second PDF to compare." : `Add at least ${plural(tool.minFiles, "file")}.`;
    } else if (uploads.uploading) {
      fileProblem = "Files are still uploading.";
    } else if (uploads.hasErrors) {
      fileProblem = "Remove or retry the files that failed to upload.";
    }
  }
  const optionProblem = formProblem(tool, values, assets);
  const certificateOnly = tool.slug === "sign-pdf" && assetItem?.status === "ready";
  const payloadProblem = payload.ready || certificateOnly ? null : payload.hint;
  const problem = fileProblem ?? optionProblem ?? payloadProblem;
  const remainingToday = Math.max(0, limits.dailyTasks - limits.usedToday);
  const restricted = limits.proOnlyTools.includes(tool.slug) && (limits.plan === "guest" || limits.plan === "free");

  const submit = () => {
    // The ref holds what the view reported last, even if the state copy is a frame behind.
    const current = latestPayload.current;
    if (problem || busy || !(current.ready || certificateOnly)) {
      return;
    }
    if (lockedItems.length) {
      setDismissedPrompts(new Set());
      return;
    }
    const sendsFiles = !isHtml || (current.options.source as { type?: string } | undefined)?.type === "file";
    const files = sendsFiles ? items.filter((item) => item.uploadId).map((item) => ({ id: item.uploadId as string, ...(item.password ? { password: item.password } : {}) })) : [];
    const jobAssets: Record<string, string> = { ...current.assets };
    if (assetField && assetItem?.uploadId && assets[assetField.key]) {
      jobAssets[assetField.assetKey] = assetItem.uploadId;
    }
    void job.start({ tool: tool.slug, files, assets: jobAssets, options: { ...submittedValues(tool, values, assets), ...current.options } });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const restart = () => {
    job.reset();
    uploads.reset();
    assetUploads.reset();
    setValues(defaultValues(tool));
    latestPayload.current = EMPTY_PAYLOAD;
    setPayloadState(EMPTY_PAYLOAD);
    setDismissedPrompts(new Set());
    setMetadata(null);
  };

  const onAssetChange = (_fieldKey: string, file: File | null) => {
    if (assetItem) {
      assetUploads.remove(assetItem.localId);
    }
    if (file) {
      // Give the removal a tick so the single slot is free again.
      setTimeout(() => assetUploads.add([file]), 0);
    }
  };

  // ------------------------------------------------------------------ screens

  if (job.state.phase === "done") {
    return <ResultPanel tool={tool} job={job.state.job} retentionMinutes={limits.retentionMinutes} onRestart={restart} />;
  }

  if (busy) {
    const running = job.state.phase === "running" ? job.state.job : null;
    const queued = running?.status === "queued";
    return (
      <div className="mx-auto max-w-xl rounded-3xl border border-slate-200 bg-white p-8 text-center shadow-card animate-rise" data-testid="progress-panel" aria-live="polite">
        <Spinner className="mx-auto size-10 text-brand-600" />
        <h2 className="mt-5 text-2xl font-bold tracking-tight text-slate-950">{tool.busyLabel}…</h2>
        <p className="mt-2 min-h-6 text-slate-600">{queued ? (running?.queuePosition ? `Waiting in the queue: ${plural(running.queuePosition, "task")} ahead of you.` : "Waiting for a free worker.") : (running?.message ?? "Starting")}</p>
        <div className="mt-6">
          <ProgressBar value={running?.progress ?? 0} indeterminate={!running || queued || running.progress <= 0.01} />
        </div>
        <p className="mt-2 text-sm tabular-nums text-slate-500">{running && !queued && running.progress > 0.01 ? `${Math.round(running.progress * 100)}%` : " "}</p>
        <p className="mt-4 text-xs text-slate-500">Keep this page open. Large files can take a few minutes.</p>
      </div>
    );
  }

  const failure = job.state.phase === "failed" ? job.state.error : null;
  const passwordFailure = failure && (failure.code === "PASSWORD_REQUIRED" || failure.code === "WRONG_PASSWORD");
  const limitsText = `up to ${plural(rules.maxFiles, "file")}, ${Math.round(rules.maxBytes / 1024 / 1024)} MB each`;

  // Shown over the whole page while files are dragged across it: a drop anywhere adds them.
  const dropOverlay = draggingOver ? (
    <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-brand-700/85 text-white">
      <div className="flex flex-col items-center gap-3">
        <FileUp className="size-14" aria-hidden />
        <p className="text-2xl font-bold">Drop to add files</p>
      </div>
    </div>
  ) : null;

  if (!hasFiles && !isHtml) {
    return (
      <div>
        {restricted ? (
          <Alert tone="warning" title={`${tool.title} is part of the Pro plan`} className="mx-auto mb-5 max-w-2xl">
            <Link href="/pricing" className="font-semibold underline">
              See plans
            </Link>
          </Alert>
        ) : null}
        <Dropzone
          kinds={tool.accepts}
          multiple={rules.maxFiles > 1}
          buttonLabel={selectLabel(tool, rules.maxFiles > 1)}
          hint={`or drop ${rules.maxFiles > 1 ? kindLabel(tool.accepts, 2) : `the ${kindLabel(tool.accepts, 1)}`} here`}
          limitsText={limitsText}
          onFiles={(files) => uploads.add(files)}
        />
        {uploads.notice ? (
          <Alert tone="error" className="mx-auto mt-4 max-w-2xl" onClose={uploads.clearNotice}>
            {uploads.notice}
          </Alert>
        ) : null}
        <p className="mt-5 flex items-center justify-center gap-1.5 text-center text-xs text-slate-500">
          <LockKeyhole className="size-3.5" aria-hidden /> Files are private to you and deleted automatically after {formatRetention(limits.retentionMinutes)}.
        </p>
        {dropOverlay}
      </div>
    );
  }

  const singleItem = items[0];
  const singleState = singleItem ? pdfStates[singleItem.localId] : undefined;
  const previewState = preview ? pdfStates[preview.localId] : undefined;
  const previewItem = preview ? items.find((item) => item.localId === preview.localId) : undefined;

  let view = null;
  if (workspace.type === "pages") {
    view = <PagesView mode={workspace.mode} uploads={uploads} pdfStates={pdfStates} maxFiles={rules.maxFiles} busy={busy} onPayload={setPayload} onPreview={(localId, page, rotation) => setPreview({ localId, page, rotation })} />;
  } else if (workspace.type === "editor" && singleItem) {
    view = <EditorView key={singleItem.localId} tool={tool} item={singleItem} pdf={singleState} busy={busy} redactColor={String(values.color ?? "#000000")} onPayload={setPayload} />;
  } else if (workspace.type === "crop" && singleItem) {
    view = <CropView key={singleItem.localId} pdf={singleState} mode={String(values.mode ?? "box")} busy={busy} onPayload={setPayload} />;
  } else if (workspace.type === "forms" && singleItem) {
    view = <FormsView key={singleItem.localId} item={singleItem} pdf={singleState} busy={busy} onPayload={setPayload} />;
  } else if (workspace.type === "html") {
    view = <HtmlSource uploads={uploads} busy={busy} chromium={limits.capabilities.chromium} onPayload={setPayload} />;
  } else {
    view = (
      <FilesView
        uploads={uploads}
        pdfStates={pdfStates}
        acceptKinds={tool.accepts}
        sortable={workspace.type === "compare" || (workspace.type === "files" && workspace.sortable === true)}
        maxFiles={rules.maxFiles}
        busy={busy}
        labels={workspace.type === "compare" ? ["Old", "New"] : undefined}
        onPreview={(item) => setPreview({ localId: item.localId, page: 1, rotation: 0 })}
        onUnlock={(item) =>
          setDismissedPrompts((current) => {
            const next = new Set(current);
            next.delete(item.localId);
            return next;
          })
        }
      />
    );
  }

  const usesSingleFileHeader = workspace.type === "editor" || workspace.type === "crop" || workspace.type === "forms" || (workspace.type === "pages" && (workspace.mode === "remove" || workspace.mode === "extract"));
  const actionButton = (
    <Button size="lg" className="w-full" disabled={Boolean(problem) || restricted} onClick={submit} data-testid="action-button">
      {tool.actionLabel} <ArrowRight className="size-5" aria-hidden />
    </Button>
  );

  return (
    <div className="pb-24 lg:pb-0">
      {failure && !passwordFailure ? (
        <Alert tone={GENTLE_CODES.has(failure.code) ? "warning" : "error"} title={GENTLE_CODES.has(failure.code) ? "Nothing was changed" : "The task could not be completed"} className="mb-4" onClose={job.reset}>
          <span data-testid="job-error">{failure.message}</span>
          {UPGRADE_CODES.has(failure.code) ? (
            <>
              {" "}
              <Link href={limits.plan === "guest" ? "/register" : "/pricing"} className="font-semibold underline">
                {limits.plan === "guest" ? "Create a free account" : "See plans"}
              </Link>
            </>
          ) : null}
        </Alert>
      ) : null}
      {uploads.notice ? (
        <Alert tone="error" className="mb-4" onClose={uploads.clearNotice}>
          {uploads.notice}
        </Alert>
      ) : null}
      {restricted ? (
        <Alert tone="warning" title={`${tool.title} is part of the Pro plan`} className="mb-4">
          <Link href="/pricing" className="font-semibold underline">
            See plans
          </Link>
        </Alert>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0">
          {usesSingleFileHeader && singleItem ? (
            <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span className="min-w-0 truncate font-semibold text-slate-900">{singleItem.name}</span>
              {singleItem.status === "uploading" ? (
                <span className="flex w-40 items-center gap-2">
                  <ProgressBar value={singleItem.progress} />
                  <span className="text-xs tabular-nums text-slate-600">{Math.round(singleItem.progress * 100)}%</span>
                </span>
              ) : singleItem.status === "error" ? (
                <span className="font-medium text-red-600">
                  {singleItem.error}{" "}
                  <button type="button" className="font-semibold text-brand-700 underline" onClick={() => uploads.retry(singleItem.localId)}>
                    Try again
                  </button>
                </span>
              ) : (
                <span className="text-emerald-700">Uploaded</span>
              )}
              <button type="button" disabled={busy} className="ml-auto font-semibold text-brand-700 hover:underline disabled:opacity-40" onClick={() => uploads.remove(singleItem.localId)}>
                Choose another file
              </button>
            </div>
          ) : null}
          {view}
        </div>

        <aside className="lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)] lg:self-start lg:overflow-y-auto">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-card">
            <h2 className="text-lg font-bold text-slate-950">{tool.title}</h2>
            {metadata ? (
              <div className="mt-3 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
                <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                  <Info className="size-4 text-slate-500" aria-hidden /> Metadata in this file
                </p>
                {Object.keys(metadata).length ? (
                  <dl className="mt-2 space-y-1 text-xs">
                    {Object.entries(metadata).map(([label, value]) => (
                      <div key={label} className="flex gap-2">
                        <dt className="w-20 shrink-0 text-slate-500">{label}</dt>
                        <dd className="min-w-0 break-words text-slate-800">{value}</dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="mt-1 text-xs text-slate-600">None found.</p>
                )}
              </div>
            ) : null}
            <div className={clsx(tool.fields.length > 0 && "mt-4")}>
              <OptionsForm tool={tool} values={values} assets={assets} capabilities={limits.capabilities} disabled={busy} onChange={(key, value) => setValues((current) => ({ ...current, [key]: value }))} onAssetChange={onAssetChange} />
            </div>
            {assetUploads.notice ? (
              <Alert tone="error" className="mt-3" onClose={assetUploads.clearNotice}>
                {assetUploads.notice}
              </Alert>
            ) : null}
            <div className="mt-5 hidden lg:block">{actionButton}</div>
            <p className="mt-3 min-h-5 text-center text-sm text-slate-600" data-testid="action-hint">
              {problem ?? (lockedItems.length ? "A file still needs its password." : "")}
            </p>
            <p className="mt-2 text-center text-xs text-slate-500">
              {remainingToday} of {limits.dailyTasks} tasks left today on the {limits.planName} plan.
            </p>
          </div>
        </aside>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 p-3 backdrop-blur lg:hidden">{actionButton}</div>

      {dropOverlay}

      {promptItem ? (
        <PasswordPrompt
          key={`${promptItem.localId}:${promptItem.password ?? ""}`}
          fileName={promptItem.name}
          incorrect={Boolean(pdfStates[promptItem.localId]?.wrongPassword) || Boolean(passwordFailure && failure?.code === "WRONG_PASSWORD")}
          onSubmit={(password) => {
            uploads.setPassword(promptItem.localId, password);
            if (passwordFailure) {
              job.reset();
            }
          }}
          onCancel={() => setDismissedPrompts((current) => new Set(current).add(promptItem.localId))}
        />
      ) : null}

      {preview && previewState?.document && previewItem ? <PdfViewerModal document={previewState.document} title={previewItem.name} initialPage={preview.page} rotation={preview.rotation} onClose={() => setPreview(null)} /> : null}
    </div>
  );
}
