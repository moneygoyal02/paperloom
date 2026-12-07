import { Cpu, Download, FileUp, Gauge, Layers, LockKeyhole, MonitorSmartphone, ShieldCheck, SlidersHorizontal, Sparkles, Trash2 } from "lucide-react";
import Link from "next/link";

import { Faq } from "@/components/faq";
import { HeroFiles } from "@/components/home/hero-files";
import { ToolExplorer } from "@/components/home/tool-explorer";
import { ToolCard } from "@/components/tool-card";
import { buttonClass } from "@/components/button-class";
import { APP_NAME } from "@/lib/site";
import { ACCEPTED_KINDS_TEXT, PRIVACY_BADGE, WHAT_IT_DOES } from "@/lib/site-texts";
import { POPULAR_TOOLS, TOOLS } from "@/lib/tools/registry";

const FEATURES = [
  {
    icon: Layers,
    title: "One place for every PDF job",
    text: `${TOOLS.length} tools for arranging, converting, editing, shrinking and protecting documents, with one consistent way of working.`,
  },
  {
    icon: ShieldCheck,
    title: "Private by design",
    text: "Your files never leave your device. Every tool works in your browser, so nothing is uploaded, nothing is stored anywhere else and there is nothing to delete afterwards.",
  },
  {
    icon: Gauge,
    title: "Starts at once",
    text: "There is no upload to wait for and no queue: a task starts the moment you press the button and takes as long as your device needs. Several files can be handled in one go.",
  },
  { icon: SlidersHorizontal, title: "Control when you want it", text: "Sensible defaults for a quick result, and detailed options when you need a precise one." },
  { icon: MonitorSmartphone, title: "Works on any device", text: "Nothing to install. Use it from a phone, a tablet or a computer, with touch, mouse or keyboard." },
  { icon: Cpu, title: "Real processing, honest results", text: "Every tool changes the actual file. If nothing can be improved, you are told so instead of getting the same file back." },
];

const STEPS = [
  {
    icon: FileUp,
    title: "Add your files",
    text: "Drop them on the page or pick them from your device. They stay there: the page reads them, it does not send them anywhere.",
  },
  { icon: Sparkles, title: "Choose what happens", text: "Preview pages, set the options you need and press the action button. A progress bar shows each stage." },
  {
    icon: Download,
    title: "Download the result",
    text: "Save the new file, or a ZIP when there are several, or continue with another tool. The result exists in your browser tab only and is gone when you close it.",
  },
];

const FAQ = [
  { question: "Is it really free?", answer: "Yes. Every tool is free and works without an account. There are no paid plans, no daily quota and nothing to sign up for." },
  {
    question: "What happens to my files?",
    answer:
      "Nothing leaves your device. Every tool works in your browser: the page reads the files you choose, processes them with your device's own processor and memory, and hands you the result as a download. There is no upload, no copy on a server and nothing to delete afterwards.",
  },
  {
    question: "Do I need to install anything?",
    answer: "No. Everything runs in your browser. The part that does the work is fetched once, when you start your first task, and then works without a server.",
  },
  { question: "Which file types are supported?", answer: ACCEPTED_KINDS_TEXT },
  {
    question: "Can I work with password-protected PDFs?",
    answer: "Yes. When a PDF needs a password you are asked for it, and tools that change the file keep its protection. The password stays on your device like the file. Passwords are never guessed or cracked.",
  },
  {
    question: "What if a file is damaged or scanned?",
    answer: "Damaged files are reported clearly and can often be recovered with Repair PDF. Scanned PDFs are images of text: page tools work on them as usual, and PDF to TXT can recognise the text of English scans.",
  },
  {
    question: "Is there a limit on file size?",
    answer:
      "The limit is your device, not a server. How large a file can be depends on the memory of your device and on the tool; every tool page shows the limit for the device you are using. A task that is too large is refused before it starts, instead of failing halfway.",
  },
];

