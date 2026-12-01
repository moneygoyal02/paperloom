# Phase 2 - Architecture

The workspace was empty (no existing repository or framework), so the recommended stack is used.

> This document describes the server-side design as it stands after phase 1 of
> `docs/08-local-processing-plan.md`: accounts, plans, billing, API keys and history are gone,
> and every visitor is anonymous. The server itself is transitional - phases 2 to 5 of that plan
> move the processing into the browser and remove it.

## 1. Overview

```
Browser (React 19, PDF.js previews)
   |  1. POST /api/uploads        raw streamed body, one request per file (progress events)
   |  2. POST /api/jobs           { tool, uploads, options }
   |  3. GET  /api/jobs/:id       poll status + progress
   |  4. GET  /api/jobs/:id/files/:n | /download   streamed download (owner only)
   v
Next.js 16 server (Node 22, App Router route handlers)
   |- anonymous visitor cookie, limits, rate limits, validation     src/server/*
   |- SQLite (better-sqlite3, WAL)                                  db/migrations/*.sql
   |- temp storage outside the web root                             DATA_DIR/storage
   |- job queue (DB-backed, priority, bounded concurrency)
   v
Processing engine (one isolated child process per job, time-limited)
   |- Python: PyMuPDF/MuPDF, pikepdf/qpdf, pdf2docx, python-docx, openpyxl, python-pptx, Pillow, pyHanko
   |- LibreOffice headless (Office to PDF), Ghostscript (PDF/A), Tesseract data (OCR) when present
   |- Node: headless Chromium via puppeteer-core (HTML to PDF)
```

## 2. Technology choices

