"use client";

/**
 * HTML to PDF: an HTML file or pasted code, shown in a frame without rights and printed by the
 * browser itself. The visitor chooses "Save as PDF" in the print dialog; nothing is uploaded and
 * nothing the document names is fetched (src/lib/html-print.ts says how that is kept).
 */
import clsx from "clsx";
import { Code, FileCode, Printer } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from "react";

import { formatBytes } from "@/lib/format";
import { decodeHtml, documentKey, FRAME_SANDBOX, leftOutInWords, prepareForPrint, printSettings } from "@/lib/html-print";

import { Alert } from "../ui";
import type { ChosenFiles } from "./use-chosen-files";
import type { WorkspacePayload } from "./workspace-types";

type SourceType = "file" | "code";

/** A document of more than this many bytes is not put into a frame: a browser would hold it several times over. */
const MAX_DOCUMENT_BYTES = 32 * 1024 * 1024;

/** The preview shows this much of a very long or very wide document, in pixels; the printout has all of it. */
const MAX_PREVIEW_PIXELS = 30_000;

/** What was typed is shown in the preview when the typing has paused for this long. */
const PREVIEW_AFTER_MS = 300;

/** Asks the browser to print the document in the frame; false when there is nothing to print yet. */
export type PrintsDocument = () => boolean;

