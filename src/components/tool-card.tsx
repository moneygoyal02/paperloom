import clsx from "clsx";
import Link from "next/link";

import type { ToolSummary } from "@/lib/tools/catalog";

import { ToolIcon } from "./tool-icon";

/** A tool in a list: its icon, its name and its line, in one row. A border, no shadow, nothing that moves. */
export function ToolCard({ tool, compact = false }: { tool: ToolSummary; compact?: boolean }) {
  return (
    <Link href={`/${tool.slug}`} className={clsx("group flex min-w-0 items-center gap-3 rounded-xl border border-slate-200 bg-white transition-colors hover:border-slate-300 hover:bg-slate-50", compact ? "p-2.5" : "p-3")}>
      <ToolIcon icon={tool.icon} size={compact ? "sm" : "md"} className="transition-colors group-hover:bg-white" />
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium text-slate-900">{tool.title}</span>
        {compact ? null : <span className="hidden truncate text-xs text-slate-500 sm:block">{tool.tagline}</span>}
      </span>
    </Link>
  );
}
