import { Clock, Cpu, EyeOff, Fingerprint, Globe, KeyRound, MonitorSmartphone, Network, PackageCheck, ShieldCheck, Trash2, UserX, type LucideIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { STATIC_BUILD } from "@/lib/build-target";
import { ALL_LOCAL, LOCAL_TOOL_COUNT, SERVER_TOOL_COUNT } from "@/lib/build-texts";
import { APP_NAME, RETENTION_TEXT } from "@/lib/site";
import { getTool, TOOLS } from "@/lib/tools/registry";

export const metadata: Metadata = {
  title: "Security and privacy",
  description: ALL_LOCAL
    ? `How ${APP_NAME} protects your documents: they are processed in your browser, on your own device, and never uploaded.`
    : `How ${APP_NAME} protects your documents: ${LOCAL_TOOL_COUNT} tools process them on your own device; the others use private storage, content checks, isolated processing and automatic deletion after ${RETENTION_TEXT}.`,
};

interface Principle {
  icon: LucideIcon;
  title: string;
  text: string;
}

/**
 * What is true for a tool that works on the visitor's device. Two of the statements are about how
 * the pages are served and only hold for the build that is served as plain files; they are left
 * out of a build with a server.
 */
const ON_THE_DEVICE: Principle[] = [
  {
    icon: MonitorSmartphone,
    title: "Your files stay on your device",
    text: "The page reads the files you choose and processes them in your browser, with your own processor and memory. They are not uploaded: not the files, not their names, not a preview, not a checksum.",
  },
  {
    icon: Trash2,
    title: "Nothing to delete, nothing to leak",
    text: "No copy of a file or a result exists anywhere but in your browser tab. Close the tab and it is gone. There is no server-side storage that could be broken into, and no retention period to trust.",
  },
  ...(STATIC_BUILD
    ? [
        {
          icon: Globe,
          title: "A page that cannot send your files anywhere",
          text: "The pages are served with a policy that lets them fetch files of this site and nothing else: no connection to another host, no frames, no plug-ins, no form to post. The interfaces a page could use to send data - WebSocket, WebRTC, beacons, uploads - are switched off before any other script runs, in the page and in the workers that do the processing.",
        },
      ]
    : []),
  {
    icon: PackageCheck,
    title: "The program is checked before it runs",
    text: "The part that does the work is fetched from this site under a name that contains its checksum, and your browser compares what arrives with that checksum before running it. A file that was changed or cut short on the way is refused.",
  },
  {
    icon: Fingerprint,
    title: "Files are checked by content",
    text: "A file name is not trusted. The page looks at the first bytes of every file to see that a PDF is a PDF and a picture is a picture, and the engine reads every document as data: scripts inside a PDF are never run.",
  },
  {
    icon: KeyRound,
    title: "Passwords stay with you",
    text: "A password you type to open or protect a PDF is used in your browser for that task and is not kept afterwards. Protection uses AES-256 unless you choose otherwise, and the randomness for it comes from your browser's own secure source.",
  },
  {
    icon: Cpu,
    title: "Work that knows its limits",
    text: "Processing runs apart from the page, with a limit on the memory it may take on your device. A task that would need more is refused before it starts or stopped with a clear message, and a running task can be cancelled at any time.",
  },
  {
    icon: UserX,
    title: "No accounts, no profile",
    text: "There is nothing to sign up for. The site never asks for a name or an e-mail address, keeps no history of your work, and runs no analytics or trackers.",
  },
];

/** What is true for a tool that sends files to the server of a development build. */
const ON_THE_SERVER: Principle[] = [
  {
    icon: EyeOff,
    title: "Only you can reach your files",
    text: "Every upload and every result belongs to the browser that created it. Addresses contain a random 128-bit identifier, and the server still checks the owner on each request, so a link that leaks is useless to anyone else.",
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
    text: "A password you type to open or protect a PDF is used for that task only. While the task waits in the queue it is stored encrypted with AES-256-GCM, and it is erased when the task ends. It never appears in the record of the task or in logs.",
  },
  {
    icon: Network,
    title: "No reaching into private networks",
    text: "HTML to PDF loads public web pages only. Addresses that point to the server itself, to local networks or to cloud metadata services are refused, for the page and for everything the page tries to load.",
  },
  {
    icon: UserX,
    title: "No accounts, no profile",
    text: "There is nothing to sign up for. The site never asks for a name or an e-mail address, keeps no history of your work, and sets a single HttpOnly, SameSite cookie: a random identifier that ties your files to your browser.",
  },
  {
    icon: Globe,
    title: "A locked-down website",
    text: "The site sends a strict Content-Security-Policy, loads no third-party scripts, fonts or trackers, refuses to be framed, and rejects state-changing requests that come from other sites. Uploads and API calls are rate limited.",
  },
  {
    icon: Trash2,
    title: "Nothing kept that is not needed",
    text: "The record of a task holds the tool used, the file names and sizes, and the time. It is removed a day after the files were deleted, and the network address of a request is never stored with it.",
  },
];

function Principles({ items }: { items: Principle[] }) {
  return (
    <div className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
      {items.map((principle) => {
        const Icon = principle.icon;
        return (
          <div key={principle.title} className="rounded-2xl border border-slate-200 bg-white p-6 shadow-card">
            <span className="flex size-11 items-center justify-center rounded-xl bg-brand-100 text-brand-700">
              <Icon className="size-5" aria-hidden />
            </span>
            <h3 className="mt-4 text-lg font-bold tracking-tight text-slate-950">{principle.title}</h3>
            <p className="mt-2 leading-7 text-slate-600">{principle.text}</p>
          </div>
        );
      })}
    </div>
  );
}

export default function SecurityPage() {
  const redacts = getTool("redact-pdf") !== undefined;
  return (
    <div className="container-page pt-10 sm:pt-14">
      <div className="mx-auto max-w-3xl text-center">
        <p className="text-sm font-semibold uppercase tracking-wider text-brand-700">Security and privacy</p>
        <h1 className="mt-2 text-4xl font-extrabold tracking-tight text-slate-950 sm:text-5xl">Your documents stay yours</h1>
        <p className="mt-4 text-lg leading-8 text-slate-600">
          {ALL_LOCAL
            ? `People put contracts, invoices and identity documents through PDF tools. ${APP_NAME} is built so that those files never leave the device they are on.`
            : `People put contracts, invoices and identity documents through PDF tools. ${LOCAL_TOOL_COUNT} of the ${TOOLS.length} tools of ${APP_NAME} already work on your own device and send nothing anywhere. The other ${SERVER_TOOL_COUNT} still use the server; for them the files are seen by no one, kept for a short time only and never made public. Every tool page says which kind it is.`}
        </p>
      </div>

      {LOCAL_TOOL_COUNT > 0 ? (
        <section className="mt-12" aria-labelledby="device-heading" data-testid="security-device">
          {ALL_LOCAL ? null : (
            <h2 id="device-heading" className="text-2xl font-bold tracking-tight text-slate-950">
              Tools that work on your device
            </h2>
          )}
          <Principles items={ON_THE_DEVICE} />
        </section>
      ) : null}

      {ALL_LOCAL ? null : (
        <section className="mt-16" aria-labelledby="server-heading" data-testid="security-server">
          <h2 id="server-heading" className="text-2xl font-bold tracking-tight text-slate-950">
            Tools that still use the server
          </h2>
          <Principles items={ON_THE_SERVER} />
        </section>
      )}

      <div className="prose-plain mx-auto mt-16 max-w-3xl">
        {LOCAL_TOOL_COUNT > 0 ? (
          <>
            <h2>What happens to a file{ALL_LOCAL ? "" : " in a tool that works on your device"}, step by step</h2>
            <ul>
              <li>You choose a file. The page looks at its first bytes to see what it is, and shows a preview that your browser draws itself.</li>
              <li>When you press the action button, the page starts a worker - a separate part of the browser tab - and, the first time, fetches the program that does the work from this site.</li>
              <li>The worker reads the file from your device, does the work in its own memory and hands the result back to the page.</li>
              <li>You download the result. It is a file that your browser made; it was never anywhere else.</li>
              <li>When you close or reload the tab, the worker, the result and everything that was read are gone.</li>
            </ul>
          </>
        ) : null}

        {ALL_LOCAL ? null : (
          <>
            <h2>What happens to a file in a tool that uses the server, step by step</h2>
            <ul>
              <li>Your browser sends the file over the connection to this site. With HTTPS enabled, which every public installation should have, the transfer is encrypted.</li>
              <li>The file is written to a storage folder outside the public web directory, under a random name that has nothing to do with the original file name.</li>
              <li>When you press the action button, the task enters a queue. A worker process opens the file, does the work and writes the result next to it.</li>
              <li>You download the result through an address that only your browser may use. The download is marked as an attachment and is never cached.</li>
              <li>After {RETENTION_TEXT}, or sooner if you press delete, the upload and the result are removed from the disk.</li>
            </ul>
          </>
        )}

        <h2>What we cannot promise</h2>
        <ul>
          {LOCAL_TOOL_COUNT > 0 ? (
            <>
              <li>Your device has to be trustworthy. Software on it that can read what a browser shows - a browser extension, for example - can read the documents you open in any page, this one included.</li>
              <li>A result that you download is an ordinary file in your downloads folder. On a shared computer, remove it yourself.</li>
              <li>
                Large files need memory, and a browser gives a page less of it than a program gets. A task that is too large for a device is refused or stopped; the limits for phones are set cautiously and have not yet been confirmed on real
                phones.
              </li>
              <li>Restrictions such as “no printing” are honoured by PDF readers that follow the standard; they do not stop software that ignores it. A password to open a file is real encryption.</li>
            </>
          ) : null}
          {ALL_LOCAL ? null : (
            <>
              <li>The tools that use the server process files there, so those files do leave your device. If a document must not leave your computer at all, use only the tools that are marked as working on your device.</li>
              <li>Files stored on the server are protected by access checks and by its operating system; they are not additionally encrypted at rest by the application. Operators who need that should place the data folder on an encrypted volume.</li>
            </>
          )}
          {redacts ? (
            <li>Redaction removes the text and images under the marked areas for good, but it cannot know about every place a name may hide. Check bookmarks, attachments and document properties of sensitive files, and use Remove metadata as well.</li>
          ) : null}
        </ul>

        <h2>Reporting a problem</h2>
        <p>
          If you believe you have found a security problem, please tell the operator of this site privately before making it public. See the <Link href="/privacy">privacy policy</Link> for contact details.
        </p>
      </div>
    </div>
  );
}
