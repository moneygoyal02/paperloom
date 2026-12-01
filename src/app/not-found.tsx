import Link from "next/link";

import { buttonClass } from "@/components/button-class";

export default function NotFound() {
  return (
    <div className="container-page flex flex-col items-center py-28 text-center">
      <p className="text-sm font-bold uppercase tracking-widest text-brand-700">Error 404</p>
      <h1 className="mt-3 text-4xl font-extrabold tracking-tight text-slate-950">This page does not exist</h1>
      <p className="mt-3 max-w-md text-lg text-slate-600">The address may be mistyped, or the page may have moved. All tools are one click away.</p>
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        <Link href="/" className={buttonClass("primary", "lg")}>
          Go to the homepage
        </Link>
        <Link href="/tools" className={buttonClass("secondary", "lg")}>
          Browse all tools
        </Link>
      </div>
    </div>
  );
}
