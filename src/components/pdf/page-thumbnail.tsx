"use client";

import clsx from "clsx";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";

import { enqueueRender, renderPage } from "./pdfjs";

/**
 * One page of a PDF drawn into a canvas. Rendering waits until the thumbnail is
 * near the viewport, so documents with hundreds of pages open instantly.
 */
export function PageThumbnail({ document, pageNumber, width, rotation = 0, className }: { document: PDFDocumentProxy; pageNumber: number; width: number; rotation?: number; className?: string }) {
  const holder = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const [aspect, setAspect] = useState(1.414);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const element = holder.current;
    if (!element) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "400px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) {
      return;
    }
    let cancelled = false;
    enqueueRender(async () => {
      if (cancelled || !canvas.current) {
        return;
      }
      try {
        const page = await document.getPage(pageNumber);
        if (cancelled || !canvas.current) {
          return;
        }
        const drawn = await renderPage(page, canvas.current, width, rotation, 1.5);
        if (!cancelled) {
          setAspect(drawn.height / drawn.width);
          setFailed(false);
        }
      } catch {
        if (!cancelled) {
          setFailed(true);
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [visible, document, pageNumber, width, rotation]);

  return (
    <div ref={holder} className={clsx("relative overflow-hidden bg-white page-shadow", className)} style={{ width, height: Math.round(width * aspect) }}>
      {failed ? (
        <div className="flex size-full items-center justify-center p-2 text-center text-xs text-slate-500">Preview unavailable</div>
      ) : (
        <canvas ref={canvas} className="block" aria-label={`Page ${pageNumber}`} />
      )}
      {!visible ? <div className="absolute inset-0 animate-pulse bg-slate-100" /> : null}
    </div>
  );
}
