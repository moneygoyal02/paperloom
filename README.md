# Paperloom

An independent online PDF toolkit: 46 tools to organize, optimize, convert, edit and secure PDF files. It is free to use: there are no accounts, no plans and nothing to sign up for.

> **Where the project stands.** Paperloom is being moved to processing in the browser (Rust compiled to WebAssembly, no uploads, a static site): `docs/08-local-processing-plan.md`. Phase 1 of that plan is done - accounts, plans, billing, teams, API keys, the REST API and history are removed. Phase 2 has two steps (`docs/09-phase-2-plan.md`). Step 2a, the foundation, is done: the Rust engine with three operations, its WebAssembly build, the worker pool, the memory limits, the static build with its network restrictions, and their verification in Chrome, Edge, Brave and Firefox on one computer (`docs/10-phase-2-verification.md`). Phones, Safari and the real host are not verified yet. Step 2b, the first 16 local tools, has not started: **no tool processes files in the browser yet**, and until phase 5 files are still processed on the server as described below. The version with accounts is the git tag `v1-server`.

Every tool processes real files. Nothing is simulated: when a tool cannot do its job (no smaller file possible, missing converter, wrong password) it says so instead of returning the input.

| | |
| --- | --- |
| Organize (10) | Merge, Split, Remove pages, Extract pages, Organize, Rotate, Page numbers, Watermark, Crop, Repair |
| Optimize (5) | Compress, Optimize, Flatten, Remove metadata, Linearize |
| Convert to PDF (8) | JPG, PNG (and WebP, GIF, BMP, TIFF), Word, Excel, PowerPoint, HTML, TXT, EPUB |
| Convert from PDF (8) | JPG, PNG, Word, Excel, PowerPoint, PDF/A, HTML, TXT |
| Edit (9) | Edit PDF, Add text, Add images, Add shapes, Add signatures, Highlight text, Draw, Annotations, Fill forms |
| Security (6) | Protect, Unlock, Sign (visible and certificate-based), Redact, Compare, Change permissions |

## How it is built

- **Web**: Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4. Previews are rendered in the browser with PDF.js.
- **Server and queue**: Next.js route handlers on Node.js 22, used only by the site's own pages (upload, start a task, download). Tasks wait in a database-backed queue, first come, first served, and run inline or in separate worker processes.
- **Processing engine**: a Python package (`engine/pdfengine`) started as an isolated, time-limited child process per task. It uses PyMuPDF and pikepdf (qpdf) for PDF work, pdf2docx, python-docx, python-pptx and openpyxl for Office formats, pyHanko for digital signatures, and, when installed, LibreOffice (Office to PDF), Ghostscript (PDF/A), Chromium (HTML to PDF) and Tesseract language data (OCR).
- **Storage**: SQLite (the queue and short-lived task records, nothing that identifies a person) and a temporary file store that is emptied automatically.

`docs/02-architecture.md` explains the design and the choice of each library.

## Requirements

| Needed | Version | Used for |
| --- | --- | --- |
| Node.js | 22.13 or newer | web server, queue |
| Python | 3.11 or newer (developed on 3.13) | processing engine |

| Optional | Used for | Without it |
| --- | --- | --- |
| LibreOffice | Word, Excel, PowerPoint to PDF with full fidelity; legacy `.doc`, `.xls`, `.ppt`, OpenDocument | a simpler built-in converter handles `.docx`, `.xlsx`, `.csv`, `.pptx` and says so in the result |
| Ghostscript | PDF to PDF/A | that tool reports that it is unavailable |
| Chrome, Chromium or Edge | HTML to PDF with a real browser engine | a basic renderer (no JavaScript, simple CSS) is used and says so |
| Tesseract language data (`*.traineddata`) | OCR in PDF to TXT, Word and Excel | the OCR switch is disabled |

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
| `npm run test:local` | tests of the local engine without a browser: the WebAssembly build against the native one, the worker pool, limits, archive, registry |
| `npm run test:api` | builds, then runs the HTTP tests against real servers |
| `npm run test:ui` | browser test in headless Chrome (needs a build) |
| `npm test` | all four test suites |

