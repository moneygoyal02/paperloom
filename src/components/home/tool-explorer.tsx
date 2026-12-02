"use client";

import clsx from "clsx";
import { Search } from "lucide-react";
import { useMemo, useState } from "react";

import { ACTIVE_CATEGORIES, TOOLS } from "@/lib/tools/registry";
import type { ToolCategoryId } from "@/lib/tools/types";

import { ToolCard } from "../tool-card";
import { CATEGORY_ACCENTS } from "../tool-icon";

/** All tools with category tabs and a search box. */
export function ToolExplorer() {
  const [category, setCategory] = useState<ToolCategoryId | "all">("all");
  const [query, setQuery] = useState("");

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return TOOLS.filter((tool) => {
      if (category !== "all" && tool.category !== category) {
        return false;
      }
      return !needle || `${tool.title} ${tool.tagline} ${tool.slug}`.toLowerCase().includes(needle);
    });
  }, [category, query]);

  const tab = (active: boolean) =>
    clsx("shrink-0 rounded-full px-4 py-2 text-sm font-semibold transition", active ? "bg-slate-900 text-white shadow-sm" : "bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100");

  return (
    <div>
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0" role="tablist" aria-label="Tool categories">
          <button type="button" role="tab" aria-selected={category === "all"} className={tab(category === "all")} onClick={() => setCategory("all")}>
            All tools
          </button>
          {ACTIVE_CATEGORIES.map((item) => (
            <button key={item.id} type="button" role="tab" aria-selected={category === item.id} className={tab(category === item.id)} onClick={() => setCategory(item.id)}>
              <span className={clsx("mr-2 inline-block size-2 rounded-full align-middle", CATEGORY_ACCENTS[item.id].dot)} />
              {item.title}
            </button>
          ))}
        </div>
        <label className="relative block w-full lg:w-72">
          <span className="sr-only">Search tools</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <input type="search" className="input pl-9" placeholder={`Search ${TOOLS.length} tools`} value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
      </div>

      {visible.length === 0 ? (
        <p className="mt-10 rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center text-slate-600">No tool matches “{query}”. Try another word, such as “merge” or “pages”.</p>
      ) : (
        <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {visible.map((tool) => (
            <ToolCard key={tool.slug} tool={tool} />
          ))}
        </div>
      )}
    </div>
  );
}
