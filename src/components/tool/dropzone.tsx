"use client";

import { FileUp } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/cn";
import { acceptAttribute, describeKinds, type FileKind } from "@/lib/file-kinds";

interface DropzoneProps {
  kinds: FileKind[];
  multiple: boolean;
  buttonLabel: string;
  hint: string;
  limitsText?: string;
  onFiles: (files: File[]) => void;
  children?: ReactNode;
}

/**
 * The large "select or drop" area shown before any file has been added.
 *
 * Dropped files are taken by the page-wide handler of the workspace, which accepts a
 * drop anywhere on the page. This box only shows that it is a target; if it added the
 * files as well, a file dropped on it would arrive twice.
 */
export function Dropzone({ kinds, multiple, buttonLabel, hint, limitsText, onFiles, children }: DropzoneProps) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  return (
    <div
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDragging(false);
        }
      }}
      onDrop={() => setDragging(false)}
      className={cn("mx-auto max-w-2xl rounded-2xl border border-dashed px-6 py-10 text-center transition-colors sm:py-12", dragging ? "border-brand-500 bg-brand-50" : "border-slate-300 bg-white hover:border-slate-400")}
    >
      <span className="mx-auto flex size-10 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
        <FileUp className="size-5" aria-hidden />
      </span>
      <div className="mt-5">
        <button type="button" onClick={() => input.current?.click()} className="inline-flex h-12 items-center justify-center rounded-lg bg-brand-600 px-7 text-base font-semibold text-white transition-colors hover:bg-brand-700">
          {buttonLabel}
        </button>
      </div>
      <p className="mt-3 text-sm text-slate-600">{hint}</p>
      <p className="mt-1.5 text-xs text-slate-500">
        {describeKinds(kinds)}
        {limitsText ? ` · ${limitsText}` : ""}
      </p>
      {children}
      <input
        ref={input}
        type="file"
        className="hidden"
        data-testid="file-input"
        accept={acceptAttribute(kinds)}
        multiple={multiple}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          if (files.length) {
            onFiles(files);
          }
          event.target.value = "";
        }}
      />
    </div>
  );
}
