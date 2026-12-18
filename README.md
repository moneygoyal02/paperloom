# Paperloom

A PDF toolkit that works in the visitor's browser: 43 tools to organize, optimize, convert, edit and secure PDF files. Files are processed on the visitor's own device and are never uploaded. It is free to use: there are no accounts, no plans and nothing to sign up for.

Paperloom is a **static site**: `npm run build` writes plain files to `out/`, and any static host serves them. There is no server of ours behind it - no route that takes a request, no database, no queue, no storage - and so no place a document could be sent to.

> **Where the project stands.** The local-processing plan (`docs/08-local-processing-plan.md`) is carried out: all 43 tools process files in the browser (phases 2 to 4), and the server of the first version, its database, its routes and its Python engine are removed (phase 5, `docs/21-phase-5-verification.md`). This was verified in Chrome, Edge, Brave and Firefox on one Windows computer, and in a WebKit build for Windows. **Not verified yet: real phones, Safari, and a real host**; the memory limits for phones are provisional (`docs/06-features-and-limitations.md`).
>
> The first version - a server with accounts, a queue and a Python engine - is the git tag `v1-server`.
>
> On 18 December 2026 the interface was made over on the owner's brief - a white page, less of everything, the file first; the registry of tools out of the browser, the views of the workspace fetched when a tool needs them (`docs/22-redesign-plan.md`; `docs/05-testing.md`, sections 23 to 26). The same day the site went up on its first real host, Vercel.

Every tool processes real files. Nothing is simulated: when a tool cannot do its job (no smaller file possible, a wrong password, a document it cannot read) it says so instead of returning the input.

| | |
| --- | --- |
| Organize (10) | Merge, Split, Remove pages, Extract pages, Organize, Rotate, Page numbers, Watermark, Crop, Repair |
| Optimize (5) | Compress, Optimize, Flatten, Remove metadata, Linearize |
| Convert to PDF (8) | JPG, PNG (and WebP, GIF, BMP, TIFF), Word, Excel, PowerPoint, HTML, TXT, EPUB |
| Convert from PDF (5) | JPG, PNG, PowerPoint, HTML, TXT |
| Edit (9) | Edit PDF, Add text, Add images, Add shapes, Add signatures, Highlight text, Draw, Annotations, Fill forms |
| Security (6) | Protect, Unlock, Sign (visible and certificate-based), Redact, Compare, Change permissions |

What a tool does not do is said on its own page, under the tool. The limits that matter most:

- **Word to PDF**: documents that are laid out with shapes and text boxes - the templates Word itself hands out for letters and resumes - do not come out as Word prints them, and the tool says so for each such document before it converts it.
- **Excel to PDF**: charts are drawn from the numbers saved with them; what a workbook works out with a formula when it prints is not worked out again.
- **EPUB to PDF**: links inside a book - from its table of contents to a chapter, from a number to its footnote - are plain text in the PDF; the headings of the book are the bookmarks of the PDF.
- **HTML to PDF**: an HTML file or pasted code, printed by the browser itself ("Save as PDF" in its print dialog). A web address cannot be converted.
- **Text recognition** (PDF to TXT) reads English.
- PDF to Word, PDF to Excel and PDF to PDF/A are not part of the application: what they made was not reliable enough.

## How it is built

