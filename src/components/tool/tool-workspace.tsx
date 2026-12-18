"use client";

/**
 * The interactive part of every tool page: choosing files, preview, options, processing and result.
 * The tool's registry entry decides which workspace view and which option fields are shown.
 */
import clsx from "clsx";
import { ArrowRight, FileUp, Info, LockKeyhole } from "lucide-react";
import dynamic from "next/dynamic";
import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { assess, estimatePeakBytes, pictureKind, type JobFacts } from "@/engine/limits";
import { BOOK_TOOL, isLocalTool, isOfficeTool, needsPages } from "@/engine/protocol";
import { plural } from "@/lib/format";
import type { ToolSummary } from "@/lib/tools/catalog";
import { OFFICE_DOWNLOAD_MB } from "@/lib/tools/office-download";
import type { AssetField, ToolDefinition } from "@/lib/tools/types";

import { PdfViewerModal } from "../pdf/pdf-viewer-modal";
import { usePendingFiles } from "../providers";
import { Alert, Button, Modal, ProgressBar, Spinner } from "../ui";
import { Dropzone } from "./dropzone";
import { FilesView } from "./files-view";
import type { PrintsDocument } from "./html-source";
import { defaultValues, formProblem, OptionsForm, submittedValues, type AssetItems, type FieldValues } from "./options-form";
import { engineClient, interruptedTask, localLimits, officeLimitsText, roundedSize, useDeviceProfile } from "./local-engine";
import { PasswordPrompt } from "./password-prompt";
import { ResultPanel } from "./result-panel";
import { fileRules, kindLabel, useChosenFiles } from "./use-chosen-files";
import { useJob } from "./use-job";
import { usePdfDocuments } from "./use-pdf-documents";
import { ASSET_BYTES, EMPTY_PAYLOAD, samePayload, type WorkspacePayload } from "./workspace-types";

/**
 * The views that only some tools need - the editor, the page grid, the crop frame, the form filler,
 * the HTML source - are scripts of their own, fetched when a tool needs one: a tool that lists
 * files loads none of them (docs/22-redesign-plan.md, section 4). The script of this tool's view
 * is fetched while the visitor looks for a file, so that nothing waits once it is chosen.
 */
const VIEW_LOADERS = {
  editor: () => import("./editor-view"),
  pages: () => import("./pages-view"),
  crop: () => import("./crop-view"),
  forms: () => import("./forms-view"),
  html: () => import("./html-source"),
} as const;

function ViewLoading() {
  return (
    <div className="flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white py-24 text-sm text-slate-500" data-testid="view-loading">
      <Spinner className="size-5 text-slate-400" /> Preparing the view…
    </div>
  );
}

const loading = () => <ViewLoading />;
const EditorView = dynamic(() => VIEW_LOADERS.editor().then((module) => module.EditorView), { loading });
const PagesView = dynamic(() => VIEW_LOADERS.pages().then((module) => module.PagesView), { loading });
const CropView = dynamic(() => VIEW_LOADERS.crop().then((module) => module.CropView), { loading });
const FormsView = dynamic(() => VIEW_LOADERS.forms().then((module) => module.FormsView), { loading });
const HtmlSource = dynamic(() => VIEW_LOADERS.html().then((module) => module.HtmlSource), { loading });

function selectLabel(tool: ToolDefinition, many: boolean): string {
  if (tool.accepts.length === 1 && tool.accepts[0] === "pdf") {
    return many ? "Select PDF files" : "Select PDF file";
  }
  return `Select ${kindLabel(tool.accepts, many ? 2 : 1)}`;
}
const GENTLE_CODES = new Set(["NOTHING_TO_DO", "NO_TEXT", "NO_FORM_FIELDS"]);

interface ToolWorkspaceProps {
  tool: ToolDefinition;
  /** The tools the result screen offers as a next step, as the page knows them. */
  nextTools: ToolSummary[];
}

