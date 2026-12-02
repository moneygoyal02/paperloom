/**
 * The data of the engine check: the cases with what the native engine made of them
 * (tests/engine/reference/manifest.json, which `npm run check:prepare` copies to
 * public/check-samples/ for the page), and the report a run of the check page produces.
 */
import type { EngineTool } from "@/engine/protocol";

export interface CheckCase {
  id: string;
  tool: EngineTool;
  files: Array<{ name: string; password?: string }>;
  /** Files that are used, not worked on: the picture of a watermark. */
  assets?: Array<{ key: string; name: string }>;
  options: Record<string, unknown>;
  seed: string;
  /** The error code the case has to end with. */
  fails?: string;
  /** The case has streams large enough for the platform's own AES. */
  bulk?: boolean;
  /** The engine modules the case needs: it ends with all of them fetched, and fetches no other. */
  modules?: string[];
  inputBytes: number;
  expected: {
    error?: string;
    outputs?: Array<{ name: string; size: number; mime: string; sha256: string; facts: Record<string, unknown> }>;
    stats?: Record<string, unknown>;
    notes?: string[];
    nativePeakBytes?: number;
  };
}

export interface CheckManifest {
  generated: string;
  nativeEngine: string;
  bulkThreshold: number;
  samples: Array<{ name: string; bytes: number; sha256: string }>;
  cases: CheckCase[];
}

export type CheckStatus = "pass" | "fail" | "skipped" | "info";

export interface CheckEntry {
  name: string;
  status: CheckStatus;
  /** Why it failed or was skipped, or what was seen. */
  detail?: string;
  /** A measurement or a recorded value. */
  value?: unknown;
}

export interface CheckSection {
  id: string;
  title: string;
  checks: CheckEntry[];
  milliseconds: number;
}

export interface CheckReport {
  format: 1;
  started: string;
  finished: string | null;
  address: string;
  buildTarget: "static" | "server";
  /** What the browser says about itself and the device. */
  browser: Record<string, unknown>;
  /** The engine files of this build. */
  engine: Record<string, unknown>;
  sections: CheckSection[];
  totals: { pass: number; fail: number; skipped: number; info: number };
}
