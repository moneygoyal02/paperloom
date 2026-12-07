# Paperloom

An independent online PDF toolkit: 43 tools to organize, optimize, convert, edit and secure PDF files. It is free to use: there are no accounts, no plans and nothing to sign up for.

> **Where the project stands.** Paperloom is being moved to processing in the browser (Rust compiled to WebAssembly, no uploads, a static site): `docs/08-local-processing-plan.md`. Phase 1 of that plan is done - accounts, plans, billing, teams, API keys, the REST API and history are removed. Phases 2, 3 and 4 are done on desktop browsers (`docs/09-phase-2-plan.md`, `docs/12-phase-3-plan.md`, `docs/17-phase-4-plan.md`): **all 43 tools process files in the browser.** No file is uploaded; `npm run build:static` makes a site of plain files that holds every tool. This was verified in Chrome, Edge, Brave and Firefox on one computer, and in a WebKit build for Windows (`docs/11-phase-2b-verification.md` to `docs/20-phase-4c-verification.md`). What is left of the plan is phase 5: the server, which no page uses any more, leaves the repository. **Not verified yet: phones, Safari and a real host**; the memory limits for phones are provisional.
>
> - **Phase 2**: the ten tools of Organize, Remove metadata, JPG to PDF, PNG to PDF, Protect, Unlock and Change permissions.
> - **Phase 3**: PDF to JPG, PDF to PNG and PDF to TXT; the nine tools of Edit and Flatten PDF; Redact, Compare, Compress, Optimize, PDF to HTML and TXT to PDF, with the recognition of scanned text (English only in the first version; another language is a file and one entry, `docs/04-deployment.md`, section 8) and the eraser of Edit PDF. Two older faults were closed before phase 4 (`docs/16-two-faults-closed.md`).
> - **Step 4a**: Word to PDF, Excel to PDF and PowerPoint to PDF, with a converter and a typesetter of other authors in a module of its own, fetched by a task of these three tools (about 16 MB, once). They pass the set of documents they were measured with; **documents that are laid out with shapes and text boxes - the templates Word itself hands out for letters and resumes - do not come out as Word prints them, and the tool says so for each such document** (`docs/18-phase-4a-verification.md`).
> - **Step 4b** (`docs/19-phase-4b-verification.md`): **Linearize PDF** (qpdf, compiled to WebAssembly, arranges the file as it came); **PDF to PowerPoint** (a slide for every page, each a picture of its page); **HTML to PDF** (an HTML file or pasted code, shown without anything it names being fetched and printed by the browser itself: the visitor chooses "Save as PDF" in the print dialog - a web address cannot be converted any more); and **Sign PDF** (the visible signature, and a digital signature made on the device from a certificate file, added to the file as it came so that an earlier signature stays valid). **PDF to Word, PDF to Excel and PDF to PDF/A have left the application**: what they made was not reliable enough for the first version.
>
> - **Step 4c** (`docs/20-phase-4c-verification.md`): **EPUB to PDF**. The page reads the book and writes it as a document for the converter of Word to PDF, which sets its pages: the text whole and in its order, the headings as the bookmarks of the PDF, the pictures in their places. **Links inside a book - a contents page, the numbers of notes - are text in the PDF, not links**, and the result says how many a book had.
>
> The server of the earlier versions is still in the repository and still built by `npm run build`: its routes and its engine are what the tests of the engines and the HTTP tests run against. No page sends it a file. The version with accounts is the git tag `v1-server`.

Every tool processes real files. Nothing is simulated: when a tool cannot do its job (no smaller file possible, missing converter, wrong password) it says so instead of returning the input.

| | |
| --- | --- |
| Organize (10) | Merge, Split, Remove pages, Extract pages, Organize, Rotate, Page numbers, Watermark, Crop, Repair |
| Optimize (5) | Compress, Optimize, Flatten, Remove metadata, Linearize |
| Convert to PDF (8) | JPG, PNG (and WebP, GIF, BMP, TIFF), Word, Excel, PowerPoint, HTML, TXT, EPUB |
| Convert from PDF (5) | JPG, PNG, PowerPoint, HTML, TXT |
| Edit (9) | Edit PDF, Add text, Add images, Add shapes, Add signatures, Highlight text, Draw, Annotations, Fill forms |
| Security (6) | Protect, Unlock, Sign (visible and certificate-based), Redact, Compare, Change permissions |

## How it is built