export function ToolWorkspace({ tool, nextTools }: ToolWorkspaceProps) {
  const pending = usePendingFiles();
  const workspace = tool.workspace;
  const isHtml = workspace.type === "html";
  /** The tool converts e-books: the worker writes a book as a document, and the converter of the Office tools sets its pages. */
  const book = tool.slug === BOOK_TOOL;
  /** The tool converts Office documents - or books -: with a converter of its own, fetched with the first document. */
  const office = isOfficeTool(tool.slug) || book;
  const device = useDeviceProfile();
  const deviceLimits = useMemo(() => localLimits(tool.slug, device), [tool.slug, device]);

  const rules = useMemo(() => fileRules(tool, device), [tool, device]);
  const chosenFiles = useChosenFiles(rules);
  const pdfStates = usePdfDocuments(chosenFiles.items, tool.accepts.includes("pdf"));

  /** The one file that accompanies a task of this tool and is chosen in its options: the picture of a watermark, a certificate. */
  const assetField = useMemo(() => tool.fields.find((field): field is AssetField => field.type === "asset"), [tool]);
  const assetRules = useMemo(() => ({ toolSlug: tool.slug, kinds: assetField?.kinds ?? [], maxFiles: 1, maxBytes: ASSET_BYTES, assetKey: assetField?.assetKey }), [tool.slug, assetField]);
  const chosenAsset = useChosenFiles(assetRules);
  const assetItem = chosenAsset.items[0];
  const assets: AssetItems = useMemo(() => (assetField && assetItem ? { [assetField.key]: assetItem } : {}), [assetField, assetItem]);

  const [values, setValues] = useState<FieldValues>(() => defaultValues(tool));
  const [payload, setPayloadState] = useState<WorkspacePayload>(EMPTY_PAYLOAD);
  const latestPayload = useRef<WorkspacePayload>(EMPTY_PAYLOAD);
  /**
   * The views report what they contribute to the task from a layout effect, in each of their own
   * renders: the newest value is in a ref (what a submit uses) before the browser paints, so a
   * task is never started with what a view showed a moment ago. The copy in state, from which the
   * button and the memory line are drawn, follows as a transition: an urgent update here would
   * follow every keystroke with a second synchronous render, and React aborts ("Maximum update
   * depth exceeded") when fifty of those pile up during very fast input. Only whether the task
   * can be started at all is copied at once: it changes rarely, and the button must not offer
   * for a moment what `submit` would not do.
   */
  const setPayload = useCallback((next: WorkspacePayload) => {
    const before = latestPayload.current;
    if (samePayload(before, next)) {
      return;
    }
    latestPayload.current = next;
    if (before.ready !== next.ready) {
      setPayloadState(next);
    } else {
      startTransition(() => setPayloadState(next));
    }
  }, []);
  const job = useJob();
  /** HTML to PDF: the view holds the document in a frame, and this is how its print dialog is opened. */
  const printDocument = useRef<PrintsDocument | null>(null);
  const [dismissedPrompts, setDismissedPrompts] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<{ localId: string; page: number; rotation: number } | null>(null);
  const [draggingOver, setDraggingOver] = useState(false);
  const [metadata, setMetadata] = useState<Record<string, string> | null>(null);
  const [interrupted, setInterrupted] = useState(false);
  const dragDepth = useRef(0);

  // A task that the browser ended together with the page - most likely for want of memory - is
  // said once, on the next page of a tool.
  useEffect(() => {
    if (interruptedTask()) {
      setInterrupted(true);
    }
  }, []);

  // The script of this tool's view, fetched while the visitor looks for a file (VIEW_LOADERS).
  useEffect(() => {
    const load = workspace.type in VIEW_LOADERS ? VIEW_LOADERS[workspace.type as keyof typeof VIEW_LOADERS] : null;
    if (!load) {
      return;
    }
    const timer = window.setTimeout(() => void load(), 250);
    return () => window.clearTimeout(timer);
  }, [workspace.type]);

  const items = chosenFiles.items;
  const phase = job.state.phase;
  const busy = phase === "starting" || phase === "running" || phase === "confirm";
  const hasFiles = items.length > 0;

  // Files handed over from the homepage or from another tool's result.
  useEffect(() => {
    const files = pending.take();
    if (files.length) {
      chosenFiles.add(tool.maxFiles === 1 ? files.slice(0, 1) : files);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per visit
  }, []);

  // Warn before leaving while work would be lost.
  useEffect(() => {
    if (!chosenFiles.checking && !busy) {
      return;
    }
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [chosenFiles.checking, busy]);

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
        chosenFiles.add(files);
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
  }, [canAddMore, chosenFiles]);

  // Password prompts for protected PDFs.
  const lockedItems = items.filter((item) => pdfStates[item.localId]?.status === "locked");
  const promptItem = lockedItems.find((item) => !dismissedPrompts.has(item.localId)) ?? null;

  // Remove metadata shows what it found before anything is changed.
  const firstItem = items[0];
  const firstState = firstItem ? pdfStates[firstItem.localId] : undefined;
  const wantsInfo = workspace.type === "files" && workspace.showDocumentInfo === true;
  const firstFile = firstItem?.file;
  const firstReady = firstItem?.status === "ready";
  useEffect(() => {
    setMetadata(null);
    if (!wantsInfo || !firstFile || !firstReady || firstState?.status !== "ready") {
      return;
    }
    let cancelled = false;
    // What does this file say about itself? The engine is asked; the file stays where it is.
    engineClient()
      .then((client) => client.ask("document-info", { blob: firstFile, name: firstFile.name, password: firstItem?.password ?? undefined }).done as Promise<{ metadata?: Record<string, string>; hasXmp?: boolean }>)
      .then((info) => {
        if (!cancelled) {
          setMetadata({ ...(info.metadata ?? {}), ...(info.hasXmp ? { "XMP metadata": "present" } : {}) });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [wantsInfo, firstFile, firstReady, firstItem?.password, firstState?.status]);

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

  // ------------------------------------------------------------------ readiness

  let fileProblem: string | null = null;
  if (!isHtml) {
    if (items.length < tool.minFiles) {
      fileProblem = workspace.type === "compare" ? "Add the second PDF to compare." : `Add at least ${plural(tool.minFiles, "file")}.`;
    } else if (chosenFiles.checking) {
      fileProblem = "Files are still being checked.";
    } else if (chosenFiles.hasErrors) {
      fileProblem = "Remove the files that cannot be used.";
    }
  }
  const optionProblem = formProblem(tool, values, assets);
  const certificateOnly = tool.slug === "sign-pdf" && assetItem?.status === "ready";
  const payloadProblem = payload.ready || certificateOnly ? null : payload.hint;

  // How much memory the task would take on this device, against what the device may give it:
  // up to half runs, up to the whole asks first, more is refused before anything is read.
  const totalBytes = items.reduce((sum, item) => sum + item.size, 0);
  // What the page knows besides the sizes: how many pages a file has (it has opened the files for
  // their previews; the tool that needs the number works on one file at a time, so the longest
  // file counts), and the pictures that go with the task - the one of the option form (a
  // watermark) and those a view placed itself (the pictures of the editor, with their pixels).
  const pageCount = Math.max(0, ...items.map((item) => pdfStates[item.localId]?.pages ?? 0));
  const assetPicture = assetItem?.status === "ready" && assetItem.kind === "image" ? assetItem : null;
  // An Office document was looked into when it was chosen: what its conversion takes is known
  // from what it holds, not from the size of its file.
  const documentEstimates = items.map((item) => item.document?.estimateBytes ?? 0).filter((bytes) => bytes > 0);
  const documentsKey = documentEstimates.join(",");
  const facts: JobFacts = useMemo(
    () => ({
      pages: pageCount || undefined,
      pictures: [...(payload.pictures ?? []), ...(assetPicture ? [{ bytes: assetPicture.size, kind: pictureKind(assetPicture.file) }] : [])],
      documents: documentsKey ? documentsKey.split(",").map(Number) : undefined,
    }),
    [pageCount, payload.pictures, assetPicture, documentsKey],
  );
  // What a task is asked to do counts as well: pages drawn at 300 dots per inch need more than
  // at 96, cropping looks at the pages only when it is asked to find the margins itself, and
  // pages that become pictures are held until the last one is drawn.
  const meter = useMemo(() => {
    // Nothing to measure before the device is known, before a file is chosen, and for the tool the browser prints itself.
    if (!device || totalBytes === 0 || !isLocalTool(tool.slug)) {
      return null;
    }
    const estimateBytes = estimatePeakBytes(
      tool.slug,
      items.map((item) => item.size),
      { ...values, ...payload.options },
      facts,
    );
    return { estimateBytes, budgetBytes: device.budgetBytes, verdict: assess(estimateBytes, device.budgetBytes) };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the sizes of the files are what counts, not the list itself
  }, [device, totalBytes, items.length, tool.slug, values, payload.options, facts]);
  // What makes a task large is said where it is known: the pictures that were placed, or the
  // pages that are to become pictures - a visitor can change those without another file.
  const withPictures = (facts.pictures?.length ?? 0) > 0;
  const pagesAsPictures = tool.slug === "flatten-pdf" && needsPages(tool.slug, { ...values, ...payload.options });
  // An Office document is converted whole: the one that takes most decides, and what it holds says why.
  const heaviest = office ? items.reduce<(typeof items)[number] | null>((most, item) => ((item.document?.estimateBytes ?? 0) > (most?.document?.estimateBytes ?? 0) ? item : most), null) : null;
  const tooLarge = pagesAsPictures
    ? "Too large for this device: every page becomes a picture, and the result is held until the last one is drawn. Choose a lower resolution, or split the document first."
    : heaviest?.document?.holds
      ? book
        ? `Too large for this device: “${heaviest.name}” holds ${heaviest.document.holds}, and a book is converted whole. Use a device with more memory.`
        : `Too large for this device: “${heaviest.name}” holds ${heaviest.document.holds}, and a document is converted whole. Make it smaller in the program it comes from, or use a device with more memory.`
      : withPictures
        ? "Too large for this device. Use smaller pictures - a JPEG needs the least - or a smaller file."
        : "Too large for this device. Use fewer or smaller files.";
  const sizeProblem = meter?.verdict === "refuse" ? (heaviest ? (book ? "A book is too large for this device." : "A document is too large for this device.") : pagesAsPictures || withPictures ? "This task is too large for this device." : "These files are too large for this device.") : null;
  const problem = fileProblem ?? sizeProblem ?? optionProblem ?? payloadProblem;

  const submit = () => {
    // The ref holds what the view reported in its last render, even where the copy in state is behind.
    const current = latestPayload.current;
    if (problem || busy || !(current.ready || certificateOnly)) {
      return;
    }
    if (lockedItems.length) {
      setDismissedPrompts(new Set());
      return;
    }
    if (isHtml) {
      // No task and no result: the browser prints the document itself, and writes the PDF where its dialog is told to.
      printDocument.current?.();
      return;
    }
    const files = items.filter((item) => item.status === "ready");
    // The files that accompany the task: the one of the option form (a watermark) and those a
    // view placed itself (the pictures of the editor), each under the name the engine knows it by.
    const jobAssets = { ...current.assets, ...(assetField && assetItem?.status === "ready" && assets[assetField.key] ? { [assetField.assetKey]: assetItem } : {}) };
    // The pictures as the view reported them last; the pages as they are known now.
    const known: JobFacts = { pages: facts.pages, pictures: [...(current.pictures ?? []), ...(assetPicture ? [{ bytes: assetPicture.size, kind: pictureKind(assetPicture.file) }] : [])] };
    void job.start({ tool, files, assets: jobAssets, options: { ...submittedValues(tool, values, assets), ...current.options }, facts: known });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const restart = () => {
    job.reset();
    chosenFiles.reset();
    chosenAsset.reset();
    setValues(defaultValues(tool));
    latestPayload.current = EMPTY_PAYLOAD;
    setPayloadState(EMPTY_PAYLOAD);
    setDismissedPrompts(new Set());
    setMetadata(null);
  };

  const onAssetChange = (_fieldKey: string, file: File | null) => {
    if (assetItem) {
      chosenAsset.remove(assetItem.localId);
    }
    if (file) {
      // Give the removal a tick so the single slot is free again.
      setTimeout(() => chosenAsset.add([file]), 0);
    }
  };

  // ------------------------------------------------------------------ screens

  if (job.state.phase === "done") {
    return <ResultPanel tool={tool} nextTools={nextTools} job={job.state.job} onRestart={restart} />;
  }

  if (job.state.phase === "confirm") {
    // Between half and the whole of what this device may give a task: it may work, it may not.
    const waiting = job.state;
    return (
      <Modal
        open
        onClose={job.reset}
        title="Large for this device"
        footer={
          <>
            <Button variant="secondary" onClick={job.reset} data-testid="large-cancel">
              Cancel
            </Button>
            <Button onClick={() => void job.start({ ...waiting.request, accepted: true })} data-testid="large-confirm">
              Process anyway
            </Button>
          </>
        }
      >
        <p className="text-sm leading-6 text-slate-700" data-testid="large-warning">
          This task is large for this device. It would need about <strong>{roundedSize(waiting.estimateBytes)}</strong> of memory, and this device is given <strong>{roundedSize(waiting.budgetBytes)}</strong> for a task.
        </p>
        <p className="mt-3 text-sm leading-6 text-slate-700">It may work. It may also fail, or slow the device down while it runs. Nothing happens to your files either way: they are only read.</p>
        {office ? (
          <p className="mt-3 text-sm leading-6 text-slate-700" data-testid="large-download">
            {book ? "The converter that sets the pages of a book" : "The converter for Office documents"} is fetched first, unless your browser has it already: about {OFFICE_DOWNLOAD_MB} MB.
          </p>
        ) : null}
      </Modal>
    );
  }

  if (busy) {
    const running = job.state.phase === "running" ? job.state.job : null;
    const starting = job.state.phase === "starting" ? job.state.message : undefined;
    return (
      <div className="mx-auto max-w-xl rounded-xl border border-slate-200 bg-white p-8 text-center animate-rise" data-testid="progress-panel" aria-live="polite">
        <Spinner className="mx-auto size-8 text-brand-600" />
        <h2 className="mt-5 text-xl font-semibold tracking-tight">{tool.busyLabel}…</h2>
        <p className="mt-2 min-h-6 text-slate-600">{running?.message ?? starting ?? "Starting"}</p>
        <div className="mt-6">
          <ProgressBar value={running?.progress ?? 0} indeterminate={!running || running.progress <= 0.01} />
        </div>
        <p className="mt-2 text-sm tabular-nums text-slate-500">{running && running.progress > 0.01 ? `${Math.round(running.progress * 100)}%` : " "}</p>
        <p className="mt-4 text-xs text-slate-500">Keep this page open. Large files can take a few minutes.</p>
        {/* A task that runs can be stopped: its worker is ended, and what it held is given back. */}
        {running ? (
          <Button variant="secondary" className="mt-5" onClick={job.cancel} data-testid="cancel-task">
            Cancel
          </Button>
        ) : null}
      </div>
    );
  }

  const failure = job.state.phase === "failed" ? job.state.error : null;
  const passwordFailure = failure && (failure.code === "PASSWORD_REQUIRED" || failure.code === "WRONG_PASSWORD");
  // What the device can take is shown once the device is known (after the first render in the browser).
  // For an Office document the size of the file says little: what it may hold is said instead.
  const officeLimits = officeLimitsText(tool.slug, device);
  const limitsText = officeLimits
    ? `up to ${plural(rules.maxFiles, "file")}; ${officeLimits}`
    : deviceLimits
      ? `up to ${plural(rules.maxFiles, "file")}, about ${roundedSize(deviceLimits.largestBytes)} ${deviceLimits.basis === "sum" && rules.maxFiles > 1 ? "in total" : "each"} on this device`
      : `up to ${plural(rules.maxFiles, "file")}`;
  // What a task of these tools fetches, said before it does: no other tool fetches anything of this size.
  const officeNote = office ? (
    <p className="mt-3 rounded-lg border border-slate-200 p-3 text-xs leading-5 text-slate-600" data-testid="office-download">
      {book ? "The converter that sets the pages of a book - the one Word to PDF uses - is fetched when the first book is converted" : "The converter for Office documents is fetched when the first document is converted"}: about{" "}
      <strong className="text-slate-900">{OFFICE_DOWNLOAD_MB} MB</strong>, once - your browser keeps it. Your {book ? "books" : "documents"} stay on this device.
    </p>
  ) : null;
  // What the visitor should know of a document before it is converted, said where the button is:
  // a Word document that places shapes or text boxes on its pages does not always come out as Word shows it.
  const cautions = office ? items.flatMap((item) => (item.document?.caution ? [{ id: item.localId, name: item.name, caution: item.document.caution }] : [])) : [];
  const cautionNote =
    cautions.length > 0 ? (
      <div className="mt-3 space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900" data-testid="document-caution">
        {cautions.map((entry) => (
          <p key={entry.id}>
            {cautions.length > 1 ? <strong>{entry.name}: </strong> : null}
            {entry.caution}
          </p>
        ))}
      </div>
    ) : null;
  const interruptedNote = interrupted ? (
    <Alert tone="warning" title="The last task did not finish" className="mx-auto mb-4 max-w-2xl" onClose={() => setInterrupted(false)}>
      <span data-testid="interrupted-note">The browser ended the page while a task was running, most likely because the device ran out of memory. The limit for this device has been lowered, so that a task of that size is refused instead of tried.</span>
    </Alert>
  ) : null;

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
        {interruptedNote}
        <Dropzone
          kinds={tool.accepts}
          multiple={rules.maxFiles > 1}
          buttonLabel={selectLabel(tool, rules.maxFiles > 1)}
          hint={`or drop ${rules.maxFiles > 1 ? kindLabel(tool.accepts, 2) : `the ${kindLabel(tool.accepts, 1)}`} here`}
          limitsText={limitsText}
          onFiles={(files) => chosenFiles.add(files)}
        />
        {officeNote ? <div className="mx-auto max-w-2xl">{officeNote}</div> : null}
        {chosenFiles.notice ? (
          <Alert tone="error" className="mx-auto mt-4 max-w-2xl" onClose={chosenFiles.clearNotice}>
            {chosenFiles.notice}
          </Alert>
        ) : null}
        <p className="mt-5 flex items-center justify-center gap-1.5 text-center text-xs text-slate-500" data-testid="privacy-line">
          <LockKeyhole className="size-3.5" aria-hidden /> Your files stay on this device. They are processed in your browser and never uploaded.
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
    view = <PagesView mode={workspace.mode} chosenFiles={chosenFiles} pdfStates={pdfStates} maxFiles={rules.maxFiles} busy={busy} onPayload={setPayload} onPreview={(localId, page, rotation) => setPreview({ localId, page, rotation })} />;
  } else if (workspace.type === "editor" && singleItem) {
    view = <EditorView key={singleItem.localId} tool={tool} item={singleItem} pdf={singleState} busy={busy} redactColor={String(values.color ?? "#000000")} onPayload={setPayload} />;
  } else if (workspace.type === "crop" && singleItem) {
    view = <CropView key={singleItem.localId} pdf={singleState} mode={String(values.mode ?? "box")} busy={busy} onPayload={setPayload} />;
  } else if (workspace.type === "forms" && singleItem) {
    view = <FormsView key={singleItem.localId} item={singleItem} pdf={singleState} busy={busy} onPayload={setPayload} />;
  } else if (workspace.type === "html") {
    view = <HtmlSource chosenFiles={chosenFiles} busy={busy} values={values} printRef={printDocument} onPayload={setPayload} />;
  } else {
    view = (
      <FilesView
        chosenFiles={chosenFiles}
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
    <Button size="lg" className="w-full" disabled={Boolean(problem)} onClick={submit} data-testid="action-button">
      {tool.actionLabel} <ArrowRight className="size-5" aria-hidden />
    </Button>
  );

  return (
    <div className="pb-24 lg:pb-0">
      {interruptedNote}
      {failure && !passwordFailure ? (
        <Alert tone={GENTLE_CODES.has(failure.code) ? "warning" : "error"} title={GENTLE_CODES.has(failure.code) ? "Nothing was changed" : "The task could not be completed"} className="mb-4" onClose={job.reset}>
          <span data-testid="job-error">{failure.message}</span>
        </Alert>
      ) : null}
      {chosenFiles.notice ? (
        <Alert tone="error" className="mb-4" onClose={chosenFiles.clearNotice}>
          {chosenFiles.notice}
        </Alert>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0">
          {usesSingleFileHeader && singleItem ? (
            <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span className="min-w-0 truncate font-semibold text-slate-900">{singleItem.name}</span>
              {singleItem.status === "checking" ? (
                <span className="text-xs text-slate-600">Checking…</span>
              ) : singleItem.status === "error" ? (
                <span className="font-medium text-red-600">
                  {singleItem.error}{" "}
                  <button type="button" className="font-medium text-brand-700 underline" onClick={() => chosenFiles.retry(singleItem.localId)}>
                    Try again
                  </button>
                </span>
              ) : (
                <span className="text-emerald-700">Ready</span>
              )}
              <button type="button" disabled={busy} className="ml-auto font-medium text-brand-700 hover:underline disabled:opacity-40" onClick={() => chosenFiles.remove(singleItem.localId)}>
                Choose another file
              </button>
            </div>
          ) : null}
          {view}
        </div>

        <aside className="lg:sticky lg:top-18 lg:max-h-[calc(100vh-5.5rem)] lg:self-start lg:overflow-y-auto">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="text-base font-semibold text-slate-950">{tool.title}</h2>
            {metadata ? (
              <div className="mt-3 rounded-lg border border-slate-200 p-3">
                <p className="flex items-center gap-1.5 text-sm font-medium text-slate-900">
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
              <OptionsForm tool={tool} values={values} assets={assets} disabled={busy} onChange={(key, value) => setValues((current) => ({ ...current, [key]: value }))} onAssetChange={onAssetChange} />
            </div>
            {chosenAsset.notice ? (
              <Alert tone="error" className="mt-3" onClose={chosenAsset.clearNotice}>
                {chosenAsset.notice}
              </Alert>
            ) : null}
            <div className="mt-5 hidden lg:block">{actionButton}</div>
            <p className="mt-3 min-h-5 text-center text-sm text-slate-600" data-testid="action-hint">
              {problem ?? (lockedItems.length ? "A file still needs its password." : "")}
            </p>
            {isHtml ? (
              <p className="mt-1 rounded-lg border border-slate-200 p-3 text-xs leading-5 text-slate-600" data-testid="print-hint">
                The button opens the print dialog of your browser. Choose <strong className="text-slate-900">Save as PDF</strong> as the printer there: the browser writes the PDF, and asks you where to save it.
              </p>
            ) : null}
            {meter ? (
              <div className="mt-3 rounded-lg border border-slate-200 p-3" data-testid="device-meter" data-verdict={meter.verdict}>
                <p className="text-xs leading-5 text-slate-600">
                  Memory for this task: about <strong className="text-slate-900">{roundedSize(meter.estimateBytes)}</strong> of the {roundedSize(meter.budgetBytes)} this device may give it{device?.provisional ? " (a cautious limit for phones)" : ""}.
                </p>
                <div className="mt-2">
                  <ProgressBar value={meter.estimateBytes / meter.budgetBytes} tone={meter.verdict === "run" ? "emerald" : meter.verdict === "warn" ? "brand" : "red"} />
                </div>
                {meter.verdict === "warn" ? <p className="mt-2 text-xs font-medium text-amber-700">Large for this device: you are asked before it starts.</p> : null}
                {meter.verdict === "refuse" ? <p className="mt-2 text-xs font-medium text-red-700">{tooLarge}</p> : null}
              </div>
            ) : null}
            {cautionNote}
            {officeNote}
          </div>
        </aside>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 p-3 backdrop-blur lg:hidden" data-testid="action-bar">{actionButton}</div>

      {dropOverlay}

      {promptItem ? (
        <PasswordPrompt
          key={`${promptItem.localId}:${promptItem.password ?? ""}`}
          fileName={promptItem.name}
          incorrect={Boolean(pdfStates[promptItem.localId]?.wrongPassword) || Boolean(passwordFailure && failure?.code === "WRONG_PASSWORD")}
          onSubmit={(password) => {
            chosenFiles.setPassword(promptItem.localId, password);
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
