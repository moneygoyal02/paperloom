"use client";

/**
 * The page of the engine check: runs the checks of suite.ts in this browser and shows what they
 * found. The report can be saved as a file; it is not sent anywhere.
 *
 * Addresses: `?auto=1` starts at once, `?heavy=1` includes the jobs of several hundred megabytes,
 * `?only=memory,network` runs some sections, `?sink=http://127.0.0.1:9` names the foreign address
 * that the probes try to reach (the verification script listens there).
 */
import { CheckCircle2, CircleSlash, Download, Info, Loader2, Play, XCircle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { buttonClass } from "@/components/button-class";

import { BUILT_SITE, runEngineCheck, SECTIONS, type CheckOutcome } from "./suite";
import type { CheckEntry, CheckReport, CheckStatus } from "./types";

declare global {
  interface Window {
    /** For whoever drives the page: the outcome of the last run. */
    __paperloomCheck?: CheckOutcome & { state: "running" | "done" };
  }
}

const STATUS_STYLE: Record<CheckStatus, { icon: typeof Info; className: string; label: string }> = {
  pass: { icon: CheckCircle2, className: "text-emerald-600", label: "Passed" },
  fail: { icon: XCircle, className: "text-red-600", label: "Failed" },
  skipped: { icon: CircleSlash, className: "text-slate-400", label: "Skipped" },
  info: { icon: Info, className: "text-sky-600", label: "Recorded" },
};

function shown(value: unknown): string {
  if (value === undefined) {
    return "";
  }
  return typeof value === "string" ? value : JSON.stringify(value);
}

function Entry({ entry }: { entry: CheckEntry }) {
  const style = STATUS_STYLE[entry.status];
  const Icon = style.icon;
  const value = shown(entry.value);
  return (
    <li className="flex gap-3 py-2" data-check-status={entry.status}>
      <Icon className={`mt-0.5 size-5 shrink-0 ${style.className}`} aria-label={style.label} />
      <div className="min-w-0">
        <p className="text-sm font-medium text-slate-900">{entry.name}</p>
        {entry.detail ? <p className={`mt-0.5 break-words text-sm ${entry.status === "fail" ? "text-red-700" : "text-slate-600"}`}>{entry.detail}</p> : null}
        {value ? <p className="mt-0.5 break-words font-mono text-xs text-slate-500">{value}</p> : null}
      </div>
    </li>
  );
}

export function EngineCheck() {
  const [report, setReport] = useState<CheckReport | null>(null);
  const [running, setRunning] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [heavy, setHeavy] = useState(false);
  const started = useRef(false);

  const start = useCallback(async (settings: { heavy: boolean; only: string[] | null; sink: string }) => {
    setRunning(true);
    setProblem(null);
    setReport(null);
    document.documentElement.dataset.engineCheck = "running";
    try {
      const outcome = await runEngineCheck({
        ...settings,
        onUpdate: (current) => {
          setReport(current);
          window.__paperloomCheck = { report: current, files: window.__paperloomCheck?.files ?? {}, state: "running" };
        },
      });
      window.__paperloomCheck = { ...outcome, state: "done" };
      setReport(outcome.report);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setRunning(false);
      document.documentElement.dataset.engineCheck = "done";
    }
  }, []);

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    setHeavy(query.get("heavy") === "1");
    if (query.get("auto") === "1" && !started.current) {
      started.current = true;
      const only = query.get("only");
      void start({
        heavy: query.get("heavy") === "1",
        only: only ? only.split(",").filter(Boolean) : null,
        // An address nothing listens on, unless a test names its own listener.
        sink: query.get("sink") ?? "http://127.0.0.1:9",
      });
    }
  }, [start]);

  const save = useCallback(() => {
    if (!report) {
      return;
    }
    const address = URL.createObjectURL(new Blob([`${JSON.stringify(report, null, 2)}\n`], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = address;
    link.download = `paperloom-engine-check-${report.started.slice(0, 19).replace(/[:T]/g, "-")}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(address), 10_000);
  }, [report]);

  /** Save a file the check produced, the way a result is saved: an address of this tab, and a link that is clicked. */
  const saveFile = useCallback((name: string) => {
    const blob = window.__paperloomCheck?.files?.[name];
    if (!blob) {
      return;
    }
    const address = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = address;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(address), 10_000);
  }, []);

  const failed = report ? report.totals.fail : 0;
  const finished = Boolean(report?.finished);
  const hasArchive = finished && Boolean(report?.sections.some((section) => section.id === "download"));

  return (
    <div className="container-page pt-10 sm:pt-14" data-engine-check={running ? "running" : finished ? "done" : "idle"}>
      <div className="max-w-3xl">
        <h1 className="text-4xl font-extrabold tracking-tight text-slate-950">Engine check</h1>
        <p className="mt-3 text-lg leading-8 text-slate-600">
          This page tests, in your browser, the engine that processes files on your own device: that it gives the right files, how it behaves when a task is
          cancelled or runs out of memory, and that nothing can leave the page. It works on sample files of this site, not on yours, and its report stays here
          until you save it.
        </p>
        {!BUILT_SITE ? (
          <p className="mt-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-950 ring-1 ring-amber-200">
            This is the development server. The checks of the network policy and of the lock-down only count on the built site (<code>npm run build</code>, then <code>npm run serve</code>).
          </p>
        ) : null}
        <div className="mt-6 flex flex-wrap items-center gap-4">
          <button type="button" className={buttonClass("primary", "lg")} disabled={running} onClick={() => void start({ heavy, only: null, sink: "http://127.0.0.1:9" })}>
            {running ? <Loader2 className="size-5 animate-spin" /> : <Play className="size-5" />}
            {running ? "Checking" : report ? "Run again" : "Run the check"}
          </button>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={heavy} disabled={running} onChange={(event) => setHeavy(event.target.checked)} />
            Include jobs of several hundred megabytes
          </label>
          {report && finished ? (
            <button type="button" className={buttonClass("secondary", "lg")} onClick={save} data-save="report">
              <Download className="size-5" /> Save the report
            </button>
          ) : null}
          {hasArchive ? (
            <button type="button" className={buttonClass("secondary", "lg")} onClick={() => saveFile("results.zip")} data-save="archive">
              <Download className="size-5" /> Save the sample archive
            </button>
          ) : null}
        </div>
        {problem ? <p className="mt-4 text-sm text-red-700">{problem}</p> : null}
        {report ? (
          <p className="mt-6 text-sm font-semibold" data-check-totals={JSON.stringify(report.totals)}>
            <span className={failed > 0 ? "text-red-700" : "text-emerald-700"}>
              {finished ? (failed > 0 ? `${failed} checks failed` : "All checks passed") : "Running"}
            </span>
            <span className="ml-2 font-normal text-slate-600">
              {report.totals.pass} passed, {report.totals.fail} failed, {report.totals.skipped} skipped, {report.totals.info} recorded
            </span>
          </p>
        ) : null}
      </div>

      <div className="mt-8 max-w-4xl space-y-6">
        {(report?.sections ?? []).map((section) => (
          <section key={section.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-card" data-check-section={section.id}>
            <h2 className="flex flex-wrap items-baseline justify-between gap-2 text-lg font-bold text-slate-950">
              {section.title}
              <span className="text-xs font-normal text-slate-500">{section.milliseconds ? `${(section.milliseconds / 1000).toFixed(1)} s` : "running"}</span>
            </h2>
            <ul className="mt-2 divide-y divide-slate-100">
              {section.checks.map((entry, index) => (
                <Entry key={`${entry.name}-${index}`} entry={entry} />
              ))}
            </ul>
          </section>
        ))}
        {!report ? (
          <ul className="list-disc space-y-1 pl-5 text-sm text-slate-600">
            {SECTIONS.filter((section) => !section.optional).map((section) => (
              <li key={section.id}>{section.title}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
