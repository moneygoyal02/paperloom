import Link from "next/link";

import { buttonClass } from "@/components/button-class";

export default function NotFound() {
  return (
    <div className="container-page flex flex-col items-center py-24 text-center">
      <p className="text-sm font-medium text-slate-500">404</p>
      <h1 className="mt-2 text-3xl font-semibold tracking-tight">This page does not exist</h1>
      <p className="mt-3 max-w-md text-slate-600">The address may be mistyped, or the page may have moved.</p>
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        <Link href="/" className={buttonClass("primary", "md")}>
          Go to the homepage
        </Link>
        <Link href="/tools" className={buttonClass("secondary", "md")}>
          All tools
        </Link>
      </div>
    </div>
  );
}
