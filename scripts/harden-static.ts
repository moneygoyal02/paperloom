/**
 * Second half of `npm run build` (scripts/build.mjs): makes the exported site safe to put on any
 * static host, and refuses a build that breaks one of the rules of docs/09-phase-2-plan.md.
 *
 * What it does to the files in out/:
 *
 * 1. Every page gets the lock-down as its first script (src/engine/lockdown.ts), so that it has
 *    run before any other script.
 * 2. Every page gets its own Content-Security-Policy in a <meta> element, with the checksum of each
 *    inline script of that page. Next.js writes inline scripts into exported pages and cannot give
 *    them nonces without a server; with checksums the policy needs no 'unsafe-inline'.
 * 3. `_headers` (Cloudflare Pages, Netlify) and `vercel.json` carry the response headers. A policy
 *    in a <meta> element cannot do everything (it cannot forbid framing), and a worker takes its
 *    policy from the response that delivered its script, not from the page.
 *
 * What it checks: every tool has its page, and nothing else has one; no page asks for an engine
 * file in advance; the engine files are within their size limits and are the ones of the manifest;
 * no address of another origin is in the built files, except the known texts listed below; and
 * no built script holds the address of a route of a server - the site has none, and nothing in
 * it may ask for one.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { brotliCompressSync, constants as zlib } from "node:zlib";

import { ENGINE_MANIFEST } from "../src/engine/generated/manifest";
import { lockdown } from "../src/engine/lockdown";
import { PRINTED_TOOLS, registryProblems, REMOVED_TOOLS, TOOLS } from "../src/lib/tools/registry";

const projectRoot = join(__dirname, "..");
const out = join(projectRoot, "out");
const problems: string[] = [];
const notes: string[] = [];

if (!existsSync(join(out, "index.html"))) {
  throw new Error("There is no exported site in out/. Run `npm run build`.");
}

function walk(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(folder, entry.name)) : [join(folder, entry.name)]));
}

const files = walk(out);
const pages = files.filter((file) => file.endsWith(".html"));
const web = (file: string): string => `/${relative(out, file).replaceAll("\\", "/")}`;

// --------------------------------------------------------------------------- the policy

/** The parts of the policy that are the same for every page, for workers and for the header. */
const COMMON: Array<[string, string]> = [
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
const FOR_A_FRAMED_DOCUMENT: Array<[string, string]> = [
  ["style-src", "'self' 'unsafe-inline'"],
  ["font-src", "'self' data:"],
];

/** The pages that show a document in a frame: those of the tools the browser itself prints. */
const FRAMING_PAGES = new Set([...PRINTED_TOOLS].map((slug) => `/${slug}.html`));

function policy(scriptSources: string, extra: Array<[string, string]> = [], replaced: Array<[string, string]> = []): string {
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
const HEADER_POLICY = policy("'self' 'wasm-unsafe-eval' 'unsafe-inline'", [["frame-ancestors", "'none'"]], FOR_A_FRAMED_DOCUMENT);

const HEADERS: Array<[string, string]> = [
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

// --------------------------------------------------------------------------- the pages

// tsx wraps named functions in a helper called __name; the page has no such helper, so it gets one.
const LOCKDOWN_SCRIPT = `(function(){var __name=function(target){return target};(${lockdown.toString()})(window);})();`;
if (/\bimport\b|\brequire\(/.test(LOCKDOWN_SCRIPT)) {
  problems.push("The lock-down function is not self-contained any more (it refers to a module).");
}

const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("base64");
const INLINE_SCRIPT = /<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/g;
const CHARSET = /<meta charSet="utf-8"\/>/i;
let inlineScripts = 0;
let framingPages = 0;

for (const page of pages) {
  let html = readFileSync(page, "utf8");
  if (html.includes('http-equiv="Content-Security-Policy"')) {
    problems.push(`${web(page)} already carries a policy; harden-static must run once on a fresh export.`);
    continue;
  }
  if (!CHARSET.test(html)) {
    problems.push(`${web(page)} has no <meta charset> to put the policy after.`);
    continue;
  }
  const hashes = new Set<string>([`'sha256-${sha256(LOCKDOWN_SCRIPT)}'`]);
  for (const match of html.matchAll(INLINE_SCRIPT)) {
    const type = /\btype="([^"]*)"/.exec(match[1])?.[1] ?? "";
    // Data blocks (JSON) are not run and need no permission.
    if (type === "" || type === "module" || /javascript/.test(type)) {
      hashes.add(`'sha256-${sha256(match[2])}'`);
      inlineScripts += 1;
    }
  }
  const framing = FRAMING_PAGES.has(web(page));
  framingPages += framing ? 1 : 0;
  const pagePolicy = policy(`'self' 'wasm-unsafe-eval' ${[...hashes].join(" ")}`, [], framing ? FOR_A_FRAMED_DOCUMENT : []);
  // Only a page that frames a document may allow what such a document needs; every other page stays as closed as before.
  if (/style-src [^;]*'unsafe-inline'/.test(pagePolicy) !== framing || /font-src [^;]*data:/.test(pagePolicy) !== framing) {
    problems.push(`${web(page)} carries a policy for styles and fonts that is not the one of its kind of page.`);
  }
  // The policy comes first, so that it governs every script; the lock-down is the first script.
  html = html.replace(CHARSET, (charset) => `${charset}<meta http-equiv="Content-Security-Policy" content="${pagePolicy}"/><script>${LOCKDOWN_SCRIPT}</script>`);
  writeFileSync(page, html);

  const preloaded = [...html.matchAll(/<link[^>]+rel="(?:preload|modulepreload|prefetch)"[^>]*>/g)].map((match) => match[0]).filter((link) => /\/engine\/|\.wasm/.test(link));
  if (preloaded.length > 0 || /<script[^>]+src="[^"]*\/engine\//.test(html)) {
    problems.push(`${web(page)} asks for an engine file before a task needs it.`);
  }
}
notes.push(`${pages.length} pages: policy and lock-down written, ${inlineScripts} inline scripts allowed by checksum`);
if (framingPages !== FRAMING_PAGES.size) {
  problems.push(`${FRAMING_PAGES.size} pages should show a document in a frame (${[...FRAMING_PAGES].join(", ")}), and ${framingPages} of them are in the build.`);
}
notes.push(`${framingPages} of them shows a visitor's document in a frame, and allows the styles and fonts written into such a document: ${[...FRAMING_PAGES].join(", ")}`);

// --------------------------------------------------------------------------- the header files

writeFileSync(
  join(out, "_headers"),
  [
    "# Response headers for hosts that read this file (Cloudflare Pages, Netlify).",
    "# Written by scripts/harden-static.ts; scripts/serve-static.mjs reads it too, so that local tests see the same headers.",
    "/*",
    ...HEADERS.map(([name, value]) => `  ${name}: ${value}`),
    "",
    "# Files under /_next/static, and the modules and fonts under /engine, have their content in their name and never change.",
    "# (The manifest and the licence texts under /engine keep their names from build to build, so they are not in this list.)",
    "/_next/static/*",
    "  Cache-Control: public, max-age=31536000, immutable",
    "/engine/*.wasm",
    "  Cache-Control: public, max-age=31536000, immutable",
    "/engine/*.ttf",
    "  Cache-Control: public, max-age=31536000, immutable",
    "",
  ].join("\n"),
);
writeFileSync(
  join(out, "vercel.json"),
  `${JSON.stringify(
    {
      cleanUrls: true,
      trailingSlash: false,
      headers: [
        { source: "/(.*)", headers: HEADERS.map(([key, value]) => ({ key, value })) },
        { source: "/_next/static/(.*)", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
        { source: "/engine/(.*)\\.wasm", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
        { source: "/engine/(.*)\\.ttf", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
      ],
    },
    null,
    2,
  )}\n`,
);
for (const [name, value] of HEADERS) {
  // Cloudflare Pages cuts a rule off after 2,000 characters.
  if (name.length + value.length + 4 > 2000) {
    problems.push(`The header ${name} is too long for a _headers file.`);
  }
}

// --------------------------------------------------------------------------- the checks

// 1. Which tools are in the build: every tool of the registry, each of them the work of the
// engine or of the browser's own printing (there is nothing else that could do a tool's work).
problems.push(...registryProblems());
for (const tool of TOOLS) {
  if (!existsSync(join(out, `${tool.slug}.html`)) && !existsSync(join(out, tool.slug, "index.html"))) {
    problems.push(`The page of ${tool.slug} is missing from the build.`);
  }
}
// The tools that left the application must not have a page any more.
for (const slug of REMOVED_TOOLS) {
  if (existsSync(join(out, `${slug}.html`)) || existsSync(join(out, slug, "index.html"))) {
    problems.push(`The page of ${slug} is in the build, but the tool was removed.`);
  }
}
if (existsSync(join(out, "api"))) {
  problems.push("The build contains an /api folder; the site has no routes of a server.");
}
notes.push(`${TOOLS.length} tools, each with its page: ${TOOLS.length - PRINTED_TOOLS.size} are the work of the engine in the visitor's browser, ${PRINTED_TOOLS.size} is printed by the browser itself`);

// 2. The engine files are the ones of the manifest, within their limits.
for (const [name, entry] of Object.entries(ENGINE_MANIFEST.modules)) {
  const path = join(out, "engine", entry.file);
  if (!existsSync(path)) {
    problems.push(`The engine module ${entry.file} is missing from the build.`);
    continue;
  }
  const bytes = readFileSync(path);
  if (createHash("sha256").update(bytes).digest("hex") !== entry.sha256) {
    problems.push(`The engine module ${entry.file} is not the file of the manifest.`);
  }
  const compressed = brotliCompressSync(bytes, { params: { [zlib.BROTLI_PARAM_QUALITY]: 11, [zlib.BROTLI_PARAM_SIZE_HINT]: bytes.length } }).length;
  if (compressed > entry.budget.limitBrotliBytes) {
    problems.push(`The engine module "${name}" is ${compressed} bytes compressed, above its limit of ${entry.budget.limitBrotliBytes}.`);
  }
  notes.push(`engine module ${name}: ${(compressed / 1_000_000).toFixed(3)} MB compressed (target ${(entry.budget.targetBrotliBytes / 1_000_000).toFixed(3)}, limit ${(entry.budget.limitBrotliBytes / 1_000_000).toFixed(3)})`);
}
// The font files for text outside the Latin alphabet: fetched by name when such text is typed.
for (const [name, entry] of Object.entries(ENGINE_MANIFEST.fonts)) {
  const path = join(out, "engine", entry.file);
  if (!existsSync(path)) {
    problems.push(`The font file ${entry.file} is missing from the build.`);
    continue;
  }
  if (createHash("sha256").update(readFileSync(path)).digest("hex") !== entry.sha256) {
    problems.push(`The font file ${entry.file} is not the file of the manifest.`);
  }
  notes.push(`font ${name}: ${(entry.bytes / 1_000_000).toFixed(2)} MB (${(entry.brotliBytes / 1_000_000).toFixed(2)} MB compressed), fetched only for text that needs it`);
}
const FONT_LICENCES = "FONT-LICENSES.txt";
if (!existsSync(join(out, "engine", FONT_LICENCES))) {
  problems.push(`The licences of the font files (public/engine/${FONT_LICENCES}) are missing from the build; the fonts may only be passed on together with them.`);
}
// The packages from other authors that are compiled into the modules: their licences ask that the texts travel with them.
const PACKAGE_LICENCES = "THIRD-PARTY-LICENSES.txt";
if (!existsSync(join(out, "engine", PACKAGE_LICENCES))) {
  problems.push(`The licences of the packages in the engine modules (public/engine/${PACKAGE_LICENCES}) are missing from the build; npm run build:engine writes them.`);
}
// The two helpers from other authors - Tesseract with its language data, and qpdf: fetched by
// name when a task needs them, and only then (the engine check shows it in a browser).
for (const [name, entry] of Object.entries(ENGINE_MANIFEST.helpers)) {
  const path = join(out, "engine", entry.file);
  if (!existsSync(path)) {
    problems.push(`The helper file ${entry.file} is missing from the build.`);
    continue;
  }
  if (createHash("sha256").update(readFileSync(path)).digest("hex") !== entry.sha256) {
    problems.push(`The helper file ${entry.file} is not the file of the manifest.`);
  }
  notes.push(`helper ${name}: ${(entry.bytes / 1_000_000).toFixed(2)} MB (${(entry.brotliBytes / 1_000_000).toFixed(2)} MB compressed), fetched only by a task that needs it`);
}
const HELPER_LICENCES = "HELPER-LICENSES.txt";
if (!existsSync(join(out, "engine", HELPER_LICENCES))) {
  problems.push(`The licences of the helpers (public/engine/${HELPER_LICENCES}) are missing from the build; the helpers may only be passed on together with them.`);
}
// The Office module and its fonts: by far the largest files of the build, fetched by a task of
// the three tools that convert Office documents and by nothing else (the engine check shows it
// in a browser). They are served as they are - each holds its parts compressed already.
for (const [name, entry] of Object.entries({ module: ENGINE_MANIFEST.office.module, fonts: ENGINE_MANIFEST.office.fonts })) {
  const path = join(out, "engine", entry.file);
  if (!existsSync(path)) {
    problems.push(`The file ${entry.file} of the Office module is missing from the build.`);
    continue;
  }
  const bytes = readFileSync(path);
  if (bytes.length !== entry.bytes || createHash("sha256").update(bytes).digest("hex") !== entry.sha256) {
    problems.push(`The file ${entry.file} of the Office module is not the file of the manifest.`);
  }
  notes.push(`Office ${name}: ${(entry.bytes / 1_000_000).toFixed(2)} MB as it is fetched (${(entry.unpackedBytes / 1_000_000).toFixed(1)} MB unpacked), fetched only by a task that converts an Office document or an e-book`);
}
if (ENGINE_MANIFEST.office.module.bytes > ENGINE_MANIFEST.office.module.budget.limitBytes) {
  problems.push(`The Office module is ${ENGINE_MANIFEST.office.module.bytes} bytes as it is fetched, above its limit of ${ENGINE_MANIFEST.office.module.budget.limitBytes}.`);
}
const OFFICE_LICENCES = "OFFICE-LICENSES.txt";
if (!existsSync(join(out, "engine", OFFICE_LICENCES))) {
  problems.push(`The licences of the packages in the Office module (public/engine/${OFFICE_LICENCES}) are missing from the build; node scripts/build-office.mjs writes them.`);
}
// The site's own licence. It asks that its text travels with every copy of the software, and a
// build is a copy: the terms page links to the text, which is the file LICENSE of the repository.
const OWN_LICENCE = "LICENSE.txt";
if (!existsSync(join(out, OWN_LICENCE))) {
  problems.push(`The licence of the site itself (public/${OWN_LICENCE}) is missing from the build; the terms page links to it.`);
} else if (readFileSync(join(out, OWN_LICENCE), "utf8") !== readFileSync(join(projectRoot, "LICENSE"), "utf8")) {
  problems.push(`public/${OWN_LICENCE} is not the text of LICENSE at the top of the repository; the two have to be the same file.`);
} else {
  notes.push(`the licence of the site itself travels with the build: /${OWN_LICENCE}, the file LICENSE of the repository`);
}
const engineFiles = new Set([
  "manifest.json",
  FONT_LICENCES,
  PACKAGE_LICENCES,
  HELPER_LICENCES,
  OFFICE_LICENCES,
  ENGINE_MANIFEST.office.module.file,
  ENGINE_MANIFEST.office.fonts.file,
  ...Object.values(ENGINE_MANIFEST.modules).map((entry) => entry.file),
  ...Object.values(ENGINE_MANIFEST.fonts).map((entry) => entry.file),
  ...Object.values(ENGINE_MANIFEST.helpers).map((entry) => entry.file),
]);
const strangers = readdirSync(join(out, "engine")).filter((name) => !engineFiles.has(name));
if (strangers.length > 0) {
  problems.push(`out/engine holds files that are not in the manifest: ${strangers.join(", ")}`);
}

// 2b. No page says what was true of the version that had a server: that files are sent, kept
// for a time or deleted. (The pages do say that nothing is uploaded; these are the sentences of
// the other kind.)
for (const page of pages) {
  const text = readFileSync(page, "utf8");
  for (const phrase of ["sends your files to the server", "still uses the server", "is not part of this version", "deleted automatically after", "Delete files now", "files are still uploading", "Uploaded files"]) {
    if (text.toLowerCase().includes(phrase.toLowerCase())) {
      problems.push(`${web(page)} contains “${phrase}”: a sentence of the version that had a server. The site has none, and every tool works on the visitor's device.`);
    }
  }
}

// 3. No address of another origin in what the site runs or shows.
/**
 * Addresses that occur as text in the scripts of the libraries used, and that nothing fetches:
 * names of XML vocabularies, and links inside error messages. Anything not listed here fails the
 * build, so that a new one is looked at by a person.
 */
const KNOWN_TEXTS: Record<string, string> = {
  "www.w3.org": "names of the XML, SVG, MathML and XLink vocabularies (React, PDF.js): identifiers, never fetched",
  "ns.adobe.com": "names of XML vocabularies that PDF.js compares with (forms in PDF files), and the name of one of the two ways an e-book hides the fonts it brings, which the engine compares with",
  "www.idpf.org": "the name of the other way an e-book hides the fonts it brings: the engine compares with it to tell such a book from one that is protected against copying. An identifier, never fetched",
  "www.xfa.org": "names of XML vocabularies that PDF.js compares with (forms in PDF files)",
  "react.dev": "the link inside React's error messages",
  "nextjs.org": "links inside the error messages of Next.js",
  "github.com": "the licence notice of core-js (in the script for old browsers and in PDF.js)",
  "www.apache.org": "the licence notice of PDF.js",
  "example.com": "a placeholder: PDF.js uses it as a base to take addresses apart",
  "foo.bar": "a placeholder base PDF.js uses to take an address apart",
  a: "a placeholder in core-js' test of the browser's URL class",
  x: "a placeholder in core-js' test of the browser's URL class",
  n: "a placeholder base Next.js uses to take a path apart",
  "127.0.0.1": "the engine check: the address its probes try to reach to show that they cannot (nothing listens there)",
  "scripts.sil.org": "the address of the Open Font License, inside the licence text that accompanies the font files",
  "www.typoland.com": "the address in the copyright notice of the font Carlito, inside the licence text that accompanies the font files",
  "schemas.openxmlformats.org":
    "names of the XML vocabularies of Office documents - in the workbook the engine writes for a table of text, in the presentation PDF to PowerPoint writes, in the document EPUB to PDF writes of a book, and in what the engine looks for in a document: identifiers, never fetched",
  "purl.org": "the name of the vocabulary a document's title is written in (Dublin Core), in the presentation PDF to PowerPoint writes and in the document EPUB to PDF writes of a book: an identifier, never fetched",
};
// The site's own address, where it was given when the build was made: the canonical links of its pages.
const ownHost = process.env.APP_URL ? new URL(process.env.APP_URL).host.toLowerCase() : null;
if (ownHost) {
  if (/^(localhost|127\.|\[::1\])/.test(ownHost)) {
    problems.push(`APP_URL names this computer (${ownHost}); a static build would carry links to it. Give the address the site will have, or leave APP_URL unset.`);
  }
  KNOWN_TEXTS[ownHost] = "the address of this site, given as APP_URL when it was built: the canonical links of its pages";
}
const ADDRESS = /\bhttps?:\/\/([a-z0-9.-]+)/gi;
const foreign = new Map<string, Set<string>>();
for (const file of files) {
  const path = web(file);
  // Test data: the sample PDFs contain addresses of their own (names of metadata vocabularies).
  if (path.startsWith("/check-samples/") || !/\.(html|js|mjs|css|txt|json|svg)$/.test(file) || statSync(file).size > 8_000_000) {
    continue;
  }
  // The licence texts of some eighty packages, of the helpers, and of the some 350 packages of
  // the Office module name where each licence and each project can be found. The files are
  // plain text that no page loads and nothing runs.
  if (path === `/engine/${PACKAGE_LICENCES}` || path === `/engine/${HELPER_LICENCES}` || path === `/engine/${OFFICE_LICENCES}`) {
    continue;
  }
  for (const match of readFileSync(file, "utf8").matchAll(ADDRESS)) {
    const host = match[1].toLowerCase().replace(/\.$/, "");
    if (!foreign.has(host)) {
      foreign.set(host, new Set());
    }
    foreign.get(host)?.add(path.startsWith("/pdfjs/") ? "/pdfjs/…" : path.startsWith("/_next/") ? "/_next/…" : path);
  }
}
const unknown = [...foreign.keys()].filter((host) => !(host in KNOWN_TEXTS));
for (const host of unknown) {
  problems.push(`The built files contain an address of another origin: ${host} (in ${[...(foreign.get(host) ?? [])].join(", ")}). If nothing fetches it, list it in scripts/harden-static.ts with the reason.`);
}
notes.push(`addresses of other origins in the built files: ${foreign.size} hosts, all known texts that nothing fetches (${[...foreign.keys()].sort().join(", ")})`);

// 4. Nothing of a server path. The first version of the site sent files to routes under /api and
// asked them for results; that code is gone (docs/21-phase-5-verification.md). A script that
// names one of those routes again fails the build, whatever it would do with it.
const SERVER_ROUTE = /\/api\/(uploads|jobs|inspect|session|health)\b/;
const serverPath = files.filter((file) => /\.(js|mjs|html)$/.test(file) && SERVER_ROUTE.test(readFileSync(file, "utf8"))).map(web);
for (const path of serverPath) {
  problems.push(`${path} names a route of the server of the first version (${SERVER_ROUTE.exec(readFileSync(join(out, path), "utf8"))?.[0]}). The site has no server: nothing may ask for one.`);
}
notes.push("no built script or page names a route of the server of the first version (/api/uploads, /api/jobs, /api/inspect, /api/session, /api/health)");

// 5. The reader of e-books is a script of its own: the script of the engine's worker, which a
// task of every tool fetches, does not hold it (src/engine/jobs.ts). Each is known here by a
// sentence only it says.
const scriptsThatSay = (sentence: string): string[] => files.filter((file) => /\.js$/.test(file) && readFileSync(file, "utf8").includes(sentence)).map(web);
const bookScripts = scriptsThatSay("only the program of the shop it came from can read them");
const workerScripts = scriptsThatSay("cannot be linearized as it is");
{
  if (bookScripts.length !== 1 || workerScripts.length !== 1) {
    problems.push(`The reader of e-books was expected in one script and the engine's worker in one: found ${bookScripts.length} and ${workerScripts.length}.`);
  } else if (bookScripts[0] === workerScripts[0]) {
    problems.push(`The script of the engine's worker (${workerScripts[0]}) holds the reader of e-books: every task would fetch it. It is to be imported when a book is converted (src/engine/jobs.ts).`);
  } else {
    notes.push(`the reader of e-books is a script of its own: ${(statSync(join(out, bookScripts[0])).size / 1000).toFixed(0)} kB, fetched only for a book; the script of the engine's worker has ${(statSync(join(out, workerScripts[0])).size / 1000).toFixed(0)} kB`);
  }
}

writeFileSync(
  join(out, "build-report.json"),
  `${JSON.stringify({ built: new Date().toISOString(), pages: pages.map(web), tools: TOOLS.map((tool) => tool.slug), headerPolicy: HEADER_POLICY, headers: Object.fromEntries(HEADERS), otherOriginsAsText: Object.fromEntries([...foreign.entries()].map(([host, where]) => [host, { why: KNOWN_TEXTS[host] ?? null, where: [...where] }])), notes, problems }, null, 2)}\n`,
);

for (const note of notes) {
  console.log(`[harden-static] ${note}`);
}
if (problems.length > 0) {
  for (const problem of problems) {
    console.error(`[harden-static] PROBLEM: ${problem}`);
  }
  process.exit(1);
}
console.log(`[harden-static] out/ is ready: ${files.length + 3} files`);
