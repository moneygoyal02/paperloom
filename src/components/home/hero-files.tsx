"use client";

import { FileUp, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, type DragEvent } from "react";

import { cn } from "@/lib/cn";
import { kindForExtension, type FileKind } from "@/lib/file-kinds";
import { fileExtension, formatBytes, plural } from "@/lib/format";
import type { ToolSummary } from "@/lib/tools/catalog";

import { usePendingFiles } from "../providers";
import { ToolIcon } from "../tool-icon";
import { Alert, Modal } from "../ui";

interface HeroFilesProps {
  catalog: readonly ToolSummary[];
  /** The kinds of file a tool takes, and their names in a sentence (src/lib/site-texts.ts): from the page, which reads the registry. */
  acceptedKinds: FileKind[];
  acceptedKindsText: string;
}

/** The tools that can start from the dropped files, most useful first. */
function toolsFor(catalog: readonly ToolSummary[], kind: FileKind, count: number): ToolSummary[] {
  return catalog
    .filter((tool) => tool.accepts.includes(kind) && tool.maxFiles >= Math.min(count, 2) && tool.workspace !== "html")
    .sort((a, b) => {
      const score = (tool: ToolSummary) => (tool.popular ? 0 : 1) + (count > 1 && tool.maxFiles === 1 ? 5 : 0) + (count === 1 && tool.minFiles > 1 ? 5 : 0);
      return score(a) - score(b);
    });
}

/** The file box of the homepage: drop any supported file, then choose what to do with it. */
export function HeroFiles({ catalog, acceptedKinds, acceptedKindsText }: HeroFilesProps) {
  const router = useRouter();
  /** The kind of a file by the ending of its name: one of the kinds a tool takes, or none. */
  const detectKind = (file: File): FileKind | null => kindForExtension(fileExtension(file.name), acceptedKinds);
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
    return toolsFor(catalog, kind, files.length).filter((tool) => !needle || `${tool.title} ${tool.tagline}`.toLowerCase().includes(needle));
  }, [catalog, kind, files.length, query]);

  const accept = (incoming: File[]) => {
    setError(null);
    if (incoming.length === 0) {
      return;
    }
    const kinds = new Set(incoming.map(detectKind));
    if (kinds.has(null)) {
      setError(`Some of these files are not supported. Supported here: ${acceptedKindsText}.`);
      return;
    }
    if (kinds.size > 1) {
      setError("Please add files of one type at a time, for example only PDFs or only images.");
      return;
    }
    const detected = [...kinds][0] as FileKind;
    const options = toolsFor(catalog, detected, incoming.length);
    if (options.length === 1) {
      pending.put(incoming);
      router.push(`/${options[0].slug}`);
      return;
    }
    setFiles(incoming);
    setKind(detected);
    setQuery("");
  };

  const open = (tool: ToolSummary) => {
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
        className={cn("rounded-2xl border border-dashed p-8 text-center transition-colors sm:p-10", dragging ? "border-brand-500 bg-brand-50" : "border-slate-300 bg-white hover:border-slate-400")}
        data-testid="hero-dropzone"
      >
        <span className="mx-auto flex size-10 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
          <FileUp className="size-5" aria-hidden />
        </span>
        <button type="button" onClick={() => input.current?.click()} className="mt-5 inline-flex h-12 items-center justify-center rounded-lg bg-brand-600 px-7 text-base font-semibold text-white transition-colors hover:bg-brand-700">
          Select files
        </button>
        <p className="mt-3 text-sm text-slate-500">or drop files here · {acceptedKindsText}</p>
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
            <button key={tool.slug} type="button" onClick={() => open(tool)} className="flex items-center gap-3 rounded-xl border border-slate-200 p-3 text-left transition-colors hover:border-slate-300 hover:bg-slate-50">
              <ToolIcon icon={tool.icon} />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-slate-900">{tool.title}</span>
                <span className="block truncate text-xs text-slate-500">{tool.tagline}</span>
              </span>
            </button>
          ))}
          {choices.length === 0 ? <p className="col-span-full py-6 text-center text-sm text-slate-600">No tool matches your search.</p> : null}
        </div>
      </Modal>
    </div>
  );
}
