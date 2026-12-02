"use client";

/**
 * Client-side application state shared by every page:
 * - the limits and optional converters of this installation,
 * - files handed from one page to another (homepage drop, "continue with" on results).
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { STATIC_BUILD } from "@/lib/build-target";
import { DEFAULT_LIMITS, type PublicLimits } from "@/lib/limits";

/** Used until the server has answered; the server checks every upload against its own limits anyway. */
const FALLBACK_LIMITS: PublicLimits = {
  ...DEFAULT_LIMITS,
  retentionMinutes: 120,
  capabilities: { libreoffice: false, ghostscript: false, chromium: false, ocr: false },
};

const LimitsContext = createContext<PublicLimits | null>(null);

interface PendingFiles {
  /** Store files for the page that is about to open. */
  put: (files: File[]) => void;
  /** Take the stored files (they can be taken once). */
  take: () => File[];
}

const PendingFilesContext = createContext<PendingFiles | null>(null);

export function Providers({ children }: { children: ReactNode }) {
  const [limits, setLimits] = useState<PublicLimits>(FALLBACK_LIMITS);

  useEffect(() => {
    if (STATIC_BUILD) {
      // A static build has no server to ask, and nothing in it depends on a server's limits.
      return;
    }
    let cancelled = false;
    fetch("/api/session", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { limits?: PublicLimits } | null) => {
        if (!cancelled && data?.limits) {
          setLimits(data.limits);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const pending = useRef<File[]>([]);
  const pendingFiles = useMemo<PendingFiles>(
    () => ({
      put: (files) => {
        pending.current = files;
      },
      take: () => {
        const files = pending.current;
        pending.current = [];
        return files;
      },
    }),
    [],
  );

  return (
    <LimitsContext.Provider value={limits}>
      <PendingFilesContext.Provider value={pendingFiles}>{children}</PendingFilesContext.Provider>
    </LimitsContext.Provider>
  );
}

/** File size and file count limits, and which optional converters the server has. */
export function useLimits(): PublicLimits {
  const context = useContext(LimitsContext);
  if (!context) {
    throw new Error("useLimits must be used inside <Providers>.");
  }
  return context;
}

export function usePendingFiles(): PendingFiles {
  const context = useContext(PendingFilesContext);
  if (!context) {
    throw new Error("usePendingFiles must be used inside <Providers>.");
  }
  return context;
}

let visitorReady: Promise<void> | null = null;

/**
 * Resolves once this browser has its visitor cookie. Uploads wait for it, so that
 * files sent in parallel all belong to the same visitor (see POST /api/session).
 */
export function ensureVisitor(): Promise<void> {
  visitorReady ??= fetch("/api/session", { method: "POST", cache: "no-store" }).then(
    (response) => {
      if (!response.ok) {
        visitorReady = null;
      }
    },
    () => {
      visitorReady = null;
    },
  );
  return visitorReady;
}

/** JSON request helper that turns API errors into Error objects carrying the server's message and code. */
export class RequestError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status: number,
    public readonly detail: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? (options.body === undefined ? "GET" : "POST"),
      headers: options.body === undefined ? undefined : { "Content-Type": "application/json" },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: "no-store",
    });
  } catch {
    throw new RequestError("The server could not be reached. Check your connection and try again.", "NETWORK", 0);
  }
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    const error = (data as { error?: { message?: string; code?: string; detail?: Record<string, unknown> } } | null)?.error;
    throw new RequestError(error?.message ?? `The request failed (HTTP ${response.status}).`, error?.code ?? "HTTP_ERROR", response.status, error?.detail ?? {});
  }
  return data as T;
}
