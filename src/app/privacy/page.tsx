import type { Metadata } from "next";
import Link from "next/link";

import { InfoPage, OperatorNotice } from "@/components/info-page";
import { APP_NAME, RETENTION_TEXT } from "@/lib/site";

export const metadata: Metadata = {
  title: "Privacy policy",
  description: `Which data ${APP_NAME} processes, why, and for how long.`,
};

export default function PrivacyPage() {
  return (
    <InfoPage eyebrow="Legal" title="Privacy policy" lead={`This page explains which data ${APP_NAME} processes when you use the site, why, and how long it is kept.`}>
      <OperatorNotice />

      <h2>Files you upload</h2>
      <p>
        Files are uploaded for one purpose: to carry out the task you start. They are stored on the server only for as long as that takes, and both the upload and the result are deleted automatically after {RETENTION_TEXT}. You can delete them earlier from the result screen. Nobody looks at the content of your files, and files are not used for any other purpose such as training or analytics.
      </p>

      <h2>Data kept about a task</h2>
      <ul>
        <li>The tool used, the options chosen, the names and sizes of the files, the time, and whether the task succeeded.</li>
        <li>Passwords typed for a PDF are stored encrypted while the task is waiting and are erased when it ends. Form answers, signature images and pasted HTML are treated the same way.</li>
      </ul>
      <p>
        This record is removed one day after the files were deleted. The network address a request comes from is used only to limit the number of requests per minute: it is held in memory for that long and is not stored with the task.
      </p>

      <h2>No accounts</h2>
      <p>
        {APP_NAME} has no accounts, no sign-in and no payments. It does not ask for your name or your e-mail address, and it keeps no history of your work.
      </p>

      <h2>Cookies</h2>
      <p>The site sets one cookie, which is strictly necessary for it to work, and no advertising or analytics cookies:</p>
      <ul>
        <li>
          <code>pl_visitor</code>: a random identifier that ties your uploads and results to your browser so that only you can download them. It lasts seven days and is renewed when you use a tool.
        </li>
      </ul>

      <h2>Third parties</h2>
      <p>
        Pages load no third-party scripts, fonts or trackers. Files are processed on the server that runs this site and are not sent to outside services. One function contacts another party by its nature: HTML to PDF fetches the public web page you ask it to convert.
      </p>

      <h2>Your choices</h2>
      <ul>
        <li>Delete results and uploads at any time before they expire.</li>
        <li>Ask the operator for a copy of, a correction to, or the deletion of data about you, using the contact details on this page.</li>
      </ul>

      <h2>Security</h2>
      <p>
        The technical measures that protect your files are described on the <Link href="/security">security page</Link>.
      </p>
    </InfoPage>
  );
}
