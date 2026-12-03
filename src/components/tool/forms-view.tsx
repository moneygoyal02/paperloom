"use client";

/** Form filling workspace: the PDF's own fields are shown as inputs on top of each page. */
import clsx from "clsx";
import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { EngineError } from "@/engine/protocol";
import { cn } from "@/lib/cn";

import { renderPage } from "../pdf/pdfjs";
import { useFitWidth } from "../pdf/use-fit-width";
import { api, RequestError } from "../providers";
import { Alert, IconButton, Spinner } from "../ui";
import { engineClient } from "./local-engine";
import type { PdfState } from "./use-pdf-documents";
import type { UploadItem } from "./use-uploads";
import type { WorkspacePayload } from "./workspace-types";

interface FormField {
  name: string;
  label: string;
  type: "text" | "checkbox" | "radio" | "select" | "list" | "signature" | "button" | "unknown";
  page: number;
  rect: [number, number, number, number];
  readOnly: boolean;
  required: boolean;
  value?: string;
  multiline?: boolean;
  password?: boolean;
  maxLength?: number;
  checked?: boolean;
  onState?: string;
  options?: Array<{ value: string; label: string }>;
}

type Values = Record<string, string | boolean>;

export function FormsView({ item, pdf, local, busy, onPayload }: { item: UploadItem; pdf: PdfState | undefined; local: boolean; busy: boolean; onPayload: (payload: WorkspacePayload) => void }) {
  const document = pdf?.status === "ready" ? pdf.document : null;
  const [fields, setFields] = useState<FormField[] | null>(null);
  const [xfa, setXfa] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [values, setValues] = useState<Values>({});
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  const [pageNumber, setPageNumber] = useState(1);
  const [view, setView] = useState<{ width: number; height: number; scale: number } | null>(null);
  const [frame, fitWidth, measured] = useFitWidth({ minimum: 260, maximum: 900, initial: 720 });
  const canvas = useRef<HTMLCanvasElement>(null);

  // Ask the engine which fields the document has. The same question either way: a tool that
  // works on this device asks the local engine, and the file stays where it is.
  const file = item.file;
  useEffect(() => {
    if (pdf?.status !== "ready" || (!local && !item.uploadId)) {
      return;
    }
    let cancelled = false;
    setFields(null);
    setProblem(null);
    const asked = local
      ? engineClient().then((client) => client.ask("form-fields", { blob: file, name: file.name, password: item.password ?? undefined }).done as unknown as Promise<{ fields: FormField[]; xfa: boolean }>)
      : api<{ fields: FormField[]; xfa: boolean }>("/api/inspect", { body: { uploadId: item.uploadId, password: item.password ?? undefined, action: "form-fields" } });
    asked
      .then((data) => {
        if (cancelled) {
          return;
        }
        const initial: Values = {};
        for (const field of data.fields) {
          if (field.type === "checkbox") {
            initial[field.name] = Boolean(field.checked);
          } else if (field.type === "radio") {
            if (field.checked && field.onState) {
              initial[field.name] = field.onState;
            } else if (!(field.name in initial)) {
              initial[field.name] = "";
            }
          } else if (field.type === "text" || field.type === "select" || field.type === "list") {
            initial[field.name] = field.value ?? "";
          }
        }
        setFields(data.fields);
        setXfa(data.xfa);
        setValues(initial);
        setDirty(new Set());
        const first = data.fields.find((field) => !field.readOnly && field.type !== "button" && field.type !== "signature");
        setPageNumber(first?.page ?? 1);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setProblem(error instanceof RequestError || error instanceof EngineError ? error.message : "The form could not be read.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [local, file, item.uploadId, item.password, pdf?.status]);

  useEffect(() => {
    if (!document || !canvas.current || !fields?.length || !measured) {
      return;
    }
    let cancelled = false;
    document
      .getPage(pageNumber)
      .then((page) => (cancelled || !canvas.current ? null : renderPage(page, canvas.current, fitWidth)))
      .then((drawn) => {
        if (!cancelled && drawn) {
          setView(drawn);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [document, pageNumber, fitWidth, measured, fields]);

  const fillable = useMemo(() => (fields ?? []).filter((field) => !field.readOnly && ["text", "checkbox", "radio", "select", "list"].includes(field.type)), [fields]);

  // Reported before the browser paints, so that a task is never started with the values of a moment ago.
  useLayoutEffect(() => {
    if (fields === null) {
      onPayload({ options: {}, assets: {}, ready: false, hint: problem ?? "Reading the form…" });
      return;
    }
    if (fillable.length === 0) {
      onPayload({ options: {}, assets: {}, ready: false, hint: "This PDF has no fields to fill in." });
      return;
    }
    const changed: Values = {};
    for (const name of dirty) {
      changed[name] = values[name];
    }
    const missing = fillable.find((field) => field.required && (values[field.name] === "" || values[field.name] === false || values[field.name] === undefined));
    const hint = dirty.size === 0 ? "Fill in at least one field." : missing ? `“${missing.label || missing.name}” is a required field.` : null;
    onPayload({ options: { values: changed }, assets: {}, ready: hint === null, hint });
  }, [fields, fillable, values, dirty, problem, onPayload]);

  const setValue = (name: string, value: string | boolean) => {
    setValues((current) => ({ ...current, [name]: value }));
    setDirty((current) => new Set(current).add(name));
  };

  if (problem) {
    return (
      <Alert tone="error" title="The form could not be read">
        {problem}
      </Alert>
    );
  }
  if (!document || fields === null) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-2xl bg-white py-24 text-slate-500 shadow-card">
        <Spinner /> {pdf?.status === "locked" ? "Waiting for the password…" : "Reading the form fields…"}
      </div>
    );
  }
  if (fillable.length === 0) {
    return (
      <Alert tone="warning" title="This PDF has no fillable form fields">
        {xfa ? (
          "It uses an XFA form (Adobe LiveCycle), which is not supported."
        ) : (
          <>
            It is probably a flat or scanned form. Use{" "}
            <Link href="/add-text" className="font-semibold underline">
              Add text
            </Link>{" "}
            to type on top of it instead.
          </>
        )}
      </Alert>
    );
  }

  const pagesWithFields = [...new Set(fillable.map((field) => field.page))].sort((a, b) => a - b);
  const onPage = (fields ?? []).filter((field) => field.page === pageNumber);
  const scale = view?.scale ?? 1;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 shadow-card ring-1 ring-slate-200">
        <p className="text-sm text-slate-600">
          {fillable.length} field{fillable.length === 1 ? "" : "s"} on {pagesWithFields.length === 1 ? `page ${pagesWithFields[0]}` : `pages ${pagesWithFields.join(", ")}`}. Type directly into the highlighted boxes.
        </p>
        <div className="flex items-center gap-1">
          <IconButton label="Previous page" disabled={pageNumber <= 1} onClick={() => setPageNumber(pageNumber - 1)}>
            <ChevronLeft className="size-5" />
          </IconButton>
          <span className="text-sm tabular-nums text-slate-700">
            Page {pageNumber} of {document.numPages}
          </span>
          <IconButton label="Next page" disabled={pageNumber >= document.numPages} onClick={() => setPageNumber(pageNumber + 1)}>
            <ChevronRight className="size-5" />
          </IconButton>
        </div>
      </div>

      <div ref={frame} className="overflow-auto rounded-2xl bg-slate-200/70 p-3">
        <div className="relative mx-auto w-fit bg-white page-shadow" style={view ? { width: view.width, height: view.height } : undefined}>
          <canvas ref={canvas} className="block" />
          {view
            ? onPage.map((field, index) => {
                const [x, y, w, h] = field.rect;
                const position = { left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` };
                const label = field.label || field.name;
                const disabled = busy || field.readOnly;
                // Opaque on purpose: the page underneath still shows the field's previous value.
                const base = cn("absolute border border-sky-400 bg-sky-50 text-slate-900 outline-none transition focus:z-10 focus:border-brand-600 focus:bg-white focus:ring-2 focus:ring-brand-500/40", field.readOnly && "border-slate-300 bg-slate-100 text-slate-500");
                const fontSize = Math.max(8, Math.min(h * view.height * 0.62, 13 * scale));
                const key = `${field.name}:${field.onState ?? ""}:${index}`;
                if (field.type === "text") {
                  const shared = { "aria-label": label, title: label, disabled, maxLength: field.maxLength || undefined, value: String(values[field.name] ?? ""), className: clsx(base, "px-1"), "data-field": field.name };
                  return field.multiline ? (
                    <textarea key={key} {...shared} style={{ ...position, fontSize: Math.min(fontSize, 12 * scale), resize: "none", lineHeight: 1.2 }} onChange={(event) => setValue(field.name, event.target.value)} />
                  ) : (
                    <input key={key} type={field.password ? "password" : "text"} {...shared} style={{ ...position, fontSize }} onChange={(event) => setValue(field.name, event.target.value)} />
                  );
                }
                if (field.type === "checkbox") {
                  return (
                    <label key={key} title={label} className="absolute flex cursor-pointer items-center justify-center" style={position}>
                      <input type="checkbox" aria-label={label} data-field={field.name} disabled={disabled} checked={Boolean(values[field.name])} className="size-full cursor-pointer accent-brand-600" onChange={(event) => setValue(field.name, event.target.checked)} />
                    </label>
                  );
                }
                if (field.type === "radio") {
                  return (
                    <label key={key} title={`${label}: ${field.onState}`} className="absolute flex cursor-pointer items-center justify-center" style={position}>
                      <input type="radio" aria-label={`${label}: ${field.onState}`} name={`radio-${field.name}`} data-field={field.name} disabled={disabled} checked={values[field.name] === field.onState} className="size-full cursor-pointer accent-brand-600" onChange={() => setValue(field.name, field.onState ?? "")} />
                    </label>
                  );
                }
                if (field.type === "select" || field.type === "list") {
                  return (
                    <select key={key} aria-label={label} title={label} data-field={field.name} disabled={disabled} value={String(values[field.name] ?? "")} className={clsx(base, "px-0.5")} style={{ ...position, fontSize }} onChange={(event) => setValue(field.name, event.target.value)}>
                      <option value="">Select…</option>
                      {(field.options ?? []).map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  );
                }
                return null;
              })
            : null}
        </div>
      </div>
      {pagesWithFields.length > 1 ? (
        <p className="mt-2 text-center text-sm text-slate-600">
          Pages with fields:{" "}
          {pagesWithFields.map((page) => (
            <button key={page} type="button" className={clsx("mx-0.5 rounded-md px-2 py-0.5 font-semibold", page === pageNumber ? "bg-brand-600 text-white" : "text-brand-700 hover:bg-brand-50")} onClick={() => setPageNumber(page)}>
              {page}
            </button>
          ))}
        </p>
      ) : null}
    </div>
  );
}
