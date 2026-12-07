import type { Metadata } from "next";
import Link from "next/link";

import { InfoPage, OperatorNotice } from "@/components/info-page";
import { APP_NAME } from "@/lib/site";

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
        {APP_NAME} provides tools that convert and modify documents. You choose files, decide what should happen to them and download the result. The tools work in your browser, on your own device: your files are not sent to this site. The tools
        are free and need no account. How large a file may be depends on your device; each tool shows the limit for the device you are using, and how many files it takes at once.
      </p>

      <h2>Your files</h2>
      <ul>
        <li>You keep every right to your files. The site never receives them.</li>
        <li>Only process files you are allowed to process. Removing a password or permission restrictions from a document is only permitted when you own it or have the right to do so.</li>
        <li>A result exists in your browser tab until you download it or close the tab. The site keeps nothing; keep your own copies.</li>
      </ul>

      <h2>Acceptable use</h2>
      <ul>
        <li>Do not use the tools for unlawful content or content that infringes the rights of others.</li>
        <li>Do not try to disrupt the site for other people.</li>
      </ul>

      <h2>Results and liability</h2>
      <p>
        The tools are made with care, but no tool can promise that every document comes out as you expect. A conversion between formats cannot always be exact: layout, fonts or recognised text may differ from the original, and each tool says on its
        page what it does not do. Check every result before you rely on it, especially for legal, financial or archival purposes. A digital signature added here proves that a document has not changed since it was signed with your certificate; whether
        it has legal effect depends on the certificate and the law that applies to you. The service is provided as it is, without a guarantee of uninterrupted availability, and to the extent the law allows the operator is not liable for indirect or
        consequential loss.
      </p>

      <h2>The software</h2>
      <p>
        The software of {APP_NAME} is open source, under the MIT License: anyone may use, copy and change it on the conditions that <a href="/LICENSE.txt">the licence</a> names. The licence is about the software; these terms are about
        using this site.
      </p>

      <h2>Software from other authors</h2>
      <p>
        {APP_NAME} is built with open-source software from other authors, which works in your browser like the rest of it. It brings font files for text outside the Latin alphabet and for Office documents; a converter that sets Office documents
        and e-books on pages; and two programs that it calls for two things it does not do itself: Tesseract, which recognises the text of scanned pages, and qpdf, which arranges a PDF for fast web view. They are named, with the licences they come
        under, in <a href="/engine/THIRD-PARTY-LICENSES.txt">the licences of the software</a>, <a href="/engine/OFFICE-LICENSES.txt">the licences of the converter for Office documents</a>,{" "}
        <a href="/engine/FONT-LICENSES.txt">the licences of the fonts</a> and <a href="/engine/HELPER-LICENSES.txt">the licences of the two programs</a>.
      </p>

      <h2>Changes</h2>
      <p>
        These terms may be updated when the service changes. The current version is always on this page. How personal data is handled is described in the <Link href="/privacy">privacy policy</Link>.
      </p>
    </InfoPage>
  );
}
