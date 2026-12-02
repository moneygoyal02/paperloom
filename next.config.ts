import { hostname, networkInterfaces } from "node:os";

import type { NextConfig } from "next";

const isDevelopment = process.env.NODE_ENV !== "production";

/**
 * Two build targets (docs/09-phase-2-plan.md, section 4.2):
 *
 * - the development and server build (`npm run dev`, `npm run build`): every tool, with the
 *   server routes for the tools that still need them;
 * - the static build (`npm run build:static`): plain files for any static host, no server at all.
 *   It holds the local tools only. Its security headers and its Content-Security-Policy are not
 *   set here - a static export has no server to send them - but written by scripts/harden-static.ts.
 *
 * Both builds work in `.next`: Next.js keeps the working files of an export there too and only
 * writes the finished site to `out/`. Whichever was built last owns `.next`, so `npm start` needs
 * `npm run build` to have been the last one (server.mjs checks this and says so).
 */
const isStatic = process.env.NEXT_PUBLIC_BUILD_TARGET === "static";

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

// PDF.js needs wasm for JPEG 2000 / JBIG2 images; React refresh needs eval in development only.
const scriptSources = ["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'", ...(isDevelopment ? ["'unsafe-eval'"] : [])];

const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src ${scriptSources.join(" ")}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  // PDF.js reads the file a visitor selected through a blob: address created by this page.
  "connect-src 'self' blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(self)" },
  // Browsers apply this header on HTTPS and localhost only. On a plain HTTP network address, as
  // used when a phone opens the development server, they ignore it and log an error for every page.
  ...(isDevelopment ? [] : [{ key: "Cross-Origin-Opener-Policy", value: "same-origin" }]),
  // Browsers ignore HSTS on plain HTTP, so it is safe to send always; it takes effect behind HTTPS.
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
];

const downloadHeaders = [
  { key: "Content-Security-Policy", value: "sandbox; default-src 'none'" },
  { key: "Cache-Control", value: "private, no-store" },
];

const serverConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  experimental: fromSources,
  // Files that only exist where there is a server (the routes under src/app/api and
  // src/instrumentation) end in ".server.ts". The static build does not look at them.
  pageExtensions: ["server.ts", "tsx", "ts"],
  ...(isDevelopment ? { allowedDevOrigins: developmentOrigins() } : {}),
  // Native or dynamically loading server packages must not be bundled.
  serverExternalPackages: ["better-sqlite3", "puppeteer-core", "yazl"],
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/api/:path*", headers: [{ key: "Cache-Control", value: "no-store" }] },
      // Results are user content. Later rules win, so downloads get a policy under which
      // a browser would run nothing even if it displayed the file instead of saving it.
      { source: "/api/jobs/:id/download", headers: downloadHeaders },
      { source: "/api/jobs/:id/files/:index", headers: downloadHeaders },
      { source: "/pdfjs/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=604800" }] },
    ];
  },
};

const staticConfig: NextConfig = {
  output: "export",
  // Where the exported site is written. The working files of this build are in .next all the same.
  distDir: "out",
  poweredByHeader: false,
  reactStrictMode: true,
  experimental: fromSources,
  pageExtensions: ["tsx", "ts"],
  images: { unoptimized: true },
};

export default isStatic ? staticConfig : serverConfig;
