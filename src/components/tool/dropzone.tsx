"use client";

import { FileUp } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/cn";
import { acceptAttribute, describeKinds, type FileKind } from "@/lib/file-kinds";

interface DropzoneProps {
  kinds: FileKind[];
  /** The files stay on this device: what is taken of a kind is what the tool itself reads. */
  onDevice?: boolean;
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
export function Dropzone({ kinds, onDevice = false, multiple, buttonLabel, hint, limitsText, onFiles, children }: DropzoneProps) {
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
      className={cn(
        "mx-auto max-w-2xl rounded-3xl border-2 border-dashed bg-white px-6 py-12 text-center shadow-card transition sm:py-14",
        dragging ? "scale-[1.01] border-brand-500 bg-brand-50" : "border-slate-300 hover:border-brand-400",
      )}
    >
      <span className="mx-auto flex size-16 items-center justify-center rounded-2xl bg-brand-100 text-brand-700">
        <FileUp className="size-8" aria-hidden />
      </span>
      <div className="mt-6">
        <button
          type="button"
          onClick={() => input.current?.click()}
          className="inline-flex h-16 items-center justify-center rounded-2xl bg-brand-600 px-10 text-xl font-bold text-white shadow-md transition hover:bg-brand-700 hover:shadow-lg active:scale-[0.98]"
        >
          {buttonLabel}
        </button>
      </div>
      <p className="mt-4 text-slate-600">{hint}</p>
      <p className="mt-2 text-xs text-slate-500">
        {describeKinds(kinds, onDevice)}
        {limitsText ? ` · ${limitsText}` : ""}
      </p>
      {children}
      <input
        ref={input}
        type="file"
        className="hidden"
        data-testid="file-input"
        accept={acceptAttribute(kinds, onDevice)}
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
