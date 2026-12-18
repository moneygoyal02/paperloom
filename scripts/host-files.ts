/**
 * What a static host is told: the response headers of the site, in the two forms hosts read,
 * and the file that tells Vercel how to build and serve the repository.
 *
 *   npx tsx scripts/host-files.ts --write     writes vercel.json at the top of the repository
 *   npx tsx scripts/host-files.ts             prints what it would write
 *
 * Three files come from here:
 *
 * - `out/_headers` (Cloudflare Pages, Netlify; scripts/serve-static.mjs reads it too, so that
 *   the local tests see the same headers) and `out/vercel.json` (for a build deployed as it is:
 *   `npx vercel deploy out --prod`) are written into every build by scripts/harden-static.ts.
 * - `vercel.json` at the top of the repository is committed: Vercel reads it when it builds the
 *   repository itself (docs/04-deployment.md, section 3). It holds the same headers and the same
 *   rules for addresses, and the three things every host is told - the command, the folder, and
 *   that the site is files and not an application of a framework. The build refuses to be made
 *   when the committed file is not the one this module gives, and a test holds the same, so
 *   that the two cannot drift apart: after a change here, run this script with --write and
 *   commit the file.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// --------------------------------------------------------------------------- the policy

/** The parts of the policy that are the same for every page, for workers and for the header. */
export const COMMON: Array<[string, string]> = [
  ["default-src", "'none'"],
  ["script-src-attr", "'none'"],
  // Style sheets of this site only; style attributes are allowed (they cannot make a request with data in it:
  // images and fonts are limited below).
  ["style-src", "'self'"],
  ["style-src-attr", "'unsafe-inline'"],
  ["img-src", "'self' blob: data:"],
  ["font-src", "'self'"],
  // fetch, XMLHttpRequest, WebSocket, EventSource, beacons: this site, and data the page already holds.
  ["connect-src", "'self' blob:"],
  ["worker-src", "'self' blob:"],
  // Older Safari versions take the rule for workers from child-src. Frames stay closed by frame-src.
  ["child-src", "'self' blob:"],
  ["frame-src", "'none'"],
  ["object-src", "'none'"],
  ["media-src", "'none'"],
  ["manifest-src", "'self'"],
  ["form-action", "'none'"],
  ["base-uri", "'none'"],
  // Not here: `webrtc 'block'`. No browser implements that directive, and Chromium prints an error
  // for it on every page. WebRTC is closed by the lock-down (the interface is removed) and, in
  // Chromium 152 and later, by the Connection-Allowlist header below.
];

/**
 * What a page needs that shows a visitor's own document in a frame, to print it (HTML to PDF;
 * src/lib/html-print.ts). A frame takes over the policy of the page around it and can only
 * narrow it: so the page has to allow what the document may use - the styles written into it,
 * and fonts written into it as `data:` - and the document's own policy, first thing in it,
 * forbids everything else: no script, nothing of this site, nothing of any other. Neither of the
 * two can fetch anything. Measured in three browsers (docs/19-phase-4b-verification.md): without
 * them a document comes out without its styles; with them, and with the policy of the frame,
 * not one request is made.
 */
export const FOR_A_FRAMED_DOCUMENT: Array<[string, string]> = [
  ["style-src", "'self' 'unsafe-inline'"],
  ["font-src", "'self' data:"],
];

export function policy(scriptSources: string, extra: Array<[string, string]> = [], replaced: Array<[string, string]> = []): string {
  const common = COMMON.slice(1).map(([name, value]): [string, string] => [name, replaced.find(([other]) => other === name)?.[1] ?? value]);
  return [["default-src", "'none'"], ["script-src", scriptSources], ...common, ...extra].map(([name, value]) => `${name} ${value}`).join("; ");
}

/**
 * The policy sent as a response header. It holds for every file, also for worker scripts, which
 * take their policy from their own response. It cannot list the checksums of every page's inline
 * scripts (hosts limit the length of a header rule), so for inline scripts it defers to the
 * stricter policy inside each page: both apply, and a script has to pass both.
 *
 * The same holds for styles and fonts. One header goes with every file - a rule for one address
 * means something else on every host -, and a frame is held to the header of its page as well
 * as to the page's own policy. So the header allows what the one page that frames a document
 * needs (`FOR_A_FRAMED_DOCUMENT`), and every other page forbids it for itself, in the policy it
 * carries: what is allowed on a page is what both allow.
 */
export const HEADER_POLICY = policy("'self' 'wasm-unsafe-eval' 'unsafe-inline'", [["frame-ancestors", "'none'"]], FOR_A_FRAMED_DOCUMENT);