The local engine (phase 2 of the plan; none of this is needed to run the application as it is today):

| Command | What it does |
| --- | --- |
| `npm run build:static` | the static site in `out/`: no server, the local tools only (none yet), with its policy, lock-down, header files and build checks. It works in `.next` like `npm run build` does, so run `npm run build` again before `npm start` |
| `npm run serve:static` | serves `out/` on http://localhost:4173 with the headers a host would send |
| `npm run check:prepare` | copies the reference files of the engine check (`tests/engine/reference/`) to `public/check-samples/`, where the check page fetches them. Needed before a static build that is to be verified; not needed for the tests |
| `npm run verify:desktop` | drives browsers through the engine check of the static build and records every request (`docs/10-phase-2-verification.md`) |
| `npm run build:engine` | rebuilds the WebAssembly modules from `local-engine/` (needs Rust with the `wasm32-unknown-unknown` target and wasm-bindgen 0.2.130). The built modules are committed, so this is only needed after a change to the Rust code |
| `npm run check:reference` | after a change to the Rust code or to the cases: builds the native engine and writes what it makes of every case to `tests/engine/reference/` (needs Rust). Says "unchanged" when the results are the committed ones |
| `npm run check:engine` | checks the committed modules against their manifest and size limits |
| `npm run check:licences`, `npm run check:advisories` | licences and known vulnerabilities of the Rust packages |

## Project layout

```
src/app/                 pages and the site's internal routes (one page per tool under src/app/[tool])
src/components/          interface: upload, previews, page grid, editor, options, results
src/lib/tools/           the tool registry: one declarative entry per tool drives pages, forms
                         and server-side validation
src/server/              configuration, storage, queue, engine runner, visitor identity, limits, SSRF guard
src/engine/              the local engine's side in the browser: worker, jobs, pool, client, limits,
                         asset loader, lock-down (phase 2; used by the engine check only, so far)
local-engine/            the local engine itself: a Rust workspace (core, picture decoders, browser
                         bindings, native runner for the tests)
public/engine/           the built WebAssembly modules and their manifest
engine/pdfengine/        the processing engine of the server (Python)
engine/tests/            engine tests and the generated sample documents
db/migrations/           SQL schema
scripts/                 set-up, worker and migration scripts
tests/api/               HTTP tests (every tool, security, limits, lifecycle)
tests/engine/            tests of the local engine without a browser, and their reference: sample files
                         and what the native engine makes of them (tests/engine/reference, 22 MB)
tests/ui/                browser test
docs/                    analysis, architecture, deployment, testing, features and limitations,
                         the local-processing plan
```

## Documentation

- `docs/01-reference-analysis.md` — study of the reference product and the feature inventory
- `docs/02-architecture.md` — architecture and library choices of the server-side version
- `docs/04-deployment.md` — configuration, environment variables, deployment, operations
- `docs/05-testing.md` — what is tested, how, and the results
- `docs/06-features-and-limitations.md` — completed features and known limitations
- `docs/07-phase-log.md` — what each phase produced, and the defects found and fixed along the way
- `docs/08-local-processing-plan.md` — the approved plan for local processing with the measurements behind it, the scope of version 1 and the status of each phase
- `docs/09-phase-2-plan.md` — phase 2 in detail: the 16 tools, the worker pool, memory safeguards, network restrictions, the verification step and the acceptance criteria, and what step 2a corrected in it
- `docs/10-phase-2-verification.md` — step 2a: what was built, and what five browsers on one computer showed; the reports are in `docs/verification/phase-2a/`

Screenshots of the interface on desktop, tablet and phone are in `docs/screenshots` (taken by the browser test).

## Licence

The application code is marked GNU Affero General Public License, version 3 or later (`LICENSE`). This follows from its dependencies: PyMuPDF (MuPDF) and Ghostscript are AGPL-licensed, so a public service built on them must offer its source code to its users unless commercial licences for those libraries are bought from Artifex. Read `docs/06-features-and-limitations.md` before operating a commercial service.

Paperloom is an independent implementation. It contains no code, artwork or text from other PDF products.
