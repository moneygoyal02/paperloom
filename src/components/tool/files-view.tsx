"use client";

/** The files of a task as cards: thumbnail, state, preview, replace, remove and drag-to-reorder. */
import { closestCenter, DndContext, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { rectSortingStrategy, SortableContext, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import clsx from "clsx";
import { ArrowDownAZ, CircleAlert, CircleCheck, Eye, File as FileIcon, LockKeyhole, Plus, Replace, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/cn";
import { acceptAttribute, type FileKind } from "@/lib/file-kinds";
import { fileExtension, formatBytes, plural } from "@/lib/format";

import { PageThumbnail } from "../pdf/page-thumbnail";
import { Spinner } from "../ui";
import type { PdfStates } from "./use-pdf-documents";
import type { ChosenFile, ChosenFiles } from "./use-chosen-files";

const THUMBNAIL_WIDTH = 132;

function ImagePreview({ file }: { file: File }) {
  const [url, setUrl] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);
  if (!url || broken) {
    return <FileBadge extension={fileExtension(file.name)} />;
  }
  // eslint-disable-next-line @next/next/no-img-element -- a local object URL, not a remote image
  return <img src={url} alt="" className="max-h-full max-w-full object-contain page-shadow" onError={() => setBroken(true)} />;
}

function FileBadge({ extension }: { extension: string }) {
  return (
    <span className="flex flex-col items-center gap-2 text-slate-400">
      <FileIcon className="size-12" strokeWidth={1.25} aria-hidden />
      <span className="rounded-md bg-slate-200 px-2 py-0.5 text-xs font-bold uppercase text-slate-600">{extension || "file"}</span>
    </span>
  );
}

interface CardProps {
  item: ChosenFile;
  index: number;
  label?: string;
  sortable: boolean;
  pdf: PdfStates[string] | undefined;
  acceptKinds: FileKind[];
  busy: boolean;
  onRemove: () => void;
  onReplace: (file: File) => void;
  onPreview: () => void;
  onUnlock: () => void;
}

function FileCard({ item, index, label, sortable, pdf, acceptKinds, busy, onRemove, onReplace, onPreview, onUnlock }: CardProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.localId, disabled: !sortable || busy });
  const replaceInput = useRef<HTMLInputElement>(null);

  let thumbnail: ReactNode;
  if (item.kind === "pdf") {
    if (pdf?.status === "ready" && pdf.document) {
      thumbnail = <PageThumbnail document={pdf.document} pageNumber={1} width={THUMBNAIL_WIDTH} />;
    } else if (pdf?.status === "locked") {
      thumbnail = (
        <button type="button" onClick={onUnlock} className="flex flex-col items-center gap-2 rounded-xl px-3 py-4 text-amber-700 hover:bg-amber-50">
          <LockKeyhole className="size-10" strokeWidth={1.5} aria-hidden />
          <span className="text-xs font-semibold underline">Enter password</span>
        </button>
      );
    } else if (pdf?.status === "failed") {
      thumbnail = (
        <span className="flex flex-col items-center gap-2 px-2 text-center text-slate-500">
          <CircleAlert className="size-9 text-amber-500" strokeWidth={1.5} aria-hidden />
          <span className="text-xs">No preview. The file may be damaged.</span>
        </span>
      );
    } else {
      thumbnail = <Spinner className="size-6 text-slate-400" />;
    }
  } else if (item.kind === "image") {
    thumbnail = <ImagePreview file={item.file} />;
  } else {
    thumbnail = <FileBadge extension={fileExtension(item.name)} />;
  }

  const meta = [formatBytes(item.size)];
  if (pdf?.status === "ready") {
    meta.push(plural(pdf.pages, "page"));
  }
  // An Office document: what the engine found in it - its slides, its cells, the pixels of its pictures.
  if (item.document?.holds) {
    meta.push(item.document.holds);
  }

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn("group relative flex w-44 flex-col rounded-2xl border bg-white p-3 shadow-card", isDragging ? "z-10 border-brand-400 shadow-lift" : "border-slate-200", item.status === "error" && "border-red-300")}
      data-testid="file-card"
    >
      <div {...attributes} {...(sortable ? listeners : {})} className={clsx("flex h-44 items-center justify-center overflow-hidden rounded-xl bg-slate-100", sortable && !busy && "cursor-grab active:cursor-grabbing")} aria-label={sortable ? `${item.name}. Drag to reorder.` : item.name}>
        {thumbnail}
      </div>
      <span className="absolute left-2 top-2 flex h-6 min-w-6 items-center justify-center rounded-full bg-slate-900/80 px-1.5 text-xs font-bold text-white">{label ?? index + 1}</span>

      <div className="absolute right-2 top-2 flex gap-1 opacity-100 transition sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
        {item.kind === "pdf" && pdf?.status === "ready" ? (
          <button type="button" aria-label={`Preview ${item.name}`} title="Preview" onClick={onPreview} className="flex size-7 items-center justify-center rounded-full bg-white text-slate-700 shadow ring-1 ring-slate-200 hover:text-brand-700">
            <Eye className="size-4" />
          </button>
        ) : null}
        <button type="button" aria-label={`Replace ${item.name}`} title="Replace file" disabled={busy} onClick={() => replaceInput.current?.click()} className="flex size-7 items-center justify-center rounded-full bg-white text-slate-700 shadow ring-1 ring-slate-200 hover:text-brand-700 disabled:opacity-40">
          <Replace className="size-4" />
        </button>
        <button type="button" aria-label={`Remove ${item.name}`} title="Remove file" disabled={busy} onClick={onRemove} className="flex size-7 items-center justify-center rounded-full bg-white text-slate-700 shadow ring-1 ring-slate-200 hover:text-red-600 disabled:opacity-40">
          <X className="size-4" />
        </button>
      </div>
      <input
        ref={replaceInput}
        type="file"
        className="hidden"
        accept={acceptAttribute(acceptKinds)}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) {
            onReplace(file);
          }
          event.target.value = "";
        }}
      />

      <p className="mt-2.5 truncate text-sm font-medium text-slate-900" title={item.name}>
        {item.name}
      </p>
      <p className="text-xs text-slate-500" data-testid="file-meta">
        {meta.join(" · ")}
      </p>
      {item.document?.caution ? (
        // Said in full beside the button; here it marks the document it is about.
        <p className="mt-1 text-xs font-medium text-amber-700" title={item.document.caution} data-testid="file-caution">
          Shapes or text boxes: may come out differently
        </p>
      ) : null}
      <div className="mt-2 min-h-5">
        {item.status === "checking" ? (
          // The file is only looked at where it is: there is next to nothing to wait for.
          <p className="text-xs text-slate-600">Checking…</p>
        ) : item.status === "ready" ? (
          <p className="flex items-center gap-1 text-xs font-medium text-emerald-700" data-testid="file-ready">
            <CircleCheck className="size-3.5" aria-hidden /> Ready
          </p>
        ) : (
          <p className="text-xs font-medium leading-4 text-red-600">{item.error}</p>
        )}
      </div>
    </li>
  );
}

