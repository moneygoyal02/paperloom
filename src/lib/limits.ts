/**
 * The limits of this installation. There are no accounts and no plans: the same limits
 * apply to every visitor. The defaults can be changed with the MAX_* environment
 * variables (see src/server/config.ts and docs/04-deployment.md).
 */
export interface Limits {
  /** Largest single upload, in megabytes. */
  maxFileMb: number;
  /** Largest upload for Office and HTML conversions, which cost more to process. */
  maxOfficeFileMb: number;
  /** Files accepted by tools that combine their inputs (merge, images to PDF, organize). */
  maxFilesPerTask: number;
  /** Files accepted by tools that process each file independently. */
  maxBatchFiles: number;
}

export const DEFAULT_LIMITS: Limits = { maxFileMb: 1000, maxOfficeFileMb: 200, maxFilesPerTask: 200, maxBatchFiles: 50 };

/** What the browser needs to know about this installation. */
export interface PublicLimits extends Limits {
  retentionMinutes: number;
  capabilities: { libreoffice: boolean; ghostscript: boolean; chromium: boolean; ocr: boolean };
}

export function formatMegabytes(megabytes: number): string {
  return megabytes >= 1000 ? `${(megabytes / 1000).toLocaleString("en", { maximumFractionDigits: 1 })} GB` : `${megabytes} MB`;
}
