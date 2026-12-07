"use client";

/** The screen after a task: download, what happened, and what to do next. */
import clsx from "clsx";
import { ArrowRight, CircleCheck, Clock, Download, FileText, MonitorSmartphone, RotateCcw, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";

import { formatBytes, formatRetention, plural } from "@/lib/format";
import { getTool } from "@/lib/tools/registry";
import type { ToolDefinition } from "@/lib/tools/types";

import { api, usePendingFiles } from "../providers";
import { ToolIcon } from "../tool-icon";
import { Alert, Badge, Button, ButtonLink } from "../ui";
import type { JobOutput, JobView } from "./use-job";

interface Change {
  type: "added" | "removed" | "changed";
  oldPage: number | null;
  newPage: number | null;
  oldText: string;
  newText: string;
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-xl bg-slate-50 px-4 py-3 ring-1 ring-slate-200">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-0.5 text-lg font-bold text-slate-900">{value}</p>
    </div>
  );
}

function describePermissions(permissions: Record<string, unknown>): string[] {
  const yes = (value: unknown) => (value ? "allowed" : "not allowed");
  return [
    `Printing: ${permissions.printing === "high" ? "allowed" : permissions.printing === "low" ? "low resolution only" : "not allowed"}`,
    `Copying: ${yes(permissions.copying)}`,
    `Changing the document: ${yes(permissions.modifying)}`,
    `Comments: ${yes(permissions.annotating)}`,
    `Form filling: ${yes(permissions.formFilling)}`,
    `Page assembly: ${yes(permissions.assembly)}`,
  ];
}

