"use client";

/** Opens every PDF that was chosen with PDF.js, for previews, and detects password protection. */
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";

import { closePdf, openPdf, PdfPasswordError } from "../pdf/pdfjs";
import type { ChosenFile } from "./use-chosen-files";

export interface PdfState {
  status: "loading" | "ready" | "locked" | "failed";
  document: PDFDocumentProxy | null;
  pages: number;
  /** True when a password was tried and rejected. */
  wrongPassword: boolean;
}

export type PdfStates = Record<string, PdfState>;

interface Opened {
  key: string;
  document: PDFDocumentProxy | null;
}

export function usePdfDocuments(items: ChosenFile[], enabled = true): PdfStates {
  const [states, setStates] = useState<PdfStates>({});
  const opened = useRef(new Map<string, Opened>());

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const registry = opened.current;
    const alive = new Set(items.map((item) => item.localId));
    for (const [localId, entry] of registry) {
      if (!alive.has(localId)) {
        if (entry.document) {
          void closePdf(entry.document);
        }
        registry.delete(localId);
        setStates((current) => {
          const next = { ...current };
          delete next[localId];
          return next;
        });
      }
    }
    for (const item of items) {
      if (item.kind !== "pdf") {
        continue;
      }
      const key = `${item.localId}:${item.password ?? ""}`;
      const existing = registry.get(item.localId);
      if (existing?.key === key) {
        continue;
      }
      if (existing?.document) {
        void closePdf(existing.document);
      }
      registry.set(item.localId, { key, document: null });
      setStates((current) => ({ ...current, [item.localId]: { status: "loading", document: null, pages: 0, wrongPassword: false } }));
      openPdf(item.file, item.password ?? undefined)
        .then((document) => {
          const entry = registry.get(item.localId);
          if (!entry || entry.key !== key) {
            void closePdf(document);
            return;
          }
          entry.document = document;
          setStates((current) => ({ ...current, [item.localId]: { status: "ready", document, pages: document.numPages, wrongPassword: false } }));
        })
        .catch((error: unknown) => {
          if (registry.get(item.localId)?.key !== key) {
            return;
          }
          const locked = error instanceof PdfPasswordError;
          if (!locked) {
            // Left in on purpose: when a preview cannot be drawn, this is the only place that says why.
            console.warn(`[preview] “${item.name}” could not be opened in the browser:`, error);
          }
          setStates((current) => ({
            ...current,
            [item.localId]: { status: locked ? "locked" : "failed", document: null, pages: 0, wrongPassword: locked && (error as PdfPasswordError).incorrect },
          }));
        });
    }
  }, [items, enabled]);

  useEffect(() => {
    const registry = opened.current;
    return () => {
      for (const entry of registry.values()) {
        if (entry.document) {
          void closePdf(entry.document);
        }
      }
      registry.clear();
    };
  }, []);

  return states;
}