- **Web**: Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4. Previews are rendered in the browser with PDF.js.
- **Local engine** (all 43 tools): Rust compiled to WebAssembly (`local-engine/`), run in a background worker of the page. Eight modules, of which a visitor fetches only what a task needs. Four of them run tasks, and a task fetches at most one: the core (0.30 MB compressed) for every tool that rearranges, marks or protects a PDF; a module for the tools that put something on pages - the editor, the form filler, Flatten, text as pages (0.36 MB); a module that draws pages and reads their text, which also makes files smaller, compares, redacts, writes web pages and makes the slides of a presentation (1.59 MB); and a module that signs, fetched by a task that brings a certificate (0.46 MB). The three larger ones hold the core. The others are helpers: picture decoders, a font subsetter with five font files, a Brotli decoder and the Unicode rules for passwords. Two programs from other authors, compiled to WebAssembly, are fetched by the tasks that need them and by no other: qpdf for Linearize PDF and the fast web view of Optimize PDF (0.36 MB), and Tesseract with what it has learned about English for the text of scanned pages (0.57 MB and 1.63 MB). The page estimates the memory a task needs - from the files, from what is asked, and from the pictures and pages it knows of -, shows the limit of the device, and refuses what cannot fit. The three tools that convert Office documents use a module of their own (`local-engine/office`, 12.8 MB as it is fetched, with twenty fonts in a second file of 3.0 MB): the converter `office2pdf` and the typesetter Typst, built with corrections that are kept as exact replacements of text (`local-engine/office/patches`). HTML to PDF needs no module at all: the document is shown in a frame without rights and printed by the browser itself. The built modules and helpers are committed; no Rust toolchain is needed to install, run or build the application.
- **Server and queue** (no tool any more; kept until phase 5): Next.js route handlers on Node.js 22 - upload, start a task, download. Tasks wait in a database-backed queue, first come, first served, and run inline or in separate worker processes. No page of the application calls them since step 4c; the HTTP tests do.
- **Processing engine of the server**: a Python package (`engine/pdfengine`) started as an isolated, time-limited child process per task. It still holds what the server did for the tools that have moved - with PyMuPDF and pikepdf (qpdf) for PDF work, python-docx, python-pptx and openpyxl for Office formats, pyHanko for digital signatures, and, when installed, LibreOffice (Office to PDF), Chromium (HTML to PDF) and Tesseract language data (OCR) - because its tests are the yardstick the local engine is held to: the same tests run against both. No page asks it for anything. It leaves with the server in phase 5, and with it the Python packages only it needs (`pdf2docx`, which PDF to Word used, is one that nothing uses any more).
- **Storage**: SQLite (the queue and short-lived task records, nothing that identifies a person) and a temporary file store that is emptied automatically.

`docs/02-architecture.md` explains the design and the choice of each library; its section 9 describes the local engine.

## Requirements

| Needed | Version | Used for |
| --- | --- | --- |
| Node.js | 22.13 or newer | building the site; the web server and queue of a build with a server |
| Python | 3.11 or newer (developed on 3.13) | the processing engine of the server, and the tests that are held against it |

The static site (`npm run build:static`) is built with Node.js alone, and what is built needs neither: every tool works in the browser. The server engine can use more programs for what it still holds as a yardstick; its tests use them where they are found and say so where they are not:

| Optional | Used by the server engine for | Without it |
| --- | --- | --- |
| LibreOffice | Word, Excel, PowerPoint to PDF with full fidelity; legacy `.doc`, `.xls`, `.ppt`, OpenDocument | a simpler built-in converter handles `.docx`, `.xlsx`, `.csv`, `.pptx` and says so in the result |
| Chrome, Chromium or Edge | HTML to PDF with a real browser engine | a basic renderer (no JavaScript, simple CSS) is used and says so |
| Tesseract language data (`*.traineddata`) | OCR in PDF to TXT | the OCR switch is disabled |
| Ghostscript | the last attempt of Repair PDF on a file nothing else could read | that attempt is not made |

`GET /api/health` shows which converters a running server has found.

## Install and run

```bash
npm install            # JavaScript packages
npm run setup:engine   # creates engine/.venv and installs the Python packages
```

No compiler is needed. Install scripts of packages are switched off in `.npmrc`: the database driver ships ready-made binaries for Windows, Linux and macOS, and npm would otherwise try to compile it when installing from the lock file.

Optional converters:

- **Windows**: `powershell -ExecutionPolicy Bypass -File scripts/setup-tools.ps1` downloads portable copies of LibreOffice, Ghostscript and the English OCR data into `tools/` (no administrator rights, nothing installed system-wide). Chrome or Edge is found automatically.
- **Debian or Ubuntu**: `sudo apt install libreoffice-writer libreoffice-calc libreoffice-impress ghostscript chromium tesseract-ocr-eng`
- **macOS**: `brew install --cask libreoffice` and `brew install ghostscript tesseract`

Configuration is optional for development. For anything else copy the template and edit it:

```bash
cp .env.example .env.local     # every setting is described in the file and in docs/04-deployment.md
```

Development server with hot reload:

```bash
npm run dev                    # http://localhost:3000
```

To try it on a phone, connect the phone to the same network and open `http://<this computer's address>:3000` (on Windows, `ipconfig` shows the address; the firewall must allow Node.js on private networks). The computer's own addresses are accepted by the development server automatically; other host names, such as a tunnel domain, go into `DEV_ALLOWED_ORIGINS`.

> On Windows, a classic console window pauses the program that writes to it while text is selected in the window (the title then starts with "Select" or "Mark"). A server started there can stop answering until Enter or Esc is pressed in the window. Windows Terminal does not pause programs this way.
>
> If the pages of the development server ever reload themselves again and again: stop it, delete the folder `.next/dev`, and start it again. This was seen twice, each time on the first start after an earlier development server had been ended by force, and could not be reproduced (`docs/05-testing.md`, section 11). Since then the development server keeps nothing from one start to the next, which costs about five seconds until the first page.

Production:

```bash
npm run build
APP_SECRET=<at least 32 random characters> APP_URL=https://pdf.example.com npm start
```

`npm start` runs `server.mjs`, the Next.js server plus the handling of client addresses that rate limits rely on. With Docker: `docker compose up -d --build` (see `docs/04-deployment.md`).

> Keep the project out of folders that are synchronised by OneDrive, Dropbox or similar tools. They lock files inside `node_modules` and the database while syncing.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | development server |
| `npm run build`, `npm start` | production build and server |
| `npm run worker` | a separate queue worker (with `QUEUE_MODE=external`) |
| `npm run db:migrate` | apply and list database migrations (the server also applies them on start) |
| `npm run typecheck`, `npm run lint` | TypeScript and ESLint |
| `npm run test:engine` | engine tests (pytest) |
| `npm run test:local` | tests of the local engine without a browser: the WebAssembly build and the worker's own work for the local tools against the reference (481 cases), the worker pool, limits, archive, registry, the three Office tools, fast web view, slides, signing, and the document HTML to PDF hands to the print dialog |
| `npm run test:api` | builds, then runs the HTTP tests against real servers |
| `npm run test:ui` | browser test in headless Chrome (needs a build) |
| `npm test` | all four test suites |

The local engine (none of this is needed to run the application; the built engine is part of the repository):

| Command | What it does |
| --- | --- |
| `npm run build:static` | the static site in `out/`: no server, all 43 tools, with its policy, lock-down, header files and build checks (`docs/04-deployment.md`, section 8). It works in `.next` like `npm run build` does, so run `npm run build` again before `npm start` |
| `npm run serve:static` | serves `out/` on http://localhost:4173 with the headers a host would send |
| `npm run check:prepare` | copies the reference files of the engine check (`tests/engine/reference/`) to `public/check-samples/`, where the check page fetches them. Needed before a static build that is to be verified; not needed for the tests |
| `npm run verify:desktop` | drives browsers through the static build - its pages, the engine check, and every local tool used like a visitor does, with files that carry markers - and records every request (`docs/11-phase-2b-verification.md`, `docs/13-phase-3a-verification.md`, `docs/14-phase-3b-verification.md`, `docs/15-phase-3c-verification.md`, `docs/16-two-faults-closed.md`, `docs/19-phase-4b-verification.md`). Needs `npm run check:prepare`, `npm run build:static` and then `npm run build` |
| `npm run build:engine` | rebuilds the WebAssembly modules from `local-engine/` (needs Rust with the `wasm32-unknown-unknown` target and wasm-bindgen 0.2.130), checks their size budgets, and writes the licences of the packages in them to `public/engine/THIRD-PARTY-LICENSES.txt`. The built modules are committed, so this is only needed after a change to the Rust code |
| `npm run check:reference` | after a change to the Rust code or to the cases: builds the native engine and writes what it makes of every case to `tests/engine/reference/` (needs Rust, and for the cases that give pictures the built modules and the Python environment of the server engine). Says "unchanged" when the results are the committed ones |
| `npm run check:engine` | checks the committed modules against their manifest and size limits |
| `npm run build:helpers`, `npm run check:helpers` | the two helpers from other authors, Tesseract and qpdf: copies their WebAssembly files out of the npm packages `tesseract-wasm` and `@neslinesli93/qpdf-wasm`, and the English language data of the Tesseract project out of `tools/tessdata/` (where `scripts/setup-tools.ps1` puts it), into `public/engine/`, writes the cut-down JavaScript that starts them (`scripts/vendor-helpers.mjs`, `scripts/engine-helpers.mjs`), and records the files in the manifest of the engine without building it; the check fails when a file is not the one that was reviewed. The files are committed, so this is only needed when a helper is to be changed - or a language is added to the text recognition, which takes this command and no Rust (`docs/04-deployment.md`, section 8) |
| `npm run check:licences`, `npm run check:advisories` | the licences of the Rust packages in each module and of the helpers (and that their texts travel with the build), and whether the advisory database knows anything about a package in the version used |

