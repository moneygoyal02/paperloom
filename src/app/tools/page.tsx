import type { Metadata } from "next";

import { ToolCard } from "@/components/tool-card";
import { CATEGORY_ACCENTS } from "@/components/tool-icon";
import { ALL_LOCAL } from "@/lib/build-texts";
import { plural } from "@/lib/format";
import { ACTIVE_CATEGORIES, TOOLS, toolsInCategory } from "@/lib/tools/registry";

export const metadata: Metadata = {
  title: "All PDF tools",
  description: ALL_LOCAL
    ? `All ${TOOLS.length} PDF tools by category. Every one of them works in your browser, on your own device.`
    : `All ${TOOLS.length} PDF tools by category: organize, optimize, convert, edit and secure your documents.`,
};

const NUMBER_WORDS = ["no", "one", "two", "three", "four", "five", "six"];

export default function ToolsPage() {
  return (
    <div className="container-page pt-10 sm:pt-14">
      <div className="max-w-2xl">
        <h1 className="text-4xl font-extrabold tracking-tight text-slate-950">All PDF tools</h1>
        <p className="mt-3 text-lg leading-8 text-slate-600">
          {TOOLS.length} tools in {NUMBER_WORDS[ACTIVE_CATEGORIES.length] ?? ACTIVE_CATEGORIES.length} {plural(ACTIVE_CATEGORIES.length, "group").replace(/^\d+ /, "")}. Every tool works without an account{ALL_LOCAL ? ", and on your own device: nothing is uploaded" : ""}.
        </p>
      </div>
      <nav className="mt-6 flex flex-wrap gap-2" aria-label="Categories">
        {ACTIVE_CATEGORIES.map((category) => (
          <a key={category.id} href={`#${category.id}`} className="rounded-full bg-white px-4 py-2 text-sm font-semibold text-slate-700 shadow-card ring-1 ring-slate-200 transition hover:bg-slate-100">
            <span className={`mr-2 inline-block size-2 rounded-full align-middle ${CATEGORY_ACCENTS[category.id].dot}`} />
            {category.title}
          </a>
        ))}
      </nav>
      {ACTIVE_CATEGORIES.map((category) => (
        <section key={category.id} id={category.id} className="mt-14 scroll-mt-24" aria-labelledby={`${category.id}-heading`}>
          <h2 id={`${category.id}-heading`} className="text-2xl font-bold tracking-tight text-slate-950">
            {category.title}
          </h2>
          <p className="mt-1 text-slate-600">{category.description}</p>
          <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {toolsInCategory(category.id).map((tool) => (
              <ToolCard key={tool.slug} tool={tool} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
