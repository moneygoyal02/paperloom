"use client";

/**
 * Client-side application state shared by every page:
 * - the session (who is signed in, which limits apply),
 * - files handed from one page to another (homepage drop, "continue with" on results).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { DEFAULT_PLANS, type PlanId, type PublicLimits } from "@/lib/plans";

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  plan: PlanId;
  ownPlan: PlanId;
  planSource: string;
  planInterval: string | null;
  planRenewsAt: number | null;
  subscriptionStatus: string | null;
  createdAt: number;
}

export interface BillingInfo {
  enabled: boolean;
  prices: Array<{ plan: "pro" | "business"; interval: "month" | "year" }>;
  currency: string;
}

interface SessionState {
  loading: boolean;
  user: SessionUser | null;
  limits: PublicLimits;
  billing: BillingInfo;
  registrationOpen: boolean;
  refresh: () => Promise<void>;
}

const GUEST = DEFAULT_PLANS.guest;
const FALLBACK_LIMITS: PublicLimits = {
  plan: "guest",
  planName: GUEST.name,
  maxFileMb: GUEST.limits.maxFileMb,
  maxOfficeFileMb: GUEST.limits.maxOfficeFileMb,
  maxFilesPerTask: GUEST.limits.maxFilesPerTask,
  maxBatchFiles: GUEST.limits.maxBatchFiles,
  dailyTasks: GUEST.limits.dailyTasks,
  usedToday: 0,
  retentionMinutes: 120,
  proOnlyTools: [],
  capabilities: { libreoffice: false, ghostscript: false, chromium: false, ocr: false },
};

const SessionContext = createContext<SessionState | null>(null);

interface PendingFiles {
  /** Store files for the page that is about to open. */
  put: (files: File[]) => void;
  /** Take the stored files (they can be taken once). */
  take: () => File[];
}

const PendingFilesContext = createContext<PendingFiles | null>(null);

export function Providers({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Omit<SessionState, "refresh">>({
    loading: true,
    user: null,
    limits: FALLBACK_LIMITS,
    billing: { enabled: false, prices: [], currency: "USD" },
    registrationOpen: true,
  });

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/me", { cache: "no-store" });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data = await response.json();
      setState({ loading: false, user: data.user, limits: data.limits, billing: data.billing, registrationOpen: data.registrationOpen });
    } catch {
      setState((current) => ({ ...current, loading: false }));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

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

  const session = useMemo(() => ({ ...state, refresh }), [state, refresh]);
  return (
    <SessionContext.Provider value={session}>
      <PendingFilesContext.Provider value={pendingFiles}>{children}</PendingFilesContext.Provider>
    </SessionContext.Provider>
  );
}

export function useSession(): SessionState {
  const context = useContext(SessionContext);
  if (!context) {
    throw new Error("useSession must be used inside <Providers>.");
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
