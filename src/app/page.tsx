import { Download, FileUp, LockKeyhole, SlidersHorizontal, type LucideIcon } from "lucide-react";

import { Faq } from "@/components/faq";
import { HeroFiles } from "@/components/home/hero-files";
import { ToolExplorer } from "@/components/home/tool-explorer";
import { ACCEPTED_KINDS, ACCEPTED_KINDS_SHORT, ACCEPTED_KINDS_TEXT, PRIVACY_BADGE, WHAT_IT_DOES } from "@/lib/site-texts";
import { CATEGORIES, TOOL_CATALOG, TOOLS } from "@/lib/tools/registry";

const STEPS: Array<{ icon: LucideIcon; title: string; text: string }> = [
  { icon: FileUp, title: "Add your files", text: "Drop them on the page or pick them from your device. They stay there." },
  { icon: SlidersHorizontal, title: "Choose what happens", text: "Set the options you need - the defaults are sensible - and press the button." },
  { icon: Download, title: "Download the result", text: "Save the file, or hand it straight to the next tool. Close the tab and it is gone." },
];

const FAQ = [
  { question: "Is it really free?", answer: "Yes. Every tool is free and works without an account. There are no plans, no daily quota and nothing to sign up for." },
  {
    question: "What happens to my files?",
    answer: "Nothing leaves your device. The page reads the files you choose, processes them with your device's own processor and memory, and hands you the result as a download. There is no upload, no copy on a server and nothing to delete afterwards.",
  },
  { question: "Do I need to install anything?", answer: "No. Everything runs in your browser. The part that does the work is fetched once, when you start your first task." },
  { question: "Which file types are supported?", answer: ACCEPTED_KINDS_TEXT },
  {
    question: "Is there a limit on file size?",
    answer: "The limit is your device, not a server. Every tool page shows the limit for the device you are using, and a task that is too large is refused before it starts instead of failing halfway.",
  },
];

export default function HomePage() {
  return (
    <>
      <section className="container-page pb-12 pt-14 text-center sm:pt-20">
        <p className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600">
          <LockKeyhole className="size-4 text-brand-600" aria-hidden /> {PRIVACY_BADGE}
        </p>
        <h1 className="mx-auto mt-4 max-w-2xl text-4xl font-semibold tracking-tight sm:text-5xl">PDF tools that work on your device</h1>
        <p className="mx-auto mt-4 max-w-xl text-lg leading-7 text-slate-600">
          {WHAT_IT_DOES} PDF files in your browser. {TOOLS.length} free tools, no account, nothing uploaded.
        </p>
        <div className="mx-auto mt-8 max-w-xl">
          <HeroFiles catalog={TOOL_CATALOG} acceptedKinds={ACCEPTED_KINDS} acceptedKindsText={ACCEPTED_KINDS_SHORT} />
        </div>
      </section>

      <section id="tools" className="container-page mt-6 scroll-mt-20" aria-labelledby="tools-heading">
        <ToolExplorer catalog={TOOL_CATALOG} categories={CATEGORIES} headingId="tools-heading" />
      </section>

      <section className="container-page mt-20" aria-labelledby="steps-heading">
        <h2 id="steps-heading" className="text-xl font-semibold tracking-tight">
          How it works
        </h2>
        <ol className="mt-5 grid gap-6 rounded-xl border border-slate-200 p-6 sm:grid-cols-3">
          {STEPS.map((step, index) => (
            <li key={step.title} className="flex gap-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
                <step.icon className="size-4" aria-hidden />
              </span>
              <span>
                <span className="block text-sm font-medium text-slate-900">
                  {index + 1}. {step.title}
                </span>
                <span className="mt-1 block text-sm leading-6 text-slate-600">{step.text}</span>
              </span>
            </li>
          ))}
        </ol>
      </section>

      <section id="faq" className="container-page mt-20 scroll-mt-20" aria-labelledby="faq-heading">
        <div className="mx-auto max-w-2xl">
          <h2 id="faq-heading" className="text-xl font-semibold tracking-tight">
            Questions
          </h2>
          <div className="mt-5">
            <Faq items={FAQ} />
          </div>
        </div>
      </section>
    </>
  );
}
