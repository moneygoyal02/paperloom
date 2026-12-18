# Architecture

Paperloom is a static site. It is built once into plain files (`out/`), any static host serves
them, and every one of its 43 tools does its work in the visitor's browser, on the visitor's own
device. There is no server of ours: no route that takes a request, no database, no queue, no
storage, no account - and so no place a document could be sent to.

> **How it came to this.** The first version (the tag `v1-server`, and the archive
> `paperloom-v1-server.zip`) was a classic design: a Next.js server with routes for uploads and
> tasks, a queue in SQLite, and a Python engine that processed every file on the server. The
> local-processing plan (`docs/08-local-processing-plan.md`) replaced it in five phases: accounts
> and billing left (phase 1); an engine written in Rust and compiled to WebAssembly took over
> tool by tool (phases 2 to 4, sections 9.1 to 9.12 below); and with phase 5 the server, its
> database, its routes and the Python engine were deleted (`docs/21-phase-5-verification.md`).
> What sections 1 to 8 of this document said about the server until then is in the history of
> the repository: `git show phase-4c-epub:docs/02-architecture.md`.

## 1. Overview

```
A static host (any)                         serves out/: pages, scripts, style sheet, engine files
   |   GET only. Nothing else is ever asked of it, and it is given nothing.
   v
The visitor's browser
   |
   |- Pages (React 19, built ahead of time)         src/app/*, src/components/*
   |     the registry of tools                      src/lib/tools/registry.ts
   |     previews, drawn by PDF.js                  src/components/pdf/*
   |     the files a visitor chose: File objects,   src/components/tool/use-chosen-files.ts
   |     checked by their first bytes, never copied
   |
   |- Engine client and worker pool (page)          src/engine/client.ts, pool.ts, limits.ts
   |     small messages; File and Blob objects are handed over, not copied
   v
   Engine worker (one task at a time)               src/engine/worker.ts, jobs.ts, assets.ts
   |     fetches a module when a task first needs it, checks its checksum, runs the task,
   |     hands each result back as a Blob
   v
   WebAssembly modules, built from Rust             local-engine/ -> public/engine/<name>-<checksum>.wasm
   and, for a few tasks, programs of other authors  qpdf, Tesseract, the converter for Office documents
```

The one exception to "the engine does the work" is HTML to PDF: the document is shown in a frame
without rights and printed through the browser's own print dialog (section 9.11).

## 2. Technology choices

| Concern | Choice | Why |
| --- | --- | --- |
| Pages | Next.js 16 (App Router) with `output: "export"`, React 19, TypeScript | Every page is known when the site is built - the homepage, the list of tools, one page per tool, three texts and the engine check -, so the whole site can be files. Next.js gives the routing between them and the split into scripts that are fetched when needed |
| Styling | Tailwind CSS 4, one small design system in `src/app/globals.css` | No runtime, one style sheet |
| Previews | PDF.js (legacy build), in the page | Thumbnails, the viewer, the pages the editor draws on. It reads the chosen file through a `blob:` address of the tab |
| Processing | Rust, compiled to WebAssembly, in Web Workers | Fast and exact work on PDF structure, with a memory the engine controls; one code base for the browser and for a native program the tests judge it with (section 9.2) |
| Scans and fast web view | Tesseract and qpdf, compiled to WebAssembly by their packagers | The two things the engine does not do itself (section 9.8). Approved as helpers; Ghostscript was ruled out |
| Office documents and e-books | office2pdf with the Typst typesetter, one module of about 13 MB | Fetched only by the four tools that need it (sections 9.10 and 9.12) |
| Hosting | Any static host | Files only. The build writes the response headers in the two forms static hosts read (`out/_headers`, `out/vercel.json`); `vercel.json` at the top of the repository, from the same source (`scripts/host-files.ts`), lets Vercel build the repository itself |

What the site is built from is eleven packages (`dependencies` in `package.json`); everything
else in that file builds and tests it.

## 3. What happens in a task

1. **A file is chosen.** The page keeps the `File` object. It reads the first bytes to see that
   the file is what its name says (`src/lib/sniff-content.ts`); for an Office document or an
   e-book the engine is asked what it holds and what converting it would take. PDF.js opens a
   PDF for its preview.
2. **The task is weighed.** `src/engine/limits.ts` estimates the memory the task would take from
   the tool, the sizes of the files and what the page knows besides, and compares it with what
   this device may give a task. Up to half of that budget the task runs; up to the whole the
   visitor is asked first; above it the task is refused before anything is read.
