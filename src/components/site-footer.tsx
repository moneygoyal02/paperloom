import Link from "next/link";

import { APP_NAME } from "@/lib/site";
import { CATEGORIES, toolsInCategory } from "@/lib/tools/registry";

import { Logo } from "./logo";

const COMPANY_LINKS = [
  { href: "/tools", label: "All tools" },
  { href: "/pricing", label: "Pricing" },
  { href: "/security", label: "Security and privacy" },
  { href: "/api-docs", label: "API" },
  { href: "/#faq", label: "FAQ" },
];

const ACCOUNT_LINKS = [
  { href: "/login", label: "Log in" },
  { href: "/register", label: "Create account" },
  { href: "/account", label: "History" },
  { href: "/privacy", label: "Privacy policy" },
  { href: "/terms", label: "Terms of use" },
];

export function SiteFooter() {
  return (
    <footer className="mt-24 bg-slate-950 text-slate-300">
      <div className="container-page py-14">
        <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-8">
          <div className="sm:col-span-2 xl:col-span-2">
            <Logo light />
            <p className="mt-4 max-w-xs text-sm leading-6 text-slate-400">Every PDF tool you need in one place. Files are processed privately and deleted automatically.</p>
          </div>
          {CATEGORIES.map((category) => (
            <div key={category.id}>
              <p className="text-xs font-bold uppercase tracking-wider text-slate-200">{category.title}</p>
              <ul className="mt-3 space-y-2">
                {toolsInCategory(category.id).map((tool) => (
                  <li key={tool.slug}>
                    <Link href={`/${tool.slug}`} className="text-sm text-slate-400 transition hover:text-white">
                      {tool.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <div className="mt-12 grid gap-8 border-t border-slate-800 pt-8 sm:grid-cols-2">
          <ul className="flex flex-wrap gap-x-6 gap-y-2">
            {COMPANY_LINKS.map((link) => (
              <li key={link.href}>
                <Link href={link.href} className="text-sm text-slate-400 transition hover:text-white">
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
          <ul className="flex flex-wrap gap-x-6 gap-y-2 sm:justify-end">
            {ACCOUNT_LINKS.map((link) => (
              <li key={link.href}>
                <Link href={link.href} className="text-sm text-slate-400 transition hover:text-white">
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
        </div>
        <p className="mt-8 text-xs text-slate-500">
          © {new Date().getFullYear()} {APP_NAME}. An independent PDF toolkit.
        </p>
      </div>
    </footer>
  );
}