## Project layout

```
src/app/                 pages and the site's internal routes (one page per tool under src/app/[tool])
src/components/          interface: upload, previews, page grid, editor, options, results
src/lib/tools/           the tool registry: one declarative entry per tool drives pages, forms
                         and server-side validation
src/server/              configuration, storage, queue, engine runner, visitor identity, limits, SSRF guard
src/engine/              the local engine's side in the browser: worker, jobs, pool, client, limits,
                         asset loader, lock-down
local-engine/            the local engine itself: a Rust workspace (core with the 16 tools of phase 2,
                         the tools that put something on pages, the tools that draw pages and read
                         their text, digital signatures, picture decoders, font subsetter, Brotli
                         decoder, password preparation, browser bindings, native runner for the
                         tests) and, in local-engine/office, the Office module
public/engine/           the built WebAssembly modules, the font files, their manifest and the licences
engine/pdfengine/        the processing engine of the server (Python)
engine/tests/            engine tests and the generated sample documents
db/migrations/           SQL schema
scripts/                 set-up, worker and migration scripts
tests/api/               HTTP tests (every tool, security, limits, lifecycle)
tests/engine/            tests of the local engine without a browser, and their reference: sample files
                         and what the native engine makes of them (tests/engine/reference, 22 MB)
tests/ui/                browser test, and the walk through the local tools that it shares with
                         the desktop verification
docs/                    analysis, architecture, deployment, testing, features and limitations,
                         the local-processing plan
```

## Documentation