- **Pages**: Next.js 16 (App Router) as a static export, React 19, TypeScript, Tailwind CSS 4. Previews are drawn in the browser with PDF.js.
- **Engine**: Rust compiled to WebAssembly (`local-engine/`), run in a background worker of the page. Eight modules, of which a visitor fetches only what a task needs. Four of them run tasks, and a task fetches at most one: the core (0.30 MB compressed) for every tool that rearranges, marks or protects a PDF; a module for the tools that put something on pages - the editor, the form filler, Flatten, text as pages (0.36 MB); a module that draws pages and reads their text, which also makes files smaller, compares, redacts, writes web pages and makes the slides of a presentation (1.59 MB); and a module that signs, fetched by a task that brings a certificate (0.46 MB). The others are helpers: picture decoders, a font subsetter with five font files, a Brotli decoder and the Unicode rules for passwords.
- **Programs of other authors**, compiled to WebAssembly and fetched by the tasks that need them and by no other: qpdf for Linearize PDF and the fast web view of Optimize PDF (0.36 MB), Tesseract with what it has learned about English for the text of scanned pages (0.57 MB and 1.63 MB), and for Word, Excel, PowerPoint and EPUB to PDF the converter `office2pdf` with the typesetter Typst (`local-engine/office`, 12.8 MB as it is fetched, with twenty fonts in a second file of 3.0 MB).
- **HTML to PDF** needs no module at all: the document is shown in a frame without rights and printed by the browser itself.
- **Memory**: the page estimates what a task needs - from the files, from what is asked, and from the pictures and pages it knows of -, shows the limit of the device, and refuses what cannot fit.
- **No way out**: every built page carries a Content-Security-Policy that allows no connection to another site, and a lock-down that closes the interfaces a page could send data with; the engine files are checked against their checksums by the browser.

The built modules are committed: no Rust toolchain is needed to install, run or build the site. `docs/02-architecture.md` explains the design and the choice of each part.

## Requirements

| Needed | Version | For |
| --- | --- | --- |
| Node.js | 22.13 or newer | everything: installing, the development server, the build |

That is all the site needs. Working on it can take more:

| Optional | For |
| --- | --- |
| Python 3.11 or newer | the checks: the browser test and the tests of the engine as a native program look at results with readers that are not the engine (MuPDF, qpdf, pyHanko). `npm run setup:checks` puts them into `tests/.venv` |
| Chrome, Edge or Chromium | the browser test (`npm run test:ui`) and the desktop verification |
| Rust with the `wasm32-unknown-unknown` target, wasm-bindgen 0.2.130 | changing the engine (`npm run build:engine`) and running its own tests |

## Install and run

```bash
npm install                    # no install script of any package is run (.npmrc)
npm run dev                    # development server with hot reload: http://localhost:3000
```

```bash
npm run build                  # the site, in out/
npm run serve                  # serves out/ on http://localhost:4173 with the headers a host would send
```

Configuration is optional. What can be set - the name of the site, who operates it, its address - is read when the site is built: `.env.example` lists it, `docs/04-deployment.md` explains it and says how the site is put on a host.

To try the development server on a phone, connect the phone to the same network and open `http://<this computer's address>:3000` (on Windows, `ipconfig` shows the address; the firewall must allow Node.js on private networks). The computer's own addresses are accepted by the development server automatically; other host names, such as a tunnel domain, go into `DEV_ALLOWED_ORIGINS`. The development server is for working on the site: its pages are not locked down the way the built ones are.

> On Windows, a classic console window pauses the program that writes to it while text is selected in the window (the title then starts with "Select" or "Mark"). A server started there can stop answering until Enter or Esc is pressed in the window. Windows Terminal does not pause programs this way.
>
> If the pages of the development server ever reload themselves again and again: stop it, delete the folder `.next/dev`, and start it again. This was seen twice, each time on the first start after an earlier development server had been ended by force, and could not be reproduced (`docs/05-testing.md`, section 11). Since then the development server keeps nothing from one start to the next, which costs about five seconds until the first page.
>
> Keep the project out of folders that are synchronised by OneDrive, Dropbox or similar tools. They lock files inside `node_modules` while syncing.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | development server |
| `npm run build` | the site in `out/`: all 43 tools, with its policy, lock-down, header files and build checks (`docs/04-deployment.md`) |
| `npm run serve` | serves `out/` on http://localhost:4173 with the headers a host would send |
| `npm run serve:preview` | the same for `out-preview/`, on http://localhost:4174: the build that was kept with the samples of the engine check, where both builds are kept side by side (`docs/04-deployment.md`, section 2). Another folder or port: `node scripts/serve-static.mjs --dir <folder> --port <number>` |
| `npm run typecheck`, `npm run lint` | TypeScript and ESLint. The lint rules also hold that nothing in `src/` makes a request, but for the one module that fetches the engine's own files and the check page |
| `npm run test:local` | tests without a browser: the WebAssembly build and the worker's own work against the reference (503 cases), the worker pool, limits, archive, registry, the Office tools, e-books, fast web view, slides, signing, the document HTML to PDF hands to the print dialog - and that the site has no server |
| `npm run test:ui` | browser test in headless Chrome, on the built site (needs `npm run build` and `npm run setup:checks`) |
| `npm test` | `test:local`, the build, and `test:ui` |

