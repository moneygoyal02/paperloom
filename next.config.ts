import { hostname, networkInterfaces } from "node:os";

import type { NextConfig } from "next";

const isDevelopment = process.env.NODE_ENV !== "production";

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

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  ...(isDevelopment ? { allowedDevOrigins: developmentOrigins() } : {}),
  // Native or dynamically loading server packages must not be bundled.
  serverExternalPackages: ["better-sqlite3", "puppeteer-core", "nodemailer", "stripe", "yazl"],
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

export default nextConfig;
