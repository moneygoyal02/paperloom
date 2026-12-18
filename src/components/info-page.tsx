import type { ReactNode } from "react";

import { CONTACT_EMAIL, OPERATOR_NAME } from "@/lib/site";

/** Layout shared by the long-form pages (security, privacy, terms). */
export function InfoPage({ eyebrow, title, lead, children }: { eyebrow: string; title: string; lead: string; children: ReactNode }) {
  return (
    <div className="container-page pt-10 sm:pt-14">
      <article className="mx-auto max-w-3xl">
        <p className="text-sm font-medium text-slate-500">{eyebrow}</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight sm:text-4xl">{title}</h1>
        <p className="mt-3 text-lg leading-7 text-slate-600">{lead}</p>
        <div className="prose-plain mt-8">{children}</div>
      </article>
    </div>
  );
}

/** Names the operator of the site, or says plainly that the details are still missing. */
export function OperatorNotice() {
  if (OPERATOR_NAME && CONTACT_EMAIL) {
    return (
      <p>
        This site is operated by <strong>{OPERATOR_NAME}</strong>. Questions and requests about this page can be sent to <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
      </p>
    );
  }
  return (
    <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 !text-amber-900">
      The operator of this copy of the site has not published a name and contact address yet (NEXT_PUBLIC_OPERATOR_NAME and NEXT_PUBLIC_CONTACT_EMAIL, given when the site is built). Until then this page describes how the software handles data, but it is not a complete legal notice.
    </p>
  );
}
