"use client";

/**
 * Page grid workspace: select, reorder, rotate, delete and insert pages.
 * Used by Remove pages, Extract pages, Organize pages and Rotate PDF.
 */
import { closestCenter, DndContext, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { arrayMove, rectSortingStrategy, SortableContext, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import clsx from "clsx";
import { Check, Eye, FilePlus, Plus, RotateCcw, RotateCw, Trash2, Undo2, X } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { compactPageList, parsePageList, plural } from "@/lib/format";

import { PageThumbnail } from "../pdf/page-thumbnail";
import { Spinner } from "../ui";
import type { PdfStates } from "./use-pdf-documents";
import type { ChosenFiles } from "./use-chosen-files";
import { type WorkspacePayload } from "./workspace-types";

type Mode = "remove" | "extract" | "organize" | "rotate";

interface PageEntry {
  key: string;
  /** The file the page comes from; null for an inserted blank page. */
  localId: string | null;
  page: number;
  rotate: number;
}

const FILE_COLORS = ["bg-brand-600", "bg-orange-500", "bg-emerald-600", "bg-pink-600", "bg-sky-600", "bg-amber-600", "bg-teal-600", "bg-violet-600", "bg-rose-600", "bg-lime-600"];

let blankCounter = 0;

interface CardProps {
  entry: PageEntry;
  position: number;
  document: PDFDocumentProxy | null;
  mode: Mode;
  size: number;
  selected: boolean;
  fileIndex: number;
  showFileBadge: boolean;
  busy: boolean;
  onToggle: (shift: boolean) => void;
  onRotate: (delta: number) => void;
  onDelete: () => void;
  onPreview: () => void;
}

function PageCard({ entry, position, document, mode, size, selected, fileIndex, showFileBadge, busy, onToggle, onRotate, onDelete, onPreview }: CardProps) {
  const sortable = mode === "organize" && !busy;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: entry.key, disabled: !sortable });
  const selectable = mode !== "rotate";
  const marked = selected && selectable;

  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition, width: size + 16 }} className={clsx("group relative", isDragging && "z-10")} data-testid="page-card">
      <div
        {...attributes}
        {...(sortable ? listeners : {})}
        role={selectable ? "checkbox" : undefined}
        aria-checked={selectable ? selected : undefined}
        aria-label={entry.localId ? `Page ${entry.page}` : "Blank page"}
        tabIndex={0}
        onClick={(event) => selectable && !busy && onToggle(event.shiftKey)}
        onKeyDown={(event) => {
          if (selectable && !busy && (event.key === " " || event.key === "Enter")) {
            event.preventDefault();
            onToggle(event.shiftKey);
          }
        }}
        className={clsx(
          "relative flex items-center justify-center rounded-xl p-2 transition",
          selectable && "cursor-pointer",
          sortable && "active:cursor-grabbing",
          marked ? (mode === "remove" ? "bg-red-100 ring-2 ring-red-500" : "bg-brand-100 ring-2 ring-brand-600") : "hover:bg-slate-200/70",
          isDragging && "bg-white shadow-lift",
        )}
        style={{ minHeight: size * 1.2 }}
      >
        {entry.localId === null ? (
          <div className="flex items-center justify-center bg-white text-xs font-medium text-slate-400 page-shadow" style={{ width: size * (entry.rotate % 180 ? 1 : 0.707), height: size * (entry.rotate % 180 ? 0.707 : 1) }}>
            Blank
          </div>
        ) : document ? (
          <PageThumbnail document={document} pageNumber={entry.page} width={size} rotation={entry.rotate} />
        ) : (
          <div className="flex items-center justify-center bg-white page-shadow" style={{ width: size, height: size * 1.414 }}>
            <Spinner className="size-5 text-slate-400" />
          </div>
        )}
        {marked ? (
          <span className={clsx("absolute inset-2 flex items-center justify-center rounded-lg", mode === "remove" ? "bg-red-600/25" : "bg-brand-600/10")}>
            <span className={clsx("flex size-9 items-center justify-center rounded-full text-white shadow", mode === "remove" ? "bg-red-600" : "bg-brand-600")}>{mode === "remove" ? <X className="size-5" /> : <Check className="size-5" />}</span>
          </span>
        ) : null}
      </div>

      <div className="absolute right-1 top-1 flex flex-col gap-1 opacity-100 transition sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
        {entry.localId !== null && document ? (
          <button type="button" aria-label={`Preview page ${entry.page}`} title="Preview" onClick={onPreview} className="flex size-7 items-center justify-center rounded-full bg-white text-slate-700 shadow ring-1 ring-slate-200 hover:text-brand-700">
            <Eye className="size-4" />
          </button>
        ) : null}
        {mode === "organize" || mode === "rotate" ? (
          <>
            <button type="button" aria-label="Rotate right" title="Rotate right" disabled={busy} onClick={() => onRotate(90)} className="flex size-7 items-center justify-center rounded-full bg-white text-slate-700 shadow ring-1 ring-slate-200 hover:text-brand-700">
              <RotateCw className="size-4" />
            </button>
            <button type="button" aria-label="Rotate left" title="Rotate left" disabled={busy} onClick={() => onRotate(-90)} className="flex size-7 items-center justify-center rounded-full bg-white text-slate-700 shadow ring-1 ring-slate-200 hover:text-brand-700">
              <RotateCcw className="size-4" />
            </button>
          </>
        ) : null}
        {mode === "organize" ? (
          <button type="button" aria-label="Delete page" title="Delete page" disabled={busy} onClick={onDelete} className="flex size-7 items-center justify-center rounded-full bg-white text-slate-700 shadow ring-1 ring-slate-200 hover:text-red-600">
            <Trash2 className="size-4" />
          </button>
        ) : null}
      </div>

      <p className="mt-1 flex items-center justify-center gap-1.5 text-xs font-medium text-slate-600">
        {showFileBadge && entry.localId !== null ? <span className={clsx("size-2 rounded-full", FILE_COLORS[fileIndex % FILE_COLORS.length])} title={`File ${fileIndex + 1}`} /> : null}
        {mode === "organize" ? <span className="tabular-nums text-slate-400">{position + 1}.</span> : null}
        <span className="tabular-nums">{entry.localId === null ? "Blank" : entry.page}</span>
        {entry.rotate && mode === "rotate" ? <span className="rounded bg-brand-100 px-1 text-[10px] font-bold text-brand-800">{entry.rotate}°</span> : null}
      </p>
    </li>
  );
}

