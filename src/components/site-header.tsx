"use client";

import clsx from "clsx";
import { ChevronDown, LayoutGrid, LogOut, Menu, User, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/cn";
import { CATEGORIES, toolsInCategory } from "@/lib/tools/registry";

import { Logo } from "./logo";
import { api, useSession } from "./providers";
import { CATEGORY_ACCENTS, ToolIcon } from "./tool-icon";
import { buttonClass } from "./button-class";

const QUICK_LINKS = [
  { href: "/merge-pdf", label: "Merge PDF" },
  { href: "/split-pdf", label: "Split PDF" },
  { href: "/compress-pdf", label: "Compress PDF" },
];

function MegaMenu({ categories, onNavigate }: { categories: typeof CATEGORIES; onNavigate: () => void }) {
  return (
    <div className="grid gap-x-6 gap-y-5 p-6" style={{ gridTemplateColumns: `repeat(${categories.length}, minmax(0, 1fr))` }}>
      {categories.map((category) => (
        <div key={category.id}>
          <p className={clsx("mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-wider", CATEGORY_ACCENTS[category.id].text)}>
            <span className={clsx("size-1.5 rounded-full", CATEGORY_ACCENTS[category.id].dot)} />
            {category.title}
          </p>
          <ul className="space-y-0.5">
            {toolsInCategory(category.id).map((tool) => (
              <li key={tool.slug}>
                <Link href={`/${tool.slug}`} onClick={onNavigate} className="-mx-2 flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm text-slate-700 hover:bg-slate-100 hover:text-slate-950">
                  <ToolIcon icon={tool.icon} category={tool.category} size="sm" />
                  <span className="truncate">{tool.title}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

export function SiteHeader() {
  const { user, loading, refresh } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const [menu, setMenu] = useState<"all" | "convert" | "account" | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [openCategory, setOpenCategory] = useState<string | null>(null);
  const headerRef = useRef<HTMLElement>(null);

  // Close menus on navigation and when clicking elsewhere.
  useEffect(() => {
    setMenu(null);
    setDrawer(false);
  }, [pathname]);
  useEffect(() => {
    const onPointer = (event: PointerEvent) => {
      if (headerRef.current && !headerRef.current.contains(event.target as Node)) {
        setMenu(null);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenu(null);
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

  const logout = async () => {
    await api("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    await refresh();
    router.push("/");
    router.refresh();
  };

  const convertCategories = CATEGORIES.filter((category) => category.id === "to-pdf" || category.id === "from-pdf");
  const navButton = "inline-flex h-9 items-center gap-1 rounded-lg px-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-100 hover:text-slate-950";

  return (
    <>
    <header ref={headerRef} className="sticky top-0 z-40 border-b border-slate-200/80 bg-white/90 backdrop-blur-md">
      <div className="container-page flex h-16 items-center gap-2">
        <Link href="/" aria-label="Home" className="mr-2 shrink-0">
          <Logo />
        </Link>

        <nav className="hidden items-center lg:flex" aria-label="Main">
          {QUICK_LINKS.map((link) => (
            <Link key={link.href} href={link.href} className={clsx(navButton, pathname === link.href && "text-brand-700")}>
              {link.label}
            </Link>
          ))}
          <button type="button" className={clsx(navButton, menu === "convert" && "bg-slate-100")} aria-expanded={menu === "convert"} onClick={() => setMenu(menu === "convert" ? null : "convert")}>
            Convert <ChevronDown className={clsx("size-4 transition-transform", menu === "convert" && "rotate-180")} />
          </button>
          <button type="button" className={clsx(navButton, menu === "all" && "bg-slate-100")} aria-expanded={menu === "all"} onClick={() => setMenu(menu === "all" ? null : "all")}>
            <LayoutGrid className="size-4" /> All tools <ChevronDown className={clsx("size-4 transition-transform", menu === "all" && "rotate-180")} />
          </button>
        </nav>

        <div className="ml-auto flex items-center gap-1.5">
          <Link href="/pricing" className={cn(navButton, "hidden sm:inline-flex")}>
            Pricing
          </Link>
          {loading ? (
            <span className="hidden h-9 w-36 animate-pulse rounded-lg bg-slate-100 sm:block" />
          ) : user ? (
            <div className="relative hidden sm:block">
              <button type="button" className={clsx(navButton, menu === "account" && "bg-slate-100")} aria-expanded={menu === "account"} onClick={() => setMenu(menu === "account" ? null : "account")}>
                <span className="flex size-7 items-center justify-center rounded-full bg-brand-100 text-xs font-bold uppercase text-brand-800">{(user.name || user.email).slice(0, 1)}</span>
                <span className="max-w-32 truncate">{user.name || user.email.split("@")[0]}</span>
                <ChevronDown className="size-4" />
              </button>
              {menu === "account" ? (
                <div className="absolute right-0 top-11 w-60 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lift animate-rise">
                  <div className="border-b border-slate-100 px-4 py-2.5">
                    <p className="truncate text-sm font-semibold text-slate-900">{user.email}</p>
                    <p className="text-xs capitalize text-slate-500">{user.plan} plan</p>
                  </div>
                  <Link href="/account" className="flex items-center gap-2 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50">
                    <User className="size-4" /> Account and history
                  </Link>
                  <button type="button" onClick={logout} className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-slate-700 hover:bg-slate-50">
                    <LogOut className="size-4" /> Log out
                  </button>
                </div>
              ) : null}
            </div>
          ) : (
            <>
              <Link href="/login" className={cn(navButton, "hidden sm:inline-flex")}>
                Log in
              </Link>
              <Link href="/register" className={buttonClass("primary", "md", "hidden sm:inline-flex")}>
                Sign up
              </Link>
            </>
          )}
          <button type="button" aria-label="Open menu" className="inline-flex size-10 items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100 lg:hidden" onClick={() => setDrawer(true)}>
            <Menu className="size-5" />
          </button>
        </div>
      </div>

      {menu === "all" || menu === "convert" ? (
        <div className="absolute inset-x-0 top-16 hidden border-b border-slate-200 bg-white shadow-lift animate-rise lg:block">
          <div className={clsx("container-page", menu === "convert" && "max-w-2xl")}>
            <MegaMenu categories={menu === "all" ? CATEGORIES : convertCategories} onNavigate={() => setMenu(null)} />
          </div>
        </div>
      ) : null}

    </header>

      {/* Outside the header on purpose: the header's backdrop blur would otherwise confine
          this full-screen layer to the header's own 64 pixels. */}
      {drawer ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-slate-950/40" onClick={() => setDrawer(false)} />
          <div className="absolute inset-y-0 right-0 flex w-[min(22rem,100%)] flex-col bg-white shadow-lift" role="dialog" aria-modal="true" aria-label="Menu" data-testid="mobile-drawer">
            <div className="flex h-16 items-center justify-between border-b border-slate-200 px-4">
              <Logo />
              <button type="button" aria-label="Close menu" className="inline-flex size-10 items-center justify-center rounded-lg hover:bg-slate-100" onClick={() => setDrawer(false)}>
                <X className="size-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-3 py-3">
              {CATEGORIES.map((category) => (
                <div key={category.id} className="border-b border-slate-100">
                  <button type="button" className="flex w-full items-center justify-between px-2 py-3 text-left text-sm font-semibold text-slate-900" aria-expanded={openCategory === category.id} onClick={() => setOpenCategory(openCategory === category.id ? null : category.id)}>
                    <span className="flex items-center gap-2">
                      <span className={clsx("size-2 rounded-full", CATEGORY_ACCENTS[category.id].dot)} />
                      {category.title}
                    </span>
                    <ChevronDown className={clsx("size-4 text-slate-500 transition-transform", openCategory === category.id && "rotate-180")} />
                  </button>
                  {openCategory === category.id ? (
                    <ul className="pb-2">
                      {toolsInCategory(category.id).map((tool) => (
                        <li key={tool.slug}>
                          <Link href={`/${tool.slug}`} className="flex items-center gap-2.5 rounded-lg px-2 py-2 text-sm text-slate-700 hover:bg-slate-100">
                            <ToolIcon icon={tool.icon} category={tool.category} size="sm" />
                            {tool.title}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ))}
              <Link href="/tools" className="block px-2 py-3 text-sm font-semibold text-slate-900">
                All tools
              </Link>
              <Link href="/pricing" className="block px-2 py-3 text-sm font-semibold text-slate-900">
                Pricing
              </Link>
              <Link href="/security" className="block px-2 py-3 text-sm font-semibold text-slate-900">
                Security and privacy
              </Link>
            </div>
            <div className="grid gap-2 border-t border-slate-200 p-4">
              {user ? (
                <>
                  <Link href="/account" className={buttonClass("secondary", "md")}>
                    Account and history
                  </Link>
                  <button type="button" onClick={logout} className={buttonClass("ghost", "md")}>
                    Log out
                  </button>
                </>
              ) : (
                <>
                  <Link href="/register" className={buttonClass("primary", "md")}>
                    Sign up
                  </Link>
                  <Link href="/login" className={buttonClass("secondary", "md")}>
                    Log in
                  </Link>
                </>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
