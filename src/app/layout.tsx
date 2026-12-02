import "@fontsource-variable/inter";
import "./globals.css";

import type { Metadata, Viewport } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import { Providers } from "@/components/providers";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { STATIC_BUILD } from "@/lib/build-target";
import { APP_NAME, SITE_DESCRIPTION } from "@/lib/site";
import { TOOLS } from "@/lib/tools/registry";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.APP_URL || "http://localhost:3000"),
  title: { default: `${APP_NAME} - Every PDF tool in one place`, template: `%s | ${APP_NAME}` },
  description: SITE_DESCRIPTION,
  applicationName: APP_NAME,
  icons: { icon: "/icon.svg" },
  openGraph: { title: `${APP_NAME} - Every PDF tool in one place`, description: SITE_DESCRIPTION, type: "website", siteName: APP_NAME },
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
          <SiteHeader />
          {STATIC_BUILD && TOOLS.length === 0 ? (
            // Step 2a: the static build exists to verify the local engine and has no tools yet.
            <p className="bg-amber-100 px-4 py-2 text-center text-sm text-amber-950" data-verification-build>
              Verification build of the local engine - the PDF tools are not part of it yet.{" "}
              <Link href="/engine-check" className="font-semibold underline">
                Engine check
              </Link>
            </p>
          ) : null}
          <main id="main" className="flex-1">
            {children}
          </main>
          <SiteFooter />
        </Providers>
      </body>
    </html>
  );
}