3. **A worker does it.** The client hands the files to a worker of the pool. The worker fetches
   the module the task needs - under a name that carries its checksum, which the browser checks -
   and runs the task. Progress comes back as small messages.
4. **The result is a file of the tab.** Each result is a `Blob`; the page offers it under a
   `blob:` address, and several results become one ZIP archive, put together in the worker. A
   result can be handed to another tool without leaving the tab.
5. **Nothing is left.** Closing or reloading the tab ends the worker and gives back everything.
   Two small notes can remain in the browser's own storage (section 5).

A task can be cancelled at any time: its worker is ended and replaced.

## 4. Source layout

```
src/app/                 the pages: home, tools, [tool], privacy, security, terms, engine-check
src/components/          the interface: layout, the box for files, previews, workspaces, options, results
src/components/tool/     what every tool page shares: chosen files, the task, the result
src/components/engine-check/   the check of the engine that a visitor - or a test - runs in a browser
src/lib/                 the registry of tools, the kinds of file, the texts the site says in several places
src/engine/              the engine in the page: client, worker pool, worker, limits, the lock-down
src/engine/generated/    the JavaScript sides of the modules and the manifest (written by the build of the engine)
local-engine/            the Rust workspace of the engine (section 9.2), and the workspace of the Office module
public/engine/           the built modules, the font files, the helpers, the manifest and the licence texts
LICENSE                  the MIT License; public/LICENSE.txt is the same text, as a file of every build
scripts/                 the build (build.mjs, harden-static.ts), the file server for tests, the build and checks of the engine
tests/engine/            tests without a browser (node:test), and the reference results of the engine
tests/native/            tests of the engine as a native program (pytest), judged by MuPDF and qpdf
tests/ui/                the browser test, the walk through all tools, and the second opinions it asks
docs/                    plans, records of every phase, deployment, testing, limitations
```

### Reusable building blocks

- **Tool registry** (`src/lib/tools`) - one declarative entry per tool: its texts, category,
  accepted kinds of file, how many files it takes, its workspace and its option fields. Pages,
  navigation and option forms are all generated from it; the field keys are the option names the
  engine reads.
- **Workspaces** - four ways of working cover all 43 tools: a list of files, a grid of pages
  (select, reorder, rotate, delete), a visual editor (elements laid over drawn pages) and special
  panels (forms, compare, HTML source).
- **Chosen files**, **PDF preview**, **options form**, **the task hook**, **result panel** -
  shared by every tool page.

## 5. Security model

What protects a document is, first of all, that it does not go anywhere. The rest makes that
hard to break by accident, and visible if it breaks.

- **No server path.** The site's own code makes requests in two places: `src/engine/assets.ts`
  fetches the engine's own files, and the check page fetches its samples and tries the doors that
  have to be shut. A lint rule forbids every other use of `fetch`, `XMLHttpRequest`, sockets and
  beacons in `src/` (`eslint.config.mjs`), and the build fails if a built script names a route of
  the server of the first version (`scripts/harden-static.ts`).
- **A policy the browser keeps.** Every built page carries a Content-Security-Policy with
  `default-src 'none'`, scripts allowed by checksum only, `connect-src 'self' blob:`, no frames,
  no forms. The same policy is sent as a response header for workers, with
  `Connection-Allowlist: (response-origin)` for browsers that know it. Nothing can be fetched
  from, or sent to, another site.
- **A lock-down inside the page.** The first script of every page, and of every worker, removes
  the interfaces the site does not use (WebSocket, WebRTC, EventSource, beacons) and limits
  `fetch` and `XMLHttpRequest` to GET requests without a body for the site's own files
  (`src/engine/lockdown.ts`). It is the second lock: a dependency that misbehaves finds nothing
  to send with.
- **What neither can do.** A request to the site itself stays possible - it is how pages work -,
  so that nothing of a document goes into one is a property of the code, not of the policy. It
  is held by tests that record every request while every tool is used, with files that carry
  markers (`scripts/verify-desktop.mjs`), and it is said in these words on the security page.
  And whoever serves a changed copy of the site can change all of the above.
- **The program is checked.** Engine modules are fetched under names that carry their checksums,
  with the checksum given to the browser (`integrity`); a changed or cut file is refused.
