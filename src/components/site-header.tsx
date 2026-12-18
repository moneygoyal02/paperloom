"use client";

import clsx from "clsx";
import { ChevronDown, Menu, Search, ShieldCheck, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

import { cn } from "@/lib/cn";
import { searchCatalog, summariesInCategory, type ToolSummary } from "@/lib/tools/catalog";
import type { ToolCategory } from "@/lib/tools/types";

import { Logo } from "./logo";
import { CATEGORY_ACCENTS, ToolIcon } from "./tool-icon";

interface SiteHeaderProps {
  /** Every tool, as the menus show it: handed over by the layout, which reads the registry. */
  catalog: readonly ToolSummary[];
  categories: readonly ToolCategory[];
}

/** The three tools most visitors come for, as links next to the logo - when they are in this build. */
const QUICK_LINKS = ["merge-pdf", "split-pdf", "compress-pdf"];

const navLink = "inline-flex h-9 items-center gap-1 rounded-lg px-3 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-950";
const menuLink = "flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-950";

/** A field that finds a tool by a word of its name or its line; Enter opens the first match. */
function ToolSearch({ catalog, query, onQuery, onOpen, autoFocus = false }: { catalog: readonly ToolSummary[]; query: string; onQuery: (query: string) => void; onOpen: (tool: ToolSummary) => void; autoFocus?: boolean }) {
  return (
    <label className="relative block">
      <span className="sr-only">Search tools</span>
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
      <input
        type="search"
        autoFocus={autoFocus}
        className="input pl-9"
        placeholder={`Search ${catalog.length} tools`}
        value={query}
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            const first = searchCatalog(catalog, query)[0];
            if (first) {
              event.preventDefault();
              onOpen(first);
            }
          }
        }}
      />
    </label>
  );
}

