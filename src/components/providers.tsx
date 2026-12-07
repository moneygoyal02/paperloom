"use client";

/**
 * What every page shares in the browser: files handed from one page to the next - a file dropped
 * on the homepage, a result that goes on to another tool. They are held in the memory of this tab,
 * and nowhere else.
 */
import { createContext, useContext, useMemo, useRef, type ReactNode } from "react";

interface PendingFiles {
  /** Keep files for the page that is about to open. */
  put: (files: File[]) => void;
  /** Take the files that were kept (they can be taken once). */
  take: () => File[];
}

const PendingFilesContext = createContext<PendingFiles | null>(null);

export function Providers({ children }: { children: ReactNode }) {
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

  return <PendingFilesContext.Provider value={pendingFiles}>{children}</PendingFilesContext.Provider>;
}

export function usePendingFiles(): PendingFiles {
  const context = useContext(PendingFilesContext);
  if (!context) {
    throw new Error("usePendingFiles must be used inside <Providers>.");
  }
  return context;
}
