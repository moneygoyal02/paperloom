import clsx from "clsx";
import Link from "next/link";

import type { ToolDefinition } from "@/lib/tools/types";

import { ToolIcon } from "./tool-icon";

export function ToolCard({ tool, compact = false }: { tool: ToolDefinition; compact?: boolean }) {
  return (
    <Link
      href={`/${tool.slug}`}
      className={clsx(
        "group flex min-w-0 rounded-2xl border border-slate-200 bg-white shadow-card transition duration-200 hover:-translate-y-0.5 hover:border-brand-300 hover:shadow-lift",
        compact ? "items-center gap-3 p-3.5" : "flex-col gap-3 p-5",
      )}
    >
      <ToolIcon icon={tool.icon} category={tool.category} size={compact ? "md" : "lg"} className="transition-transform duration-200 group-hover:scale-105" />
      <span className="min-w-0">
        <span className="block font-semibold text-slate-900 group-hover:text-brand-700">{tool.title}</span>
        <span className={clsx("mt-0.5 block text-sm leading-5 text-slate-600", compact && "truncate")}>{tool.tagline}</span>
      </span>
    </Link>
  );
}
