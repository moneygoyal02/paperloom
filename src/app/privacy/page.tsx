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
        Files are uploaded for one purpose: to carry out the task you start. They are stored on the server only for as long as that takes, and both the upload and the result are deleted automatically after {RETENTION_TEXT}. You can delete them earlier from the result screen or from your history. Nobody looks at the content of your files, and files are not used for any other purpose such as training or analytics.
      </p>

      <h2>Data kept about a task</h2>
      <ul>
        <li>The tool used, the options chosen, the names and sizes of the files, the time, and whether the task succeeded.</li>
        <li>The network address the request came from, used to enforce daily limits and rate limits and to investigate abuse.</li>
        <li>Passwords typed for a PDF are stored encrypted while the task is waiting and are erased when it ends. Form answers, signature images and pasted HTML are treated the same way and are not part of the history.</li>
      </ul>
      <p>For visitors without an account this record is removed two days after the files were deleted. For accounts it forms the processing history and is kept until you delete your account, or for the period configured by the operator.</p>

      <h2>Accounts</h2>
      <p>
        An account is optional. If you create one, the site stores your e-mail address, the name you chose to give, a salted hash of your password (never the password itself), your plan, and for each device you are logged in on a session record with its browser type and network address. If you subscribe to a paid plan, payments are handled by the payment provider; this site receives only the customer and subscription references and the subscription status, never your card details.
      </p>

      <h2>Cookies</h2>
      <p>The site sets two cookies, both strictly necessary for it to work, and no advertising or analytics cookies:</p>
      <ul>
        <li>
          <code>pl_visitor</code>: a random identifier that ties your uploads and results to your browser so that only you can download them. Lasts one year.
        </li>
        <li>
          <code>pl_session</code>: keeps you logged in after you sign in. Lasts 30 days or until you log out.
        </li>
      </ul>

      <h2>Third parties</h2>
      <p>
        Pages load no third-party scripts, fonts or trackers. Files are processed on the server that runs this site and are not sent to outside services. Two functions contact other parties by their nature: HTML to PDF fetches the public web page you ask it to convert, and paid subscriptions, where enabled, are processed by the payment provider.
      </p>

      <h2>Your choices</h2>
      <ul>
        <li>Use the tools without an account; nothing beyond the task record above is kept.</li>
        <li>Delete results and uploads at any time before they expire.</li>
        <li>
          Change your name, e-mail address and password, sign out other devices, or delete your account and its history under <Link href="/account?tab=profile">Account</Link>.
        </li>
        <li>Ask the operator for a copy of, a correction to, or the deletion of data about you, using the contact details on this page.</li>
      </ul>

      <h2>Security</h2>
      <p>
        The technical measures that protect your files are described on the <Link href="/security">security page</Link>.
      </p>
    </InfoPage>
  );
}
