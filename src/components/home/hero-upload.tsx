"use client";

import { FileUp, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, type DragEvent } from "react";

import { ACCEPTED_KINDS, ACCEPTED_KINDS_SHORT, takenOnDevice } from "@/lib/build-texts";
import { cn } from "@/lib/cn";
import { takenOf, type FileKind } from "@/lib/file-kinds";
import { fileExtension, formatBytes, plural } from "@/lib/format";
import { TOOLS } from "@/lib/tools/registry";
import type { ToolDefinition } from "@/lib/tools/types";

import { usePendingFiles } from "../providers";
import { ToolIcon } from "../tool-icon";
import { Alert, Modal } from "../ui";

function detectKind(file: File): FileKind | null {
  const extension = fileExtension(file.name);
  // Only the kinds a tool of this build takes: a static build holds the local tools only.
  for (const kind of ACCEPTED_KINDS) {
    // By the endings the tools of this build read: a tool on this device takes fewer of a kind than a server did.
    if (takenOf(kind, takenOnDevice(kind)).extensions.includes(extension)) {
      return kind;
    }
  }
  return null;
}

/** The tools that can start from the dropped files, most useful first. */
function toolsFor(kind: FileKind, count: number): ToolDefinition[] {
  return TOOLS.filter((tool) => tool.accepts.includes(kind) && tool.maxFiles >= Math.min(count, 2) && tool.workspace.type !== "html").sort((a, b) => {
    const score = (tool: ToolDefinition) => (tool.popular ? 0 : 1) + (count > 1 && tool.maxFiles === 1 ? 5 : 0) + (count === 1 && tool.minFiles > 1 ? 5 : 0);
    return score(a) - score(b);
  });
}

/** Homepage upload box: drop any supported file, then choose what to do with it. */
export function HeroUpload() {
  const router = useRouter();
  const pending = usePendingFiles();
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [kind, setKind] = useState<FileKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const choices = useMemo(() => {
    if (!kind) {
      return [];
    }
    const needle = query.trim().toLowerCase();
    return toolsFor(kind, files.length).filter((tool) => !needle || `${tool.title} ${tool.tagline}`.toLowerCase().includes(needle));
  }, [kind, files.length, query]);

  const accept = (incoming: File[]) => {
    setError(null);
    if (incoming.length === 0) {
      return;
    }
    const kinds = new Set(incoming.map(detectKind));
    if (kinds.has(null)) {
      setError(`Some of these files are not supported. Supported here: ${ACCEPTED_KINDS_SHORT}.`);
      return;
    }
    if (kinds.size > 1) {
      setError("Please add files of one type at a time, for example only PDFs or only images.");
      return;
    }
    const detected = [...kinds][0] as FileKind;
    const options = toolsFor(detected, incoming.length);
    if (options.length === 1) {
      pending.put(incoming);
      router.push(`/${options[0].slug}`);
      return;
    }
    setFiles(incoming);
    setKind(detected);
    setQuery("");
  };

  const open = (tool: ToolDefinition) => {
    pending.put(tool.maxFiles === 1 ? files.slice(0, 1) : files);
    router.push(`/${tool.slug}`);
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    accept([...event.dataTransfer.files]);
  };

  return (
    <div>
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={cn(
          "rounded-3xl border-2 border-dashed bg-white/80 p-8 text-center shadow-card backdrop-blur transition sm:p-10",
          dragging ? "scale-[1.01] border-brand-500 bg-brand-50" : "border-slate-300 hover:border-brand-400",
        )}
      >
        <span className="mx-auto flex size-14 items-center justify-center rounded-2xl bg-brand-100 text-brand-700">
          <FileUp className="size-7" aria-hidden />
        </span>
        <button type="button" onClick={() => input.current?.click()} className="mt-5 inline-flex h-14 items-center justify-center rounded-2xl bg-brand-600 px-9 text-lg font-bold text-white shadow-md transition hover:bg-brand-700 hover:shadow-lg active:scale-[0.98]">
          Select files
        </button>
        <p className="mt-3 text-sm text-slate-600">or drop files here. {ACCEPTED_KINDS_SHORT} are supported.</p>
        <input
          ref={input}
          type="file"
          multiple
          className="hidden"
          onChange={(event) => {
            accept([...(event.target.files ?? [])]);
            event.target.value = "";
          }}
        />
      </div>
      {error ? (
        <Alert tone="error" className="mt-4 text-left" onClose={() => setError(null)}>
          {error}
        </Alert>
      ) : null}

      <Modal open={kind !== null} onClose={() => setKind(null)} title="What would you like to do?" wide>
        <p className="text-sm text-slate-600">
          {files.length === 1 ? (
            <>
              <span className="font-semibold text-slate-900">{files[0].name}</span> ({formatBytes(files[0].size)})
            </>
          ) : (
            <span className="font-semibold text-slate-900">{plural(files.length, "file")} selected</span>
          )}
        </p>
        <label className="relative mt-4 block">
          <span className="sr-only">Search tools</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <input type="search" autoFocus className="input pl-9" placeholder="Search tools" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {choices.map((tool) => (
            <button key={tool.slug} type="button" onClick={() => open(tool)} className="flex items-center gap-3 rounded-xl border border-slate-200 p-3 text-left transition hover:border-brand-400 hover:bg-brand-50">
              <ToolIcon icon={tool.icon} category={tool.category} />
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-slate-900">{tool.title}</span>
                <span className="block truncate text-xs text-slate-600">{tool.tagline}</span>
              </span>
            </button>
          ))}
          {choices.length === 0 ? <p className="col-span-full py-6 text-center text-sm text-slate-600">No tool matches your search.</p> : null}
        </div>
      </Modal>
    </div>
  );
}
