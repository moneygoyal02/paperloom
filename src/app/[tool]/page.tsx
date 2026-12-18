import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Faq } from "@/components/faq";
import { ToolCard } from "@/components/tool-card";
import { ToolWorkspace } from "@/components/tool/tool-workspace";
import { APP_NAME } from "@/lib/site";
import { FILE_SAFETY_ANSWER } from "@/lib/site-texts";
import { summarize } from "@/lib/tools/catalog";
import { getCategory, getTool, TOOLS, toolsInCategory } from "@/lib/tools/registry";

type Params = { params: Promise<{ tool: string }> };

// Every tool page is known when the site is built; anything else is "not found".
export const dynamicParams = false;

export function generateStaticParams() {
  return TOOLS.map((tool) => ({ tool: tool.slug }));
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { tool: slug } = await params;
  const tool = getTool(slug);
  if (!tool) {
    return {};
  }
  return {
    title: `${tool.title} - ${tool.tagline.replace(/\.$/, "")}`,
    description: tool.description,
    // The site knows its own address only when APP_URL is given when it is built (src/app/layout.tsx).
    ...(process.env.APP_URL ? { alternates: { canonical: `/${tool.slug}` } } : {}),
    openGraph: { title: `${tool.title} | ${APP_NAME}`, description: tool.description },
  };
}

export default async function ToolPage({ params }: Params) {
  const { tool: slug } = await params;
  const tool = getTool(slug);
  if (!tool) {
    notFound();
  }
  const category = getCategory(tool.category);
  const related = toolsInCategory(tool.category)
    .filter((candidate) => candidate.slug !== tool.slug)
    .slice(0, 4)
    .map(summarize);
  // The tools the result screen offers as a next step: what the page knows of them, handed to the workspace.
  const nextTools = (tool.next ?? []).map((next) => getTool(next)).filter((candidate) => candidate !== undefined).map(summarize);
  const faq = [...tool.faq, { question: "Are my files safe?", answer: FILE_SAFETY_ANSWER }];

  return (
    <>
      <section className="container-page pt-8 sm:pt-10">
        <div className="mx-auto max-w-2xl text-center">
          <Link href={`/tools#${category.id}`} className="text-sm font-medium text-slate-500 transition-colors hover:text-slate-950">
            {category.title}
          </Link>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight sm:text-4xl">{tool.title}</h1>
          <p className="mx-auto mt-2 max-w-xl text-pretty leading-6 text-slate-600">{tool.description}</p>
        </div>
        <div className="mt-6">
          <ToolWorkspace key={tool.slug} tool={tool} nextTools={nextTools} />
        </div>
      </section>

      {tool.notes?.length ? (
        <section className="container-page mt-10" aria-labelledby="notes-heading">
          <div className="mx-auto max-w-3xl rounded-xl border border-slate-200 p-5" data-testid="tool-notes">
            <h2 id="notes-heading" className="text-sm font-semibold text-slate-900">
              Good to know
            </h2>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-6 text-slate-600">
              {tool.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}

      <section className="container-page mt-14" aria-labelledby="how-heading">
        <div className="mx-auto max-w-3xl">
          <h2 id="how-heading" className="text-sm font-semibold text-slate-900">
            How it works
          </h2>
          <ol className="mt-3 grid gap-3 sm:grid-cols-3">
            {tool.steps.map((step, index) => (
              <li key={step} className="flex gap-2.5 text-sm leading-6 text-slate-600">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-slate-100 text-xs font-semibold text-slate-700">{index + 1}</span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="container-page mt-10" aria-labelledby="tool-faq-heading">
        <div className="mx-auto max-w-3xl">
          <h2 id="tool-faq-heading" className="text-sm font-semibold text-slate-900">
            Questions
          </h2>
          <div className="mt-3">
            <Faq items={faq} />
          </div>
        </div>
      </section>

      <section className="container-page mt-10" aria-labelledby="related-heading">
        <div className="mx-auto max-w-3xl">
          <div className="flex items-baseline justify-between gap-4">
            <h2 id="related-heading" className="text-sm font-semibold text-slate-900">
              More {category.title.toLowerCase().replace("pdf", "PDF")} tools
            </h2>
            <Link href="/tools" className="text-sm font-medium text-brand-700 hover:underline">
              All tools
            </Link>
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {related.map((candidate) => (
              <ToolCard key={candidate.slug} tool={candidate} compact />
            ))}
          </div>
        </div>
      </section>
    </>
  );
}
