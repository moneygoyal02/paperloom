import { Clock, Cpu, Download, FileUp, Gauge, Layers, LockKeyhole, MonitorSmartphone, ShieldCheck, SlidersHorizontal, Sparkles, Trash2 } from "lucide-react";
import Link from "next/link";

import { Faq } from "@/components/faq";
import { HeroUpload } from "@/components/home/hero-upload";
import { ToolExplorer } from "@/components/home/tool-explorer";
import { ToolCard } from "@/components/tool-card";
import { buttonClass } from "@/components/button-class";
import { ALL_LOCAL, ACCEPTED_KINDS_TEXT, LOCAL_TOOL_COUNT, PRIVACY_BADGE, WHAT_IT_DOES } from "@/lib/build-texts";
import { APP_NAME, RETENTION_TEXT } from "@/lib/site";
import { formatMegabytes } from "@/lib/limits";
import { getTool, POPULAR_TOOLS, TOOLS } from "@/lib/tools/registry";
import { getConfig } from "@/server/config";

/** Read when the page is built, like the retention period. */
const LIMITS = getConfig().limits;

/**
 * What the page says about where files go follows from the tools of this build (src/lib/build-texts.ts):
 * a build whose tools all work on the visitor's device says that nothing is uploaded; a build that
 * still has tools on the server says which is which.
 */
const FEATURES = [
  {
    icon: Layers,
    title: "One place for every PDF job",
    text: ALL_LOCAL
      ? `${TOOLS.length} tools for arranging, converting, editing, shrinking and protecting documents, with one consistent way of working.`
      : `${TOOLS.length} tools cover organizing, converting, editing and securing documents, with one consistent way of working.`,
  },
  {
    icon: ShieldCheck,
    title: "Private by design",
    text: ALL_LOCAL
      ? "Your files never leave your device. Every tool works in your browser, so nothing is uploaded, nothing is stored anywhere else and there is nothing to delete afterwards."
      : `${LOCAL_TOOL_COUNT} of the ${TOOLS.length} tools already work on your own device and upload nothing. The others send files to this server, where they are visible only to you and deleted automatically after ${RETENTION_TEXT}.`,
  },
  {
    icon: Gauge,
    title: ALL_LOCAL ? "Starts at once" : "Fast, even with large files",
    text: ALL_LOCAL
      ? "There is no upload to wait for and no queue: a task starts the moment you press the button and takes as long as your device needs. Several files can be handled in one go."
      : "Tools that work on your device start at once. For the others, uploads are streamed, each task runs in its own process, and several files can be handled in one go.",
  },
  { icon: SlidersHorizontal, title: "Control when you want it", text: "Sensible defaults for a quick result, and detailed options when you need a precise one." },
  { icon: MonitorSmartphone, title: "Works on any device", text: "Nothing to install. Use it from a phone, a tablet or a computer, with touch, mouse or keyboard." },
  { icon: Cpu, title: "Real processing, honest results", text: "Every tool changes the actual file. If nothing can be improved, you are told so instead of getting the same file back." },
];

const STEPS = [
  {
    icon: FileUp,
    title: "Add your files",
    text: ALL_LOCAL
      ? "Drop them on the page or pick them from your device. They stay there: the page reads them, it does not send them anywhere."
      : "Drop them on the page or pick them from your device. A tool that works on your device only reads them; a tool that uses the server uploads them and shows the progress.",
  },
  { icon: Sparkles, title: "Choose what happens", text: "Preview pages, set the options you need and press the action button. A progress bar shows each stage." },
  {
    icon: Download,
    title: "Download the result",
    text: ALL_LOCAL
      ? "Save the new file, or a ZIP when there are several, or continue with another tool. The result exists in your browser tab only and is gone when you close it."
      : "Save the new file, or a ZIP when there are several. Continue with another tool or delete everything at once.",
  },
];