- **Files are data.** The kind of a file is judged by its content. The engine reads documents as
  data: scripts in a PDF, macros in an Office document and scripts in an e-book are never run,
  and a web page that HTML to PDF shows has no rights and fetches nothing.
- **No identity.** No cookie, no account, no analytics. The browser may keep two notes that are
  never sent: `paperloom.task` (session storage, while a task runs) and `paperloom.limit` (local
  storage, after the browser ended a page for want of memory; 90 days).

## 6. Limits

There is no limit of a server. How large a file may be depends on the memory of the device
(`src/engine/limits.ts`): the device is put into a class by what the browser says about it -
cautiously where it says little, as on phones -, each tool has a model of what a task takes, and
the tool page shows the resulting limit before a file is chosen. A device whose browser ended a
page during a task gets a lower limit the next time. The limits for phones are provisional until
they have been measured on real phones (`docs/06-features-and-limitations.md`).

## 7. Performance

- **Pages** are built ahead of time and served as files; a host can cache everything under
  `/_next/static` and every engine file for good, because their names change with their content.
- **Nothing of the engine is fetched until a task needs it**, and then only the module for that
  task: 0.30 MB (compressed) for the tools that rearrange, mark or protect a PDF, 0.36 MB for the
  editor, 1.59 MB for the tools that have to see pages. The parts few tasks need are modules of
  their own: PNG and other picture formats, fonts for text outside the Latin alphabet, Brotli
  streams, passwords beyond ASCII, signing with a certificate, Tesseract with its language data,
  qpdf, and the converter for Office documents with its fonts (about 16 MB, once).
- **Workers**: a small, adaptive pool; a task runs apart from the page, so the page stays
  responsive, and memory goes back to the system when a worker ends.
- **Previews** are drawn as they scroll into view.

## 8. Decisions that came out of testing

Decisions that changed the design after a test showed a problem, as far as they concern the
site as it is now. (Those that concerned the server went with it.) The tests behind each item
are listed in `docs/05-testing.md`.

| Area | Problem found | What the design does now |
| --- | --- | --- |
| Previews | The current PDF.js build uses language features that browsers only a few versions old lack, and the page's Content-Security-Policy blocked its worker data | The legacy PDF.js build and worker are shipped (`scripts/copy-pdf-worker.mjs`); `connect-src` allows `blob:` |
| Styling | Two utility classes for the same property on one element are resolved by stylesheet order, not by the order written, which broke the phone header | Class lists are merged with `tailwind-merge` in `src/lib/cn.ts` |
| Editor state | Fast typing made the page grid and the workspace update each other until React stopped with "Maximum update depth exceeded" | Views report their state through a ref plus a transition; starting a task reads the ref |
| Page views on phones | The editor and the crop view measured their width once, before the page area was rendered, and so never fitted the screen; the editor toolbar scrolled sideways and hid controls | `useFitWidth` (`src/components/pdf/use-fit-width.ts`) measures through a ref callback when the area appears and on every resize; the editor toolbar wraps at every width |
| Number fields | Fields bound directly to a clamped value fought the person typing ("24" became "44"; a page number could not be cleared) | `DraftNumberInput` (`src/components/draft-number-input.tsx`) keeps the typed text apart from the value |
| Installation | Install scripts of packages run programs on the computer that installs them | Install scripts are off in `.npmrc`; `npm run dev` and `npm run build` copy the PDF.js files instead of a postinstall step |
| Development from another device | Next.js gives its hot-reload connection only to pages on localhost, so a page opened from a phone through the computer's network address loaded but never became interactive | `next.config.ts` allows the computer's own addresses and name in development, plus the hosts in `DEV_ALLOWED_ORIGINS` |
| Dropping files | The box for files and the page-wide handler both added dropped files | Only the page-wide handler in `src/components/tool/tool-workspace.tsx` takes drops; the box shows that it is a target |
| Style sheet | Tailwind skips what `.gitignore` names, and an ignore rule matched a folder of sources by accident: the classes of one page were missing | Class names are looked for in `src/` only, and `tests/engine/site.test.ts` fails if a source file is ignored |

## 9. The engine, as it was built (phases 2 to 4 of the local-processing plan)

Forty-two of the 43 tools are the work of the engine this section describes - thirty-eight on
its own modules, with qpdf for one of them, and Word, Excel, PowerPoint and EPUB to PDF on a
converter of other authors that is fetched for them (sections 9.10 and 9.12); HTML to PDF is
the print of the browser itself (section 9.11). The section follows the order in which the
engine was built, and each part says what was decided then and why. Where a part compares the
engine with "the server engine", that is the Python engine of the first version, which was the
yardstick while the tools moved and left with phase 5. The plans behind it are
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