export function HtmlSource({
  chosenFiles,
  busy,
  values,
  printRef,
  onPayload,
}: {
  chosenFiles: ChosenFiles;
  busy: boolean;
  /** The options of the tool: paper, orientation, margins, backgrounds. */
  values: Record<string, unknown>;
  /** Where the workspace finds the function that opens the print dialog. */
  printRef: MutableRefObject<PrintsDocument | null>;
  onPayload: (payload: WorkspacePayload) => void;
}) {
  const [type, setType] = useState<SourceType>("file");
  const [code, setCode] = useState("");
  const [shownCode, setShownCode] = useState("");
  const [read, setRead] = useState<{ localId: string; html: string | null; problem: string | null } | null>(null);
  /** The document the print dialog was last opened for: what is said about it holds until the document changes. */
  const [askedFor, setAskedFor] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  /** How large the document is as the frame shows it: the frame is made that large, and the box around it scrolls. */
  const [extent, setExtent] = useState<{ of: string; width: number; height: number } | null>(null);
  /** The document the frame shows: the name of the one whose frame has said that it is there. */
  const [shownKey, setShownKey] = useState<string | null>(null);
  const file = chosenFiles.items[0];
  const fileReady = file?.status === "ready";

  const tooLarge = file && file.size > MAX_DOCUMENT_BYTES ? `“${file.name}” is ${formatBytes(file.size)}: too large to be shown and printed here.` : null;

  // The file is read here, on this device: its bytes become the text a browser would make of them.
  useEffect(() => {
    if (!file || !fileReady || tooLarge) {
      return;
    }
    let cancelled = false;
    file.file
      .arrayBuffer()
      .then((buffer) => {
        if (!cancelled) {
          setRead({ localId: file.localId, html: decodeHtml(new Uint8Array(buffer)), problem: null });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRead({ localId: file.localId, html: null, problem: `“${file.name}” could not be read any more. It may have been moved or deleted since you chose it.` });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [file, fileReady, tooLarge]);

  // The preview follows the typing a moment later; whether there is anything to print is known at once.
  useEffect(() => {
    const timer = setTimeout(() => setShownCode(code), PREVIEW_AFTER_MS);
    return () => clearTimeout(timer);
  }, [code]);

  /** What was read of the file that is chosen now - not of the one before it. */
  const current = read && file && fileReady && !tooLarge && read.localId === file.localId ? read : null;
  const html = type === "code" ? shownCode : (current?.html ?? null);
  const name = type === "file" && file ? file.name.replace(/\.[^.]+$/, "") || "document" : "document";
  const settings = useMemo(() => printSettings(values), [values]);
  const prepared = useMemo(() => (html !== null && html.trim() !== "" ? prepareForPrint(html, settings, name) : null), [html, settings, name]);
  const settled = type === "file" || code === shownCode;
  // Every document gets a frame of its own, and may be printed once that frame shows it. A frame that is
  // handed one document after another - the paper is changed, then the margins - is not certain to show
  // the last one: a WebKit build was seen to keep an earlier one, and what is printed is what the frame shows.
  const preparedDocument = prepared?.document ?? null;
  const frameKey = useMemo(() => (preparedDocument === null ? null : documentKey(preparedDocument)), [preparedDocument]);
  const frameShows = frameKey !== null && shownKey === frameKey;
  const printable = prepared !== null && !prepared.empty && settled && frameShows;

  const asked = prepared !== null && askedFor === prepared.document;

  // Reported before the browser paints, so that the button never offers what cannot be done.
  useLayoutEffect(() => {
    let hint: string | null = null;
    if (type === "code") {
      hint = code.trim() === "" ? "Paste the HTML code to print." : !settled ? "Preparing the preview…" : prepared?.empty ? "This code shows nothing that could be printed." : null;
    } else if (!file) {
      hint = "Choose the HTML file to print.";
    } else if (file.status === "error") {
      hint = file.error ?? "The file cannot be used.";
    } else if (tooLarge ?? current?.problem) {
      hint = tooLarge ?? current?.problem ?? null;
    } else if (!prepared) {
      hint = current && current.html !== null ? "This file is empty." : "The file is being read.";
    } else if (prepared.empty) {
      hint = "This file shows nothing that could be printed.";
    }
    if (hint === null && prepared && !prepared.empty && !frameShows) {
      hint = "Preparing the preview…";
    }
    onPayload({ options: {}, assets: {}, ready: printable && hint === null, hint });
  }, [type, code, settled, file, tooLarge, current, prepared, printable, frameShows, onPayload]);

  // The workspace's button opens the browser's print dialog for the document in the frame - and for nothing else on the page.
  useEffect(() => {
    printRef.current = () => {
      const target = frame.current?.contentWindow;
      if (!printable || !target || !prepared) {
        return false;
      }
      setAskedFor(prepared.document);
      target.focus();
      target.print();
      return true;
    };
    return () => {
      printRef.current = null;
    };
  }, [printRef, printable, prepared]);

  const tabs: Array<{ id: SourceType; label: string; icon: typeof FileCode }> = [
    { id: "file", label: "HTML file", icon: FileCode },
    { id: "code", label: "Paste code", icon: Code },
  ];
  const notes = prepared ? leftOutInWords(prepared.leftOut) : [];

  return (
    <div className="rounded-2xl bg-white p-5 shadow-card ring-1 ring-slate-200 sm:p-6">
      <div className="flex gap-1 rounded-xl bg-slate-100 p-1" role="tablist" aria-label="HTML source">
        {tabs.map((tab) => (
          <button key={tab.id} type="button" role="tab" aria-selected={type === tab.id} disabled={busy} onClick={() => setType(tab.id)} className={clsx("flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-sm font-semibold transition", type === tab.id ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900")} data-testid={`html-tab-${tab.id}`}>
            <tab.icon className="size-4" aria-hidden />
            {tab.label}
          </button>
        ))}
      </div>

      <div className="mt-5">
        {type === "file" ? (
          <div>
            <input
              ref={fileInput}
              type="file"
              accept=".html,.htm,.xhtml,text/html"
              className="hidden"
              data-testid="html-file-input"
              onChange={(event) => {
                const chosen = event.target.files?.[0];
                if (chosen) {
                  if (file) {
                    chosenFiles.replace(file.localId, chosen);
                  } else {
                    chosenFiles.add([chosen]);
                  }
                }
                event.target.value = "";
              }}
            />
            {file ? (
              <div className="rounded-xl border border-slate-300 p-4" data-testid="html-file">
                <div className="flex items-center gap-3">
                  <FileCode className="size-6 shrink-0 text-slate-500" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-slate-900">{file.name}</span>
                    <span className="block text-xs text-slate-500">{formatBytes(file.size)}</span>
                  </span>
                  <button type="button" disabled={busy} onClick={() => fileInput.current?.click()} className="text-sm font-semibold text-brand-700 hover:underline">
                    Replace
                  </button>
                  <button type="button" disabled={busy} onClick={() => chosenFiles.remove(file.localId)} className="text-sm font-semibold text-slate-600 hover:text-red-600">
                    Remove
                  </button>
                </div>
                {file.status === "error" ? <p className="mt-2 text-sm font-medium text-red-600">{file.error}</p> : null}
                {(tooLarge ?? current?.problem) ? <p className="mt-2 text-sm font-medium text-red-600">{tooLarge ?? current?.problem}</p> : null}
              </div>
            ) : (
              <button type="button" disabled={busy} onClick={() => fileInput.current?.click()} className="flex w-full flex-col items-center gap-2 rounded-xl border-2 border-dashed border-slate-300 px-4 py-10 text-slate-600 transition hover:border-brand-500 hover:bg-brand-50">
                <FileCode className="size-7" aria-hidden />
                <span className="text-sm font-semibold">Choose an HTML file</span>
                <span className="max-w-md text-center text-xs text-slate-500">The file stays on this device. What it shows is what is written in it: pictures and styles that lie behind an address are not fetched.</span>
              </button>
            )}
            {chosenFiles.notice ? (
              <Alert tone="error" className="mt-3" onClose={chosenFiles.clearNotice}>
                {chosenFiles.notice}
              </Alert>
            ) : null}
          </div>
        ) : (
          <div>
            <label htmlFor="html-code" className="mb-1.5 block text-sm font-medium text-slate-800">
              HTML code
            </label>
            <textarea id="html-code" className="input min-h-40 font-mono text-xs leading-5" spellCheck={false} placeholder={"<h1>Hello</h1>\n<p>Paste your HTML here.</p>"} value={code} disabled={busy} maxLength={2_000_000} onChange={(event) => setCode(event.target.value)} data-testid="html-code" />
          </div>
        )}
      </div>

      {prepared ? (
        <div className="mt-5">
          <p className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-slate-800">
            <Printer className="size-4 text-slate-500" aria-hidden /> Preview
            <span className="font-normal text-slate-500">- as a screen shows it; the print dialog shows the pages</span>
          </p>
          {/*
            No scripts, no forms, no windows, no way out - and nothing in it can be clicked or reached with the
            keyboard: the document can be looked at and printed, and that is all. The frame is as large as the
            document, and the box around it is what scrolls.
          */}
          <div className="h-[28rem] overflow-auto rounded-xl border border-slate-300 bg-white" data-testid="html-preview">
            <iframe
              key={frameKey}
              ref={frame}
              title="The document that will be printed"
              sandbox={FRAME_SANDBOX}
              srcDoc={prepared.document}
              referrerPolicy="no-referrer"
              inert
              tabIndex={-1}
              className="block w-full border-0"
              style={extent && extent.of === prepared.document ? { height: extent.height, minWidth: extent.width } : { height: "28rem" }}
              onLoad={(event) => {
                const inner = event.currentTarget.contentDocument?.documentElement;
                if (inner) {
                  setExtent({ of: prepared.document, width: Math.min(inner.scrollWidth, MAX_PREVIEW_PIXELS), height: Math.min(Math.max(inner.scrollHeight, 120), MAX_PREVIEW_PIXELS) });
                }
                setShownKey(frameKey);
              }}
              data-testid="html-frame"
            />
          </div>
          {notes.length > 0 ? (
            <ul className="mt-3 space-y-1 rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-900 ring-1 ring-amber-200" data-testid="html-left-out">
              {notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {asked ? (
        <Alert tone="info" className="mt-4" onClose={() => setAskedFor(null)}>
          <span data-testid="html-printed">
            The print dialog of your browser was opened for this document. Choose <strong>Save as PDF</strong> as the printer there (it may be called “Microsoft Print to PDF” or “Save to PDF”), and switch off “Headers and footers” if the date and the page address should not be printed on the pages.
          </span>
        </Alert>
      ) : null}
    </div>
  );
}