| Concern | Choice | Why |
| --- | --- | --- |
| Web framework | Next.js 16 App Router, React 19, TypeScript 5.9, Tailwind CSS 4 | Recommended stack; server components for content, route handlers for the API |
| Database | SQLite through `better-sqlite3`, plain SQL migrations | Zero-ops for a single node, transactional job claiming, explicit indexes. The data layer is isolated in `src/server/db` so it can be ported to PostgreSQL for multi-node setups |
| Page manipulation, rendering, redaction, text / table extraction | PyMuPDF (MuPDF 1.28) | Fast native engine; true content removal for redaction; repair on open; rendering without Poppler |
| Encryption, permissions, linearization, structural repair | pikepdf (qpdf) | qpdf is the reference implementation for these operations; MuPDF no longer linearizes |
| PDF to Word | pdf2docx, with a python-docx text-flow fallback | Layout-aware conversion with a safe fallback when a document defeats it |
| PDF to Excel / PowerPoint | PyMuPDF table finder + openpyxl; python-pptx | Real cell data; editable text boxes over a text-free page background |
| Office to PDF | LibreOffice headless; built-in converters (mammoth / openpyxl / python-pptx) when it is absent | LibreOffice gives full fidelity; the fallback keeps the tools working everywhere and says so in the result |
| HTML to PDF | Headless Chromium via `puppeteer-core`; MuPDF Story fallback | A real browser engine is the only faithful HTML renderer |
| PDF/A | Ghostscript `pdfwrite` with `-dPDFA` | Re-distils the document with embedded fonts and an output intent. No fallback: without Ghostscript the tool reports that it is unavailable instead of faking conformance |
| Digital signatures | pyHanko (PKCS#12) | Standards-compliant CMS signatures |
| Client previews | PDF.js (`pdfjs-dist`), lazily loaded | Thumbnails, zoom, page navigation, password prompts |
| Drag and drop sorting | dnd-kit | Pointer, touch and keyboard support |

Poppler was evaluated and not adopted: MuPDF covers rendering and extraction with one less
system dependency. `pdf-lib` was evaluated and not adopted for the server because it cannot
redact, render, repair or compress images; using one engine per concern keeps behaviour
consistent.

## 3. Request lifecycle

1. **Upload** - the browser sends each file as the raw request body (`XMLHttpRequest`, so
   progress is reported). The server streams it to disk, enforcing the size limit while
   streaming, sniffs the real type from the first bytes, and stores an `uploads` row owned by the
   visitor cookie.
2. **Job** - the tool slug and options are validated against the tool registry, the
   file-count and size limits are checked, and a `jobs` row is inserted with status
   `queued`. Secrets (passwords) are encrypted at rest and erased when the job ends.
3. **Queue** - a runner claims the job that has waited longest in one transaction, spawns the
   engine, relays progress lines into the row, enforces a timeout and records outputs.
4. **Result** - the browser polls the job. Outputs are streamed with `Content-Disposition:
   attachment`; several outputs can be fetched as one ZIP that is streamed, not buffered.
5. **Expiry** - a janitor deletes uploads and outputs after `FILE_RETENTION_MINUTES` (default
   120). Users can delete immediately. The record of a task (metadata only) is removed a day
   after its files.

The queue runs inside the web server by default (`QUEUE_MODE=inline`). `npm run worker` runs
the same runner as a separate process (`QUEUE_MODE=external`) for heavier deployments.

## 4. Source layout

```
db/migrations/           SQL migrations (applied automatically, or npm run db:migrate)
docs/                    analysis, architecture, deployment, testing, limitations, local-processing plan
engine/pdfengine/        Python engine: one module per tool family, `python -m pdfengine`
engine/tests/            pytest suite (fixtures generated on the fly)
scripts/                 setup, worker and migration scripts
src/lib/                 shared by client and server: tool registry, limits, formatting
src/server/              db, visitor identity, storage, queue, engine runner, security
src/app/                 routes: pages and /api handlers
src/components/          UI: layout, upload, previews, workspaces, options, results
tests/api/               HTTP integration tests (node:test)
tests/ui/                browser smoke tests (puppeteer-core)
```

### Reusable building blocks

- **Tool registry** (`src/lib/tools`) - one declarative entry per tool: copy, category, accepted
  types, file-count rules, workspace type, option fields, engine id. Pages, navigation, option
  forms and server-side validation are all generated from it.
- **Workspaces** - four interaction models cover all 46 tools: file list, page grid
  (select / reorder / rotate / delete), visual editor (overlay elements on rendered pages) and
  specialised panels (forms, compare, HTML source).
- **Upload manager**, **PDF preview**, **options form**, **job runner hook**, **result panel** -
  shared by every tool page.

## 5. Security model

- Uploads and results live outside the web root under random 128-bit ids; filenames supplied by
  users are never used as paths.
- Every upload and job is bound to its owner, an anonymous HttpOnly visitor cookie. Downloads
  check ownership, set `nosniff`, `no-store` and `attachment`.
- File types are verified from content (magic bytes / container inspection), not from the
  extension or the browser's MIME type.
- Size limits are enforced while streaming; file-count limits per task.
- Rate limiting per client and route class, kept in memory: client addresses are not stored.
- There are no accounts and no personal data. The only cookie is the visitor identifier:
  HttpOnly, SameSite=Lax, Secure behind HTTPS, seven days. State-changing requests are
  origin-checked.
- The engine runs in a separate process with a timeout and without shell interpolation.
  LibreOffice runs with a throwaway profile; HTML to PDF blocks private and loopback addresses
  (SSRF) for the page and its sub-resources.
- Security headers (CSP, frame denial, referrer policy, HSTS when HTTPS) are set globally.

## 6. Limits

`src/lib/limits.ts` defines one set of limits - file size, Office file size, files per task and
files per batch - that applies to every visitor. Each can be changed with a `MAX_*` environment
variable (`docs/04-deployment.md`). There are no accounts, plans, daily quotas or payments, and
the website's own HTTP routes (`/api/session`, `/api/uploads`, `/api/jobs`, `/api/inspect`,
`/api/health`) are internal: they are not a public API and disappear with the server.

## 7. Performance

Streaming uploads and downloads, per-job processes (memory is returned to the OS after each
job), lazy loading of PDF.js and the editors, lazy thumbnail rendering with an intersection
observer, static generation of all marketing and tool pages, an indexed queue and bounded
worker concurrency.

## 8. Decisions that came out of testing

The first design above was changed in these places after the test suites showed a problem.
The tests behind each item are listed in `docs/05-testing.md`.