- `docs/01-reference-analysis.md` — study of the reference product and the feature inventory
- `docs/02-architecture.md` — architecture and library choices: the server-side version, and in section 9 the local engine
- `docs/04-deployment.md` — configuration, environment variables, deployment, operations
- `docs/05-testing.md` — what is tested, how, and the results
- `docs/06-features-and-limitations.md` — completed features and known limitations
- `docs/07-phase-log.md` — what each phase produced, and the defects found and fixed along the way
- `docs/08-local-processing-plan.md` — the approved plan for local processing with the measurements behind it, the scope of version 1 and the status of each phase
- `docs/09-phase-2-plan.md` — phase 2 in detail: the 16 tools, the worker pool, memory safeguards, network restrictions, the verification step and the acceptance criteria, and what the two steps corrected in it
- `docs/10-phase-2-verification.md` — step 2a, the foundation: what was built, and what five browsers on one computer showed; the reports are in `docs/verification/phase-2a/`
- `docs/11-phase-2b-verification.md` — step 2b, the 16 tools: the acceptance criteria one by one, the measurements, the defects found on the way, and what is deferred; the reports are in `docs/verification/phase-2b/`
- `docs/12-phase-3-plan.md` — phase 3: the 19 tools that have to see the pages, in three steps; the decisions of the steps and their measurements, the acceptance criteria, and what is open
- `docs/13-phase-3a-verification.md` — step 3a, pages as pictures and as text: what was built, how the renderer was compared with a second one, memory and speed, and what five browsers on one computer showed; the reports are in `docs/verification/phase-3a/`
- `docs/14-phase-3b-verification.md` — step 3b, the editor, forms and Flatten: what was built, how its results were compared with those of the server engine, what a placed picture costs, and what five browsers on one computer showed; the reports are in `docs/verification/phase-3b/`
- `docs/15-phase-3c-verification.md` — step 3c, Redact, Compare, Compress, Optimize, PDF to HTML, TXT to PDF, the recognition of scanned text and the eraser: what was built, how a redaction is proven and what other programs found in the results, the two helpers from other authors, memory and speed, and what five browsers on one computer showed; the reports are in `docs/verification/phase-3c/`
- `docs/16-two-faults-closed.md` — between phase 3 and phase 4: hidden layers that travel with their pages, form fields and remarks without a picture of their own that are drawn and read, text recognition in English only with a list of languages that a file can be added to, and what five browsers on one computer showed; the reports are in `docs/verification/two-faults-closed/`
- `docs/17-phase-4-plan.md` — phase 4, the last eight tools: the Office module and the bar its three conversions have to pass, with thresholds fixed before the first run; Linearize PDF, PDF to PowerPoint, HTML to PDF and Sign PDF; EPUB to PDF; the three tools that leave; and what the first run of the Office module showed
- `docs/18-phase-4a-verification.md` — step 4a, Word, Excel and PowerPoint to PDF on the device: the module in the application, what a conversion takes, the set of 43 documents, the documents of Microsoft that mostly do not come out as Office prints them, the corrections made after them, known faults of packages, and what is asked of the owner; the reports are in `docs/verification/phase-4a/`
- `docs/19-phase-4b-verification.md` — step 4b, Linearize PDF, PDF to PowerPoint, HTML to PDF and Sign PDF on the device, and the three tools that left: what was built and where it departs from the plan, what programs that had no part in the results found in them, the packages the signing brings, a fault of Repair PDF that the judges of signatures found, and what five browsers on one computer showed; the reports are in `docs/verification/phase-4b/`
- `docs/20-phase-4c-verification.md` — step 4c, EPUB to PDF on the device, after which no tool uses a server: the two routes that were tried and the one that was built, what it keeps of a book and what not, nine books measured against their own text and against the server's result, an estimate of memory that was too low for photographs stored as PNG - also for the Office tools of step 4a - and its correction, what became of the verification's control now that nothing uploads, and what five browsers on one computer showed; the reports are in `docs/verification/phase-4c/`

Screenshots of the interface on desktop, tablet and phone are in `docs/screenshots` (taken by the browser test).

## Licence

The application code is marked GNU Affero General Public License, version 3 or later (`LICENSE`). This follows from its dependencies: PyMuPDF (MuPDF) and Ghostscript are AGPL-licensed, so a public service built on them must offer its source code to its users unless commercial licences for those libraries are bought from Artifex. Read `docs/06-features-and-limitations.md` before operating a commercial service.

The local engine is compiled from Paperloom's own Rust code and from open-source packages under the MIT, Apache 2.0, BSD, Zlib and Unicode licences - 140 of them, of which the 27 the signing module alone brings are those of the RustCrypto project and what they need. The module that draws pages carries fonts that stand in for those every PDF reader has to bring (from PDFium, BSD) and colour profiles (CC0), and its JPEG writer follows the arithmetic of the Independent JPEG Group's software. The engine also brings font files under the SIL Open Font License and the Apache License. Names, versions and licence texts are in `public/engine/THIRD-PARTY-LICENSES.txt` and `public/engine/FONT-LICENSES.txt`, which are part of every build; `npm run check:licences` lists them per module. Two programs from other authors are shipped as the WebAssembly files their npm packages provide and are not part of those modules: Tesseract with Leptonica and its English language data (Apache 2.0 and BSD), and qpdf with zlib and libjpeg-turbo (Apache 2.0, zlib, IJG and BSD). The Office module is compiled from some 350 more packages of other authors, under the same licences and, for one package each, MIT-0 and the Mozilla Public License 2.0; their names, versions and texts are in `public/engine/OFFICE-LICENSES.txt`, and its twenty fonts (Liberation, Carlito, Caladea) are named in `FONT-LICENSES.txt`. The licences of the two programs are in `public/engine/HELPER-LICENSES.txt`; the texts in it are to be compared with the files of the projects themselves before a service is published (`docs/15-phase-3c-verification.md`, section 9).

Paperloom is an independent implementation. It contains no code, artwork or text from other PDF products.
