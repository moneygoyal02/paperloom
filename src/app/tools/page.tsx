import type { Metadata } from "next";

import { ToolCard } from "@/components/tool-card";
import { CATEGORY_ACCENTS } from "@/components/tool-icon";
import { summarize } from "@/lib/tools/catalog";
import { CATEGORIES, TOOLS, toolsInCategory } from "@/lib/tools/registry";

export const metadata: Metadata = {
  title: "All PDF tools",
  description: `All ${TOOLS.length} PDF tools by category. Every one of them works in your browser, on your own device.`,
};

export default function ToolsPage() {
  return (
    <div className="container-page pt-10 sm:pt-14">
      <h1 className="text-3xl font-semibold tracking-tight">All {TOOLS.length} tools</h1>
      <p className="mt-2 text-slate-600">Every tool works in your browser, on your own device. Nothing is uploaded, and there is no account.</p>
      <nav className="-mx-4 mt-6 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0" aria-label="Categories">
        {CATEGORIES.map((category) => (
          <a key={category.id} href={`#${category.id}`} className="inline-flex shrink-0 items-center gap-2 rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-sm font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50">
            <span className={`size-1.5 rounded-full ${CATEGORY_ACCENTS[category.id].dot}`} aria-hidden />
            {category.title}
          </a>
        ))}
      </nav>
      {CATEGORIES.map((category) => (
        <section key={category.id} id={category.id} className="mt-12 scroll-mt-20" aria-labelledby={`${category.id}-heading`}>
          <h2 id={`${category.id}-heading`} className="text-xl font-semibold tracking-tight">
            {category.title}
          </h2>
          <p className="mt-1 text-sm text-slate-500">{category.description}</p>
          <div className="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-3 xl:grid-cols-4">
            {toolsInCategory(category.id).map((tool) => (
              <ToolCard key={tool.slug} tool={summarize(tool)} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
