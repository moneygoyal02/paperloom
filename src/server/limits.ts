/** The limits that apply to every request. */
import type { PublicLimits } from "@/lib/limits";
import type { ToolDefinition } from "@/lib/tools/types";

import { capabilities, getConfig } from "./config";

export function maxFileBytes(tool: Pick<ToolDefinition, "sizeClass">): number {
  const limits = getConfig().limits;
  return (tool.sizeClass === "office" ? limits.maxOfficeFileMb : limits.maxFileMb) * 1024 * 1024;
}

export function maxFilesFor(tool: Pick<ToolDefinition, "batch" | "maxFiles" | "minFiles">): number {
  const limits = getConfig().limits;
  const configured = tool.batch ? limits.maxBatchFiles : limits.maxFilesPerTask;
  // A tool that needs two files (compare) always gets its two files.
  return Math.max(tool.minFiles, Math.min(tool.maxFiles, configured));
}

export function publicLimits(): PublicLimits {
  const config = getConfig();
  return { ...config.limits, retentionMinutes: config.retentionMinutes, capabilities: capabilities(config) };
}
