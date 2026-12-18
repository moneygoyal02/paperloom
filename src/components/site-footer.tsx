import Link from "next/link";

import { APP_NAME } from "@/lib/site";
import { FOOTER_LINE } from "@/lib/site-texts";
import { CATEGORIES, toolsInCategory } from "@/lib/tools/registry";

import { Logo } from "./logo";

const PAGE_LINKS = [
  { href: "/tools", label: "All tools" },
  { href: "/security", label: "Security and privacy" },
  { href: "/privacy", label: "Privacy policy" },
  { href: "/terms", label: "Terms of use" },
];

/** A map of the site: every tool by category, in small type, and the four pages. A server component: it reads the registry. */
export function SiteFooter() {
  return (
    <footer className="mt-20 border-t border-slate-200">
      <div className="container-page py-12">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <Logo />
          <p className="max-w-md text-sm leading-6 text-slate-500">{FOOTER_LINE}</p>
        </div>
        <div className="mt-10 grid gap-8 text-sm sm:grid-cols-3 lg:grid-cols-6">
          {CATEGORIES.map((category) => (
            <div key={category.id}>
              <p className="font-medium text-slate-900">{category.title}</p>
              <ul className="mt-3 space-y-1.5">
                {toolsInCategory(category.id).map((tool) => (
                  <li key={tool.slug}>
                    <Link href={`/${tool.slug}`} className="text-slate-500 transition-colors hover:text-slate-950">
                      {tool.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="mt-10 flex flex-col gap-3 border-t border-slate-200 pt-6 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between">
          <ul className="flex flex-wrap gap-x-5 gap-y-2">
            {PAGE_LINKS.map((link) => (
              <li key={link.href}>
                <Link href={link.href} className="transition-colors hover:text-slate-950">
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
          <p>
            © {new Date().getFullYear()} {APP_NAME}. An independent PDF toolkit.
          </p>
        </div>
      </div>
    </footer>
  );
}