/** Tool-specific figures from the engine's statistics. */
function Summary({ tool, stats, outputs }: { tool: ToolDefinition; stats: Record<string, unknown>; outputs: JobOutput[] }) {
  const cards: ReactNode[] = [];
  const number = (key: string) => (typeof stats[key] === "number" ? (stats[key] as number) : null);

  if (number("originalSize") !== null && number("outputSize") !== null) {
    const before = number("originalSize") as number;
    const after = number("outputSize") as number;
    const saved = number("savedPercent") ?? 0;
    cards.push(<Stat key="size" label="File size" value={`${formatBytes(before)} → ${formatBytes(after)}`} />);
    cards.push(<Stat key="saved" label={after < before ? "Saved" : "Change"} value={after < before ? `${saved}% smaller` : after === before ? "No change" : `${Math.round(((after - before) * 100) / before)}% larger`} />);
  }
  if (tool.slug === "merge-pdf" && number("pages") !== null) {
    cards.push(<Stat key="pages" label="Merged document" value={`${plural(number("pages") as number, "page")} from ${plural(number("files") ?? 0, "file")}`} />);
  }
  if (tool.slug === "split-pdf") {
    cards.push(<Stat key="files" label="Files created" value={outputs.length} />);
  }
  if (number("documents") !== null && number("pages") !== null) {
    // Word, Excel and PowerPoint documents: one PDF for each.
    cards.push(<Stat key="documents" label="Converted" value={`${plural(number("documents") as number, "document")}, ${plural(number("pages") as number, "page")}`} />);
  }
  if (number("books") !== null && number("pages") !== null) {
    // E-books: one PDF for each.
    cards.push(<Stat key="books" label="Converted" value={`${plural(number("books") as number, "book")}, ${plural(number("pages") as number, "page")}`} />);
  }
  if (number("removed") !== null) {
    cards.push(<Stat key="removed" label="Pages removed" value={`${number("removed")} of ${number("sourcePages")}`} />);
  }
  if (number("extracted") !== null) {
    cards.push(<Stat key="extracted" label="Pages extracted" value={`${number("extracted")} of ${number("sourcePages")}`} />);
  }
  if (number("rotatedPages") !== null) {
    cards.push(<Stat key="rotated" label="Pages rotated" value={number("rotatedPages")} />);
  }
  if (number("cropped") !== null) {
    cards.push(<Stat key="cropped" label="Pages cropped" value={`${number("cropped")} of ${number("pages")}`} />);
  }
  if (tool.slug === "repair-pdf") {
    cards.push(<Stat key="recovered" label="Pages recovered" value={number("pages") ?? "-"} />);
    cards.push(<Stat key="damage" label="Damage found" value={stats.damageFound ? "Yes, repaired" : "None"} />);
  }
  if (tool.slug === "flatten-pdf") {
    cards.push(<Stat key="flat" label="Flattened" value={stats.rasterized ? "Whole pages" : `${plural(number("formFields") ?? 0, "field")}, ${plural(number("annotations") ?? 0, "annotation")}`} />);
  }
  if (number("images") !== null) {
    cards.push(<Stat key="images" label={tool.category === "to-pdf" ? "Images converted" : "Images created"} value={number("images")} />);
  }
  if (number("slides") !== null) {
    cards.push(<Stat key="slides" label="Slides made" value={plural(number("slides") as number, "slide")} />);
  }
  if (number("characters") !== null) {
    cards.push(<Stat key="characters" label="Characters extracted" value={(number("characters") as number).toLocaleString("en")} />);
  }
  if (number("ocrPages")) {
    cards.push(<Stat key="ocr" label="Pages read with OCR" value={number("ocrPages")} />);
  }
  if (number("applied") !== null) {
    cards.push(<Stat key="applied" label="Changes applied" value={number("applied")} />);
  }
  if (number("filled") !== null) {
    cards.push(<Stat key="filled" label="Fields filled" value={`${number("filled")} of ${number("fields")}`} />);
  }
  if (number("redactions") !== null) {
    cards.push(<Stat key="redactions" label="Redactions applied" value={`${number("redactions")} on ${plural(number("pagesAffected") ?? 0, "page")}`} />);
  }
  if (typeof stats.encryption === "string") {
    cards.push(<Stat key="encryption" label="Encryption" value={stats.encryption} />);
  }
  if (stats.digitalSignature && typeof stats.digitalSignature === "object") {
    cards.push(<Stat key="signature" label="Digital signature" value={stats.digitalSignature && (stats.digitalSignature as { locked?: boolean }).locked ? "Applied and certified" : "Applied"} />);
  }
  if (typeof stats.engine === "string" && tool.category === "to-pdf") {
    const engines: Record<string, string> = { libreoffice: "LibreOffice", chromium: "Chromium", mupdf: "Built-in", builtin: "Built-in" };
    cards.push(<Stat key="engine" label="Converted with" value={String(stats.engine).split(", ").map((name) => engines[name] ?? name).join(", ")} />);
  }

  const removed = stats.removed && typeof stats.removed === "object" ? Object.entries(stats.removed as Record<string, string>) : [];
  const permissions = stats.permissions && typeof stats.permissions === "object" ? describePermissions(stats.permissions as Record<string, unknown>) : [];
  const actions = Array.isArray(stats.actions) ? (stats.actions as string[]) : [];
  const messages = Array.isArray(stats.messages) ? (stats.messages as string[]) : [];
  const signature = stats.digitalSignature as { subject?: string } | null | undefined;

  if (cards.length === 0 && removed.length === 0 && permissions.length === 0 && actions.length === 0) {
    return null;
  }
  return (
    <div className="space-y-4">
      {cards.length ? <div className="grid gap-3 sm:grid-cols-2">{cards}</div> : null}
      {signature?.subject ? <p className="text-sm text-slate-600">Signed by: {signature.subject}</p> : null}
      {removed.length ? (
        <div className="rounded-xl bg-slate-50 p-4 ring-1 ring-slate-200">
          <p className="text-sm font-semibold text-slate-900">Metadata that was removed</p>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            {removed.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-slate-500">{label}</dt>
                <dd className="break-words text-slate-800 line-through decoration-slate-400">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}
      {permissions.length || actions.length || messages.length ? (
        <ul className="list-disc space-y-1 rounded-xl bg-slate-50 py-3 pl-8 pr-4 text-sm text-slate-700 ring-1 ring-slate-200">
          {[...permissions, ...actions, ...messages].map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function ChangeReport({ stats }: { stats: Record<string, unknown> }) {
  const totals = (stats.totals ?? {}) as Record<string, number>;
  const changes = (Array.isArray(stats.changes) ? stats.changes : []) as Change[];
  const overlay = (Array.isArray(stats.pagesWithDifferences) ? stats.pagesWithDifferences : []) as Array<{ page: number; changedPercent: number }>;
  if (stats.identical) {
    return (
      <Alert tone="success" title="No differences found">
        {stats.mode === "overlay" ? "The pages look identical." : "The text of both documents is identical."}
      </Alert>
    );
  }
  if (stats.mode === "overlay") {
    return (
      <div className="rounded-xl bg-slate-50 p-4 ring-1 ring-slate-200">
        <p className="text-sm font-semibold text-slate-900">Pages with visual differences ({overlay.length})</p>
        <ul className="mt-2 flex flex-wrap gap-2">
          {overlay.map((entry) => (
            <li key={entry.page}>
              <Badge tone="amber">
                Page {entry.page}: {entry.changedPercent}%
              </Badge>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  const tones = { added: "emerald", removed: "red", changed: "amber" } as const;
  return (
    <div>
      <div className="grid grid-cols-3 gap-3">
        <Stat label="Changed" value={totals.changed ?? 0} />
        <Stat label="Added" value={totals.added ?? 0} />
        <Stat label="Removed" value={totals.removed ?? 0} />
      </div>
      <div className="mt-4 max-h-96 overflow-auto rounded-xl ring-1 ring-slate-200">
        <table className="w-full text-left text-sm">
          <thead className="sticky top-0 bg-slate-100 text-xs uppercase tracking-wide text-slate-600">
            <tr>
              <th className="px-3 py-2">Change</th>
              <th className="px-3 py-2">Page</th>
              <th className="px-3 py-2">Old version</th>
              <th className="px-3 py-2">New version</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 bg-white">
            {changes.map((change, index) => (
              <tr key={index} className="align-top">
                <td className="px-3 py-2">
                  <Badge tone={tones[change.type]}>{change.type}</Badge>
                </td>
                <td className="whitespace-nowrap px-3 py-2 tabular-nums text-slate-600">{change.newPage ?? change.oldPage}</td>
                <td className={clsx("px-3 py-2", change.oldText ? "bg-red-50/60 text-slate-800" : "text-slate-400")}>{change.oldText || "-"}</td>
                <td className={clsx("px-3 py-2", change.newText ? "bg-emerald-50/60 text-slate-800" : "text-slate-400")}>{change.newText || "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {stats.truncated ? <p className="mt-2 text-xs text-slate-500">Only the first {changes.length} changes are listed here. The report contains all of them.</p> : null}
    </div>
  );
}

function outputDetail(output: JobOutput): string {
  const parts = [formatBytes(output.size)];
  if (typeof output.pages === "number") {
    parts.push(plural(output.pages, "page"));
  }
  if (typeof output.width === "number" && typeof output.height === "number") {
    parts.push(`${output.width} × ${output.height} px`);
  }
  if (typeof output.savedPercent === "number") {
    parts.push(output.reduced === false ? "already compressed, unchanged" : `${output.savedPercent}% smaller`);
  }
  return parts.join(" · ");
}

interface ResultPanelProps {
  tool: ToolDefinition;
  job: JobView;
  retentionMinutes: number;
  onRestart: () => void;
}

export function ResultPanel({ tool, job, retentionMinutes, onRestart }: ResultPanelProps) {
  const router = useRouter();
  const pending = usePendingFiles();
  const [deleted, setDeleted] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const result = job.result;
  if (!result) {
    return null;
  }
  const outputs = result.outputs;
  const single = outputs.length === 1;
  const firstPdf = outputs.find((output) => output.mime === "application/pdf");
  const nextTools = (tool.next ?? []).map((slug) => getTool(slug)).filter((candidate): candidate is ToolDefinition => Boolean(candidate));

  const deleteNow = async () => {
    setWorking("delete");
    setProblem(null);
    try {
      await api(`/api/jobs/${job.id}`, { method: "DELETE" });
      setDeleted(true);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "The files could not be deleted.");
    } finally {
      setWorking(null);
    }
  };

  const continueWith = async (next: ToolDefinition) => {
    if (!firstPdf) {
      return;
    }
    setWorking(next.slug);
    setProblem(null);
    try {
      // A result that was made on this device is at hand; one on the server is fetched.
      let blob = firstPdf.blob;
      if (!blob) {
        const response = await fetch(firstPdf.url);
        if (!response.ok) {
          throw new Error("The file is no longer available.");
        }
        blob = await response.blob();
      }
      pending.put([new File([blob], firstPdf.name, { type: "application/pdf" })]);
      router.push(`/${next.slug}`);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "The file could not be passed on.");
      setWorking(null);
    }
  };

  return (
    <div className="mx-auto max-w-3xl animate-rise" data-testid="result-panel">
      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-card sm:p-8">
        <div className="flex flex-col items-center text-center">
          <span className="flex size-14 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
            <CircleCheck className="size-8" aria-hidden />
          </span>
          <h2 className="mt-4 text-2xl font-bold tracking-tight text-slate-950">{tool.doneTitle}</h2>
          {deleted ? (
            <p className="mt-2 text-slate-600">The uploaded files and the results have been deleted from the server.</p>
          ) : (
            <>
              <ButtonLink href={result.downloadUrl ?? outputs[0].url} variant="primary" size="lg" className="mt-6 h-16 px-10 text-lg" download={result.downloadName ?? true} data-testid="download-all">
                <Download className="size-5" aria-hidden />
                {single ? `Download ${outputs[0].name.split(".").pop()?.toUpperCase() ?? "file"}` : `Download all (${outputs.length} files, ZIP)`}
              </ButtonLink>
              {job.local ? (
                <p className="mt-3 flex items-center gap-1.5 text-xs text-slate-500" data-testid="result-place">
                  <MonitorSmartphone className="size-3.5" aria-hidden /> Made on this device. The {single ? "file exists" : "files exist"} in this tab only: download {single ? "it" : "them"} before you close or reload the page.
                </p>
              ) : (
                <p className="mt-3 flex items-center gap-1.5 text-xs text-slate-500" data-testid="result-place">
                  <Clock className="size-3.5" aria-hidden /> Available for {formatRetention(retentionMinutes)}, then deleted automatically.
                </p>
              )}
            </>
          )}
        </div>

        {result.notes.length ? (
          <div className="mt-6 space-y-2">
            {result.notes.map((note) => (
              <Alert key={note} tone="info">
                {note}
              </Alert>
            ))}
          </div>
        ) : null}

        <div className="mt-6 space-y-4">
          {tool.slug === "compare-pdf" ? <ChangeReport stats={result.stats} /> : <Summary tool={tool} stats={result.stats} outputs={outputs} />}
        </div>

        {!deleted ? (
          <div className="mt-6">
            <p className="text-sm font-semibold text-slate-900">{single ? "File" : `Files (${outputs.length})`}</p>
            <ul className="mt-2 max-h-72 divide-y divide-slate-200 overflow-auto rounded-xl ring-1 ring-slate-200">
              {outputs.map((output) => (
                <li key={output.index} className="flex items-center gap-3 bg-white px-3 py-2.5">
                  <FileText className="size-5 shrink-0 text-slate-400" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-slate-900">{output.name}</span>
                    <span className="block text-xs text-slate-500">{outputDetail(output)}</span>
                  </span>
                  <a href={output.url} download={output.name} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-semibold text-brand-700 hover:bg-brand-50" data-testid="output-link">
                    <Download className="size-4" aria-hidden /> Download
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {problem ? (
          <Alert tone="error" className="mt-4">
            {problem}
          </Alert>
        ) : null}

        <div className="mt-6 flex flex-wrap justify-center gap-3 border-t border-slate-200 pt-6">
          <Button variant="secondary" onClick={onRestart} data-testid="restart">
            <RotateCcw className="size-4" aria-hidden /> Process another file
          </Button>
          {/* A result that was made on this device was never anywhere else: there is nothing to delete but this tab's copy, which goes with "Process another file". */}
          {!deleted && !job.local ? (
            <Button variant="ghost" loading={working === "delete"} onClick={deleteNow} className="text-red-700 hover:bg-red-50">
              <Trash2 className="size-4" aria-hidden /> Delete files now
            </Button>
          ) : null}
        </div>
      </div>

      {!deleted && firstPdf && nextTools.length ? (
        <div className="mt-6 rounded-3xl border border-slate-200 bg-white p-6 shadow-card">
          <p className="text-sm font-semibold text-slate-900">Continue with this file</p>
          <div className="mt-3 grid gap-2 sm:grid-cols-3">
            {nextTools.map((next) => (
              <button key={next.slug} type="button" disabled={working !== null} onClick={() => continueWith(next)} className="flex items-center gap-3 rounded-xl border border-slate-200 p-3 text-left transition hover:border-brand-400 hover:bg-brand-50 disabled:opacity-50">
                <ToolIcon icon={next.icon} category={next.category} size="sm" />
                <span className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-900">{next.title}</span>
                <ArrowRight className="size-4 shrink-0 text-slate-400" aria-hidden />
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
