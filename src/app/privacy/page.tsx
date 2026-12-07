import type { Metadata } from "next";
import Link from "next/link";

import { InfoPage, OperatorNotice } from "@/components/info-page";
import { APP_NAME } from "@/lib/site";

export const metadata: Metadata = {
  title: "Privacy policy",
  description: `Which data ${APP_NAME} processes, why, and for how long.`,
};

export default function PrivacyPage() {
  return (
    <InfoPage eyebrow="Legal" title="Privacy policy" lead={`This page explains which data ${APP_NAME} processes when you use the site, why, and how long it is kept.`}>
      <OperatorNotice />

      <h2>Your files</h2>
      <p>
        Every tool of this site works in your browser. The page reads the files you choose and processes them with your own device. The files, their names and contents, the passwords you type for them and the results are not sent to this site or
        to anyone else, and nothing about them is stored outside your browser tab. A result exists in that tab until you download it or close the tab.
      </p>
      <p>
        To do the work, your browser fetches the program that does it from this site, in the same way as it fetches the pages. These are ordinary requests for files of the site; they carry nothing about your documents.
      </p>
      <p>The site has no server of its own that could receive a document: it consists of files, which a host hands out to whoever asks for them.</p>

      <h2>What the site learns when you visit</h2>
      <p>
        Like every website, the computer that serves these pages receives the network address a request comes from and the address of the page or file that is asked for. Whether that is logged, and for how long, is decided by the host that serves
        the site. The software of this site adds nothing to it: no visitor identifier, no analytics and no measurement of what you do.
      </p>
      <p>
        Some parts of the site are fetched only when they are needed: the part that reads PNG pictures, for example, the letters of another alphabet for text shown on the page, the program that recognises the text of scanned pages, or the converter
        for Office documents and e-books. From such a request the host can tell that this part was needed. It cannot tell which file, which name or which text needed it.
      </p>

      <h2>No accounts</h2>
      <p>
        {APP_NAME} has no accounts, no sign-in and no payments. It does not ask for your name or your e-mail address, and it keeps no history of your work.
      </p>

      <h2>Cookies and storage in your browser</h2>
      <p>The site sets no cookies.</p>
      <p>Your browser may keep two small notes for the tools. They stay in your browser and are not sent anywhere:</p>
      <ul>
        <li>
          <code>paperloom.task</code> (session storage), while a task runs: which tool, how much memory the task was estimated to need, and when it started. It is removed when the task ends.
        </li>
        <li>
          <code>paperloom.limit</code> (local storage), only if the browser ended the page while a task was running, which is what a browser does when a device runs out of memory: the estimated memory of that task and the date. It lets the site
          offer this device a lower limit the next time, and it is forgotten after 90 days.
        </li>
      </ul>
      <p>Neither note holds the name of a file or anything from a file. Clearing the data of this site in your browser removes both.</p>
      <p>Your browser also keeps copies of the files of the site it has fetched, as it does for every website, so that it need not fetch them again. That is the browser&apos;s own cache; it holds parts of the site, and nothing of yours.</p>

      <h2>Third parties</h2>
      <p>Pages load no third-party scripts, fonts or trackers. No file and no part of a file is sent to anyone.</p>

      <h2>Your choices</h2>
      <ul>
        <li>Close the tab, and everything a tool held is gone. Clear the data of this site in your browser to remove the two notes described above.</li>
        <li>Ask the operator for a copy of, a correction to, or the deletion of data about you, using the contact details on this page.</li>
      </ul>

      <h2>Security</h2>
      <p>
        The technical measures that protect your files are described on the <Link href="/security">security page</Link>.
      </p>
    </InfoPage>
  );
}
