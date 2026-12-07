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
  /** Files that are used, not worked on: the picture of a watermark, a picture that is placed on a page, the certificate of a signer. */
  assets?: Array<{ key: string; name: string }>;
  options: Record<string, unknown>;
  seed: string;
  /** The error code the case has to end with. */
  fails?: string;
  /** The case has streams large enough for the platform's own AES. */
  bulk?: boolean;
  /** The engine modules the case needs: it ends with all of them fetched, and fetches no other. */
  modules?: string[];
  /**
   * The files of the helpers from other authors the case needs - "tesseract" (or
   * "tesseract-plain" in a browser without SIMD), the language data ("tesseract-eng"), "qpdf",
   * and the two files of the Office module ("office", "office-fonts"): it ends with all of them
   * fetched, and fetches no other. An empty list says that it must fetch none.
   */
  helpers?: string[];
  /**
   * A case of the tools that convert Office documents: the expected files are those of the
   * Office module as it was published when the reference was made. No native program does
   * this work.
   */
  office?: boolean;
  /**
   * A case of a tool whose files the worker makes itself, out of what a helper from other
   * authors or a module of the engine gives it (Linearize PDF, PDF to PowerPoint): the expected
   * files are those the worker's code gave when the reference was made. No native program does
   * this work either.
   */
  worker?: boolean;
  /**
   * The files are pictures (PDF to JPG, PDF to PNG), or hold pictures the engine made (a
   * photograph made smaller, a picture with a part painted over): the expected ones are those of
   * the WebAssembly engine, and `expected.native` says how far the native ones are from them.
   */
  pictures?: boolean;
  inputBytes: number;
  expected: {
    error?: string;
    /** The words of the error, for a case that has to fail. */
    message?: string;
    outputs?: Array<{ name: string; size: number; mime: string; sha256: string; facts: Record<string, unknown> }>;
    stats?: Record<string, unknown>;
    notes?: string[];
    nativePeakBytes?: number;
    /** For a case with `pictures`: the files of the native engine, and the difference to the expected ones in levels of 255. */
    native?: Array<{ size: number; sha256: string; largestDifference: number; meanDifference: number }>;
  };
}

export interface CheckManifest {
  generated: string;
  nativeEngine: string;
  /** The Office module that gave the files of the cases marked `office`; null where there are none. */
  officeModule?: { version: string; file: string; sha256: string; fonts: string } | null;
  /** The helpers from other authors that gave the files of the cases marked `worker`, by name; null where there are none. */
  workerHelpers?: Record<string, { file: string; sha256: string }> | null;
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
  /** "static": the built site, as a host serves it. "development": the development server, where the page is not locked down. */
  buildTarget: "static" | "development";
  /** What the browser says about itself and the device. */
  browser: Record<string, unknown>;
  /** The engine files of this build. */
  engine: Record<string, unknown>;
  sections: CheckSection[];
  totals: { pass: number; fail: number; skipped: number; info: number };
}
