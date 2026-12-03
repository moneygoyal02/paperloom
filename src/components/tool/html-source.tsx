"use client";

/** HTML to PDF source picker: a web address, an uploaded HTML file, or pasted markup. */
import clsx from "clsx";
import { Code, FileCode, Globe } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import { formatBytes } from "@/lib/format";

import { Alert, ProgressBar } from "../ui";
import type { Uploads } from "./use-uploads";
import type { WorkspacePayload } from "./workspace-types";

type SourceType = "url" | "file" | "code";

function normalizeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(candidate);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname.includes(".")) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

export function HtmlSource({ uploads, busy, chromium, onPayload }: { uploads: Uploads; busy: boolean; chromium: boolean; onPayload: (payload: WorkspacePayload) => void }) {
  const [type, setType] = useState<SourceType>("url");
  const [url, setUrl] = useState("");
  const [code, setCode] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const file = uploads.items[0];

  // Reported before the browser paints, so that a task is never started with the source of a moment ago.
  useLayoutEffect(() => {
    if (type === "url") {
      const normalized = normalizeUrl(url);
      onPayload({
        options: { source: { type: "url", url: normalized ?? "" } },
        assets: {},
        ready: normalized !== null,
        hint: normalized ? null : url.trim() ? "That does not look like a web address. Try something like https://example.com." : "Enter the address of the page to convert.",
      });
    } else if (type === "code") {
      onPayload({ options: { source: { type: "code", html: code } }, assets: {}, ready: code.trim().length > 0, hint: code.trim() ? null : "Paste the HTML code to convert." });
    } else {
      const ready = Boolean(file && file.status === "ready");
      onPayload({ options: { source: { type: "file" } }, assets: {}, ready, hint: ready ? null : file ? (file.status === "error" ? (file.error ?? "The upload failed.") : "The file is still uploading.") : "Choose the HTML file to convert." });
    }
  }, [type, url, code, file, onPayload]);

  const tabs: Array<{ id: SourceType; label: string; icon: typeof Globe }> = [
    { id: "url", label: "Web address", icon: Globe },
    { id: "file", label: "HTML file", icon: FileCode },
    { id: "code", label: "Paste code", icon: Code },
  ];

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
        {type === "url" ? (
          <div>
            <label htmlFor="html-url" className="mb-1.5 block text-sm font-medium text-slate-800">
              Address of the page
            </label>
            <input id="html-url" type="url" inputMode="url" autoComplete="url" className="input h-12 text-base" placeholder="https://example.com/article" value={url} disabled={busy} maxLength={2000} onChange={(event) => setUrl(event.target.value)} data-testid="html-url" />
            <p className="mt-2 text-xs leading-5 text-slate-500">The page is loaded by the server without your cookies, so only publicly reachable pages can be converted. Private and local network addresses are blocked.</p>
          </div>
        ) : null}

        {type === "file" ? (
          <div>
            <input
              ref={fileInput}
              type="file"
              accept=".html,.htm,text/html"
              className="hidden"
              data-testid="html-file-input"
              onChange={(event) => {
                const chosen = event.target.files?.[0];
                if (chosen) {
                  if (file) {
                    uploads.replace(file.localId, chosen);
                  } else {
                    uploads.add([chosen]);
                  }
                }
                event.target.value = "";
              }}
            />
            {file ? (
              <div className="rounded-xl border border-slate-300 p-4">
                <div className="flex items-center gap-3">
                  <FileCode className="size-6 shrink-0 text-slate-500" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-slate-900">{file.name}</span>
                    <span className="block text-xs text-slate-500">{formatBytes(file.size)}</span>
                  </span>
                  <button type="button" disabled={busy} onClick={() => fileInput.current?.click()} className="text-sm font-semibold text-brand-700 hover:underline">
                    Replace
                  </button>
                  <button type="button" disabled={busy} onClick={() => uploads.remove(file.localId)} className="text-sm font-semibold text-slate-600 hover:text-red-600">
                    Remove
                  </button>
                </div>
                {file.status === "uploading" ? (
                  <div className="mt-3">
                    <ProgressBar value={file.progress} />
                  </div>
                ) : null}
                {file.status === "error" ? <p className="mt-2 text-sm font-medium text-red-600">{file.error}</p> : null}
              </div>
            ) : (
              <button type="button" disabled={busy} onClick={() => fileInput.current?.click()} className="flex w-full flex-col items-center gap-2 rounded-xl border-2 border-dashed border-slate-300 px-4 py-10 text-slate-600 transition hover:border-brand-500 hover:bg-brand-50">
                <FileCode className="size-7" aria-hidden />
                <span className="text-sm font-semibold">Choose an HTML file</span>
                <span className="text-xs text-slate-500">Images and styles are loaded from the web addresses the file refers to.</span>
              </button>
            )}
            {uploads.notice ? (
              <Alert tone="error" className="mt-3" onClose={uploads.clearNotice}>
                {uploads.notice}
              </Alert>
            ) : null}
          </div>
        ) : null}

        {type === "code" ? (
          <div>
            <label htmlFor="html-code" className="mb-1.5 block text-sm font-medium text-slate-800">
              HTML code
            </label>
            <textarea id="html-code" className="input min-h-56 font-mono text-xs leading-5" spellCheck={false} placeholder={"<h1>Hello</h1>\n<p>Paste your HTML here.</p>"} value={code} disabled={busy} maxLength={2_000_000} onChange={(event) => setCode(event.target.value)} data-testid="html-code" />
          </div>
        ) : null}
      </div>

      {!chromium ? (
        <Alert tone="warning" className="mt-4">
          No Chromium browser is installed on this server, so a basic renderer is used: no JavaScript, limited CSS and no remote images.
        </Alert>
      ) : null}
    </div>
  );
}
