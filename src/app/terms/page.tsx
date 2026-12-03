import type { Metadata } from "next";
import Link from "next/link";

import { InfoPage, OperatorNotice } from "@/components/info-page";
import { ALL_LOCAL, LOCAL_TOOL_COUNT } from "@/lib/build-texts";
import { APP_NAME, RETENTION_TEXT } from "@/lib/site";
import { getTool } from "@/lib/tools/registry";

export const metadata: Metadata = {
  title: "Terms of use",
  description: `The rules for using ${APP_NAME}.`,
};

export default function TermsPage() {
  return (
    <InfoPage eyebrow="Legal" title="Terms of use" lead={`These terms apply when you use ${APP_NAME}. By using a tool you accept them.`}>
      <OperatorNotice />

      <h2>The service</h2>
      <p>
        {APP_NAME} provides tools that convert and modify documents. You choose files, decide what should happen to them and download the result.{" "}
        {ALL_LOCAL
          ? "The tools work in your browser, on your own device: your files are not sent to this site."
          : LOCAL_TOOL_COUNT > 0
            ? "Some tools work in your browser, on your own device; the others upload your files to this site to process them. Each tool says which it is."
            : "You upload files to this site to have them processed."}{" "}
        The tools are free and need no account. The limits on file size and on the number of files per task are shown on each tool.
      </p>

      <h2>Your files</h2>
      <ul>
        <li>You keep every right to your files. {ALL_LOCAL ? "The site never receives them." : "Uploading a file gives the service permission to process it as you instructed and nothing more."}</li>
        <li>Only process files you are allowed to process. Removing a password or permission restrictions from a document is only permitted when you own it or have the right to do so.</li>
        {ALL_LOCAL ? (
          <li>A result exists in your browser tab until you download it or close the tab. The site keeps nothing; keep your own copies.</li>
        ) : (
          <li>Uploaded files and their results are deleted after {RETENTION_TEXT}. The service is not a place to store documents; keep your own copies.</li>
        )}
      </ul>

      <h2>Acceptable use</h2>
      <ul>
        <li>Do not use the tools for unlawful content or content that infringes the rights of others.</li>
        <li>Do not try to disrupt the service, get around its limits, or reach files that are not yours.</li>
        <li>Use the tools through the pages of this site. Automated bulk use that slows the service down for other people is not permitted.</li>
      </ul>

      <h2>Results and liability</h2>
      <p>
        {ALL_LOCAL
          ? "The tools are made with care, but no tool can promise that every document comes out as you expect."
          : "Conversions between formats are done with care but cannot always be exact: layout, fonts or recognised text may differ from the original."}{" "}
        Check every result before you rely on it, especially for legal, financial or archival purposes.{" "}
        {getTool("sign-pdf")
          ? "A digital signature added here proves that a document has not changed since it was signed with your certificate; whether it has legal effect depends on the certificate and the law that applies to you. "
          : ""}
        The service is provided as it is, without a guarantee of uninterrupted availability, and to the extent the law allows the operator is not liable for indirect or consequential loss.
      </p>

      <h2>Software from other authors</h2>
      <p>
        The part of {APP_NAME} that works in your browser is built with open-source software from other authors. It brings font files for text outside the Latin alphabet, and two programs of other authors that it calls for two things it does not do
        itself: Tesseract, which recognises the text of scanned pages, and qpdf, which arranges a PDF for fast web view. They are named, with the licences they come under, in{" "}
        <a href="/engine/THIRD-PARTY-LICENSES.txt">the licences of the software</a>, <a href="/engine/FONT-LICENSES.txt">the licences of the fonts</a> and <a href="/engine/HELPER-LICENSES.txt">the licences of the two programs</a>.
      </p>

      <h2>Changes</h2>
      <p>
        These terms may be updated when the service changes. The current version is always on this page. How personal data is handled is described in the <Link href="/privacy">privacy policy</Link>.
      </p>
    </InfoPage>
  );
}
