import { Clock, EyeOff, FileLock2, Fingerprint, Globe, KeyRound, Network, ShieldCheck, Trash2 } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { APP_NAME, RETENTION_TEXT } from "@/lib/site";

export const metadata: Metadata = {
  title: "Security and privacy",
  description: `How ${APP_NAME} protects the documents you upload: private storage, content checks, isolated processing and automatic deletion after ${RETENTION_TEXT}.`,
};

const PRINCIPLES = [
  {
    icon: EyeOff,
    title: "Only you can reach your files",
    text: "Every upload and every result belongs to the browser or account that created it. Addresses contain a random 128-bit identifier, and the server still checks the owner on each request, so a link that leaks is useless to anyone else.",
  },
  {
    icon: Clock,
    title: `Deleted after ${RETENTION_TEXT}`,
    text: "Uploads and results are temporary. A background job removes them when the retention period ends, and you can delete them yourself from the result screen the moment you have downloaded your file.",
  },
  {
    icon: Fingerprint,
    title: "Files are checked by content",
    text: "The server does not trust a file name. It reads the first bytes and the structure of every upload to confirm that a PDF is a PDF and a Word document is a Word document. Anything else is rejected and removed.",
  },
  {
    icon: ShieldCheck,
    title: "Isolated processing",
    text: "Each task runs in its own short-lived process with a time limit, working in a private scratch folder. Documents are parsed as data and never executed; macros in Office files are not run, and scripts inside PDFs are ignored.",
  },
  {
    icon: KeyRound,
    title: "Passwords stay secret",
    text: "A password you type to open or protect a PDF is used for that task only. While the task waits in the queue it is stored encrypted with AES-256-GCM, and it is erased when the task ends. It never appears in the history or in logs.",
  },
  {
    icon: Network,
    title: "No reaching into private networks",
    text: "HTML to PDF loads public web pages only. Addresses that point to the server itself, to local networks or to cloud metadata services are refused, for the page and for everything the page tries to load.",
  },
  {
    icon: FileLock2,
    title: "Accounts done properly",
    text: "Account passwords are stored as salted scrypt hashes. Sessions use HttpOnly, SameSite cookies, and only a hash of each session token, reset link and API key is kept, so a copy of the database cannot be used to log in.",
  },
  {
    icon: Globe,
    title: "A locked-down website",
    text: "The site sends a strict Content-Security-Policy, loads no third-party scripts, fonts or trackers, refuses to be framed, and rejects state-changing requests that come from other sites. Uploads and API calls are rate limited.",
  },
  {
    icon: Trash2,
    title: "Nothing kept that is not needed",
    text: "For a signed-in account the history keeps the tool used, the file names and sizes, and the time. The documents themselves are gone after the retention period. Deleting your account removes the history too.",
  },
];

export default function SecurityPage() {
  return (
    <div className="container-page pt-10 sm:pt-14">
      <div className="mx-auto max-w-3xl text-center">
        <p className="text-sm font-semibold uppercase tracking-wider text-brand-700">Security and privacy</p>
        <h1 className="mt-2 text-4xl font-extrabold tracking-tight text-slate-950 sm:text-5xl">Your documents stay yours</h1>
        <p className="mt-4 text-lg leading-8 text-slate-600">
          People send contracts, invoices and identity documents through PDF tools. {APP_NAME} is built so that those files are seen by no one, kept for a short time only and never made public.
        </p>
      </div>

      <div className="mt-12 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {PRINCIPLES.map((principle) => {
          const Icon = principle.icon;
          return (
            <div key={principle.title} className="rounded-2xl border border-slate-200 bg-white p-6 shadow-card">
              <span className="flex size-11 items-center justify-center rounded-xl bg-brand-100 text-brand-700">
                <Icon className="size-5" aria-hidden />
              </span>
              <h2 className="mt-4 text-lg font-bold tracking-tight text-slate-950">{principle.title}</h2>
              <p className="mt-2 leading-7 text-slate-600">{principle.text}</p>
            </div>
          );
        })}
      </div>

      <div className="prose-plain mx-auto mt-16 max-w-3xl">
        <h2>What happens to a file, step by step</h2>
        <ul>
          <li>Your browser sends the file over the connection to this site. With HTTPS enabled, which every public installation should have, the transfer is encrypted.</li>
          <li>The file is written to a storage folder outside the public web directory, under a random name that has nothing to do with the original file name.</li>
          <li>When you press the action button, the task enters a queue. A worker process opens the file, does the work and writes the result next to it.</li>
          <li>You download the result through an address that only your browser or account may use. The download is marked as an attachment and is never cached.</li>
          <li>After {RETENTION_TEXT}, or sooner if you press delete, the upload and the result are removed from the disk.</li>
        </ul>

        <h2>What we cannot promise</h2>
        <ul>
          <li>Files are processed on the server, so they do leave your device. If a document must not leave your computer at all, an online tool is the wrong choice for it.</li>
          <li>Stored files are protected by access checks and by the operating system of the server; they are not additionally encrypted at rest by the application. Operators who need that should place the data folder on an encrypted volume.</li>
          <li>Redaction removes the text and images under the marked areas for good, but it cannot know about every place a name may hide. Check bookmarks, attachments and document properties of sensitive files, and use Remove metadata as well.</li>
        </ul>

        <h2>Reporting a problem</h2>
        <p>
          If you believe you have found a security problem, please tell the operator of this site privately before making it public. See the <Link href="/privacy">privacy policy</Link> for contact details.
        </p>
      </div>
    </div>
  );
}
