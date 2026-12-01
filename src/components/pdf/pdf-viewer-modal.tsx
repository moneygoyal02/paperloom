"use client";

import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";

import { DraftNumberInput } from "../draft-number-input";
import { IconButton, Modal, Spinner } from "../ui";
import { renderPage } from "./pdfjs";
import { useFitWidth } from "./use-fit-width";

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

/** Full-size preview of a document with page navigation and zoom. */
export function PdfViewerModal({ document, title, initialPage = 1, rotation = 0, onClose }: { document: PDFDocumentProxy; title: string; initialPage?: number; rotation?: number; onClose: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pageNumber, setPageNumber] = useState(Math.min(Math.max(1, initialPage), document.numPages));
  const [zoom, setZoom] = useState(1);
  const [busy, setBusy] = useState(true);
  // "100 %" is the page fitted to the dialog: up to 900 px on a desktop, the screen width on a phone.
  const [frame, fitWidth, measured] = useFitWidth({ minimum: 240, maximum: 900, initial: 720, padding: 32 });

  useEffect(() => {
    if (!measured) {
      return; // the width of the dialog is not known yet; drawing now would draw twice
    }
    let cancelled = false;
    setBusy(true);
    document
      .getPage(pageNumber)
      .then((page) => (cancelled || !canvas.current ? undefined : renderPage(page, canvas.current, fitWidth * zoom, rotation)))
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) {
          setBusy(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [document, pageNumber, zoom, fitWidth, measured, rotation]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "ArrowRight" || event.key === "PageDown") {
        setPageNumber((current) => Math.min(document.numPages, current + 1));
      } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
        setPageNumber((current) => Math.max(1, current - 1));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [document]);

  const stepZoom = (direction: 1 | -1) => {
    const index = ZOOM_STEPS.findIndex((step) => step >= zoom - 0.001);
    setZoom(ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, index + direction))]);
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      wide
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1">
            <IconButton label="Previous page" disabled={pageNumber <= 1} onClick={() => setPageNumber(pageNumber - 1)}>
              <ChevronLeft className="size-5" />
            </IconButton>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              Page
              <DraftNumberInput label="Page number" value={pageNumber} min={1} max={document.numPages} onChange={setPageNumber} className="input w-20 px-2 py-1 text-center" />
              of {document.numPages}
            </label>
            <IconButton label="Next page" disabled={pageNumber >= document.numPages} onClick={() => setPageNumber(pageNumber + 1)}>
              <ChevronRight className="size-5" />
            </IconButton>
          </div>
          <div className="flex items-center gap-1">
            <IconButton label="Zoom out" disabled={zoom <= ZOOM_STEPS[0]} onClick={() => stepZoom(-1)}>
              <ZoomOut className="size-5" />
            </IconButton>
            <button type="button" className="w-16 rounded-lg py-1 text-center text-sm tabular-nums text-slate-700 hover:bg-slate-100" onClick={() => setZoom(1)} title="Reset zoom">
              {Math.round(zoom * 100)}%
            </button>
            <IconButton label="Zoom in" disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]} onClick={() => stepZoom(1)}>
              <ZoomIn className="size-5" />
            </IconButton>
          </div>
        </div>
      }
    >
      <div ref={frame} className="relative -mx-5 -my-4 min-h-[50vh] overflow-auto bg-slate-200 p-4">
        <div className="mx-auto w-fit">
          <canvas ref={canvas} className="block bg-white page-shadow" />
        </div>
        {busy ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <Spinner className="size-8 text-brand-600" />
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
