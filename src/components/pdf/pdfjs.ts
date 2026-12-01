"use client";

/**
 * PDF.js integration: lazy loading, opening local files, and page rendering.
 * The library (about 400 kB) is only downloaded on pages that show previews.
 */
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";

type PdfJs = typeof import("pdfjs-dist");

let libraryPromise: Promise<PdfJs> | null = null;

export function loadPdfjs(): Promise<PdfJs> {
  if (!libraryPromise) {
    // The "legacy" build carries polyfills for browsers that are a few versions old.
    // The standard build assumes the very latest JavaScript features and fails to open
    // any document in, for example, Chrome 139 or Safari 18.1.
    libraryPromise = import("pdfjs-dist/legacy/build/pdf.mjs").then((library) => {
      // The worker is copied from node_modules at install time, so the versions always match.
      library.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.mjs";
      return library as unknown as PdfJs;
    });
  }
  return libraryPromise;
}

export class PdfPasswordError extends Error {
  constructor(public readonly incorrect: boolean) {
    super(incorrect ? "The password is not correct." : "This PDF is password protected.");
  }
}

const blobUrls = new WeakMap<PDFDocumentProxy, string>();

/** Open a local file. A blob URL lets PDF.js read large files in ranges instead of loading them whole. */
export async function openPdf(file: Blob, password?: string): Promise<PDFDocumentProxy> {
  const library = await loadPdfjs();
  const url = URL.createObjectURL(file);
  try {
    const document = await library.getDocument({
      url,
      password,
      cMapUrl: "/pdfjs/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "/pdfjs/standard_fonts/",
      wasmUrl: "/pdfjs/wasm/",
      iccUrl: "/pdfjs/iccs/",
      verbosity: 0,
    }).promise;
    blobUrls.set(document, url);
    return document;
  } catch (error) {
    URL.revokeObjectURL(url);
    const name = (error as { name?: string } | null)?.name;
    if (name === "PasswordException") {
      throw new PdfPasswordError((error as { code?: number }).code === library.PasswordResponses.INCORRECT_PASSWORD);
    }
    throw error;
  }
}

export async function closePdf(document: PDFDocumentProxy): Promise<void> {
  const url = blobUrls.get(document);
  if (url) {
    URL.revokeObjectURL(url);
    blobUrls.delete(document);
  }
  // In this PDF.js generation a document is released through the task that loaded it.
  await document.loadingTask.destroy().catch(() => undefined);
}

export interface PageSize {
  /** Size in PDF points as displayed (the page's own rotation applied). */
  width: number;
  height: number;
}

export function pageSize(page: PDFPageProxy, extraRotation = 0): PageSize {
  const viewport = page.getViewport({ scale: 1, rotation: (page.rotate + extraRotation) % 360 });
  return { width: viewport.width, height: viewport.height };
}

const activeRenders = new WeakMap<HTMLCanvasElement, RenderTask>();

/**
 * Draw a page into a canvas at the given CSS width (device pixel ratio aware).
 * A second call for the same canvas cancels the first.
 */
export async function renderPage(page: PDFPageProxy, canvas: HTMLCanvasElement, cssWidth: number, extraRotation = 0, maxPixelRatio = 2): Promise<{ width: number; height: number; scale: number }> {
  const rotation = (page.rotate + extraRotation) % 360;
  const base = page.getViewport({ scale: 1, rotation });
  const scale = cssWidth / base.width;
  const ratio = Math.min(typeof window === "undefined" ? 1 : window.devicePixelRatio || 1, maxPixelRatio);
  // Keep huge pages within what browsers allow for a canvas.
  const limit = 16_000_000;
  let pixelScale = scale * ratio;
  if (base.width * base.height * pixelScale * pixelScale > limit) {
    pixelScale = Math.sqrt(limit / (base.width * base.height));
  }
  const viewport = page.getViewport({ scale: pixelScale, rotation });

  const previous = activeRenders.get(canvas);
  if (previous) {
    previous.cancel();
    await previous.promise.catch(() => undefined);
  }
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const cssHeight = base.height * scale;
  canvas.style.width = `${cssWidth}px`;
  canvas.style.height = `${cssHeight}px`;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) {
    throw new Error("Canvas is not available in this browser.");
  }
  const task = page.render({ canvas, canvasContext: context, viewport });
  activeRenders.set(canvas, task);
  try {
    await task.promise;
  } catch (error) {
    if ((error as { name?: string } | null)?.name !== "RenderingCancelledException") {
      throw error;
    }
  } finally {
    if (activeRenders.get(canvas) === task) {
      activeRenders.delete(canvas);
    }
  }
  return { width: cssWidth, height: cssHeight, scale };
}

/** Runs at most two thumbnail renders at a time so scrolling stays smooth. */
const queue: Array<() => Promise<void>> = [];
let running = 0;

export function enqueueRender(job: () => Promise<void>): void {
  queue.push(job);
  pump();
}

function pump(): void {
  while (running < 2 && queue.length > 0) {
    const job = queue.shift() as () => Promise<void>;
    running += 1;
    job()
      .catch(() => undefined)
      .finally(() => {
        running -= 1;
        pump();
      });
  }
}