/** The menu of every tool on a wide screen: the search field, then the six categories side by side. */
function ToolMenu({ catalog, categories, onNavigate }: SiteHeaderProps & { onNavigate: () => void }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const matches = useMemo(() => (query.trim() ? searchCatalog(catalog, query) : null), [catalog, query]);
  const open = (tool: ToolSummary) => {
    onNavigate();
    router.push(`/${tool.slug}`);
  };

  return (
    <div className="container-page py-5">
      <div className="max-w-sm">
        <ToolSearch catalog={catalog} query={query} onQuery={setQuery} onOpen={open} autoFocus />
      </div>
      {matches ? (
        matches.length ? (
          <ul className="mt-4 grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
            {matches.map((tool) => (
              <li key={tool.slug}>
                <Link href={`/${tool.slug}`} onClick={onNavigate} className={menuLink}>
                  <ToolIcon icon={tool.icon} size="sm" />
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-slate-900">{tool.title}</span>
                    <span className="block truncate text-xs text-slate-500">{tool.tagline}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-4 text-sm text-slate-500">No tool matches “{query.trim()}”.</p>
        )
      ) : (
        <div className="mt-5 grid gap-x-6 gap-y-5" style={{ gridTemplateColumns: `repeat(${categories.length}, minmax(0, 1fr))` }}>
          {categories.map((category) => (
            <div key={category.id}>
              <p className="mb-1.5 flex items-center gap-2 px-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                <span className={clsx("size-1.5 rounded-full", CATEGORY_ACCENTS[category.id].dot)} aria-hidden />
                {category.title}
              </p>
              <ul>
                {summariesInCategory(catalog, category.id).map((tool) => (
                  <li key={tool.slug}>
                    <Link href={`/${tool.slug}`} onClick={onNavigate} className={menuLink}>
                      <ToolIcon icon={tool.icon} size="sm" />
                      <span className="truncate">{tool.title}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** The menu on a phone: a drawer with the search field, the six categories to unfold, and the two pages. */
function Drawer({ catalog, categories, onClose }: SiteHeaderProps & { onClose: () => void }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [openCategory, setOpenCategory] = useState<string | null>(null);
  const matches = useMemo(() => (query.trim() ? searchCatalog(catalog, query) : null), [catalog, query]);
  const open = (tool: ToolSummary) => {
    onClose();
    router.push(`/${tool.slug}`);
  };

  return (
    <div className="fixed inset-0 z-50 lg:hidden">
      <div className="absolute inset-0 bg-slate-950/30" onClick={onClose} />
      <div className="absolute inset-y-0 right-0 flex w-[min(22rem,100%)] flex-col bg-white shadow-lift" role="dialog" aria-modal="true" aria-label="Menu" data-testid="mobile-drawer">
        <div className="flex h-14 items-center justify-between border-b border-slate-200 px-4">
          <Logo />
          <button type="button" aria-label="Close menu" className="inline-flex size-10 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100" onClick={onClose}>
            <X className="size-5" />
          </button>
        </div>
        <div className="border-b border-slate-200 px-4 py-3">
          <ToolSearch catalog={catalog} query={query} onQuery={setQuery} onOpen={open} />
        </div>
        <div className="flex-1 overflow-y-auto px-2 py-2">
          {matches ? (
            matches.length ? (
              <ul>
                {matches.map((tool) => (
                  <li key={tool.slug}>
                    <Link href={`/${tool.slug}`} className={clsx(menuLink, "py-2")} onClick={onClose}>
                      <ToolIcon icon={tool.icon} size="sm" />
                      {tool.title}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-2 py-3 text-sm text-slate-500">No tool matches “{query.trim()}”.</p>
            )
          ) : (
            <>
              {categories.map((category) => (
                <div key={category.id} className="border-b border-slate-100">
                  <button type="button" className="flex w-full items-center justify-between px-2 py-3 text-left text-sm font-medium text-slate-900" aria-expanded={openCategory === category.id} onClick={() => setOpenCategory(openCategory === category.id ? null : category.id)}>
                    <span className="flex items-center gap-2">
                      <span className={clsx("size-1.5 rounded-full", CATEGORY_ACCENTS[category.id].dot)} aria-hidden />
                      {category.title}
                    </span>
                    <ChevronDown className={clsx("size-4 text-slate-400 transition-transform", openCategory === category.id && "rotate-180")} aria-hidden />
                  </button>
                  {openCategory === category.id ? (
                    <ul className="pb-2">
                      {summariesInCategory(catalog, category.id).map((tool) => (
                        <li key={tool.slug}>
                          <Link href={`/${tool.slug}`} className={clsx(menuLink, "py-2")} onClick={onClose}>
                            <ToolIcon icon={tool.icon} size="sm" />
                            {tool.title}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ))}
              <Link href="/tools" className="block px-2 py-3 text-sm font-medium text-slate-900" onClick={onClose}>
                All tools
              </Link>
              <Link href="/security" className="block px-2 py-3 text-sm font-medium text-slate-900" onClick={onClose}>
                Security and privacy
              </Link>
            </>
          )}
        </div>
        <p className="flex items-center justify-center gap-1.5 border-t border-slate-200 p-4 text-sm text-slate-600" data-testid="drawer-note">
          <ShieldCheck className="size-4 text-emerald-600" aria-hidden /> Free to use. No account needed.
        </p>
      </div>
    </div>
  );
}

export function SiteHeader({ catalog, categories }: SiteHeaderProps) {
  const pathname = usePathname();
  const [menu, setMenu] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const quickLinks = useMemo(() => QUICK_LINKS.map((slug) => catalog.find((tool) => tool.slug === slug)).filter((tool): tool is ToolSummary => tool !== undefined), [catalog]);

  // Menus close on navigation, on a click elsewhere and on Escape.
  useEffect(() => {
    setMenu(false);
    setDrawer(false);
  }, [pathname]);
  useEffect(() => {
    const onPointer = (event: PointerEvent) => {
      if (headerRef.current && !headerRef.current.contains(event.target as Node)) {
        setMenu(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenu(false);
        setDrawer(false);
      }
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  useEffect(() => {
    document.body.style.overflow = drawer ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [drawer]);

  return (
    <>
      <header ref={headerRef} className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="container-page flex h-14 items-center gap-1">
          <Link href="/" aria-label="Home" className="mr-3 shrink-0">
            <Logo />
          </Link>

          <nav className="hidden items-center gap-0.5 lg:flex" aria-label="Main">
            {quickLinks.map((tool) => (
              <Link key={tool.slug} href={`/${tool.slug}`} className={clsx(navLink, pathname === `/${tool.slug}` && "text-brand-700")}>
                {tool.title}
              </Link>
            ))}
            <button type="button" className={clsx(navLink, menu && "bg-slate-100 text-slate-950")} aria-expanded={menu} onClick={() => setMenu(!menu)}>
              All tools <ChevronDown className={clsx("size-4 text-slate-400 transition-transform", menu && "rotate-180")} aria-hidden />
            </button>
          </nav>

          <div className="ml-auto flex items-center gap-1">
            {/* cn, not clsx: "hidden" has to win over the "inline-flex" of the shared classes below 640 px. */}
            <Link href="/security" className={cn(navLink, "hidden sm:inline-flex", pathname === "/security" && "text-brand-700")}>
              Privacy
            </Link>
            <button type="button" aria-label="Open menu" className="inline-flex size-10 items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100 lg:hidden" onClick={() => setDrawer(true)}>
              <Menu className="size-5" />
            </button>
          </div>
        </div>

        {menu ? (
          <div className="absolute inset-x-0 top-14 hidden border-b border-slate-200 bg-white shadow-lift animate-rise lg:block">
            <ToolMenu catalog={catalog} categories={categories} onNavigate={() => setMenu(false)} />
          </div>
        ) : null}
      </header>

      {/* Outside the header on purpose: the header's backdrop blur would otherwise confine
          this full-screen layer to the header's own height. */}
      {drawer ? <Drawer catalog={catalog} categories={categories} onClose={() => setDrawer(false)} /> : null}
    </>
  );
}
