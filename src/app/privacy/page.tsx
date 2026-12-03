import type { Metadata } from "next";
import Link from "next/link";

import { InfoPage, OperatorNotice } from "@/components/info-page";
import { ALL_LOCAL, LOCAL_TOOL_COUNT } from "@/lib/build-texts";
import { APP_NAME, RETENTION_TEXT } from "@/lib/site";
import { TOOLS } from "@/lib/tools/registry";

export const metadata: Metadata = {
  title: "Privacy policy",
  description: `Which data ${APP_NAME} processes, why, and for how long.`,
};

/**
 * What this page says follows from the tools of the build (src/lib/build-texts.ts): the part about
 * tools that work on the device is shown when there are such tools, the part about uploads when
 * there are tools that upload. Neither is said of a tool it is not true for.
 */
export default function PrivacyPage() {
  return (
    <InfoPage eyebrow="Legal" title="Privacy policy" lead={`This page explains which data ${APP_NAME} processes when you use the site, why, and how long it is kept.`}>
      <OperatorNotice />

      {LOCAL_TOOL_COUNT > 0 ? (
        <>
          <h2>{ALL_LOCAL ? "Your files" : "Files for a tool that works on your device"}</h2>
          <p>
            {ALL_LOCAL ? "Every tool of this site works" : `${LOCAL_TOOL_COUNT} of the ${TOOLS.length} tools work`} in your browser{ALL_LOCAL ? "" : "; each tool page says whether it is one of them"}. The page reads the files you choose and processes them with your own
            device. The files, their names and contents, the passwords you type for them and the results are not sent to this site or to anyone else, and nothing about them is stored outside your browser tab. A result exists in that tab until you
            download it or close the tab.
          </p>
          <p>
            To do the work, your browser fetches the program that does it from this site, in the same way as it fetches the pages. These are ordinary requests for files of the site; they carry nothing about your documents.
          </p>
        </>
      ) : null}

      {ALL_LOCAL ? null : (
        <>
          <h2>Files you upload to a tool that uses the server</h2>
          <p>
            The other tools upload your files for one purpose: to carry out the task you start. They are stored on the server only for as long as that takes, and both the upload and the result are deleted automatically after {RETENTION_TEXT}. You
            can delete them earlier from the result screen. Nobody looks at the content of your files, and files are not used for any other purpose such as training or analytics.
          </p>

          <h2>Data kept about a task on the server</h2>
          <ul>
            <li>The tool used, the options chosen, the names and sizes of the files, the time, and whether the task succeeded.</li>
            <li>Passwords typed for a PDF are stored encrypted while the task is waiting and are erased when it ends. Form answers, signature images and pasted HTML are treated the same way.</li>
          </ul>
          <p>
            This record is removed one day after the files were deleted. The network address a request comes from is used only to limit the number of requests per minute: it is held in memory for that long and is not stored with the task.
          </p>
        </>
      )}

      <h2>What the site learns when you visit</h2>
      <p>
        Like every website, the computer that serves these pages receives the network address a request comes from and the address of the page or file that is asked for.{" "}
        {ALL_LOCAL
          ? "Whether that is logged, and for how long, is decided by the host that serves the site. The software of this site adds nothing to it: no visitor identifier, no analytics and no measurement of what you do."
          : "The software of this site keeps no log of visits, sets no visitor identifier beyond the cookie described below, and runs no analytics."}
      </p>
      <p>
        Some parts of the site are fetched only when they are needed: the part that reads PNG pictures, for example, the letters of another alphabet for text shown on the page, or the program that recognises the text of scanned pages. From such a
        request the server can tell that this part was needed. It cannot tell which file, which name or which text needed it.
      </p>

      <h2>No accounts</h2>
      <p>
        {APP_NAME} has no accounts, no sign-in and no payments. It does not ask for your name or your e-mail address, and it keeps no history of your work.
      </p>

      <h2>Cookies and storage in your browser</h2>
      {ALL_LOCAL ? (
        <p>The site sets no cookies.</p>
      ) : (
        <>
          <p>The site sets one cookie, which is strictly necessary for the tools that use the server, and no advertising or analytics cookies:</p>
          <ul>
            <li>
              <code>pl_visitor</code>: a random identifier that ties your uploads and results to your browser so that only you can download them. It lasts seven days and is renewed when you use a tool.
            </li>
          </ul>
        </>
      )}
      {LOCAL_TOOL_COUNT > 0 ? (
        <>
          <p>For the tools that work on your device, your browser may keep two small notes. They stay in your browser and are not sent anywhere:</p>
          <ul>
            <li>
              <code>paperloom.task</code> (session storage), while a task runs: which tool, how much memory the task was estimated to need, and when it started. It is removed when the task ends.
            </li>
            <li>
              <code>paperloom.limit</code> (local storage), only if the browser ended the page while a task was running, which is what a browser does when a device runs out of memory: the estimated memory of that task and the date. It lets
              the site offer this device a lower limit the next time, and it is forgotten after 90 days.
            </li>
          </ul>
          <p>Neither note holds the name of a file or anything from a file. Clearing the data of this site in your browser removes both.</p>
        </>
      ) : null}

      <h2>Third parties</h2>
      <p>
        Pages load no third-party scripts, fonts or trackers.{" "}
        {ALL_LOCAL
          ? "No file and no part of a file is sent to anyone."
          : "Files that are uploaded are processed on the server that runs this site and are not sent to outside services. One function contacts another party by its nature: HTML to PDF fetches the public web page you ask it to convert."}
      </p>

      <h2>Your choices</h2>
      <ul>
        {ALL_LOCAL ? <li>Close the tab, and everything a tool held is gone. Clear the data of this site in your browser to remove the two notes described above.</li> : <li>Delete results and uploads at any time before they expire.</li>}
        <li>Ask the operator for a copy of, a correction to, or the deletion of data about you, using the contact details on this page.</li>
      </ul>

      <h2>Security</h2>
      <p>
        The technical measures that protect your files are described on the <Link href="/security">security page</Link>.
      </p>
    </InfoPage>
  );
}
