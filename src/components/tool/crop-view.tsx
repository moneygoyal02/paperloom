"use client";

/** Crop workspace: a resizable frame over the rendered page marks the area to keep. */
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { renderPage } from "../pdf/pdfjs";
import { useFitWidth } from "../pdf/use-fit-width";
import { Alert, IconButton, Spinner } from "../ui";
import type { PdfState } from "./use-pdf-documents";
import type { WorkspacePayload } from "./workspace-types";

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

type Handle = "move" | "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

const HANDLES: Array<{ id: Handle; className: string }> = [
  { id: "nw", className: "-left-2 -top-2 cursor-nwse-resize" },
  { id: "n", className: "left-1/2 -top-2 -translate-x-1/2 cursor-ns-resize" },
  { id: "ne", className: "-right-2 -top-2 cursor-nesw-resize" },
  { id: "e", className: "-right-2 top-1/2 -translate-y-1/2 cursor-ew-resize" },
  { id: "se", className: "-bottom-2 -right-2 cursor-nwse-resize" },
  { id: "s", className: "-bottom-2 left-1/2 -translate-x-1/2 cursor-ns-resize" },
  { id: "sw", className: "-bottom-2 -left-2 cursor-nesw-resize" },
  { id: "w", className: "-left-2 top-1/2 -translate-y-1/2 cursor-ew-resize" },
];

const MINIMUM = 0.03;
const clamp = (value: number, minimum = 0, maximum = 1) => Math.min(maximum, Math.max(minimum, value));

export function CropView({ pdf, mode, busy, onPayload }: { pdf: PdfState | undefined; mode: string; busy: boolean; onPayload: (payload: WorkspacePayload) => void }) {
  const document = pdf?.status === "ready" ? pdf.document : null;
  const [pageNumber, setPageNumber] = useState(1);
  const [box, setBox] = useState<Box>({ x: 0.08, y: 0.08, w: 0.84, h: 0.84 });
  const [view, setView] = useState<{ width: number; height: number; scale: number } | null>(null);
  const [frame, fitWidth, measured] = useFitWidth({ minimum: 240, maximum: 560, initial: 560 });
  const canvas = useRef<HTMLCanvasElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const drag = useRef<{ handle: Handle; startX: number; startY: number; base: Box } | null>(null);

  useEffect(() => {
    if (!document || !canvas.current || !measured) {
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
  }, [document, pageNumber, fitWidth, measured]);

  // Reported before the browser paints, so that a task is never started with the frame of a moment ago.
  useLayoutEffect(() => {
    if (mode !== "box") {
      onPayload({ options: { currentPage: pageNumber }, assets: {}, ready: true, hint: null });
      return;
    }
    const whole = box.x < 0.002 && box.y < 0.002 && box.w > 0.996 && box.h > 0.996;
    onPayload({
      options: { box: { x: Number(box.x.toFixed(5)), y: Number(box.y.toFixed(5)), w: Number(box.w.toFixed(5)), h: Number(box.h.toFixed(5)) }, currentPage: pageNumber },
      assets: {},
      ready: !whole,
      hint: whole ? "Drag the frame to mark the area you want to keep." : null,
    });
  }, [box, pageNumber, mode, onPayload]);

  const begin = (event: ReactPointerEvent, handle: Handle) => {
    if (busy) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    surface.current?.setPointerCapture(event.pointerId);
    drag.current = { handle, startX: event.clientX, startY: event.clientY, base: box };
  };

  const onMove = (event: ReactPointerEvent) => {
    const current = drag.current;
    const bounds = surface.current?.getBoundingClientRect();
    if (!current || !bounds) {
      return;
    }
    const dx = (event.clientX - current.startX) / bounds.width;
    const dy = (event.clientY - current.startY) / bounds.height;
    const base = current.base;
    if (current.handle === "move") {
      setBox({ ...base, x: clamp(base.x + dx, 0, 1 - base.w), y: clamp(base.y + dy, 0, 1 - base.h) });
      return;
    }
    let left = base.x;
    let top = base.y;
    let right = base.x + base.w;
    let bottom = base.y + base.h;
    if (current.handle.includes("w")) {
      left = clamp(base.x + dx, 0, right - MINIMUM);
    }
    if (current.handle.includes("e")) {
      right = clamp(right + dx, left + MINIMUM, 1);
    }
    if (current.handle.includes("n")) {
      top = clamp(base.y + dy, 0, bottom - MINIMUM);
    }
    if (current.handle.includes("s")) {
      bottom = clamp(bottom + dy, top + MINIMUM, 1);
    }
    setBox({ x: left, y: top, w: right - left, h: bottom - top });
  };

  if (pdf?.status === "failed") {
    return (
      <Alert tone="error" title="This PDF cannot be previewed">
        The file may be damaged. Try the Repair PDF tool first.
      </Alert>
    );
  }
  if (!document) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-2xl bg-white py-24 text-slate-500 shadow-card">
        <Spinner /> Opening the document…
      </div>
    );
  }

  const widthPt = view ? view.width / view.scale : 0;
  const heightPt = view ? view.height / view.scale : 0;
  const millimetres = (points: number) => Math.round((points * 25.4) / 72);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 shadow-card ring-1 ring-slate-200">
        <p className="text-sm text-slate-600">
          {mode === "box" ? "Drag the frame or its handles. Everything outside the frame is cropped away." : mode === "margins" ? "The margins you enter are cut from every edge of the page." : "White space around the content is trimmed automatically."}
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
        <div ref={surface} className="relative mx-auto w-fit touch-none select-none bg-white page-shadow" style={view ? { width: view.width, height: view.height } : undefined} onPointerMove={onMove} onPointerUp={() => (drag.current = null)} onPointerCancel={() => (drag.current = null)}>
          <canvas ref={canvas} className="block" />
          {view && mode === "box" ? (
            <>
              {/* Dimmed area outside the frame. */}
              <div className="pointer-events-none absolute inset-0 bg-slate-950/45" style={{ clipPath: `polygon(0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${box.x * 100}% ${box.y * 100}%, ${box.x * 100}% ${(box.y + box.h) * 100}%, ${(box.x + box.w) * 100}% ${(box.y + box.h) * 100}%, ${(box.x + box.w) * 100}% ${box.y * 100}%, ${box.x * 100}% ${box.y * 100}%)` }} />
              <div data-testid="crop-frame" className="absolute cursor-move border-2 border-brand-500" style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` }} onPointerDown={(event) => begin(event, "move")}>
                {HANDLES.map((handle) => (
                  <span key={handle.id} data-testid={`crop-handle-${handle.id}`} className={`absolute size-4 rounded-full border-2 border-white bg-brand-600 shadow ${handle.className}`} onPointerDown={(event) => begin(event, handle.id)} />
                ))}
              </div>
            </>
          ) : null}
        </div>
      </div>
      {view && mode === "box" ? (
        <p className="mt-2 text-center text-sm text-slate-600">
          Keeps {millimetres(widthPt * box.w)} × {millimetres(heightPt * box.h)} mm of the {millimetres(widthPt)} × {millimetres(heightPt)} mm page.{" "}
          <button type="button" className="font-semibold text-brand-700 hover:underline" onClick={() => setBox({ x: 0.08, y: 0.08, w: 0.84, h: 0.84 })}>
            Reset
          </button>
        </p>
      ) : null}
    </div>
  );
}
