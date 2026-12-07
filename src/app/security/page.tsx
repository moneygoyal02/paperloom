import { Cpu, Fingerprint, Globe, KeyRound, MonitorSmartphone, PackageCheck, Trash2, UserX, type LucideIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { APP_NAME } from "@/lib/site";

export const metadata: Metadata = {
  title: "Security and privacy",
  description: `How ${APP_NAME} protects your documents: they are processed in your browser, on your own device, and never uploaded.`,
};

interface Principle {
  icon: LucideIcon;
  title: string;
  text: string;
}

/**
 * What the site says about how it protects documents. Every sentence here is one that a test
 * holds the site to (docs/05-testing.md): what is said of requests is what the browser tests
 * record while every tool is used, and what is said of the policy is what the built pages carry.
 */
const PRINCIPLES: Principle[] = [
  {
    icon: MonitorSmartphone,
    title: "Your files stay on your device",
    text: "The page reads the files you choose and processes them in your browser, with your own processor and memory. They are not uploaded: not the files, not their names, not a preview, not a checksum.",
  },
  {
    icon: Trash2,
    title: "Nothing to delete, nothing to leak",
    text: "No copy of a file or a result exists anywhere but in your browser tab. Close the tab and it is gone. The site has no server that takes files and no storage that could be broken into, and there is no retention period to trust.",
  },
  {
    icon: Globe,
    title: "No connection to anyone else",
    text: "The pages are served with a policy, kept by your browser, that lets them fetch files of this site and nothing else: no connection to any other host, no frames, no plug-ins, no form to post. On top of that, the interfaces a page could use to send data - WebSocket, WebRTC, beacons, requests that carry a body - are switched off before any other script runs, in the page and in the workers that do the processing. What remains is asking this site for its own files, which is how the pages and the program arrive; the site puts nothing of a document into such a request.",
  },
  {
    icon: PackageCheck,
    title: "The program is checked before it runs",
    text: "The part that does the work is fetched from this site under a name that contains its checksum, and your browser compares what arrives with that checksum before running it. A file that was changed or cut short on the way is refused.",
  },
  {
    icon: Fingerprint,
    title: "Files are checked by content",
    text: "A file name is not trusted. The page looks at the first bytes of every file to see that a PDF is a PDF and a picture is a picture, and the engine reads every document as data: scripts inside a PDF are never run, and neither are macros in an Office document.",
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
    text: "There is nothing to sign up for. The site never asks for a name or an e-mail address, sets no cookie, keeps no history of your work, and runs no analytics or trackers.",
  },
];

export default function SecurityPage() {
  return (
    <div className="container-page pt-10 sm:pt-14">
      <div className="mx-auto max-w-3xl text-center">
        <p className="text-sm font-semibold uppercase tracking-wider text-brand-700">Security and privacy</p>
        <h1 className="mt-2 text-4xl font-extrabold tracking-tight text-slate-950 sm:text-5xl">Your documents stay yours</h1>
        <p className="mt-4 text-lg leading-8 text-slate-600">People put contracts, invoices and identity documents through PDF tools. {APP_NAME} is built so that those files never leave the device they are on.</p>
      </div>

      <section className="mt-12" aria-label="How your documents are protected" data-testid="security-device">
        <div className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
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
      </section>

      <div className="prose-plain mx-auto mt-16 max-w-3xl">
        <h2>What happens to a file, step by step</h2>
        <ul>
          <li>You choose a file. The page looks at its first bytes to see what it is, and shows a preview that your browser draws itself.</li>
          <li>When you press the action button, the page starts a worker - a separate part of the browser tab - and, the first time, fetches the program that does the work from this site.</li>
          <li>The worker reads the file from your device, does the work in its own memory and hands the result back to the page.</li>
          <li>You download the result. It is a file that your browser made; it was never anywhere else.</li>
          <li>When you close or reload the tab, the worker, the result and everything that was read are gone.</li>
        </ul>

        <h2>What we cannot promise</h2>
        <ul>
          <li>Your device has to be trustworthy. Software on it that can read what a browser shows - a browser extension, for example - can read the documents you open in any page, this one included.</li>
          <li>
            The site has to be the site. What this page says is true of the files of {APP_NAME} as they are published. Whoever serves a copy of them could serve changed ones, and a changed page could do other things: the checksums guard the
            program against damage on the way, not against the host that hands out both. Use an address you have reason to trust.
          </li>
          <li>
            The policy keeps a page from reaching any other site; that is your browser&apos;s doing and does not depend on our code. It cannot rule out every request to this site itself, because asking this site for a file is how each page works.
            That nothing of a document goes into such a request is a property of the site&apos;s code: its tests record every request while each tool is used, and look for anything of the files in them.
          </li>
          <li>A result that you download is an ordinary file in your downloads folder. On a shared computer, remove it yourself.</li>
          <li>
            Large files need memory, and a browser gives a page less of it than a program gets. A task that is too large for a device is refused or stopped; the limits for phones are set cautiously and have not yet been confirmed on real phones.
          </li>
          <li>Restrictions such as “no printing” are honoured by PDF readers that follow the standard; they do not stop software that ignores it. A password to open a file is real encryption.</li>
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