Checks that need more than Node.js (none of this is needed to run or build the site):

| Command | What it does |
| --- | --- |
| `npm run setup:checks` | makes the Python environment of the checks, `tests/.venv` (`tests/requirements.txt`) |
| `npm run test:native` | the tests of the engine as a native program (`tests/native`, pytest): 36 tools, judged by MuPDF and qpdf. Builds the program first (needs Rust) |
| `npm run check:prepare` | copies the reference files of the engine check (`tests/engine/reference/`) to `public/check-samples/`, where the check page fetches them. Needed before a build that is to be verified; not needed for the tests |
| `npm run verify:desktop` | drives browsers through the built site - its pages, the engine check, and every tool used like a visitor does, with files that carry markers - and records every request (`docs/05-testing.md`). Needs `npm run check:prepare` and `npm run build` |
| `npm run build:engine` | rebuilds the WebAssembly modules from `local-engine/` (needs Rust), checks their size budgets, and writes the licences of the packages in them to `public/engine/THIRD-PARTY-LICENSES.txt`. The built modules are committed, so this is only needed after a change to the Rust code |
| `npm run check:reference` | after a change to the Rust code or to the cases: builds the native program and writes what it makes of every case to `tests/engine/reference/` (needs Rust, and for the cases that give pictures the built modules and the Python environment of the checks). Says "unchanged" when the results are the committed ones |
| `npm run check:engine` | checks the committed modules against their manifest and size limits (part of every build) |
| `npm run build:helpers`, `npm run check:helpers` | the two helpers from other authors, Tesseract and qpdf: copies their WebAssembly files out of the npm packages `tesseract-wasm` and `@neslinesli93/qpdf-wasm`, and the language data of the Tesseract project, into `public/engine/`, writes the cut-down JavaScript that starts them (`scripts/vendor-helpers.mjs`, `scripts/engine-helpers.mjs`), and records the files in the manifest of the engine without building it; the check fails when a file is not the one that was reviewed. The files are committed, so this is only needed when a helper is to be changed - or a language is added to the text recognition, which takes this command and no Rust (`docs/04-deployment.md`, section 8) |
| `npm run check:licences`, `npm run check:advisories` | the licences of the Rust packages in each module and of the helpers (and that their texts travel with the build), and whether the advisory database knows anything about a package in the version used |

## Project layout

```
src/app/                 the pages (one page per tool under src/app/[tool])
src/components/          interface: the box for files, previews, page grid, editor, options, results
src/lib/tools/           the tool registry: one declarative entry per tool drives pages and forms
src/engine/              the engine's side in the browser: worker, jobs, pool, client, limits,
                         asset loader, lock-down
local-engine/            the engine itself: a Rust workspace (core, the tools that put something on
                         pages, the tools that draw pages and read their text, digital signatures,
                         picture decoders, font subsetter, Brotli decoder, password preparation,
                         browser bindings, a native program for the tests) and, in
                         local-engine/office, the Office module
public/engine/           the built WebAssembly modules, the font files, their manifest and the licences
LICENSE                  the MIT License; public/LICENSE.txt is the same text, as a file of every build
vercel.json              what Vercel is told when it builds the repository: files, not an application; the
                         headers of the build (scripts/host-files.ts writes it; docs/04-deployment.md)
scripts/                 the build and its hardening step, the file server for tests, the build and
                         the checks of the engine, the makers of sample documents
tests/engine/            tests without a browser, and their reference: sample files and what the
                         native program makes of them (tests/engine/reference, 22 MB)
tests/native/            tests of the engine as a native program (pytest), and the generated samples
tests/ui/                the browser test, the walk through all tools that it shares with the desktop
                         verification, and the second opinions it asks about results
docs/                    analysis, architecture, deployment, testing, features and limitations,
                         the local-processing plan and the record of each of its steps, the
                         plan of the interface made over (22)
```