| Area | Problem found | What the design does now |
| --- | --- | --- |
| Production entry point | Rate limits need the real client address, and a forwarded-address header can be forged | `server.mjs` starts Next.js itself and overwrites `X-Forwarded-For` with the socket address unless `TRUST_PROXY` says a proxy is in front; `TRUSTED_PROXY_HOPS` picks the entry written by the outermost trusted proxy (`src/server/http.ts`). `npm start` runs this file |
| Visitor identity | Several files uploaded at once by a new visitor each received a different owner cookie, so the task could not see all of them | `POST /api/session` issues the cookie once; the upload manager awaits it before the first upload |
| Previews | The current PDF.js build uses language features that browsers only a few versions old lack, and the page's Content-Security-Policy blocked its worker data | The legacy PDF.js build and worker are shipped (`scripts/copy-pdf-worker.mjs`); `connect-src` allows `blob:` |
| Downloads | The site-wide policy header replaced the stricter one meant for downloads | `next.config.ts` has explicit header rules for download routes: sandboxed, `nosniff`, `no-store`, attachment |
| Converters on Windows | LibreOffice failed silently when its profile directory sat below a long task path (path length limit), so conversions fell back to the basic converter without anyone noticing | LibreOffice and Chromium get a profile on a short temporary path (`Job.short_scratch()`), removed afterwards and swept by the janitor; every fallback is logged with its reason |
| LibreOffice | Documents can carry macros and links to external content | A generated profile disables macros and external links for every conversion |
| SSRF guard | An IPv4 address written as IPv6 in hexadecimal (`::ffff:7f00:1`) passed as public | Addresses are parsed to bytes and classified numerically, including mapped, compatible, 6to4, NAT64 and Teredo forms (`src/server/net-guard.ts`) |
| Styling | Two utility classes for the same property on one element are resolved by stylesheet order, not by the order written, which broke the phone header | Class lists are merged with `tailwind-merge` in `src/lib/cn.ts` |
| Editor state | Fast typing made the page grid and the workspace update each other until React stopped with "Maximum update depth exceeded" | Views report their state through a ref plus a transition; submitting reads the ref |
| Compression | Saving a PDF stores a new random identifier whose length varies by a byte or two, so compressing an already compressed file was sometimes reported as "smaller" | A result counts as smaller only above a noise floor (64 bytes and 0.1 %); below it the tool says nothing can be gained |
| Office batches | Every file of a task started LibreOffice with a new profile, and building the profile is most of the start-up time | The files of one task share a profile (`_OfficeProfile` in `engine/pdfengine/to_pdf.py`); it is still private to the task, removed afterwards, and replaced after a failed run |
| Page views on phones | The editor and the crop view measured their width once, before the page area was rendered, and so never fitted the screen; the editor toolbar scrolled sideways and hid controls | `useFitWidth` (`src/components/pdf/use-fit-width.ts`) measures through a ref callback when the area appears and on every resize; the editor toolbar wraps at every width |
| Number fields | Fields bound directly to a clamped value fought the person typing ("24" became "44"; a page number could not be cleared) | `DraftNumberInput` (`src/components/draft-number-input.tsx`) keeps the typed text apart from the value |
| Reading text | Pages often store fi, fl, ff, ffi, ffl as one ligature character; MuPDF passes them through, so a search or redaction of “office” missed the word | Every search and extraction in the engine expands ligatures (`SEARCH_FLAGS`, `reading_flags` in `engine/pdfengine/core.py`); redaction gives each letter of a ligature the box of the whole glyph |
| Installation | With a lock file, npm compiled the database driver despite its bundled binaries, which fails without a C++ toolchain | Install scripts are off in `.npmrc`; `npm run dev` and `npm run build` copy the PDF.js files instead of a postinstall step |
| Development from another device | Next.js gives its hot-reload connection only to pages on localhost, so a page opened from a phone through the computer's network address loaded but never became interactive | `next.config.ts` allows the computer's own addresses and name in development, plus the hosts in `DEV_ALLOWED_ORIGINS` |
| Dropping files | The upload box and the page-wide handler both added dropped files | Only the page-wide handler in `src/components/tool/tool-workspace.tsx` takes drops; the box shows that it is a target |
