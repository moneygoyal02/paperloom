"use client";

import clsx from "clsx";
import { Search } from "lucide-react";
import { useMemo, useState } from "react";

import { searchCatalog, type ToolSummary } from "@/lib/tools/catalog";
import type { ToolCategory, ToolCategoryId } from "@/lib/tools/types";

import { ToolCard } from "../tool-card";
import { CATEGORY_ACCENTS } from "../tool-icon";

interface ToolExplorerProps {
  catalog: readonly ToolSummary[];
  categories: readonly ToolCategory[];
  headingId: string;
}

/** All tools on the homepage: a search field, the categories as chips, and the tools as rows. */
export function ToolExplorer({ catalog, categories, headingId }: ToolExplorerProps) {
  const [category, setCategory] = useState<ToolCategoryId | "all">("all");
  const [query, setQuery] = useState("");

  const visible = useMemo(() => searchCatalog(catalog, query).filter((tool) => category === "all" || tool.category === category), [catalog, category, query]);

  const chip = (active: boolean) =>
    clsx("inline-flex shrink-0 items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors", active ? "border-slate-950 bg-slate-950 text-white" : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50");

  return (
    <div>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <h2 id={headingId} className="text-xl font-semibold tracking-tight">
          All {catalog.length} tools
        </h2>
        <label className="relative block w-full sm:w-72">
          <span className="sr-only">Search tools</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <input type="search" className="input pl-9" placeholder="Search by name or task" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
      </div>
      <div className="-mx-4 mt-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0" role="tablist" aria-label="Tool categories">
        <button type="button" role="tab" aria-selected={category === "all"} className={chip(category === "all")} onClick={() => setCategory("all")}>
          All tools
        </button>
        {categories.map((item) => (
          <button key={item.id} type="button" role="tab" aria-selected={category === item.id} className={chip(category === item.id)} onClick={() => setCategory(item.id)}>
            <span className={clsx("size-1.5 rounded-full", CATEGORY_ACCENTS[item.id].dot)} aria-hidden />
            {item.title}
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <p className="mt-6 rounded-xl border border-dashed border-slate-300 px-6 py-10 text-center text-sm text-slate-500">No tool matches “{query.trim()}”. Try another word, such as “merge” or “pages”.</p>
      ) : (
        <div className="mt-5 grid grid-cols-2 gap-2 lg:grid-cols-3 xl:grid-cols-4">
          {visible.map((tool) => (
            <ToolCard key={tool.slug} tool={tool} />
          ))}
        </div>
      )}
    </div>
  );
}
