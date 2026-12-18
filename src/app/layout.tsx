import "@fontsource-variable/inter";
import "./globals.css";

import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import { Providers } from "@/components/providers";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { APP_NAME } from "@/lib/site";
import { SITE_DESCRIPTION } from "@/lib/site-texts";
import { CATEGORIES, TOOL_CATALOG } from "@/lib/tools/registry";

const TITLE = `${APP_NAME} - PDF tools that work on your device`;

/**
 * The address the site is reached at, for links that have to be complete (the canonical address
 * of a page). The built site is files that can be put on any host: it knows its address only if
 * APP_URL is given when it is built, and otherwise writes no such link - an address that points
 * at the computer of whoever built it would be worse than none.
 */
const SITE_ADDRESS = process.env.APP_URL || null;

export const metadata: Metadata = {
  ...(SITE_ADDRESS ? { metadataBase: new URL(SITE_ADDRESS) } : {}),
  title: { default: TITLE, template: `%s | ${APP_NAME}` },
  description: SITE_DESCRIPTION,
  applicationName: APP_NAME,
  icons: { icon: "/icon.svg" },
  openGraph: { title: TITLE, description: SITE_DESCRIPTION, type: "website", siteName: APP_NAME },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#6138ee",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // globals.css scrolls smoothly to anchors. The attribute tells Next.js to switch that off while it
    // changes pages, so a new page starts at its top instead of gliding there.
    <html lang="en" data-scroll-behavior="smooth">
      <body className="flex min-h-screen flex-col">
        <Providers>
          <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:shadow-lift">
            Skip to content
          </a>
          <SiteHeader catalog={TOOL_CATALOG} categories={CATEGORIES} />
          <main id="main" className="flex-1">
            {children}
          </main>
          <SiteFooter />
        </Providers>
      </body>
    </html>
  );
}