const FAQ = [
  { question: "Is it really free?", answer: "Yes. Every tool is free and works without an account. There are no paid plans, no daily quota and nothing to sign up for." },
  {
    question: "What happens to my files?",
    answer: ALL_LOCAL
      ? "Nothing leaves your device. Every tool works in your browser: the page reads the files you choose, processes them with your device's own processor and memory, and hands you the result as a download. There is no upload, no copy on a server and nothing to delete afterwards."
      : `That depends on the tool, and every tool page says which applies. ${LOCAL_TOOL_COUNT} tools work on your own device: the page reads your files and processes them in your browser, and nothing is uploaded. The other tools send your files to this server, where they are stored only for the time needed to process and download them: uploads and results are deleted automatically ${RETENTION_TEXT} after the task, and you can delete them immediately from the result screen. Nobody else can open them: every file is tied to your browser.`,
  },
  {
    question: "Do I need to install anything?",
    answer: ALL_LOCAL
      ? "No. Everything runs in your browser. The part that does the work is fetched once, when you start your first task, and then works without a server."
      : "No. Everything runs in your browser and on the server. Previews are rendered locally in your browser, so page thumbnails appear without waiting.",
  },
  { question: "Which file types are supported?", answer: ACCEPTED_KINDS_TEXT },
  {
    question: "Can I work with password-protected PDFs?",
    answer: ALL_LOCAL
      ? "Yes. When a PDF needs a password you are asked for it, and tools that change the file keep its protection. The password stays on your device like the file. Passwords are never guessed or cracked."
      : "Yes. When a PDF needs a password you are asked for it, and tools that edit the file keep its protection. Passwords are never guessed or cracked, and they are erased as soon as the task has finished.",
  },
  {
    question: "What if a file is damaged or scanned?",
    answer: getTool("pdf-to-txt")
      ? "Damaged files are reported clearly and can often be recovered with Repair PDF. Scanned PDFs are images of text: page tools work on them as usual, and text tools offer OCR to recognise the text."
      : "Damaged files are reported clearly and can often be recovered with Repair PDF. Scanned PDFs are images of text: the tools here work on their pages as on any others.",
  },
  {
    question: "Is there a limit on file size?",
    answer: ALL_LOCAL
      ? "The limit is your device, not a server. How large a file can be depends on the memory of your device and on the tool; every tool page shows the limit for the device you are using. A task that is too large is refused before it starts, instead of failing halfway."
      : `For tools that work on your device the limit is the memory of that device; the tool page shows it. For tools that use the server, files can be up to ${formatMegabytes(LIMITS.maxFileMb)} each, and Office conversions have a lower limit of ${formatMegabytes(LIMITS.maxOfficeFileMb)} because they take more work to process.`,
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
          <h1 className="mx-auto mt-6 max-w-3xl text-balance text-4xl font-extrabold tracking-tight text-slate-950 sm:text-6xl">{ALL_LOCAL ? "PDF tools that work on your own device" : "Every PDF tool you need, in one place"}</h1>
          <p className="mx-auto mt-5 max-w-2xl text-pretty text-lg leading-8 text-slate-600">
            {ALL_LOCAL ? `${WHAT_IT_DOES} PDF files in a few clicks, without uploading them.` : "Merge, split, compress, convert, edit, sign and protect PDF files in a few clicks."} {TOOLS.length} tools, free to use, no account, no installation.
          </p>
          <div className="mx-auto mt-10 max-w-2xl">
            <HeroUpload />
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
            {ALL_LOCAL ? (
              <>
                <span className="flex items-center gap-2">
                  <MonitorSmartphone className="size-4 text-brand-300" aria-hidden /> Processed on your device
                </span>
                <span className="flex items-center gap-2">
                  <ShieldCheck className="size-4 text-brand-300" aria-hidden /> Nothing is uploaded
                </span>
                <span className="flex items-center gap-2">
                  <Trash2 className="size-4 text-brand-300" aria-hidden /> Nothing is kept: close the tab and it is gone
                </span>
              </>
            ) : (
              <>
                <span className="flex items-center gap-2">
                  <MonitorSmartphone className="size-4 text-brand-300" aria-hidden /> {LOCAL_TOOL_COUNT} tools work on your device
                </span>
                <span className="flex items-center gap-2">
                  <Clock className="size-4 text-brand-300" aria-hidden /> Uploads are deleted after {RETENTION_TEXT}, or at once with one click
                </span>
                <span className="flex items-center gap-2">
                  <ShieldCheck className="size-4 text-brand-300" aria-hidden /> Files are private to you
                </span>
              </>
            )}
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