interface PagesViewProps {
  mode: Mode;
  chosenFiles: ChosenFiles;
  pdfStates: PdfStates;
  maxFiles: number;
  busy: boolean;
  onPayload: (payload: WorkspacePayload) => void;
  onPreview: (localId: string, page: number, rotation: number) => void;
}

export function PagesView({ mode, chosenFiles, pdfStates, maxFiles, busy, onPayload, onPreview }: PagesViewProps) {
  const [entries, setEntries] = useState<PageEntry[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [size, setSize] = useState(132);
  const [rangeText, setRangeText] = useState("");
  const [rangeError, setRangeError] = useState(false);
  const known = useRef(new Set<string>());
  const lastClicked = useRef<string | null>(null);
  const addInput = useRef<HTMLInputElement>(null);

  const fileOrder = useMemo(() => chosenFiles.items.map((item) => item.localId), [chosenFiles.items]);
  const singleFile = mode === "remove" || mode === "extract";
  const totalPages = entries.length;

  // Keep the grid in step with the files that were chosen: add the pages of new documents, drop those of removed ones.
  useEffect(() => {
    const alive = new Set(fileOrder);
    const additions: PageEntry[] = [];
    for (const localId of fileOrder) {
      const state = pdfStates[localId];
      if (state?.status === "ready" && !known.current.has(localId)) {
        known.current.add(localId);
        for (let page = 1; page <= state.pages; page += 1) {
          additions.push({ key: `${localId}:${page}`, localId, page, rotate: 0 });
        }
      }
    }
    for (const localId of [...known.current]) {
      if (!alive.has(localId)) {
        known.current.delete(localId);
      }
    }
    setEntries((current) => {
      const kept = current.filter((entry) => entry.localId === null || alive.has(entry.localId));
      return additions.length || kept.length !== current.length ? [...kept, ...additions] : current;
    });
    setSelected((current) => {
      const next = new Set([...current].filter((key) => alive.has(key.split(":")[0]) || key.startsWith("blank")));
      return next.size === current.size ? current : next;
    });
  }, [fileOrder, pdfStates]);

  const original = useMemo(() => {
    const keys: string[] = [];
    for (const localId of fileOrder) {
      const state = pdfStates[localId];
      if (state?.status === "ready") {
        for (let page = 1; page <= state.pages; page += 1) {
          keys.push(`${localId}:${page}`);
        }
      }
    }
    return keys;
  }, [fileOrder, pdfStates]);

  const selectedPages = useMemo(() => entries.filter((entry) => selected.has(entry.key)).map((entry) => entry.page), [entries, selected]);

  // The text box mirrors the selection made by clicking pages. When the selection
  // changed because of what was typed, the text is left exactly as typed: rewriting
  // "1-" into "1-12" under the cursor would make it impossible to enter "1-3".
  const typedRange = useRef(false);
  useEffect(() => {
    if (!singleFile) {
      return;
    }
    if (typedRange.current) {
      typedRange.current = false;
      return;
    }
    setRangeText(compactPageList(selectedPages));
    setRangeError(false);
  }, [selectedPages, singleFile]);

  // Report what the job should do - before the browser paints, so that a task is never started
  // with the pages of a moment ago (a file that has just been opened adds its pages outside any click).
  useLayoutEffect(() => {
    const loading = fileOrder.some((localId) => pdfStates[localId]?.status === "loading" || !pdfStates[localId]);
    const unreadable = fileOrder.some((localId) => pdfStates[localId]?.status === "failed");
    if (unreadable) {
      onPayload({ options: {}, assets: {}, ready: false, hint: "A file could not be opened for preview. It may be damaged; try Repair PDF first." });
      return;
    }
    if (loading || entries.length === 0) {
      onPayload({ options: {}, assets: {}, ready: false, hint: "Loading pages…" });
      return;
    }
    if (mode === "remove") {
      const count = selectedPages.length;
      const hint = count === 0 ? "Click the pages you want to remove." : count >= totalPages ? "At least one page has to remain." : null;
      onPayload({ options: { pages: compactPageList(selectedPages) }, assets: {}, ready: hint === null, hint });
    } else if (mode === "extract") {
      onPayload({ options: { pages: compactPageList(selectedPages) }, assets: {}, ready: selectedPages.length > 0, hint: selectedPages.length ? null : "Click the pages you want to extract." });
    } else if (mode === "rotate") {
      const rotations = entries.filter((entry) => entry.rotate % 360 !== 0 && entry.localId).map((entry) => ({ file: fileOrder.indexOf(entry.localId as string), page: entry.page, angle: ((entry.rotate % 360) + 360) % 360 }));
      onPayload({ options: { rotations }, assets: {}, ready: rotations.length > 0, hint: rotations.length ? null : "Rotate at least one page." });
    } else {
      const unchanged = entries.length === original.length && entries.every((entry, index) => entry.key === original[index] && entry.rotate % 360 === 0);
      const pages = entries.map((entry) => (entry.localId === null ? { blank: true, rotate: ((entry.rotate % 360) + 360) % 360 } : { source: fileOrder.indexOf(entry.localId), page: entry.page, rotate: ((entry.rotate % 360) + 360) % 360 }));
      const hint = entries.length === 0 ? "The document needs at least one page." : unchanged && fileOrder.length === 1 ? "Reorder, rotate, delete or add pages first." : null;
      onPayload({ options: { pages }, assets: {}, ready: hint === null, hint });
    }
  }, [entries, selectedPages, mode, fileOrder, pdfStates, original, totalPages, onPayload]);

  const toggle = useCallback(
    (key: string, shift: boolean) => {
      setSelected((current) => {
        const next = new Set(current);
        if (shift && lastClicked.current) {
          const keys = entries.map((entry) => entry.key);
          const from = keys.indexOf(lastClicked.current);
          const to = keys.indexOf(key);
          if (from >= 0 && to >= 0) {
            const turnOn = !current.has(key);
            for (let index = Math.min(from, to); index <= Math.max(from, to); index += 1) {
              if (turnOn) {
                next.add(keys[index]);
              } else {
                next.delete(keys[index]);
              }
            }
            return next;
          }
        }
        if (next.has(key)) {
          next.delete(key);
        } else {
          next.add(key);
        }
        return next;
      });
      lastClicked.current = key;
    },
    [entries],
  );

  const rotate = (keys: Set<string> | "all", delta: number) => {
    setEntries((current) => current.map((entry) => (keys === "all" || keys.has(entry.key) ? { ...entry, rotate: (((entry.rotate + delta) % 360) + 360) % 360 } : entry)));
  };

  const removeEntries = (keys: Set<string>) => {
    setEntries((current) => current.filter((entry) => !keys.has(entry.key)));
    setSelected(new Set());
  };

  const insertBlank = () => {
    blankCounter += 1;
    const blank: PageEntry = { key: `blank:${blankCounter}`, localId: null, page: 0, rotate: 0 };
    setEntries((current) => {
      const lastSelected = current.reduce((found, entry, index) => (selected.has(entry.key) ? index : found), -1);
      const next = [...current];
      next.splice(lastSelected >= 0 ? lastSelected + 1 : next.length, 0, blank);
      return next;
    });
  };

  const reset = () => {
    setEntries(original.map((key) => ({ key, localId: key.split(":")[0], page: Number(key.split(":")[1]), rotate: 0 })));
    setSelected(new Set());
  };

  const applyRange = (text: string) => {
    setRangeText(text);
    const pages = parsePageList(text, totalPages);
    if (pages === null) {
      setRangeError(true);
      return;
    }
    setRangeError(false);
    typedRange.current = true;
    const wanted = new Set(pages);
    setSelected(new Set(entries.filter((entry) => wanted.has(entry.page)).map((entry) => entry.key)));
  };

  /** Leaving the box tidies what was typed ("3,1 - 2" becomes "1-3"). */
  const tidyRange = () => {
    if (!rangeError) {
      setRangeText(compactPageList(selectedPages));
    }
  };

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = (event: DragEndEvent) => {
    if (event.over && event.active.id !== event.over.id) {
      setEntries((current) => {
        const from = current.findIndex((entry) => entry.key === event.active.id);
        const to = current.findIndex((entry) => entry.key === event.over?.id);
        return from >= 0 && to >= 0 ? arrayMove(current, from, to) : current;
      });
    }
  };

  const toolbarButton = "inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-200/70 disabled:cursor-not-allowed disabled:opacity-40";
  const instructions: Record<Mode, string> = {
    remove: "Click the pages to remove. Hold Shift to select a range.",
    extract: "Click the pages to extract. Hold Shift to select a range.",
    organize: "Drag pages to reorder them. Each page has its own buttons to rotate or delete it.",
    rotate: "Rotate every page with the buttons below, or a single page with the buttons on it.",
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-2 rounded-xl bg-white px-3 py-2 shadow-card ring-1 ring-slate-200">
        <p className="mr-auto text-sm text-slate-600">{instructions[mode]}</p>
        {mode === "rotate" ? (
          <>
            <button type="button" className={toolbarButton} disabled={busy} onClick={() => rotate("all", -90)}>
              <RotateCcw className="size-4" /> All left
            </button>
            <button type="button" className={toolbarButton} disabled={busy} onClick={() => rotate("all", 90)}>
              <RotateCw className="size-4" /> All right
            </button>
          </>
        ) : null}
        {mode === "organize" ? (
          <>
            <button type="button" className={toolbarButton} disabled={busy} onClick={insertBlank}>
              <FilePlus className="size-4" /> Blank page
            </button>
            <button type="button" className={toolbarButton} disabled={busy || selected.size === 0} onClick={() => rotate(selected, 90)}>
              <RotateCw className="size-4" /> Rotate
            </button>
            <button type="button" className={toolbarButton} disabled={busy || selected.size === 0} onClick={() => removeEntries(selected)}>
              <Trash2 className="size-4" /> Delete
            </button>
            {chosenFiles.items.length < maxFiles ? (
              <button type="button" className={toolbarButton} disabled={busy} onClick={() => addInput.current?.click()}>
                <Plus className="size-4" /> Add PDF
              </button>
            ) : null}
          </>
        ) : null}
        {mode !== "rotate" ? (
          <>
            <button type="button" className={toolbarButton} disabled={busy} onClick={() => setSelected(new Set(entries.map((entry) => entry.key)))}>
              Select all
            </button>
            <button type="button" className={toolbarButton} disabled={busy || selected.size === 0} onClick={() => setSelected(new Set())}>
              Clear
            </button>
          </>
        ) : null}
        {mode === "organize" || mode === "rotate" ? (
          <button type="button" className={toolbarButton} disabled={busy} onClick={reset}>
            <Undo2 className="size-4" /> Reset
          </button>
        ) : null}
        <label className="flex items-center gap-2 text-xs text-slate-500">
          Size
          <input type="range" min={84} max={220} step={4} value={size} onChange={(event) => setSize(Number(event.target.value))} className="w-24 accent-brand-600" aria-label="Thumbnail size" />
        </label>
      </div>

      {singleFile ? (
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <label className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium text-slate-800">
            <span className="shrink-0">{mode === "remove" ? "Pages to remove" : "Pages to extract"}</span>
            <input type="text" className={clsx("input max-w-xs", rangeError && "border-red-400")} placeholder="e.g. 1-3, 7" value={rangeText} disabled={busy} onChange={(event) => applyRange(event.target.value)} onBlur={tidyRange} data-testid="page-range" />
          </label>
          <p className="text-sm text-slate-600">
            {plural(selectedPages.length, "page")} selected of {totalPages}
          </p>
          {rangeError ? <p className="w-full text-xs font-medium text-red-600">Use page numbers and ranges that exist in this document, such as 1-3, 7.</p> : null}
        </div>
      ) : (
        <p className="mb-3 text-sm text-slate-600">
          {plural(totalPages, "page")}
          {chosenFiles.items.length > 1 ? ` from ${chosenFiles.items.length} files` : ""}
          {selected.size ? ` · ${selected.size} selected` : ""}
        </p>
      )}

      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={entries.map((entry) => entry.key)} strategy={rectSortingStrategy}>
          <ul className="flex flex-wrap justify-center gap-x-2 gap-y-4 rounded-2xl bg-slate-200/50 p-4 sm:justify-start">
            {entries.map((entry, index) => (
              <PageCard
                key={entry.key}
                entry={entry}
                position={index}
                document={entry.localId ? (pdfStates[entry.localId]?.document ?? null) : null}
                mode={mode}
                size={size}
                selected={selected.has(entry.key)}
                fileIndex={entry.localId ? fileOrder.indexOf(entry.localId) : 0}
                showFileBadge={chosenFiles.items.length > 1}
                busy={busy}
                onToggle={(shift) => toggle(entry.key, shift)}
                onRotate={(delta) => rotate(new Set([entry.key]), delta)}
                onDelete={() => removeEntries(new Set([entry.key]))}
                onPreview={() => entry.localId && onPreview(entry.localId, entry.page, entry.rotate)}
              />
            ))}
            {entries.length === 0 ? (
              <li className="flex w-full items-center justify-center gap-2 py-16 text-sm text-slate-500">
                <Spinner className="size-5" /> Loading pages…
              </li>
            ) : null}
          </ul>
        </SortableContext>
      </DndContext>
      <input
        ref={addInput}
        type="file"
        className="hidden"
        accept="application/pdf,.pdf"
        multiple
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          if (files.length) {
            chosenFiles.add(files);
          }
          event.target.value = "";
        }}
      />
    </div>
  );
}