The same Rust code is also built as a native program (`local-engine/crates/cli`). It took the
job format of the Python engine of the first version, so that engine's tests ran against it
unchanged while the tools moved; they are its tests now (`tests/native`, `npm run test:native`),
with MuPDF and qpdf as judges. Its results are the reference the WebAssembly build is compared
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

- `src/lib/tools/registry.ts` lists the tools. While tools moved, each entry said where it ran
  (`execution: "local" | "server"`); since phase 5 there is one answer, and the field is gone.
  What is left is the check that every tool is the work of the engine or of the browser's
  printing (`registryProblems`).
- `src/engine/protocol.ts` says which module runs a job (`engineKindOf`): the one that draws
  pages for the three tools of step 3a, for Crop PDF when it has to find the margins itself,
  for the jobs of step 3b that have to see the pages (`needsPages`: a mark that follows
  the text, pages flattened to pictures, an eraser among the elements), and for five tools of
  step 3c and the question where a text stands; the module of the tools that put something on
  pages for every other job of theirs and for TXT to PDF; the core for everything else.
- `src/engine/helpers.ts` starts the two programs from other authors inside the worker
  (section 9.8), and `src/engine/worker.ts` fetches them when a job turns out to need them.
- `src/components/tool/use-chosen-files.ts`, `use-job.ts`, `result-panel.tsx` and
  `tool-workspace.tsx` are the tool page. A chosen file is checked by content in the page
  (`src/lib/sniff-content.ts`) and is ready at once; the task runs in the worker; the result is
  an address of this tab (`blob:`) and several results become a ZIP archive in the worker.
- `src/engine/limits.ts` estimates the memory a task will take from the tool, the sizes of its
  files, for a task that draws pages the resolution asked for, and from what else the page
  knows: the pixels of the pictures a visitor placed, and the number of pages where pages become
  pictures. It puts the device into a class with a budget. Up to half of the budget the task
  runs, up to the whole budget the visitor is asked first, above it the task is refused before it
  starts; the limit of the device is shown next to the file list. The engine's own limit is the
  second guard.
- `src/lib/site-texts.ts` holds the sentences the site says in several places - what it does,
  which kinds of file it takes, that nothing is uploaded -, derived from the registry.

### 9.5 The build

While tools moved there were two builds: one with the server, for the tools that still needed
it, and a static one that held the local tools only. Since phase 5 there is one.

| | Command | What it is |
| --- | --- | --- |
| The site | `npm run build` | All 43 tools, as files for any static host (`out/`). `scripts/harden-static.ts` writes the Content-Security-Policy of every page, the lock-down script and the header files, and fails the build if a page is missing, a script names a route of a server, an address of another origin is in the files, or an engine file is not the one of the manifest |
| Development | `npm run dev` | The development server of Next.js, for working on the site: the same pages, built as they are asked for, without the lock-down and under a wider policy (hot reload needs both). `npm run serve` serves the built site the way a host does, and `npm run serve:preview` a build that was kept beside it as `out-preview/` (`docs/04-deployment.md`, section 2) |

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
  elements.rs     what a visitor placed, read with the rules and messages the server engine had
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
- **The registry knows three more kinds of tool** (`src/lib/tools/registry.ts`): `PRINTED_TOOLS`, whose result the browser writes; `WORKER_TOOLS` (`src/engine/protocol.ts`), whose files the worker makes itself and for which the reference has no native program to agree with; and `REMOVED_TOOLS`, which have no page, and which the build is checked not to hold.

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
| The reader as a script of its own | `bookReader` in `jobs.ts`, a dynamic import | 55 kB that only a task of this tool needs; the build is checked for it |
| The question about a book | `describeBook`, asked when a book is chosen | a protected or damaged book is refused before a task, and the estimate is made from what the book holds |

What a conversion takes is estimated from the letters, the paragraphs and the bytes of the
document, and from the pictures three ways - unpacked, as they lie in the book, and the largest
once more (`BOOK_MEMORY`, `bookBytes` in `limits.ts`); the measurements are in
`docs/20-phase-4c-verification.md`, section 6. With this step no page of the application called a
route of the server any more, and phase 5 could delete it (`docs/21-phase-5-verification.md`).
