import type { Metadata } from "next";
import Link from "next/link";

import { InfoPage, OperatorNotice } from "@/components/info-page";
import { APP_NAME, RETENTION_TEXT } from "@/lib/site";

export const metadata: Metadata = {
  title: "Terms of use",
  description: `The rules for using ${APP_NAME}.`,
};

export default function TermsPage() {
  return (
    <InfoPage eyebrow="Legal" title="Terms of use" lead={`These terms apply when you use ${APP_NAME}. By uploading a file or creating an account you accept them.`}>
      <OperatorNotice />

      <h2>The service</h2>
      <p>
        {APP_NAME} provides online tools that convert and modify documents. You upload files, choose what should happen to them and download the result. Limits on file size, files per task and tasks per day depend on your plan and are listed on the <Link href="/pricing">pricing page</Link>.
      </p>

      <h2>Your files</h2>
      <ul>
        <li>You keep every right to your files. Uploading a file gives the service permission to process it as you instructed and nothing more.</li>
        <li>Only upload files you are allowed to process. Removing a password or permission restrictions from a document is only permitted when you own it or have the right to do so.</li>
        <li>Files and results are deleted after {RETENTION_TEXT}. The service is not a place to store documents; keep your own copies.</li>
      </ul>

      <h2>Acceptable use</h2>
      <ul>
        <li>Do not upload unlawful content or content that infringes the rights of others.</li>
        <li>Do not try to disrupt the service, get around its limits, or reach files that are not yours.</li>
        <li>Automated use is welcome through the documented <Link href="/api-docs">API</Link> on a plan that includes it. Scraping the website instead is not.</li>
      </ul>

      <h2>Accounts and paid plans</h2>
      <p>
        You are responsible for keeping your password and API keys secret. Paid plans, where offered, are billed in advance for the chosen period through the payment provider and renew until cancelled; you can cancel at any time from your account and keep the plan until the end of the period paid for.
      </p>

      <h2>Results and liability</h2>
      <p>
        Conversions between formats are done with care but cannot always be exact: layout, fonts or recognised text may differ from the original. Check every result before you rely on it, especially for legal, financial or archival purposes. A digital signature added here proves that a document has not changed since it was signed with your certificate; whether it has legal effect depends on the certificate and the law that applies to you. The service is provided as it is, without a guarantee of uninterrupted availability, and to the extent the law allows the operator is not liable for indirect or consequential loss.
      </p>

      <h2>Changes</h2>
      <p>
        These terms may be updated when the service changes. The current version is always on this page. How personal data is handled is described in the <Link href="/privacy">privacy policy</Link>.
      </p>
    </InfoPage>
  );
}