export const HEADERS: Array<[string, string]> = [
  ["Content-Security-Policy", HEADER_POLICY],
  // Chromium 152 and later: no connection to another origin at all - fetch, sockets, WebRTC and
  // navigations included. Other browsers ignore the header.
  ["Connection-Allowlist", "(response-origin)"],
  ["X-Content-Type-Options", "nosniff"],
  ["X-Frame-Options", "DENY"],
  ["Referrer-Policy", "no-referrer"],
  [
    "Permissions-Policy",
    ["accelerometer", "autoplay", "bluetooth", "camera", "display-capture", "geolocation", "gyroscope", "hid", "magnetometer", "microphone", "midi", "payment", "serial", "usb", "xr-spatial-tracking"].map((feature) => `${feature}=()`).join(", "),
  ],
  ["Cross-Origin-Opener-Policy", "same-origin"],
  ["Cross-Origin-Resource-Policy", "same-origin"],
];

/**
 * Files under /_next/static, and the modules and fonts under /engine, have their content in
 * their name and never change. (The manifest and the licence texts under /engine keep their
 * names from build to build, so they are not in this list.) Each rule as a _headers file
 * writes it, and as vercel.json does.
 */
export const IMMUTABLE = "public, max-age=31536000, immutable";
export const IMMUTABLE_RULES: Array<{ pattern: string; source: string }> = [
  { pattern: "/_next/static/*", source: "/_next/static/(.*)" },
  { pattern: "/engine/*.wasm", source: "/engine/(.*)\\.wasm" },
  { pattern: "/engine/*.ttf", source: "/engine/(.*)\\.ttf" },
];

// --------------------------------------------------------------------------- the files

/** `out/_headers`: a path pattern, then indented "Name: value" lines. */
export function headersFile(): string {
  return [
    "# Response headers for hosts that read this file (Cloudflare Pages, Netlify).",
    "# Written by scripts/harden-static.ts from scripts/host-files.ts; scripts/serve-static.mjs reads it too, so that local tests see the same headers.",
    "/*",
    ...HEADERS.map(([name, value]) => `  ${name}: ${value}`),
    "",
    "# Files under /_next/static, and the modules and fonts under /engine, have their content in their name and never change.",
    "# (The manifest and the licence texts under /engine keep their names from build to build, so they are not in this list.)",
    ...IMMUTABLE_RULES.flatMap(({ pattern }) => [pattern, `  Cache-Control: ${IMMUTABLE}`]),
    "",
  ].join("\n");
}

/** What Vercel is told about serving the files: addresses without ".html", and the headers. */
export function vercelRouting(): Record<string, unknown> {
  return {
    cleanUrls: true,
    trailingSlash: false,
    headers: [
      { source: "/(.*)", headers: HEADERS.map(([key, value]) => ({ key, value })) },
      ...IMMUTABLE_RULES.map(({ source }) => ({ source, headers: [{ key: "Cache-Control", value: IMMUTABLE }] })),
    ],
  };
}

/** `out/vercel.json`: for a build that is deployed as it is. */
export function vercelRoutingFile(): string {
  return `${JSON.stringify(vercelRouting(), null, 2)}\n`;
}

export const VERCEL_PROJECT_FILE = "vercel.json";

/**
 * `vercel.json` at the top of the repository, for Vercel building the repository itself: the
 * site is files and not an application of a framework ("Other": `framework` is null), made by
 * `npm run build` in `out/` after `npm ci`, and served with the rules above. No `services`: the
 * repository holds one site and nothing that answers a request - the Rust crate that Vercel's
 * import wizard offers as a second service (local-engine/crates/cli) is the native build of the
 * engine for the tests, and is not deployed.
 */
export function vercelProjectFile(): Record<string, unknown> {
  return {
    $schema: "https://openapi.vercel.sh/vercel.json",
    framework: null,
    installCommand: "npm ci",
    buildCommand: "npm run build",
    outputDirectory: "out",
    ...vercelRouting(),
  };
}

export function vercelProjectFileText(): string {
  return `${JSON.stringify(vercelProjectFile(), null, 2)}\n`;
}

/** Null when the committed file is the one this module gives; otherwise what is wrong and what to do. */
export function vercelProjectFileProblem(projectRoot: string): string | null {
  const file = join(projectRoot, VERCEL_PROJECT_FILE);
  if (!existsSync(file)) {
    return `${VERCEL_PROJECT_FILE} is missing at the top of the repository; \`npx tsx scripts/host-files.ts --write\` writes it, and it is to be committed.`;
  }
  if (readFileSync(file, "utf8") !== vercelProjectFileText()) {
    return `${VERCEL_PROJECT_FILE} at the top of the repository is not the file scripts/host-files.ts gives (the headers or the rules for a host changed, or the file was edited by hand). Run \`npx tsx scripts/host-files.ts --write\` and commit the file.`;
  }
  return null;
}

// --------------------------------------------------------------------------- as a command

if (process.argv[1] && /[\\/]host-files\.[cm]?[jt]s$/.test(process.argv[1])) {
  const projectRoot = join(__dirname, "..");
  if (process.argv.includes("--write")) {
    writeFileSync(join(projectRoot, VERCEL_PROJECT_FILE), vercelProjectFileText());
    console.log(`[host-files] ${VERCEL_PROJECT_FILE} written at the top of the repository.`);
  } else {
    process.stdout.write(vercelProjectFileText());
  }
}