interface FilesViewProps {
  chosenFiles: ChosenFiles;
  pdfStates: PdfStates;
  acceptKinds: FileKind[];
  sortable: boolean;
  maxFiles: number;
  busy: boolean;
  labels?: string[];
  onPreview: (item: ChosenFile) => void;
  onUnlock: (item: ChosenFile) => void;
}

export function FilesView({ chosenFiles, pdfStates, acceptKinds, sortable, maxFiles, busy, labels, onPreview, onUnlock }: FilesViewProps) {
  const addInput = useRef<HTMLInputElement>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const ids = useMemo(() => chosenFiles.items.map((item) => item.localId), [chosenFiles.items]);
  const canAdd = chosenFiles.items.length < maxFiles && !busy;

  const onDragEnd = (event: DragEndEvent) => {
    if (event.over && event.active.id !== event.over.id) {
      chosenFiles.move(ids.indexOf(String(event.active.id)), ids.indexOf(String(event.over.id)));
    }
  };

  return (
    <div>
      {sortable && chosenFiles.items.length > 1 ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-slate-600">Drag the files into the order you want.</p>
          <button type="button" disabled={busy} onClick={chosenFiles.sortByName} className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-200/70 disabled:opacity-40">
            <ArrowDownAZ className="size-4" /> Sort by name
          </button>
        </div>
      ) : null}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={ids} strategy={rectSortingStrategy}>
          <ul className="flex flex-wrap justify-center gap-4 sm:justify-start">
            {chosenFiles.items.map((item, index) => (
              <FileCard
                key={item.localId}
                item={item}
                index={index}
                label={labels?.[index]}
                sortable={sortable && chosenFiles.items.length > 1}
                pdf={pdfStates[item.localId]}
                acceptKinds={acceptKinds}
                busy={busy}
                onRemove={() => chosenFiles.remove(item.localId)}
                onReplace={(file) => chosenFiles.replace(item.localId, file)}
                onPreview={() => onPreview(item)}
                onUnlock={() => onUnlock(item)}
              />
            ))}
            {canAdd ? (
              <li>
                <button type="button" onClick={() => addInput.current?.click()} className="flex h-full min-h-64 w-44 flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-slate-300 bg-white/60 text-slate-600 transition hover:border-brand-500 hover:bg-brand-50 hover:text-brand-800" data-testid="add-more">
                  <span className="flex size-10 items-center justify-center rounded-full bg-brand-600 text-white">
                    <Plus className="size-5" />
                  </span>
                  <span className="text-sm font-semibold">Add more files</span>
                  <span className="text-xs text-slate-500">or drop them anywhere</span>
                </button>
              </li>
            ) : null}
          </ul>
        </SortableContext>
      </DndContext>
      <input
        ref={addInput}
        type="file"
        className="hidden"
        multiple
        accept={acceptAttribute(acceptKinds)}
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
