# Phase 2 - Architecture

The workspace was empty (no existing repository or framework), so the recommended stack is used.

> Sections 1 to 8 describe the server-side design as it stands after phase 1 of
> `docs/08-local-processing-plan.md`: accounts, plans, billing, API keys and history are gone,
> and every visitor is anonymous. The server is transitional - phases 2 to 5 of that plan move
> the processing into the browser and remove it. Since phase 2, sixteen tools run in the browser
> and no longer use the server, since the first step of phase 3 nineteen, since its second step
> twenty-nine, and since its third thirty-five; that path is described in section 9. Since the
> first step of phase 4 three more - Word, Excel and PowerPoint to PDF - are converted in the
> browser by a module of other authors (section 9.10): thirty-eight. Its second step moved
> Linearize PDF, PDF to PowerPoint, HTML to PDF and Sign PDF and took PDF to Word, PDF to Excel
> and PDF to PDF/A out of the application (section 9.11): forty-two of forty-three. Its third
> step moved the last one, EPUB to PDF (section 9.12). No tool uses the design of sections 1
> to 8 any more: the server path is kept only as the yardstick of the tests, until phase 5.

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
local-engine/            Rust workspace of the local engine (section 9)
public/engine/           its built modules and font files, with a manifest and the licences
scripts/                 setup, worker and migration scripts; build and checks of the local engine
src/lib/                 shared by client and server: tool registry, limits, formatting
src/engine/              the local engine in the page: client, worker pool, worker, limits
src/server/              db, visitor identity, storage, queue, engine runner, security
src/app/                 routes: pages and /api handlers
src/components/          UI: layout, upload, previews, workspaces, options, results
tests/api/               HTTP integration tests (node:test)
tests/engine/            tests of the local engine without a browser, and its reference results
tests/ui/                browser smoke tests (puppeteer-core) and the walk through the local tools
```

### Reusable building blocks

- **Tool registry** (`src/lib/tools`) - one declarative entry per tool: copy, category, accepted
  types, file-count rules, workspace type, option fields, engine id. Pages, navigation, option
  forms and server-side validation are all generated from it.
- **Workspaces** - four interaction models cover all 43 tools: file list, page grid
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

## 9. The local engine (phases 2 and 3 of the local-processing plan)

Forty-two of the 43 tools no longer use anything of sections 1 to 7: they run in the
visitor's browser - thirty-eight on the engine this section describes, with qpdf for one of
them, Word, Excel and PowerPoint to PDF on a converter of other authors that is fetched for them
(section 9.10), and HTML to PDF on the print of the browser itself (section 9.11).
This section describes that path as it is built. The plans behind it are
`docs/09-phase-2-plan.md` and `docs/12-phase-3-plan.md`; what was measured is in
`docs/10-phase-2-verification.md` (the foundation, step 2a), `docs/11-phase-2b-verification.md`
(the 16 tools of phase 2, step 2b), `docs/13-phase-3a-verification.md` (pages as pictures and
as text, step 3a), `docs/14-phase-3b-verification.md` (the editor, forms and Flatten, step
3b), `docs/15-phase-3c-verification.md` (redaction, comparison, smaller files, web pages,
text as pages and the two borrowed programs, step 3c) and `docs/16-two-faults-closed.md` (two
older faults closed before phase 4, section 9.9).

### 9.1 Overview

```
Tool page (React)                                  src/components/tool/*
   |  the registry says where a tool runs          src/lib/tools/registry.ts  (execution: "local" | "server")
   |
   |-- server tools: sections 1 to 7, unchanged
   |
   `-- local tools
        |  File objects, options, passwords        nothing is uploaded; files are checked by content in the page
        v
   Engine client and worker pool (page)            src/engine/client.ts, pool.ts, limits.ts
        |  small messages; File and Blob objects are handed over, not copied
        v
   Engine worker (one job at a time)               src/engine/worker.ts, jobs.ts, assets.ts, zip.ts
        |  fetches a module when a job first needs it, checks its checksum, runs the job,
        |  collects each result as a Blob while it is written
        v
   WebAssembly modules, built from Rust            local-engine/  ->  public/engine/<module>-<checksum>.wasm
        core      the 16 tools of phase 2          fetched with the first task of one of these tools
        edit      the core, and the tools that     fetched INSTEAD of the core by a task of the editor, the
                  put something on pages           form filler, Flatten PDF or TXT to PDF, and by the
                                                   question about a form
        render    the core, those tools, and a     fetched INSTEAD of either by a task that has to see pages
                  renderer: pages as pictures,     (PDF to JPG, PDF to PNG, PDF to TXT, PDF to HTML, automatic
                  their text; and the tools that   cropping, marks that follow the text, pages flattened to
                  work with what a page shows      pictures, Compress, Optimize, Compare, Redact, the eraser)
        images    PNG, WebP, GIF, BMP, TIFF        fetched with the first picture that is not a JPEG
        fonts     cuts a font down to used glyphs  fetched with the first text outside the Latin alphabet,
                                                   together with the font file that has the characters
        brotli    decoder for Brotli streams       fetched with the first file whose streams need it
        saslprep  Unicode rules for passwords      fetched with the first password beyond plain ASCII
   Two programs from other authors (helpers)       public/engine/<helper>-<checksum>.wasm, .traineddata
        qpdf      arranges a PDF for fast web view fetched with the first file that Optimize PDF is to arrange
        tesseract reads the text of a picture      fetched, with what it has learned about English, with the
                                                   first page without text of its own that PDF to TXT reads
```

The same Rust code is also built as a native program (`local-engine/crates/cli`). It takes the
job format of the Python engine, so the existing engine tests run against it unchanged
(`PAPERLOOM_ENGINE=rust`), and its results are the reference the WebAssembly build is compared
with, byte for byte (`tests/engine/reference/`).

### 9.2 The Rust workspace

```
local-engine/crates/
  core             the engine: no browser, file-system or network code
  wasm             the browser interface of the core (wasm-bindgen)
  edit             the tools that put something on pages: the editor, forms, Flatten (section 9.7)
  wasm-edit        the browser interface of core and edit together - the same interface as `wasm`
  render           the tools that have to see a page: drawing, reading text (section 9.6), and since
                   step 3c taking content out of a page, comparing, making smaller, web pages (section 9.8)
  pixels           work on pixels that several tools share: the JPEG writer, scaling, laying two pages
                   over each other
  wasm-render      the browser interface of core, edit and render together - the same interface again
  images           picture decoders, a module of its own
  fonts            font reader and subsetter, a module of its own
  brotli           the Brotli decoder, a module of its own
  saslprep         password preparation with its Unicode tables, a module of its own
  brotli-shim      stand-in for the crate brotli-decompressor (below)
  stringprep-shim  stand-in for the crate stringprep (below)
  cli              the native runner for tests and for the reference
```

Inside the core (`crates/core/src`):

| Part | Files | What it does |
| --- | --- | --- |
| A job from first file to last result | `session.rs`, `tools.rs`, `kept.rs` | Every tool is driven the same way: files are added one at a time, and after each file the results that are due are written straight to a receiver. A tool that makes one result per file therefore never holds more than the file it is working on, and a result is never held at all |
| Reading and writing PDF | `pdf.rs`, `pages.rs`, `outline.rs`, `trailer.rs` | Opening with the answers a visitor needs (password required, wrong password, not a PDF, damaged); page selection and page copies; bookmarks; and the repair of one thing the PDF library cannot read (below) |
| Protection | `crypt.rs`, `seal.rs`, `protect.rs`, `unlock.rs` | The standard security handler (AES-256 revision 6, AES-128 revision 4) and a writer of its own for protected files: streams are encrypted while they are written. Large streams can be left to the browser's own AES; both routes give the same bytes |
| The tools | `merge.rs`, `split.rs`, `select.rs`, `rotate.rs`, `stamp.rs`, `text.rs`, `metrics.rs`, `crop.rs`, `repair.rs`, `metadata.rs`, `images.rs` | One module per tool family. Options are read with the rules and messages of the Python engine (`options.rs`) |
| Surroundings | `host.rs`, `alloc.rs`, `error.rs`, `value.rs` | Random bytes and progress are passed in, so that a seeded job gives the same file everywhere; an allocator that counts and refuses beyond the limit of the task; errors as a code and a sentence |

Three decisions that shape the rest:

- **Results are streamed.** The engine never holds an output file. In the browser the worker
  collects the pieces into a `Blob`; a merge of 386 MB of input takes 399 MB of WebAssembly
  memory (it was 784 MB in step 2a, when the result was built inside the engine).
- **What a job keeps between files lives in one list of bytes** (`kept.rs`): result names, facts,
  notes. A small string allocated while a file is in memory stays behind when the file is let
  go, as an island in the middle of what is free - and WebAssembly memory only grows. Ten files
  of 8 to 32 MB in one task took 104 MB before this and take 70 MB with it; the largest of them
  alone takes 68 MB.
- **Two crates of the PDF library's dependency tree are replaced by stand-ins**
  (`[patch.crates-io]` in `local-engine/Cargo.toml`), so that what few files need is not part of
  the module every visitor fetches. `brotli-decompressor` (49 kB compressed) is replaced by a
  stand-in that hands the data to a decoder registered at run time; `stringprep` (its Unicode
  tables are 58 kB compressed) by one that passes plain passwords and has the real
  implementation only where the feature `full` asks for it. When a job meets a Brotli stream or
  a password beyond plain ASCII without the module, the engine says so, the worker fetches the
  module and runs the job again.

One thing the PDF library cannot read is repaired before a file reaches it. A PDF names the
description of its protection in its trailer; most programs write that description as an object
of its own, MuPDF writes it into the trailer itself. Both are allowed, the library reads only
the first form. `trailer.rs` brings such a file into the first form - in place, without a copy
of the file - before it is opened. Found in step 2b by a browser test with files MuPDF had
written (`docs/11-phase-2b-verification.md`, section 7).

### 9.3 Text on pages

Page numbers and text watermarks in the Latin alphabet are drawn with the fonts every PDF reader
has built in; nothing is added to the file, and the character widths are a table in the core
(`metrics.rs`, generated by `scripts/make-font-metrics.py`). Any other character needs a font in
the file. The worker then fetches the fonts module and one of five font files
(`public/engine/*.ttf`: Noto Sans in four styles for Greek and Cyrillic, Droid Sans Fallback for
Chinese, Japanese and Korean), the module cuts the file down to the glyphs that are used
(`crates/fonts`, with a reader of its own for the font tables and the crate `subsetter` for the
cut), and the core embeds the result. The font files are unchanged copies with their licences
next to them (`public/engine/FONT-LICENSES.txt`).

### 9.4 The page side

- `src/lib/tools/registry.ts` gives every tool the field `execution`. Forty-two tools are
  `local`, and no choice of any of them needs the server: the mark for such a choice
  (`needsServer`) went with step 3c, when the recognition of scanned text and the eraser of
  Edit PDF became local.
- `src/engine/protocol.ts` says which module runs a job (`engineKindOf`): the one that draws
  pages for the three tools of step 3a, for Crop PDF when it has to find the margins itself,
  for the jobs of step 3b that have to see the pages (`needsPages`: a mark that follows
  the text, pages flattened to pictures, an eraser among the elements), and for five tools of
  step 3c and the question where a text stands; the module of the tools that put something on
  pages for every other job of theirs and for TXT to PDF; the core for everything else.
- `src/engine/helpers.ts` starts the two programs from other authors inside the worker
  (section 9.8), and `src/engine/worker.ts` fetches them when a job turns out to need them.
- `src/components/tool/use-uploads.ts`, `use-job.ts`, `result-panel.tsx` and
  `tool-workspace.tsx` choose between the engine client and the server path by that field. For a
  local tool a chosen file is checked by content in the page (`src/lib/sniff-content.ts`, the
  rules of the server) and is ready at once; the task runs in the worker; the result is an
  address of this tab (`blob:`) and several results become a ZIP archive in the worker.
- `src/engine/limits.ts` estimates the memory a task will take from the tool, the sizes of its
  files, for a task that draws pages the resolution asked for, and from what else the page
  knows: the pixels of the pictures a visitor placed, and the number of pages where pages become
  pictures. It puts the device into a class with a budget. Up to half of the budget the task
  runs, up to the whole budget the visitor is asked first, above it the task is refused before it
  starts; the limit of the device is shown next to the file list. The engine's own limit is the
  second guard.
- `src/lib/build-texts.ts` holds every sentence that differs between the two builds, so that no
  page of a static build speaks of a server and no page of a server build promises that nothing
  is uploaded by a tool that uploads.

### 9.5 Two builds

| Build | Command | Contains |
| --- | --- | --- |
| Development and server | `npm run dev`, `npm run build` | All 43 tools, each on the device and marked so on its page. The routes of the server are part of the build and no page calls them (since step 4c of phase 4) |
| Static | `npm run build:static` | The same 43 tools, as files for any static host. `scripts/harden-static.ts` writes the Content-Security-Policy of every page, the lock-down script and the header files, and fails the build if a server tool, a server text, an address of another origin or an engine file outside the manifest is in it |

The engine modules are committed under names that carry their checksums, with a manifest
(`public/engine/manifest.json`), so installing and building need no Rust toolchain.
`npm run build:engine` builds them again, checks their size budgets and writes
`public/engine/THIRD-PARTY-LICENSES.txt`, the licences of the packages that are compiled into
them. The files of the two helpers are committed the same way; `npm run build:helpers` copies
them out of their npm packages again, and `npm run check:helpers` fails when a package gives
another file than the one that was reviewed.

### 9.6 Seeing pages (phase 3, step 3a)

```
local-engine/crates/render/src
  doc.rs        a file opened twice: by the core, which knows passwords and repairs and gives the
                answers a visitor gets, and by the renderer, which reads the same bytes - or, for a
                file that was protected or repaired, the document as the core has it
  draw.rs       a page as pixels; one canvas for all pages of a job
  encode.rs     pixels as a PNG file; jpeg.rs: as a JPEG file
  to_images.rs  PDF to JPG, PDF to PNG: pages as pictures, or the pictures a file holds
  text.rs       the text of a page: glyphs to lines to blocks, in two orders; forms.rs: Arabic letters
                from the shapes a PDF stores them as
  to_text.rs    PDF to TXT
  crop_auto.rs  Crop PDF, margins found by looking at the pages
```

- **The renderer is the crate `hayro`**, in one fixed version, used as it is. What it draws and
  the text it reports were compared with MuPDF on a set of files from five other programs before
  anything was built on it, and at the end of the step on one more page, put together by hand,
  with pictures in the encodings of scanners; `docs/12-phase-3-plan.md`, section 3.2, has the
  thresholds, and `docs/13-phase-3a-verification.md` the results. MuPDF is a development tool
  here, run from outside; nothing of it ships.
- **The module holds the core.** A tool that reads a page with the renderer and writes a PDF with
  the core needs both in one memory, so `wasm-render` is built from both crates and offers the
  interface of `wasm`. A job fetches one of the two modules.
- **What cannot be drawn is said.** The renderer leaves out what it cannot read - a font, a
  picture - and goes on. `doc.rs` listens to what it leaves out; the result of the job carries a
  note that names the file and what is missing, and automatic cropping refuses a file it could
  not see completely.
- **Pictures are the one result that the native build does not give byte for byte**, because it
  draws with other instructions of the processor. `docs/12-phase-3-plan.md`, section 3.6, says
  how the reference handles that.
- **Memory** is what this module is built around: one canvas, results that leave as they are
  made, a renderer that is made to forget, a limit of 40 million pixels for a picture, and a
  look at the size of a page before it is drawn (`docs/12-phase-3-plan.md`, section 3.5).
- **JPEG files are written by the engine itself** (`jpeg.rs`), because the encoders at hand keep
  a picture two more times while they write it.

### 9.7 Putting something on pages (phase 3, step 3b)

```
local-engine/crates/edit/src
  elements.rs     what a visitor placed, read with the rules and messages of the server engine
  paint.rs        what a page draws: text in lines, shapes, the head of an arrow, opacity
  letters.rs      text in several faces in one job; the fonts of other scripts (section 9.3)
  annotations.rs  remarks - notes, comments, marks, outlines, lines, drawings - each with a
                  picture of itself; and such a picture for a remark of another program
  marks.rs        the lines of text under a box, and the places of a phrase; the question
                  "what are the lines of this page" is asked of whoever can read a page
  place.rs        the eight tools of the editor
  forms.rs        the fields of a form: read, described for the page, filled, drawn
  bake.rs         remarks and fields made part of the page: Flatten PDF
  inline.rs       a picture that comes inside a task: taken out, handed in beside it
local-engine/crates/render/src
  marks.rs          the answer to that question, with the text reader of step 3a
  flatten_images.rs every page as a picture of itself
```

- **A module of their own.** These tools are 52 kB of compressed code, and the core was 2.7 kB
  below its target. `wasm-edit` is built from the core and `edit` and offers the interface of
  `wasm`; the core module itself is unchanged, byte for byte. A job fetches one of three
  modules.
- **Nothing here knows what a page looks like.** Two jobs need that - a mark that follows the
  lines of the text, and a page that becomes a picture - and they run in the module that draws,
  which holds these tools. `edit` asks through a trait (`marks::Reader`), and `render` answers.
  The page and the engine decide which module a job needs by the same rule; a job that reaches
  the wrong one is refused with a sentence.
- **Every remark and every field gets a picture of itself.** A reader that shows no remarks, or
  fills no forms, shows them all the same; and Flatten PDF has something to make part of the
  page. Where another program left the picture out, `annotations.rs` and `forms.rs` make one.
- **The eraser is not here.** It takes content out of a page, which is the work of Redact PDF
  and needs its proof (`docs/12-phase-3-plan.md`, section 6.3). A job with such an element runs
  in the module that draws (section 9.8); this module answers it with a sentence.
- **Pictures.** A JPEG goes into the file as it is. Any other picture is unpacked by the
  pictures module and packed again; that module holds a picture once while it does so
  (`crates/images`: packed from where the pixels are, in pieces, into pieces), and refuses one
  with more pixels than the device can unpack.

### 9.8 Taking content out, comparing, making smaller - and two borrowed programs (phase 3, step 3c)

```
local-engine/crates/render/src
  lex.rs        the instructions of a page, read with the place of every byte: what is not changed
                is written back as the bytes it was
  content.rs    a small machine that follows those instructions: where every letter of every font
                lands, which picture and which drawing an instruction paints
  redact.rs     Redact PDF, and the eraser of an editor: what lies under a mark is taken out of the
                instructions; pictures are cut; then every changed page is read again as its proof
  find.rs       where a phrase stands, and what looks like an address or a number (pattern.rs: a
                small matcher for those patterns) - the question the redaction page asks
  compare.rs    Compare PDF: the text of both files, their differences (diff.rs), a report whose
                sheets show the pages of both - or the pages laid over each other as pictures
  compress.rs   Compress PDF and Optimize PDF: pictures scaled and packed again, loose streams
                packed, what is unused or there twice left out
  to_html.rs    PDF to HTML: text in its place or as text that flows, pictures inside the page
  ocr.rs        a page without text, drawn for a reader of pictures that the surroundings give
local-engine/crates/pixels/src
  jpeg.rs, scale.rs, overlay.rs   the JPEG writer of step 3a, scaling, two pages over each other
local-engine/crates/edit/src
  txt.rs        TXT to PDF: text in three encodings, laid out with the writer of section 9.7
src/engine
  helpers.ts    Tesseract and qpdf, started inside the worker from the bytes it fetched
  generated/    their JavaScript sides, cut down (scripts/vendor-helpers.mjs)
```

- **Redaction removes, and then proves.** The tool reads the instructions of a page with a reader
  of its own that keeps the place of every byte, so that it can write a page again without the
  letters a mark takes and with every other byte as it was. Then it does not trust itself: each
  changed page is read again from the file as it will be written, by the renderer of section 9.6,
  which shares no code with what took the letters out. No letter may be left under a mark, what
  was searched for may not be found, every other letter has to be where it was, and drawn small
  the page has to look as before outside the marks. A page that fails becomes a picture of
  itself with the marks in its pixels, and the result says so; a file in which nothing could be
  proven is refused. The eraser of Edit PDF is this tool with another colour.
- **Compare gives its report the pages themselves.** The pages of both files are taken into the
  report as they are and drawn side by side with the marks over them; only the comparison by
  the look draws pictures.
- **The work on pixels is a crate of its own** (`pixels`), with full optimisation, while the
  tools around it are built for size like the core: that is how the module stays within its
  target of 1.6 MB with six tools more in it.
- **Two things are left to programs that exist and are good at them** (`docs/08-local-processing-plan.md`,
  decision D2): Tesseract reads the text of a picture, qpdf arranges a PDF for fast web view.
  They are C++ programs that two npm packages provide compiled to WebAssembly. The engine does
  not hold them and does not know them: it draws a page and asks its surroundings for a reader
  (`ocr.rs`), and it writes a file that the worker then hands to qpdf. A job that turns out to
  need a helper says so, the worker fetches it and runs the job again - as it does for fonts.
  So a visitor who never asks for either never fetches it.
- **The helpers are pinned and cut down.** `scripts/engine-helpers.mjs` holds the checksum of
  every file that is taken from the two packages; `scripts/vendor-helpers.mjs` copies the
  WebAssembly files and the language data unchanged, under names that carry their checksums,
  and writes their JavaScript sides without anything that could fetch a file, start a worker,
  read from the computer or make code from text. The worker fetches a helper like a module -
  with its checksum, under the policy of the page - and starts it from the bytes. The native
  program of the engine is given the same WebAssembly files, run by Node, when the reference is
  made (`scripts/engine-helper.mjs`), so that a helper is the same program everywhere.
- **Memory** is reckoned per tool from what was measured (`src/engine/limits.ts`,
  `docs/15-phase-3c-verification.md`, section 5.7): a redaction holds the file twice and the
  pictures it cut until the file is written; a web page holds its pages as texts of their own
  and is put together once, at exactly its size; the reader of scanned pages has a memory of
  its own beside the engine's.

### 9.9 What travels with pages, and what a reader has to draw (between phases 3 and 4)

```
local-engine/crates/core/src
  pages.rs      layers_of: what a document says about its layers; copy_pages brings it along
                when a copied page uses a layer
  merge.rs      Stated: what the catalog of a file said before the file was taken into another
                document - the fields of its form, its layers; join_layers makes one statement of
                the layers of several files
local-engine/crates/edit/src
  looks.rs      lend: every field and remark of a file that brings no picture of itself is given
                the one this engine draws; take_back puts the file back as it came
  forms.rs, annotations.rs   the pictures themselves, as Flatten PDF and Fill PDF forms write them
src/engine
  languages.ts  the languages the reader of scanned pages can be given: a list of the build
```

- **Some of what a page shows is said once for the whole file.** Which layers a reader shows
  stands in the catalog, like the fields of a form. A tool that builds a document from the pages
  of another builds a catalog of its own, so each such statement has to be carried over by name:
  the fields since step 2b, the layers since this step (`Stated`). Tools that change a file in
  place - Remove pages, Extract pages into one file, Organize PDF within one file - keep the
  catalog and never had the fault.
- **The renderer draws the picture an annotation brings and nothing else.** That is a strength
  where a file brings its pictures - most do - and was a gap where a file leaves them to its
  reader. The gap is closed before the renderer, not in it: when a file is opened for a tool
  that sees pages, the writer of section 9.7 lends the missing pictures, the renderer is given
  the document with them, and they are taken back - so a tool that looks at pages and then writes
  the file writes it as it came. The pictures whose look is a reader's own choice - a note, a
  stamp, a typed comment - are drawn for the reading only, by code that is not part of the
  module of section 9.7: Flatten PDF does not write a choice of its own into a file.
- **The proof of a redaction is given the same pictures on both sides**, or a page with such a
  field would differ from itself and fail.
- **The languages of the text recognition are data, not code.** `scripts/engine-helpers.mjs`
  lists the files of language data; `npm run build:helpers` records them in the manifest; the
  page, the worker and the checks of a build follow the manifest. The engine never sees a
  language: it draws a page for whatever reader its surroundings give it (`ocr.rs`). The build
  ships English, by decision; `docs/04-deployment.md`, section 8, says how a language is added.

### 9.10 Converting Office documents (phase 4, step 4a)

Word to PDF, Excel to PDF and PowerPoint to PDF are the one place where the work is not the engine's. A converter of another author (`office2pdf` 0.11.1) reads the document and writes it for a typesetter (Typst 0.15), which lays it out and writes the PDF: some 350 packages, in a module of its own that only a task of these three tools fetches. The plan and its measures are `docs/17-phase-4-plan.md`; what was built and found is `docs/18-phase-4a-verification.md`.

```
local-engine/office/          a Rust workspace of its own - nothing of it is in the engine's modules
  src/lib.rs                  the interface: fonts in, a document in, a PDF and remarks out
  src/alloc.rs                counts what the module is asked for: a limit, the most it held, a sign of life
  patches/                    corrections carried on top of two published crates, as exact
                              replacements of text with the checksum of the file before and after
  advisories.json             what the database of known faults says of its packages, looked at one by one
src/engine/
  package.ts                  what a document is and holds, read from its archive without the module
  csv.ts                      a table of text, read and written as a workbook of text
  office.ts                   the task: look into the document, refuse what cannot be converted or
                              cannot fit, fetch the module, convert, put the remarks into words
scripts/
  build-office.mjs            unpack the crates, apply the corrections, build, publish
  office-files.mjs            the two published files: parts, each compressed with Brotli
```

- **The module is built apart and published as data.** It is 46 MB; compressed whole it would have to be unpacked whole. It is published in three parts of 16 MiB, each compressed with Brotli, in one file (`office-<checksum>.bin`, 12.8 MB), and the engine's own Brotli decoder unpacks each part straight into its place - the browser's `DecompressionStream` does not know Brotli everywhere. The twenty fonts travel the same way in a second file.
- **Nothing of a document is trusted to the converter that the engine can find out first.** The archive is read by the engine: the kind of document, the checksum of every part, what it holds. So the tools can refuse an old format, a password, a damaged part and a document that cannot fit before the 16 MB are fetched, and the same reading answers the page when a file is chosen (`describe-document`).
- **Memory has two guards**: the estimate from what a document holds (`limits.ts`), asked before the task starts, and the module's own count, which ends a conversion that takes more than the task was given. A worker whose module has grown is let go by the rule that holds for every worker.
- **What the converter cannot do is said, not hidden.** Its remarks are put into the words of the application; a slide it had to leave out ends the task; a Word document that places shapes or text boxes on its pages is told so before and after (`placed`).
- **The corrections are not a fork.** A crate is taken as it was published - its archive has to hash to what `patches.json` records - and every correction replaces a text that must stand in a file exactly once. A new version of a crate does not get an old correction silently: the build fails where one no longer fits.

### 9.11 The tools around what exists (phase 4, step 4b)

Four tools moved to the device, and each does its work somewhere else. The plan is `docs/17-phase-4-plan.md`, section 6; what was built, and where it departs from the plan, is `docs/19-phase-4b-verification.md`.

```
src/engine/
  web-view.ts                 Linearize PDF: the file as it came through qpdf, and what the result
                              says of itself - no module of the engine
  slides.ts                   PDF to PowerPoint: pages drawn by the module that draws, put into a
                              presentation by the worker (zip.ts, buildPackage)
  sign.ts                     Sign PDF without a certificate is a job of the editor; what the page
                              asks of a file before it signs
src/lib/html-print.ts         HTML to PDF: the document for the frame - what is taken out of it,
                              the policy it begins with, the rules for the paper
src/components/tool/html-source.tsx   the frame, and the button that asks the browser to print it
local-engine/crates/sign/     the digital signature
  der.rs                      the notation certificates and signatures are written in, read and written
  protection.rs, pkcs12.rs    a certificate file: the ways it is protected, and what it holds
  x509.rs, keys.rs            a certificate; RSA and the curves P-256 and P-384
  cms.rs                      the signed message a PDF reader expects
  field.rs, update.rs         the field of a signature, and the addition to a file that holds it
  untouched.rs                a file as it came, where the engine read it through a changed copy
local-engine/crates/wasm-sign/   the module `sign`: the core, the tools that put something on
                              pages, and the signing
```

- **Four modules run tasks now, and a task still fetches at most one.** A task that brings a certificate fetches `sign` (0.46 MB) instead of the module of the editor; it holds that module, because a signature may come with a mark on a page. A task of Sign PDF without a certificate is a task of the editor and fetches what Add signatures fetches. Linearize PDF fetches qpdf and nothing of the engine; HTML to PDF fetches nothing at all.
- **A signature is an addition to a file, not a new file.** `update.rs` writes what a signature needs - its field, the entry of the form, the page that lists it - behind the bytes that are there, in the manner the file itself uses for its table of objects, and encrypts its strings as the file encrypts its own. So a signature that was there stays valid, and the result of a certificate alone begins with the file that came. Only where something is placed on the pages, or a file had to be repaired, is the file written anew first.
- **HTML to PDF has no task.** The browser prints a frame; the page makes the document for it and never holds a PDF. What keeps the document to itself is described where it is made (`src/lib/html-print.ts`): what is taken out, the policy the document begins with, and the frame without rights. For the styles written into a document to be allowed inside a frame at all, the response header allows them and every other page forbids them for itself (`FOR_A_FRAMED_DOCUMENT`, `scripts/harden-static.ts`).
- **The registry knows three more kinds of tool** (`src/lib/tools/registry.ts`): `PRINTED_TOOLS`, whose result the browser writes; `WORKER_TOOLS` (`src/engine/protocol.ts`), whose files the worker makes itself and for which the reference has no native program to agree with; and `REMOVED_TOOLS`, which have no page, and which a static build is checked not to hold.

### 9.12 An e-book as a document (phase 4, step 4c)

EPUB to PDF is the one tool whose input has no pages. It does not typeset: the application has a
typesetter, inside the Office module, and the tool uses it. `src/engine/book.ts` reads the book -
the archive (`openArchive`, `package.ts`), the list of its parts, the chapters in their order -
with a reader of web pages of its own (`markup.ts`: a worker has none, and chapters are not
always well formed) and a reader of the part of style sheets that a typeset page can show
(`book-styles.ts`). `src/engine/word.ts` writes what was read as a Word document: paragraphs,
headings by their rank, lists whose signs are text, tables, pictures. The module converts that
document as it converts any other; it is the module of step 4a, unchanged.

| What | Where | Why so |
| --- | --- | --- |
| Headings as bookmarks | a paragraph style with an outline level for each rank | the converter takes bookmarks from the outline level of a style, and from nothing else |
| The sign of a list item | text with a tab, in a paragraph whose first line stands out | the converter counts lists that follow each other as one; written as text, a number is the number the book gives it |
| Links | to the web only | the converter makes no link to a place inside a document: a link inside a book is text, and the result says how many there were |
| Lengths of a style sheet | a pixel is a sixteenth of the size of ordinary text | a book that says "16px" for its text gets the size that was chosen for the PDF |
| A line end between two letters of Chinese or Japanese | none, also across elements (`settleLineEnds`) | such text has no spaces; a file breaks its lines to be readable as a file |
| The reader as a script of its own | `bookReader` in `jobs.ts`, a dynamic import | 55 kB that only a task of this tool needs; the static build is checked for it |
| The question about a book | `describeBook`, asked when a book is chosen | a protected or damaged book is refused before a task, and the estimate is made from what the book holds |

What a conversion takes is estimated from the letters, the paragraphs and the bytes of the
document, and from the pictures three ways - unpacked, as they lie in the book, and the largest
once more (`BOOK_MEMORY`, `bookBytes` in `limits.ts`); the measurements are in
`docs/20-phase-4c-verification.md`, section 6. With this step no page of the application calls a
route of the server, and the texts of the site, which follow from where the tools run
(`src/lib/build-texts.ts`), say in both builds that nothing is uploaded.