export default function HomePage() {
  return (
    <>
      <section className="relative overflow-hidden">
        <div className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(60rem_30rem_at_50%_-10%,rgb(116_89_247/0.20),transparent)]" aria-hidden />
        <div className="container-page pb-14 pt-12 text-center sm:pt-20">
          <p className="mx-auto inline-flex items-center gap-2 rounded-full bg-white px-3.5 py-1.5 text-sm font-medium text-slate-700 shadow-card ring-1 ring-slate-200">
            <LockKeyhole className="size-4 text-brand-600" aria-hidden /> {PRIVACY_BADGE}
          </p>
          <h1 className="mx-auto mt-6 max-w-3xl text-balance text-4xl font-extrabold tracking-tight text-slate-950 sm:text-6xl">PDF tools that work on your own device</h1>
          <p className="mx-auto mt-5 max-w-2xl text-pretty text-lg leading-8 text-slate-600">
            {WHAT_IT_DOES} PDF files in a few clicks, without uploading them. {TOOLS.length} tools, free to use, no account, no installation.
          </p>
          <div className="mx-auto mt-10 max-w-2xl">
            <HeroFiles />
          </div>
        </div>
      </section>

      <section className="container-page" aria-labelledby="popular-heading">
        <div className="flex items-end justify-between gap-4">
          <div>
            <h2 id="popular-heading" className="text-2xl font-bold tracking-tight text-slate-950">
              Popular tools
            </h2>
            <p className="mt-1 text-slate-600">The jobs people do most often.</p>
          </div>
          <Link href="/tools" className="hidden text-sm font-semibold text-brand-700 hover:underline sm:block">
            See all {TOOLS.length} tools
          </Link>
        </div>
        <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {POPULAR_TOOLS.map((tool) => (
            <ToolCard key={tool.slug} tool={tool} compact />
          ))}
        </div>
      </section>

      <section id="tools" className="container-page mt-20 scroll-mt-24" aria-labelledby="tools-heading">
        <h2 id="tools-heading" className="text-2xl font-bold tracking-tight text-slate-950">
          All PDF tools
        </h2>
        <p className="mt-1 text-slate-600">Browse by category or search for what you need.</p>
        <div className="mt-6">
          <ToolExplorer />
        </div>
      </section>

      <section className="container-page mt-24" aria-labelledby="features-heading">
        <div className="max-w-2xl">
          <h2 id="features-heading" className="text-3xl font-bold tracking-tight text-slate-950">
            Built for documents that matter
          </h2>
          <p className="mt-3 text-lg leading-8 text-slate-600">Contracts, invoices, applications and reports deserve careful handling. {APP_NAME} is designed around that.</p>
        </div>
        <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((feature) => (
            <div key={feature.title} className="rounded-2xl border border-slate-200 bg-white p-6 shadow-card">
              <span className="flex size-11 items-center justify-center rounded-xl bg-brand-100 text-brand-700">
                <feature.icon className="size-5" aria-hidden />
              </span>
              <h3 className="mt-4 text-lg font-semibold text-slate-900">{feature.title}</h3>
              <p className="mt-2 leading-7 text-slate-600">{feature.text}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="container-page mt-24" aria-labelledby="steps-heading">
        <div className="rounded-3xl bg-slate-950 px-6 py-12 text-white sm:px-12 sm:py-16">
          <h2 id="steps-heading" className="text-3xl font-bold tracking-tight">
            How it works
          </h2>
          <p className="mt-3 max-w-xl text-lg text-slate-300">Three steps, the same for every tool.</p>
          <ol className="mt-10 grid gap-8 md:grid-cols-3">
            {STEPS.map((step, index) => (
              <li key={step.title}>
                <div className="flex items-center gap-3">
                  <span className="flex size-11 items-center justify-center rounded-xl bg-brand-500 text-white">
                    <step.icon className="size-5" aria-hidden />
                  </span>
                  <span className="text-sm font-bold uppercase tracking-wider text-brand-300">Step {index + 1}</span>
                </div>
                <h3 className="mt-4 text-xl font-semibold">{step.title}</h3>
                <p className="mt-2 leading-7 text-slate-300">{step.text}</p>
              </li>
            ))}
          </ol>
          <div className="mt-10 flex flex-wrap items-center gap-x-8 gap-y-3 border-t border-white/10 pt-8 text-sm text-slate-300">
            <span className="flex items-center gap-2">
              <MonitorSmartphone className="size-4 text-brand-300" aria-hidden /> Processed on your device
            </span>
            <span className="flex items-center gap-2">
              <ShieldCheck className="size-4 text-brand-300" aria-hidden /> Nothing is uploaded
            </span>
            <span className="flex items-center gap-2">
              <Trash2 className="size-4 text-brand-300" aria-hidden /> Nothing is kept: close the tab and it is gone
            </span>
          </div>
        </div>
      </section>

      <section id="faq" className="container-page mt-24 scroll-mt-24" aria-labelledby="faq-heading">
        <div className="mx-auto max-w-3xl">
          <h2 id="faq-heading" className="text-center text-3xl font-bold tracking-tight text-slate-950">
            Frequently asked questions
          </h2>
          <div className="mt-8">
            <Faq items={FAQ} />
          </div>
        </div>
      </section>

      <section className="container-page mt-24">
        <div className="rounded-3xl bg-gradient-to-br from-brand-600 to-brand-800 px-6 py-12 text-center text-white sm:px-12">
          <h2 className="text-3xl font-bold tracking-tight">Free for everyone, with nothing to sign up for</h2>
          <p className="mx-auto mt-3 max-w-xl text-lg text-brand-100">Every tool is open to every visitor: no account, no plans and no daily limit.</p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <Link href="/tools" className={buttonClass("secondary", "lg", "border-transparent")}>
              Browse all tools
            </Link>
            <Link href="/security" className={buttonClass("ghost", "lg", "text-white hover:bg-white/10 hover:text-white")}>
              How your files are protected
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
