import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Faq } from "@/components/faq";
import { ToolCard } from "@/components/tool-card";
import { CATEGORY_ACCENTS, ToolIcon } from "@/components/tool-icon";
import { ToolWorkspace } from "@/components/tool/tool-workspace";
import { STATIC_BUILD } from "@/lib/build-target";
import { APP_NAME, RETENTION_TEXT } from "@/lib/site";
import { getCategory, getTool, TOOLS, toolsInCategory } from "@/lib/tools/registry";

type Params = { params: Promise<{ tool: string }> };

// Every tool page is known at build time; anything else is a 404.
export const dynamicParams = false;

/**
 * A static build holds the local tools only, and a static export needs at least one page from this
 * route. While no tool is local yet (step 2a of docs/09-phase-2-plan.md) the route gives one page
 * that says so, instead of a tool that would have nowhere to send its files.
 */
const NO_TOOLS_YET = "verification-build";

export function generateStaticParams() {
  if (STATIC_BUILD && TOOLS.length === 0) {
    return [{ tool: NO_TOOLS_YET }];
  }
  return TOOLS.map((tool) => ({ tool: tool.slug }));
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { tool: slug } = await params;
  const tool = getTool(slug);
  if (!tool) {
    return slug === NO_TOOLS_YET ? { title: "Verification build", robots: { index: false } } : {};
  }
  return {
    title: `${tool.title} - ${tool.tagline.replace(/\.$/, "")}`,
    description: tool.description,
    alternates: { canonical: `/${tool.slug}` },
    openGraph: { title: `${tool.title} | ${APP_NAME}`, description: tool.description },
  };
}

export default async function ToolPage({ params }: Params) {
  const { tool: slug } = await params;
  const tool = getTool(slug);
  if (!tool && STATIC_BUILD && slug === NO_TOOLS_YET) {
    return (
      <section className="container-page pt-12">
        <div className="mx-auto max-w-2xl rounded-2xl border border-slate-200 bg-white p-8 shadow-card">
          <h1 className="text-3xl font-extrabold tracking-tight text-slate-950">Verification build</h1>
          <p className="mt-4 leading-7 text-slate-700">
            This build checks the engine that will process files on your own device. It contains no PDF tools yet: they are added once this foundation has been
            verified in the browsers it has to work in.
          </p>
          <p className="mt-6">
            <Link href="/engine-check" className="font-semibold text-brand-700 hover:underline">
              Open the engine check
            </Link>
          </p>
        </div>
      </section>
    );
  }
  if (!tool) {
    notFound();
  }
  const category = getCategory(tool.category);
  const related = toolsInCategory(tool.category)
    .filter((candidate) => candidate.slug !== tool.slug)
    .slice(0, 4);
  const faq = [
    ...tool.faq,
    {
      question: "Are my files safe?",
      answer: `Yes. Files are visible only to you, are processed on the server without anyone looking at them, and are deleted automatically after ${RETENTION_TEXT}. You can also delete them yourself as soon as you have downloaded the result.`,
    },
  ];

  return (
    <>
      <section className="container-page pt-8 sm:pt-12">
        <div className="mx-auto max-w-3xl text-center">
          <Link href={`/tools#${category.id}`} className={`inline-flex items-center gap-2 text-sm font-semibold ${CATEGORY_ACCENTS[tool.category].text} hover:underline`}>
            {category.title}
          </Link>
          <div className="mt-3 flex items-center justify-center gap-3">
            <ToolIcon icon={tool.icon} category={tool.category} size="lg" className="hidden sm:inline-flex" />
            <h1 className="text-3xl font-extrabold tracking-tight text-slate-950 sm:text-4xl">{tool.title}</h1>
          </div>
          <p className="mx-auto mt-3 max-w-2xl text-pretty text-lg leading-8 text-slate-600">{tool.description}</p>
        </div>
        <div className="mt-8">
          <ToolWorkspace key={tool.slug} tool={tool} />
        </div>
      </section>

      <section className="container-page mt-20" aria-labelledby="how-heading">
        <div className="mx-auto max-w-4xl">
          <h2 id="how-heading" className="text-2xl font-bold tracking-tight text-slate-950">
            How to use {tool.title}
          </h2>
          <ol className="mt-6 grid gap-4 md:grid-cols-3">
            {tool.steps.map((step, index) => (
              <li key={step} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-card">
                <span className="flex size-9 items-center justify-center rounded-full bg-brand-600 text-sm font-bold text-white">{index + 1}</span>
                <p className="mt-3 leading-7 text-slate-700">{step}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="container-page mt-16" aria-labelledby="tool-faq-heading">
        <div className="mx-auto max-w-4xl">
          <h2 id="tool-faq-heading" className="text-2xl font-bold tracking-tight text-slate-950">
            Questions about {tool.title}
          </h2>
          <div className="mt-6">
            <Faq items={faq} />
          </div>
        </div>
      </section>

      <section className="container-page mt-16" aria-labelledby="related-heading">
        <div className="mx-auto max-w-4xl">
          <div className="flex items-end justify-between gap-4">
            <h2 id="related-heading" className="text-2xl font-bold tracking-tight text-slate-950">
              More {category.title.toLowerCase().replace("pdf", "PDF")} tools
            </h2>
            <Link href="/tools" className="text-sm font-semibold text-brand-700 hover:underline">
              All tools
            </Link>
          </div>
          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            {related.map((candidate) => (
              <ToolCard key={candidate.slug} tool={candidate} compact />
            ))}
          </div>
        </div>
      </section>
    </>
  );
}
