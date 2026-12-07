import { hostname, networkInterfaces } from "node:os";

import type { NextConfig } from "next";

const isDevelopment = process.env.NODE_ENV !== "production";

/**
 * The site is plain files. `npm run build` exports it to out/ (scripts/build.mjs), and any static
 * host can serve that folder: there is no server of ours, no route that takes a request, and
 * nothing that could take a file. Every tool works in the visitor's browser.
 *
 * The response headers and the Content-Security-Policy of the built site are not set here - an
 * export has no server to send them. scripts/harden-static.ts writes them: a policy into every
 * page, and the header files that static hosts read (out/_headers, out/vercel.json).
 *
 * `npm run dev` is the development server of Next.js, for working on the site. It serves the same
 * pages, built as they are asked for, and sends a policy of its own (below): close to the one of
 * the built site, and wider where hot reload needs it. What a visitor gets is the build, and the
 * build is what the browser tests look at.
 *
 * Next.js keeps the working files of a build in .next and only writes the finished site to out/.
 */

/**
 * `next build` starts from the sources every time, not from what an earlier build left in
 * `.next/cache`. That cache does not notice everything a build depends on: a style sheet made
 * while a `.gitignore` rule hid a source file from Tailwind was reused after the rule had been
 * corrected. A build that is compared file by file with the one that was verified must not depend
 * on what was built before it; the price is some seconds.
 *
 * `npm run dev` starts from the sources as well. Twice a development server that was started on
 * what an earlier one had left in `.next/dev` served pages that reloaded themselves without end
 * (docs/05-testing.md, section 11); a restart ended it both times. What exactly went wrong in
 * that folder was not found, so this is a precaution, not a proven remedy: nothing is kept from
 * one development server to the next. The price is about five seconds until the first page.
 */
const fromSources = { turbopackFileSystemCacheForBuild: false, turbopackFileSystemCacheForDev: false };

/**
 * Hosts whose pages may use the development server's own resources (hot reload).
 *
 * Next.js serves those only to pages opened on localhost. Opened from a phone through this
 * computer's network address, a page would appear but stay dead: its scripts wait for the
 * hot-reload connection, which is refused. So the computer's own addresses and name are
 * allowed, plus the host names listed in DEV_ALLOWED_ORIGINS (comma-separated, for example
 * the domain of a tunnel). This affects `npm run dev` only.
 */
function developmentOrigins(): string[] {
  const hosts = new Set<string>();
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (!address.internal && address.family === "IPv4") {
        hosts.add(address.address);
      }
    }
  }
  const name = hostname().toLowerCase();
  if (name) {
    hosts.add(name);
    hosts.add(`${name}.local`);
  }
  for (const extra of (process.env.DEV_ALLOWED_ORIGINS ?? "").split(",")) {
    const host = extra.trim().replace(/^[a-z]+:\/\//i, "").replace(/[:/].*$/, "").toLowerCase();
    if (host) {
      hosts.add(host);
    }
  }
  return [...hosts];
}

/**
 * The policy of the development server. Hot reload evaluates scripts and writes scripts and
 * styles into the page, so those are allowed here; the built site allows neither
 * (scripts/harden-static.ts). The rest says what the built site says: nothing is fetched from,
 * and nothing is sent to, any address but the site's own.
 */
const developmentPolicy = [
  "default-src 'self'",
  // PDF.js and the engine are WebAssembly.
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  // PDF.js reads the file a visitor selected through a blob: address created by this page.
  "connect-src 'self' blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const developmentHeaders = [
  { key: "Content-Security-Policy", value: developmentPolicy },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "no-referrer" },
];

const config: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  experimental: fromSources,
  images: { unoptimized: true },
  ...(isDevelopment
    ? {
        allowedDevOrigins: developmentOrigins(),
        async headers() {
          return [{ source: "/:path*", headers: developmentHeaders }];
        },
      }
    : // The build is an export: plain files in out/. A page or a route that needs a server fails it.
      { output: "export" as const }),
};

export default config;