## Documentation

- `docs/01-reference-analysis.md` — study of the reference product and the feature inventory
- `docs/02-architecture.md` — architecture and library choices: the site as it is, and in section 9 the engine as it was built, step by step
- `docs/04-deployment.md` — building the site, what can be set, putting it on a static host and what the host has to do right, and how a language is added to the text recognition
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
- `docs/21-phase-5-verification.md` — phase 5, the server leaves: what was deleted, what remains for development only, the sentence of the security page that was made exact, what the tests of the native program are now, and what five browsers on one computer showed of a site that is files and nothing else; the reports are in `docs/verification/phase-5/`

Screenshots of the interface on desktop, tablet and phone are in `docs/screenshots` (taken by the browser test).

## Licence

Paperloom's own code is under the MIT License (`LICENSE`; `package.json` and the Cargo manifests say the same). Its text is part of every build - `LICENSE.txt`, which the terms page links to -, because the licence asks that it travels with every copy.

The first version was under the GNU Affero General Public License: its server ran PyMuPDF (MuPDF) and could call Ghostscript, which are under that licence, and a public service built on them has to offer its source code to its users. The tag `v1-server` is that version, under that licence. **The site as it is now contains neither**, and its owner chose the MIT License for it on 7 December 2026 (`docs/08-local-processing-plan.md`, section 10). Three things belong to that choice - they are a description, not legal advice:

- **What a visitor's browser fetches** is Paperloom's own code and software from other authors under licences that allow it to be passed on this way (the next paragraph). Those parts keep the licences of their authors, and their texts travel with every build.
- **One font file inside the Office module is under the GPL**, version 3 or later, with two exceptions: New Computer Modern 10 Regular, one of the fonts the typesetter brings. By the first exception a document that embeds the font is not covered by the GPL; by the second neither is a program that passes the font on unchanged, as long as the program's own licence is compatible with the GPL - which the MIT License is. The font is in the module as the file it is, and its notice is printed in `public/engine/OFFICE-LICENSES.txt`. Whoever changes that font, or puts the application under terms that are not compatible with the GPL, has to take the font out first.
- **The checks read results with MuPDF**, which is under the AGPL: PyMuPDF is one of the packages `npm run setup:checks` installs (`tests/requirements.txt`). It comes from its publisher, is no part of this repository and of no build. The scripts here that call it are Paperloom's own code, under the MIT License; whoever passes PyMuPDF on together with them has the AGPL to meet for that.

The engine is compiled from Paperloom's own Rust code and from open-source packages under the MIT, Apache 2.0, BSD, Zlib and Unicode licences - 140 of them, of which the 27 the signing module alone brings are those of the RustCrypto project and what they need. The module that draws pages carries fonts that stand in for those every PDF reader has to bring (from PDFium, BSD) and colour profiles (CC0), and its JPEG writer follows the arithmetic of the Independent JPEG Group's software. The engine also brings font files under the SIL Open Font License and the Apache License. Names, versions and licence texts are in `public/engine/THIRD-PARTY-LICENSES.txt` and `public/engine/FONT-LICENSES.txt`, which are part of every build; `npm run check:licences` lists them per module. Two programs from other authors are shipped as the WebAssembly files their npm packages provide and are not part of those modules: Tesseract with Leptonica and its English language data (Apache 2.0 and BSD), and qpdf with zlib and libjpeg-turbo (Apache 2.0, zlib, IJG and BSD). The Office module is compiled from some 350 more packages of other authors, under the same licences and, for one package each, MIT-0 and the Mozilla Public License 2.0; their names, versions and texts are in `public/engine/OFFICE-LICENSES.txt`, and its twenty fonts (Liberation, Carlito, Caladea) are named in `FONT-LICENSES.txt`. The licences of the two programs are in `public/engine/HELPER-LICENSES.txt`; the texts in it are to be compared with the files of the projects themselves before a service is published (`docs/15-phase-3c-verification.md`, section 9).

Paperloom is an independent implementation. It contains no code, artwork or text from other PDF products.
