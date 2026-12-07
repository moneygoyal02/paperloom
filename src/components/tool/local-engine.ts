"use client";

/**
 * The local engine as the tool pages reach it.
 *
 * Nothing of the engine is fetched until a page needs it: the client (a few kilobytes of script)
 * with the first task or question, its worker with the first job, the WebAssembly modules inside
 * the worker when a job needs them. What a page needs before that - how much this device may be
 * given, to show the limits - is plain arithmetic from src/engine/limits.ts.
 */
import { useSyncExternalStore } from "react";

import type { EngineClient } from "@/engine/client";
import { bookCapacity, currentDeviceProfile, inputLimits, officeCapacity, takeInterruptedTask, type DeviceProfile, type LimitBasis, type TaskNote } from "@/engine/limits";
import { BOOK_TOOL, isLocalTool, usesOfficeModule } from "@/engine/protocol";

let client: Promise<EngineClient> | null = null;

/** The one engine client of this page. It lives as long as the page; its workers come and go. */
export function engineClient(): Promise<EngineClient> {
  client ??= import("@/engine/client").then(({ EngineClient: Client }) => new Client());
  return client;
}

let profile: DeviceProfile | null = null;
const subscribe = (): (() => void) => () => undefined;

/**
 * What this device may be given. Null while the page is rendered on the server and during the
 * first render in the browser, so that both give the same page; the real value follows at once.
 */
export function useDeviceProfile(): DeviceProfile | null {
  return useSyncExternalStore(
    subscribe,
    () => (profile ??= currentDeviceProfile()),
    () => null,
  );
}

let interrupted: TaskNote | null | undefined;

/**
 * The task that was running when the browser ended this page the last time, if that happened:
 * the visitor is told once, and the device gets a lower limit (src/engine/limits.ts).
 */
export function interruptedTask(): TaskNote | null {
  if (interrupted === undefined) {
    interrupted = takeInterruptedTask();
    // The limit that was just learned applies from now on.
    profile = null;
  }
  return interrupted;
}

export interface LocalLimits {
  /** The size of one file up to which a task runs without a question, in bytes. */
  comfortableBytes: number;
  /** The size of one file above which a task is refused, in bytes. */
  largestBytes: number;
  /**
   * "largest": every file may be that large. "sum": the files together may be that large for
   * certain; several smaller files may come to more, which the estimate decides.
   */
  basis: LimitBasis;
}

/** How large the files of a local tool may be on this device; null for a tool that is not local. */
export function localLimits(slug: string, device: DeviceProfile | null): LocalLimits | null {
  return device && isLocalTool(slug) ? inputLimits(slug, device.budgetBytes) : null;
}

/** "about 300 MB": a size as a visitor reads it, rounded down so that the promise holds. */
export function roundedSize(bytes: number): string {
  const megabytes = bytes / (1024 * 1024);
  if (megabytes >= 1000) {
    return `${(Math.floor(megabytes / 100) / 10).toLocaleString("en")} GB`;
  }
  const step = megabytes >= 100 ? 10 : megabytes >= 20 ? 5 : 1;
  return `${Math.max(1, Math.floor(megabytes / step) * step)} MB`;
}

/**
 * What an Office document - or an e-book - may hold on this device, in words; null for a tool
 * that converts neither. The size of a document's file says little about what its conversion takes -
 * its slides, its cells and the pixels of its pictures do (src/engine/limits.ts) - so that is
 * what a visitor is told, and each document is looked into when it is chosen.
 */
export function officeLimitsText(slug: string, device: DeviceProfile | null): string | null {
  if (!device || !usesOfficeModule(slug)) {
    return null;
  }
  const count = (value: number): string => value.toLocaleString("en");
  if (slug === BOOK_TOOL) {
    // A book is typeset by the same module; what it takes goes by the length of its text and by its pictures.
    return `on this device a book of about ${count(bookCapacity(device.budgetBytes).pages)} pages of text, fewer with pictures`;
  }
  const most = officeCapacity(device.budgetBytes);
  if (slug === "powerpoint-to-pdf") {
    return `on this device a presentation of about ${count(most.slides)} slides of text, fewer with photographs`;
  }
  if (slug === "excel-to-pdf") {
    return `on this device a workbook of about ${count(most.sheetCells)} cells`;
  }
  return `on this device a document with tables of about ${count(most.tableCells)} cells, or pictures of about ${count(most.megapixels)} megapixels`;
}
