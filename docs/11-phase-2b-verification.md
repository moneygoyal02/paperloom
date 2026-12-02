# Phase 2, step 2b - the 16 tools in the browser, and their desktop verification

Status: built and verified on 2 December 2026, on desktop browsers, as decided (`docs/09-phase-2-plan.md`, section 15.1). This page is the record of step 2b: what was built, what was run, what was measured, what was found on the way, and what is still open. Every figure here is a result of the code that ships - the engine in `local-engine/`, its WebAssembly build in `public/engine/`, the application in `src/` - on one computer. Nothing on this page is a prototype figure, and nothing that was not checked is presented as passed: phones, Safari and a real host are **deferred**, and section 10 says exactly what that leaves open.

The foundation that this step builds on, and its own verification, is `docs/10-phase-2-verification.md`. The plan with its acceptance criteria is `docs/09-phase-2-plan.md`; section 15 of the plan lists what this step corrected in it.

## 1. The acceptance criteria

The fourteen criteria of the plan (`docs/09-phase-2-plan.md`, section 10), each with what was found.

| Criterion | Result | Evidence |
| --- | --- | --- |
| 1. Scope | **Met.** | The 16 tools of the plan run in the browser; the other 30 use the server as before. The static build holds exactly these 16 tool pages - checked by the build itself and, in every browser, by a step of the verification that reads the pages. PDF to Word, PDF to Excel and PDF to PDF/A are marked as never local, and a static build that contained one of them fails (`tests/engine/registry.test.ts`). One part of one tool is not local, as the plan says: the automatic mode of Crop PDF (section 10) |
| 2. Function | **Met.** | The existing engine tests pass against the Rust engine: 351 of 351, with 217 jobs in 151 tests run by its native program. No existing test and no assertion was changed; 20 tests were added, and they pass on both engines (section 5.2). The WebAssembly build gives the files of the native build byte for byte, for all 137 cases, in Node and in each of the five browsers (section 5.1). Every result of the tests is parsed strictly by qpdf and opened by MuPDF without repair; so is every result of the walk through the tools in a browser |
| 3. Workflows | **Met.** | The browser test passes with the tools on the local path, at three screen sizes: 62 of 62 checks (section 6). Each of the 16 tools is used from choosing files to reading the result in 23 runs that include a password prompt, a damaged file, tasks with several files and a ZIP download - in the browser test and again in each of the five browsers of the verification (section 5.6) |
| 4. No transmission | **Met on desktop browsers.** | While all 16 tools are used, three records of every request hold nothing but GET requests for files of the build; none of 55 markers put into the files and typed into the tools occurs in any address, header or body; nothing reaches another origin; the browser keeps nothing afterwards. The same walk on a tool that uses the server reports the upload and finds the markers in it (section 5.7) |
| 5. Policy | **Met.** | The policy is in every page of the static build and in its header files; using every tool causes no violation and no error in a page; the 24 checks of the closed ways out of a page and of its worker pass in all five browsers (section 5.7) |
| 6. Loading | **Met.** | All five modules are within their targets, the core at 0.278 MB with all 16 tools in it (target 0.30, limit 0.33); the build fails above a limit. No engine file is fetched or announced before a task needs it - checked in the built pages and, in every browser, by what the first task, the first picture, the first text in another alphabet, the first Brotli stream and the first password beyond plain ASCII fetch (section 5.3) |
| 7. Pool | **Met.** | Unchanged since step 2a and exercised by every task of this step: 17 tests of queueing, caps, admission and retirement with scripted workers, and in every browser the checks of cancelling, replacing a worker after a failure, silence and waiting tasks (section 5.8) |
| 8. Memory | **Met, with the exception the plan already names.** | The page estimates before a task starts, shows the limit of the device, asks above half of the budget and refuses above all of it; a browser test drives each of the three. A tool that works on one document takes 2.03 times its largest file in every browser - inside the design goal of twice the file and a fixed 16 MB - and a task with several files takes what its largest file takes. Merge and Organize take the sum of their files and the largest once more. Files of text and structure take 5 to 9 times their size, as section 14 of the plan says they would; they are guarded by the engine's own limit (section 5.4) |
| 9. Devices | **Desktop part completed. Phones and Safari deferred.** | Chrome, Edge, Brave and Firefox on the development computer pass every step; so does the WebKit build for Windows, recorded as that and not as Safari. The computer classes rest on these measurements. No phone and no Safari was used; the phone classes are provisional, and the page says so in the memory line of a task ("a cautious limit for phones") and on the security page (sections 3.1 and 10) |
| 10. Nothing else broke | **Met.** | Type check and lint are clean. The server's engine tests pass (351), the HTTP tests pass for all 46 tools on the server path (136 of 136), the browser test passes (62 of 62), and the development and the production server run (section 6) |
| 11. Dependencies | **Met.** | 77 Rust packages are compiled into the five modules; each is listed with its licence, per module, with the size of the module. Their licence texts travel with the modules. The advisory database knows nothing about any of the 101 packages of the lock file in the version used; `npm audit` reports nothing. One package was taken out during this step because of a notice (section 8). Nothing reports anywhere |
| 12. Texts | **Met.** | Every tool page says where its files are processed - 16 "on this device", 30 "on the server of this build" - and a browser test reads all 46. The privacy, security and terms pages say what is true for each build; no page of the static build speaks of a server (a build check) |
| 13. Documentation | **Met.** | Architecture (`docs/02`, section 9), deployment (`docs/04`, section 8), testing (`docs/05`), features and limitations (`docs/06`), the phase log (`docs/07`), the plans (`docs/08`, `docs/09` with section 15) and this page |
| 14. Untouched | **Met.** | The tag `v1-server` still names commit `2b74c8d`, and the archive `paperloom-v1-server.zip` has the size and the SHA-256 it had before the step (section 9) |

## 2. What step 2b built

- **The engine** (`local-engine/crates/core`): the twelve tools that step 2a did not have - Split, Remove pages, Extract pages, Organize, Rotate, Add page numbers, Add watermark, Crop (frame and margins), Repair, Remove metadata, Unlock, Change permissions - and a common way to run every tool: files go in one at a time, and each result is written straight to its receiver while it is made (`session.rs`). A protected file is written by the engine's own writer, which encrypts while it writes (`seal.rs`).
- **Three more modules** besides the core and the picture decoders: `fonts` cuts a font file down to the glyphs a job uses; `brotli` decodes streams compressed with Brotli; `saslprep` prepares passwords that go beyond plain ASCII. The last two are parts of the PDF library's dependency tree that were moved out of the core through stand-in crates (`docs/02-architecture.md`, section 9.2).
- **Five font files** for page numbers and watermarks outside the Latin alphabet: Noto Sans in four styles and Droid Sans Fallback, unchanged copies of the files the server engine draws with.
- **The page side** (`src/engine`, `src/components/tool`): the registry says where each tool runs, and the upload list, the task, the result and the document details follow it. A local tool checks files by content in the page, estimates the memory of a task, shows the limit of the device, asks or refuses, can be cancelled, and packs several results into a ZIP archive in the worker.
- **Texts**: every sentence that differs between a build with a server and one without is in one place (`src/lib/build-texts.ts`); home, tools, privacy, security and terms use it.
- **The static build** holds the 16 tool pages; its build checks refuse a server tool, a server text, an engine or font file outside the manifest, and a build without the licences of what it ships.
- **Tests**: the reference of the engine check grew from 37 to 137 cases and from 23 to 31 sample files; the engine check page checks all five modules and any tool's memory; `tests/ui/local-tools.mjs` holds 23 runs through the tools that the browser test and the desktop verification share; the verification walks them with marked files under three records, after a control on a server tool.
- **Closed from step 2a**: repeated objects in merged text documents (section 5.5), and the memory Protect took beyond what it used (section 5.4).

## 3. What was run

### 3.1 Computer and browsers

One computer: Windows 11 Pro (10.0.26340), 12th Gen Intel(R) Core(TM) i5-12500H, 16 logical processors, 31.7 GB of memory, Node v22.14.0. All browsers ran without a window (headless), each with a profile of its own in a temporary folder.

| Browser | Version | Engine | `deviceMemory` | `hardwareConcurrency` | Device class the page used |
| --- | --- | --- | --- | --- | --- |
| Google Chrome | Chrome/139.0.7258.139 | Chromium (Blink, V8) | 8 GB | 16 | Computer, large: 2,048 MB, 4 workers |
| Microsoft Edge | Edg/159.0.4402.36 | Chromium (Blink, V8) | 32 GB | 16 | Computer, large: 2,048 MB, 4 workers |
| Brave | Chrome/158.0.8127.92 | Chromium (Blink, V8) | 4 GB | 15 | Computer, medium: 1,024 MB, 2 workers |
| Mozilla Firefox (portable copy for tests) | firefox/161.0 | Gecko (SpiderMonkey) | not reported | 16 | Computer, medium (assumed): 1,024 MB, 2 workers |
| WebKit for Windows (Playwright build) - NOT Safari | WebKit 27.2 (Playwright build for Windows) | WebKit (JavaScriptCore) | not reported | 8 | Computer, medium (assumed): 1,024 MB, 2 workers |

The WebKit build for Windows is the one Playwright provides. **It is not Safari**: no Apple memory limits, no iOS, another network and graphics stack. A failure there would have been a warning about Safari; its pass proves nothing about Safari. As in step 2a, Brave reports other values about the device from run to run, and Firefox and WebKit report no memory, so the page puts them in the medium class.

### 3.2 Test files

- **The reference** (`tests/engine/reference/`): 31 sample files, 21.7 MB, and what the native engine makes of 137 cases. The samples of the server engine's test suite, plus eight that this step added: two files with Brotli streams (written by hand, because no program at hand writes them), a file protected by qpdf with a password in Cyrillic and Chinese, and five files protected by other programs - MuPDF with AES-256, with AES-256 and object streams, and with AES-128; Ghostscript; LibreOffice. None is a real document.
- **Marked files** for the walk through the tools (`tests/ui/make_local_files.py --markers`): PDF files and pictures whose names, text, details and passwords carry unique random strings; with what the walk types into the tools there are 55 markers.
- **Large files** are made in the page and in the measuring script, not stored: PDF files of 8 to 128 MB whose pages are pictures of random bytes, and JPEG pictures of 8 to 64 MB.

### 3.3 The cases

What each tool was run with. "Jobs of the existing tests" counts the jobs that the server engine's test suite sent to the native Rust engine instead of the Python engine.

| Tool | Cases of the reference | of which must be refused | Jobs of the existing tests | Runs in a browser, from files to result |
| --- | ---: | ---: | ---: | --- |
| Merge PDF `merge-pdf` | 17 | 5 | 15 | two files become one, in the order given |
| Split PDF `split-pdf` | 12 | 4 | 17 | every five pages, three files, downloaded as one ZIP archive |
| Remove pages `remove-pages` | 5 | 2 | 11 | four of twelve, typed as a range |
| Extract pages `extract-pages` | 5 | 1 | 8 | three pages, each as a file of its own |
| Organize pages `organize-pdf` | 6 | 3 | 13 | turn one, delete one, add a blank one |
| Rotate PDF `rotate-pdf` | 8 | 2 | 21 | two files in one task, every page turned |
| Add page numbers `add-page-numbers` | 7 | 1 | 16 | a text of one's own with the number and the total; in Cyrillic and Chinese: the fonts are fetched when the text needs them |
| Add watermark `add-watermark` | 9 | 4 | 18 | a text across every page; a PNG picture, read by the picture decoders that are fetched for it |
| Crop PDF `crop-pdf` | 6 | 3 | 10 | 20 mm off the left and the right, 10 mm off the top and the bottom |
| Repair PDF `repair-pdf` | 9 | 4 | 7 | a file whose table of contents is destroyed |
| Remove metadata `remove-metadata` | 4 | 1 | 12 | the details are shown first, and are gone afterwards |
| JPG to PDF `jpg-to-pdf` | 5 | 1 | 5 | two photos, one page each |
| PNG to PDF `png-to-pdf` | 2 | 1 | 2 | a PNG and a TIFF of three pages |
| Protect PDF `protect-pdf` | 12 | 3 | 23 | a password, typed twice |
| Unlock PDF `unlock-pdf` | 13 | 4 | 27 | the file asks for its password; a wrong one is refused, the right one opens it |
| Change permissions `change-permissions` | 5 | 2 | 12 | printing and form filling allowed, copying not, behind a permissions password |
| Questions about a file (is it protected, its details) | 12 | 4 |  | asked by the pages of every tool before a task |
| **Together** | **137** | **45** | **217** | **18 runs**, and 5 more that are about no single tool |

The runs that are about no single tool: A file that is not a PDF is turned away with a readable message (on the page of Rotate PDF); A text file is not accepted by a PDF tool (on the page of Split PDF); A running task is cancelled; the next one runs in a new worker (on the page of PNG to PDF); The limit of the device: shown, a file above it refused, a large task asked about first (on the page of Protect PDF); A task that ended with the page is said once, and the device gets a lower limit (on the page of Merge PDF).

## 4. How it was checked

| Level | How | What it shows |
| --- | --- | --- |
| The engine, native | Rust unit tests (`cargo test --workspace` in `local-engine/`) | The parts work by themselves: page lists, matrices, ciphers against the standard's test vectors, the trailer repair, the form list, the font reader, what a job keeps |
| The engine against the tests of the server engine | `PAPERLOOM_ENGINE=rust npm run test:engine`: the 16 tools run through the native program of the Rust engine, everything else through the Python engine | The local tools do what the server tools do, by the tests that defined it |
| The WebAssembly build without a browser | `npm run test:local`: the job code of the browser worker in Node, with the modules that ship | The browser build gives the native build's files; pool, limits, failures, archive, registry |
| The WebAssembly build in browsers | `/engine-check` of the static build, driven by `scripts/verify-desktop.mjs` | The same in each browser, plus loading, workers, memory, encryption, the closed ways out, what is left behind |
| The tools as a visitor uses them | The walk of `tests/ui/local-tools.mjs`: in the browser test (build with a server) and in the verification (static build, five browsers, marked files, three records) | The pages work end to end, and nothing of a file leaves the page |
| The rest of the application | `npm run test:engine`, `npm run test:api`, `npm run test:ui`, type check, lint | Nothing else broke |

A status code or a green tick is not taken as proof anywhere: results are opened and looked at - page count, text, rotation, boxes, encryption and permissions with qpdf, a strict parse, and MuPDF without repair (`tests/ui/check_pdf.py`, `engine/tests/conftest.py`).

## 5. Results

### 5.1 The same files everywhere

The reference holds what the native engine makes of 137 cases: 92 that give files and 45 that must be refused with a given code. The WebAssembly build has to give the same files, compared by SHA-256, and the same refusals.

| Where | The cases | All checks of the engine check page | Steps of the verification |
| --- | --- | --- | --- |
| Node (`npm run test:local`) | 137 of 137 |  |  |
| Google Chrome | 137 of 137 | 296 pass, 0 fail, 17 for information | 33 of 33 pass |
| Microsoft Edge | 137 of 137 | 296 pass, 0 fail, 17 for information | 33 of 33 pass |
| Brave | 137 of 137 | 296 pass, 0 fail, 17 for information | 33 of 33 pass |
| Mozilla Firefox (portable copy for tests) | 137 of 137 | 296 pass, 0 fail, 17 for information | 33 of 33 pass |
| WebKit for Windows (Playwright build) - NOT Safari | 137 of 137 | 296 pass, 0 fail, 17 for information | 32 of 33 pass, 1 cannot be run there |

Protected results are made twice in every place - with the platform's own AES and with the engine's - and both have to give the file of the reference. The one step that cannot be run in the WebKit build is ending the page's process from outside, which its driver does not offer; the note such an end leaves behind is checked there by writing it.

### 5.2 The existing tests against the Rust engine

`engine/tests` is the test suite of the server's Python engine. With `PAPERLOOM_ENGINE=rust` its runner sends every job of the 16 tools to the native program of the Rust engine instead (`engine/tests/conftest.py`); what a test asserts is untouched. One kind of job stays with the Python engine: the automatic mode of Crop PDF.

| Run | Result | Time |
| --- | --- | --- |
| Python engine (`npm run test:engine`) | 351 passed, 0 failed | 5 min 49 s |
| Rust engine for the 16 tools | 351 passed, 0 failed; 217 jobs in 151 tests went through the Rust engine | 6 min 17 s |

Of the 351 tests, 331 existed before this step and are unchanged. 20 are new, in two files, and pass on both engines:

- `engine/tests/test_other_writers.py` (17): files protected by MuPDF - AES-256, AES-256 with object streams, AES-128, RC4 - are unlocked with either password, refused without one and with a wrong one, keep their protection through Rotate, are merged with files from other programs, and get a new password from Protect; a file protected by Ghostscript is unlocked.
- `engine/tests/test_forms_carried.py` (3): a merged file keeps its form fillable; two filled copies of one form keep both sets of answers; a file organized from two files lists the fields of the pages that stay, and holds nothing of a page that was left out.

### 5.3 Size of the modules, and loading

| Module | Bytes | gzip | Brotli, highest setting | Target | Limit | Fetched by |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `core` | 870,798 | 353,571 | **277,940** | 300,000 | 330,000 | the first task of a visit |
| `images` | 853,013 | 299,036 | **235,287** | 250,000 | 270,000 | the first picture that is not a JPEG - as a page of a PDF or as a watermark |
| `fonts` | 153,758 | 69,226 | **59,940** | 60,000 | 80,000 | the first text outside the Latin alphabet, together with a font file |
| `brotli` | 207,151 | 96,819 | **59,221** | 90,000 | 110,000 | the first file whose streams are compressed with Brotli and have to be read |
| `saslprep` | 167,986 | 84,031 | **64,233** | 90,000 | 110,000 | the first password beyond plain letters, digits and signs |

All five are within their targets. The core holds all 16 tools in 0.278 MB; with 4 tools it was 0.297 MB in step 2a. What made room: the Brotli decoder (49 kB compressed) and the Unicode tables for passwords (58 kB) became modules of their own. The `fonts` module shrank from 65,937 to 59,940 bytes when the crate that read font tables was replaced by a reader of this project's own (section 8).

| Font file | Bytes | Brotli, highest setting | Fetched by text in |
| --- | ---: | ---: | --- |
| `NotoSans-Regular-6b04c8dd65af6b73.ttf` | 455,188 | 189,547 | Greek, Cyrillic and Latin letters beyond the built-in fonts, in this style |
| `NotoSans-Bold-7c15ac396d2ce6bc.ttf` | 455,164 | 186,609 | Greek, Cyrillic and Latin letters beyond the built-in fonts, in this style |
| `NotoSans-Italic-35600501daadd3e9.ttf` | 470,472 | 191,140 | Greek, Cyrillic and Latin letters beyond the built-in fonts, in this style |
| `NotoSans-BoldItalic-871c3129a8ba4dcd.ttf` | 471,004 | 189,698 | Greek, Cyrillic and Latin letters beyond the built-in fonts, in this style |
| `DroidSansFallback-ee38813ea00c3e32.ttf` | 3,556,308 | 1,319,172 | Chinese, Japanese, Korean |

Page numbers and watermarks in the Latin alphabet fetch no font: every PDF reader has the fonts for them.

What a browser fetched, as the check page saw it (times include the fetch from the same computer, so no download time):

| Browser | Core: bytes over the network | Core: fetch and compile, ms | First task in all, ms | Second task, ms | Picture decoders: fetch and compile, ms | Font module and two fonts: fetch, ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Chrome | 310,190 | 152 | 175 | 4 | 161 | 127 |
| Edge | 310,190 | 19 | 41 | 4 | 16 | 66 |
| Brave | 310,190 | 17 | 33 | 2 | 12 | 55 |
| Firefox | 310,190 | 161 | 171 | 2 | 97 | 97 |
| WebKit (Windows) | 310,190 | 259 | 313 | 30 | 192 | 240 |

The test server compresses while it serves, as hosts do (Brotli setting 9): the core went over the network in 310,190 bytes, against 277,940 at the highest setting. What a visitor really downloads is decided by the host and is to be read off when the real host is checked. In every browser the page passes these checks: no engine file while a page loads and none announced in advance; the first task fetches the core and only that; a second task fetches nothing; JPEG files do not bring in the picture decoders; each further module and each font is fetched once, by the first job that needs it, and by the worker, never by the page.

### 5.4 Memory

Two numbers are kept apart, as in step 2a. "Counted peak" is what the engine's allocator counted at most. "Memory" is the size of the WebAssembly memory after the job - what the device really gave, holes included; it never shrinks, so every measurement runs in a worker of its own. The estimate is what `src/engine/limits.ts` predicts from the tool and the sizes of the files before a task starts. Megabytes are millions of bytes.

**In the five browsers** (the engine check page; memory in MB, and how many times the input it is in Chrome):

| Job | Input | Largest file | Estimate | Chrome | Edge | Brave | Firefox | WebKit (Windows) | Times the input |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| merge 2 picture files (16 MB) | 16.1 | 8 | 43.7 | 28.7 | 28.8 | 28.7 | 27.5 | 28.6 | 1.78 |
| merge 8 picture files (64 MB) | 64.4 | 8 | 96.8 | 75.6 | 75.8 | 76.2 | 76.3 | 77.4 | 1.17 |
| merge 8 scans (93 MB) | 92.9 | 11.6 | 132.3 | 37.6 | 38.4 | 37.7 | 36.4 | 37.5 | 0.4 |
| merge 4 different files of 16 MB | 67.1 | 16.8 | 109.9 | 87.8 | 88 | 88 | 87.9 | 87.9 | 1.31 |
| organize: pages of a picture file and a scan (20 MB) | 19.7 | 11.6 | 51.8 | 34.1 | 34.3 | 34.1 | 33 | 34.1 | 1.74 |
| merge 8 text files of 600 pages (4 MB) * | 4 | 0.5 | 21.7 | 21.6 | 21.6 | 21.6 | 21.6 | 21.6 | 5.42 |
| protect a picture file (8 MB) | 8 | 8 | 34.9 | 18.5 | 19.1 | 18.9 | 17.4 | 18.5 | 2.3 |
| protect a scan (12 MB) | 11.6 | 11.6 | 42.9 | 25.8 | 25.8 | 26.7 | 24.7 | 25.8 | 2.22 |
| protect 8 picture files in one task (64 MB) | 64.4 | 8 | 34.9 | 18.4 | 17.4 | 19.2 | 17.4 | 18.5 | 0.29 |
| protect 16 picture files in one task (129 MB) | 128.7 | 8 | 34.9 | 18.9 | 18.8 | 17.4 | 17.4 | 18.5 | 0.15 |
| protect 7 different files of 4, 16, 6, 14, 8, 12, 16 MB in one task | 79.7 | 16.8 | 54.5 | 36.4 | 36.6 | 34.8 | 36.4 | 36.4 | 0.46 |
| protect one file of 16 MB | 16.8 | 16.8 | 54.5 | 36.5 | 36.8 | 35 | 36.5 | 36.5 | 2.18 |
| split a picture file into its pages (8 MB) | 8 | 8 | 34.9 | 18.6 | 17.4 | 19.1 | 17.4 | 18.5 | 2.31 |
| page numbers in other alphabets on a picture file (8 MB) | 8 | 8 | 34.9 | 23.9 | 23.9 | 24.1 | 22.8 | 23.8 | 2.96 |
| a watermark on a scan (12 MB) | 11.6 | 11.6 | 42.9 | 25.9 | 26 | 26.2 | 24.7 | 25.8 | 2.23 |
| repair a scan (12 MB) | 11.6 | 11.6 | 42.9 | 26.4 | 25.8 | 25.9 | 24.7 | 25.8 | 2.27 |
| rotate 600 pages of text (0.5 MB) * | 0.5 | 0.5 | 17.9 | 4.3 | 4.3 | 4.3 | 4.3 | 4.3 | 8.67 |
| protect one file of 64 MB | 67.1 | 67.1 | 167.8 | 136.9 | 136.5 | 136.6 | 136.6 | 136.6 | 2.04 |
| rotate one file of 64 MB | 67.1 | 67.1 | 167.8 | 136.6 | 137 | 136.6 | 136.6 | 136.6 | 2.03 |
| split one file of 64 MB into its pages | 67.1 | 67.1 | 167.8 | 136.6 | 136.4 | 136.6 | 136.6 | 136.6 | 2.03 |
| page numbers on one file of 64 MB | 67.1 | 67.1 | 167.8 | 136.8 | 137 | 136.6 | 136.6 | 136.6 | 2.04 |
| 20 JPEG pictures into one PDF (0.4 MB) | 0.4 | 0 | 8.8 | 1.8 | 1.8 | 1.8 | 1.8 | 1.8 | 4.98 |
| 100 JPEG pictures into one PDF (1.8 MB) | 1.8 | 0 | 10.5 | 3.9 | 3.9 | 3.9 | 3.9 | 3.9 | 2.1 |
| 400 JPEG pictures into one PDF (7.4 MB) | 7.4 | 0 | 16.9 | 11.3 | 11.3 | 11.3 | 11.3 | 11.3 | 1.53 |
| a fax TIFF of 3 pages into a PDF (1.4 MB) | 1.4 | 1.4 | 34.1 | 5.2 | 5.2 | 5.2 | 5.2 | 5.2 | 3.64 |
| 8 fax TIFF files into one PDF (11.5 MB) | 11.5 | 1.4 | 155.1 | 5.3 | 5.3 | 5.3 | 5.3 | 5.3 | 0.46 |
| protect one file of 128 MB | 134.3 | 134.3 | 318.9 | 271.1 | 270.9 | 270.6 | 270.7 | 270.7 | 2.02 |
| protect 3 different files of 64 MB in one task | 201.4 | 67.1 | 167.8 | 136.9 | 136.7 | 136.6 | 136.6 | 136.6 | 0.68 |
| merge 2 different files of 64 MB | 134.3 | 67.1 | 241.7 | 205.9 | 206.6 | 206.6 | 205.9 | 205.9 | 1.53 |
| merge 8 different files of 32 MB | 268.5 | 33.6 | 350.7 | 306.1 | 305.6 | 305.8 | 307.5 | 307.5 | 1.14 |
| merge a file of 8 MB with one of 120 MB | 134.3 | 125.9 | 309.2 | 264.2 | 264.6 | 265 | 264.3 | 264.3 | 1.97 |
| merge 24 picture files (193 MB) | 193.1 | 8 | 238.4 | 205.4 | 205.5 | 205.7 | 204.3 | 205.4 | 1.06 |
| merge 48 picture files (386 MB) | 386.2 | 8 | 450.8 | 398.4 | 399.1 | 398.7 | 397.4 | 398.6 | 1.03 |
| merge 32 text files of 600 pages (16 MB) * | 16 | 0.5 | 34.9 | 80.7 | 80.7 | 80.7 | 80.7 | 80.7 | 5.06 |

\* Files of text and structure, which the estimate does not cover; see the findings below.

The memory figures agree between the browsers to within 2 MB: they are a property of the engine, not of the browser.

**In Node** (`node scripts/measure-engine-memory.mjs`, 74 jobs, each in a process of its own; the whole table is `docs/verification/phase-2b/engine-memory-node.json`):

| Job | Input, MB | Counted peak, MB | Memory, MB | Estimate, MB | Memory / input | Time, ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| rotate 64 MB | 67.1 | 134.4 | 136.6 | 167.8 | 2.03 | 286 |
| protect 64 MB | 67.1 | 134.4 | 136.6 | 167.8 | 2.03 | 381 |
| protect 64 MB, engine AES | 67.1 | 134.4 | 136.6 | 167.8 | 2.03 | 4804 |
| protect 128 MB | 134.3 | 268.8 | 270.7 | 318.9 | 2.02 | 755 |
| split 64 MB, every page | 67.1 | 134.4 | 136.6 | 167.8 | 2.03 | 351 |
| page numbers 64 MB | 67.1 | 134.4 | 136.6 | 167.8 | 2.03 | 644 |
| watermark 64 MB | 67.1 | 134.4 | 136.6 | 167.8 | 2.03 | 576 |
| repair 64 MB | 67.1 | 134.4 | 136.6 | 167.8 | 2.03 | 316 |
| permissions 64 MB | 67.1 | 134.4 | 136.6 | 167.8 | 2.03 | 548 |
| protect 3 x 64 MB | 201.4 | 134.4 | 136.6 | 167.8 | 0.68 | 950 |
| rotate 6 x 32 MB | 201.4 | 67.2 | 68.4 | 92.3 | 0.34 | 1196 |
| protect 10 files, 8-32 MB | 222.4 | 67.2 | 70.4 | 92.3 | 0.32 | 1379 |
| rotate 10 files, 8-32 MB | 222.4 | 67.2 | 70.4 | 92.3 | 0.32 | 552 |
| merge 2 x 64 MB | 134.3 | 201.6 | 205.9 | 241.7 | 1.53 | 355 |
| merge 8 x 32 MB | 268.5 | 302.6 | 307.5 | 350.7 | 1.15 | 883 |
| merge 8 MB + 120 MB | 134.3 | 260.4 | 264.3 | 309.2 | 1.97 | 420 |
| merge 16 x 16 MB | 268.5 | 285.8 | 288.6 | 331.4 | 1.07 | 737 |
| organize 2 x 64 MB | 134.3 | 201.7 | 205.9 | 241.7 | 1.53 | 330 |
| JPEG to PDF, 24 x 8 MB | 201.3 | 202.5 | 205.3 | 239.9 | 1.02 | 813 |
| JPEG to PDF, 1 x 64 MB | 67.1 | 68.2 | 69.5 | 85.6 | 1.04 | 351 |
| merge: photos x 48 | 386.2 | 395.1 | 398.6 | 450.8 | 1.03 | 1174 |
| merge: scans x 8 | 92.9 | 23.8 | 37.5 | 132.3 | 0.40 | 597 |
| merge: 600 pages of text x 32 | 16.0 | 66.4 | 80.7 | 34.9 | 5.06 | 1044 |
| rotate: 600 pages | 0.5 | 3.0 | 4.3 | 17.9 | 8.67 | 86 |

The script's own verdict: `74 jobs, 0 failed, 0 above their estimate.`. It ends with an error if a job that the estimate covers takes more than its estimate.

Findings:

1. **A tool that works on one document takes twice its file.** 136.6 MB for a file of 67.1 MB, 270.7 MB for one of 134.3 MB: 2.02 to 2.04 times, the same for Rotate, Split, Extract, Remove pages, page numbers, watermarks, Crop, Repair, Protect and Change permissions, and the same in every browser. The design goal - twice the file and a fixed 16 MB - holds. One copy is the file as it was read, the other is the document taken apart; the result is never held, it goes to the page while it is written.
2. **Protect no longer takes more than it uses.** In step 2a a protected file of 64 MB took 195 MB, three times its size, where the allocator counted two: holes left by replacing every stream with its encrypted copy. A protected file is now written while it is encrypted, by a writer of the engine's own, and takes 136.6 MB. With the engine's own AES instead of the browser's it takes the same memory and 13 times as long.
3. **A task with several files takes what its largest file takes.** Three files of 64 MB in one task: 136.6 MB. This needed a second correction, found in this step with files of different sizes: ten files of 8 to 32 MB took 104 MB, where the largest of them alone takes 68.4 MB. The cause was not the files but the few bytes kept about each - a result's name, its facts, a note: they were allocated while a file was in memory, lay just behind it, and stayed there as islands when the file was let go, so that the next large file found no room in what was free. Everything a job keeps from one file to the next now lives in one list of bytes that is made before the first file (`kept.rs`), and the same ten files take 70.4 MB. A test with an allocator that lists what is held fails if anything else is kept between two files (`local-engine/crates/core/tests/keeps_nothing.rs`).
4. **Merge and Organize take the sum of their files and the largest once more.** 398.6 MB for 386.2 MB of input; in step 2a the same merge took 784 MB, because the result was built inside the engine before it was handed out. A file is let go as soon as its pages are taken over, so what is held at the end is the merged document, and for a moment the last file beside it.
5. **JPEG pictures take their own size once**: 205.3 MB for 24 pictures of 8 MB. They go into the PDF as they are.
6. **Files of text and structure are the exception, as before**: 5 to 9 times their size, because the PDF library holds every object as a tree (it was 8.6 to 10.5 times in step 2a). 19,200 pages of text are 16 MB and took 81 MB. Such files are small, so the estimate is not built around them; the engine's own limit is the guard.
7. **The estimate has two factors per tool**, one for the sum of the files and one for the largest: 2.25 times the largest file and 16 MB for tools that work on one document at a time; 1.1 times the sum, 1.15 times the largest and 16 MB for Merge and Organize; 1.15 times the sum and 8 MB for JPEG pictures; 12 times the sum and 16 MB for other pictures, which is a guess until the decoders look at the dimensions first. No job that the estimate covers took more than its estimate. `tests/engine/limits.test.ts` holds the measured values of the large jobs and fails if an estimate is below what was taken, or above 1.4 times what was taken.

**What a visitor sees of it.** Next to the file list the page shows the largest file this device can take; a file above it is flagged when it is added; a task whose estimate is above half of the budget asks first, and one above the whole budget is refused before it starts. A run of the browser walk drives all three, and another one a task that ended with the page. With the computer classes as they are - 2 GB for the engine on a large computer, 1 GB where the browser does not report memory - a file of up to 440 MB, or 220 MB, runs without a question, and one above 900 MB, or 440 MB, is refused.

**At the limit.** With the engine's own limit a job that needs more ends as "out of memory", refused by the engine, and the page works on with a new worker; with a limit of 96 MB merges work up to 64 MB of input and are refused beyond, none ends in between. Without a limit, memory was taken until the browser gave no more: 3,840 MB in every browser, the end of a 32-bit WebAssembly memory, then a clean "out of memory" and a page that works on.

**The computer classes rest on these measurements; the phone classes on nothing yet.** They are the provisional values of the plan (256, 384 and 512 MB), and the page calls them "a cautious limit for phones" in the memory line of a task. The check page shows that the admission rules give sensible answers for them - on the smallest class a merge of 64 MB runs, one of 129 MB asks first, one of 322 MB is refused - but that is arithmetic, not a measurement on a phone.

### 5.5 Size of the results

The same input through today's server engine and through the native build of the local engine (`scripts/experiments/result-sizes.py`, `docs/verification/phase-2b/result-sizes.json`). Step 2a left one item open here: merged text documents were about 1.3 times the size of the server's, because an object that occurs in several source files - the same font, say - was kept once per file.

| Tool | Files | Options | Server engine, bytes | Local engine, bytes | Local / server |
| --- | --- | --- | ---: | ---: | ---: |
| `merge-pdf` | report.pdf, appendix.pdf |  | 3,482 | 3,115 | 0.89 |
| `merge-pdf` | large-600-pages.pdf, mixed-sizes.pdf |  | 362,773 | 184,691 | 0.51 |
| `merge-pdf` | large-600-pages.pdf x 4 |  | 1,427,129 | 436,039 | 0.31 |
| `merge-pdf` | photos.pdf, scanned.pdf |  | 8,116,244 | 8,116,502 | 1.00 |
| `split-pdf` | large-600-pages.pdf | `{"mode":"fixed","every":50}` | 361,401 | 192,614 | 0.53 |
| `split-pdf` | photos.pdf | `{"mode":"each"}` | 8,054,039 | 8,053,918 | 1.00 |
| `remove-pages` | large-600-pages.pdf | `{"pages":"1-300"}` | 178,136 | 92,980 | 0.52 |
| `extract-pages` | large-600-pages.pdf | `{"pages":"even"}` | 178,010 | 90,690 | 0.51 |
| `organize-pdf` | report.pdf | `{"pages":[{"source":0,"page":3},{"source":0,"page":1},{"s...` | 2,521 | 2,313 | 0.92 |
| `rotate-pdf` | large-600-pages.pdf | `{"angle":90}` | 356,324 | 178,598 | 0.50 |
| `rotate-pdf` | photos.pdf | `{"angle":90}` | 8,044,762 | 8,044,775 | 1.00 |
| `add-page-numbers` | large-600-pages.pdf |  | 484,754 | 266,933 | 0.55 |
| `add-page-numbers` | photos.pdf |  | 8,076,309 | 8,045,480 | 1.00 |
| `add-watermark` | large-600-pages.pdf | `{"type":"text","text":"DRAFT"}` | 498,462 | 194,667 | 0.39 |
| `add-watermark` | mixed-sizes.pdf | `{"type":"image","scale":25}` | 16,240 | 10,818 | 0.67 |
| `crop-pdf` | large-600-pages.pdf | `{"mode":"margins","left":10,"right":10}` | 356,443 | 201,552 | 0.57 |
| `repair-pdf` | large-600-pages.pdf |  | 361,242 | 179,762 | 0.50 |
| `repair-pdf` | truncated.pdf |  | 6,536 | 5,009 | 0.77 |
| `remove-metadata` | scanned.pdf |  | 71,813 | 72,142 | 1.00 |
| `protect-pdf` | report.pdf | `{"password":"x"}` | 4,990 | 3,443 | 0.69 |
| `protect-pdf` | mixed-sizes.pdf | `{"password":"x"}` | 11,580 | 6,750 | 0.58 |
| `protect-pdf` | large-600-pages.pdf | `{"password":"x"}` | 544,701 | 210,352 | 0.39 |
| `protect-pdf` | photos.pdf | `{"password":"x"}` | 8,046,858 | 8,045,924 | 1.00 |
| `protect-pdf` | scanned.pdf | `{"password":"x"}` | 73,777 | 73,227 | 0.99 |
| `unlock-pdf` | restricted.pdf |  | 3,726 | 2,542 | 0.68 |
| `change-permissions` | large-600-pages.pdf | `{"ownerPassword":"x","allowCopying":false}` | 544,704 | 210,355 | 0.39 |
| `jpg-to-pdf` | landscape.jpg, phone-photo.jpg |  | 32,975 | 30,478 | 0.92 |
| `png-to-pdf` | logo.png, picture.webp, banner.gif, fax.tiff |  | 12,822 | 9,542 | 0.74 |

Closed. Before a file is written, the engine keeps one object where several are equal (`merge_duplicates` in `pdf.rs`); pages, annotations, form fields and bookmarks are never joined, however alike they look. In 28 comparisons the local result is between 0.31 and 1.00 times the server's. Where it is larger - 3 results, all of files that consist of pictures - it is larger by 13 to 329 bytes. Text documents come out at a third to a half of the server's size, because the server engine does not join equal objects.

### 5.6 The tools, used like a visitor does

`tests/ui/local-tools.mjs` holds 23 runs. Each opens a tool page, chooses files as a visitor does, sets options, starts the task, waits for the result and then reads the result itself: every PDF goes through qpdf's check and MuPDF without repair (`tests/ui/check_pdf.py`), and what the tool was asked to do is looked for in it - pages, text, rotation, boxes, protection and permissions, the members of an archive.

| Run | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | --- | --- | --- | --- | --- |
| Merge PDF: two files become one, in the order given | pass | pass | pass | pass | pass |
| Split PDF: every five pages, three files, downloaded as one ZIP archive | pass | pass | pass | pass | pass |
| Remove pages: four of twelve, typed as a range | pass | pass | pass | pass | pass |
| Extract pages: three pages, each as a file of its own | pass | pass | pass | pass | pass |
| Organize pages: turn one, delete one, add a blank one | pass | pass | pass | pass | pass |
| Rotate PDF: two files in one task, every page turned | pass | pass | pass | pass | pass |
| Add page numbers: a text of one's own with the number and the total | pass | pass | pass | pass | pass |
| Add page numbers in Cyrillic and Chinese: the fonts are fetched when the text needs them | pass | pass | pass | pass | pass |
| Add watermark: a text across every page | pass | pass | pass | pass | pass |
| Add watermark: a PNG picture, read by the picture decoders that are fetched for it | pass | pass | pass | pass | pass |
| Crop PDF: 20 mm off the left and the right, 10 mm off the top and the bottom | pass | pass | pass | pass | pass |
| Repair PDF: a file whose table of contents is destroyed | pass | pass | pass | pass | pass |
| Remove metadata: the details are shown first, and are gone afterwards | pass | pass | pass | pass | pass |
| JPG to PDF: two photos, one page each | pass | pass | pass | pass | pass |
| PNG to PDF: a PNG and a TIFF of three pages | pass | pass | pass | pass | pass |
| Protect PDF: a password, typed twice | pass | pass | pass | pass | pass |
| Unlock PDF: the file asks for its password; a wrong one is refused, the right one opens it | pass | pass | pass | pass | pass |
| Change permissions: printing and form filling allowed, copying not, behind a permissions password | pass | pass | pass | pass | pass |
| A file that is not a PDF is turned away with a readable message | pass | pass | pass | pass | pass |
| A text file is not accepted by a PDF tool | pass | pass | pass | pass | pass |
| A running task is cancelled; the next one runs in a new worker | pass | pass | pass | pass | pass |
| The limit of the device: shown, a file above it refused, a large task asked about first | pass | pass | pass | pass | pass |
| A task that ended with the page is said once, and the device gets a lower limit | pass | pass | pass | pass | pass |

Between them the runs cover what criterion 3 asks for: a password prompt with a wrong and a right password (Unlock), a damaged file (Repair, and a file that is not a PDF at all), tasks with several files (Merge, Rotate, JPG to PDF, PNG to PDF), several results from one file (Split, Extract), and a ZIP download (Split). They also cover the parts fetched on demand, cancelling, the limit of the device, and a task that ended with the page.

The same runs are part of the browser test (`npm run test:ui`), there against the build with a server and at three screen sizes; section 6 has its result.

### 5.7 Nothing leaves the page

The verification serves the static build with the response headers a host would send and keeps three records of everything a browser asks for: (a) the browser's own record of requests, those of workers included; (b) the log of the file server, with headers and the beginning of every body; (c) a listener on another port, for anything addressed to another origin. Allowed is a GET request for a file of the build, without a body.

**First the records are shown to see a leak.** Before a browser is judged, the script sends four requests of its own - an upload, data in an address, a file that is not of the build, a request to another origin - and the records have to flag each. Then the same walk is pointed at a tool that still uses the server (Linearize PDF, in the build with a server, behind a forwarder that keeps the same log), with a marked file. This control is made in the first browser of every run:

| Control in | What the server's log flags | Marker hits | Upload reported by the browser's record and by the server's log, name and content of the file found |
| --- | --- | ---: | --- |
| Google Chrome | POST /api/session: not a GET; POST /api/uploads?tool=linearize-pdf: not a GET, with a body of 3640 bytes; POST /api/jobs: not a GET, with a body of 101 bytes | 5 | yes |
| Mozilla Firefox (portable copy for tests) | POST /api/session: not a GET; POST /api/uploads?tool=linearize-pdf: not a GET, with a body of 3640 bytes; POST /api/jobs: not a GET, with a body of 101 bytes | 5 | yes |
| WebKit for Windows (Playwright build) - NOT Safari | POST /api/session: not a GET; POST /api/uploads?tool=linearize-pdf: not a GET, with a body of 3656 bytes; POST /api/jobs: not a GET, with a body of 101 bytes | 4 | yes |

So a tool that uploads is seen to upload, by all the means used below.

**Then the 16 tools.** While every run of section 5.6 is made with marked files:

| Browser | Requests in the browser's record | Requests in the server's log | Not a GET for a file of the build | To another origin | Markers found anywhere | Fetched after the files were chosen and not of an allowed kind | Errors or policy violations in a page |
| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| Chrome | 596 | 51 | 0 | 0 | 0 of 55 | 0 | 0 |
| Edge | 600 | 51 | 0 | 0 | 0 of 55 | 0 | 0 |
| Brave | 596 | 51 | 0 | 0 | 0 of 55 | 0 | 0 |
| Firefox | 545 | 51 | 0 | 0 | 0 of 55 | 0 | 0 |
| WebKit (Windows) | 664 | 501 | 0 | 0 | 0 of 55 | 0 | 0 |

The two counts differ because a browser answers most requests from its own store and never asks the server; both records are judged.

**What a page fetches after files are chosen.** The plan allowed engine modules and fonts and nothing else. That was too narrow for an application that loads its own parts when they are needed (plan, section 15.2), and the rule now knows five kinds of address; a request of any other kind fails the walk. In Chrome the walk fetched, after files had been chosen:

| Kind | Different addresses | What it is |
| --- | ---: | --- |
| engine module or font | 5 | The core with the first task; the picture decoders, the font module and font files with the run that needs them |
| script of the build | 9 | The engine's worker and the loaders of its modules; the scripts of the previews |
| part of the pages' typeface | 1 | The Cyrillic letters of the typeface the pages are set in, when a run typed Cyrillic text for a page number: a browser fetches the letters of an alphabet when text in it first appears on screen |
| PDF.js and its data | 2 | The previews of the chosen files |
| router data of a page of the site | 0 | None in this walk |

Every one of them is a file of the build, the same for every visitor, fetched with GET and without a body, and no marker is in any of them. What such a request can tell the host is that this part of the site was needed - that someone used a picture that is not a JPEG, or text in Cyrillic - and not which file, which name or which text needed it. The privacy page says so.

**The closed ways out, and what is left behind.** On the engine check page, in every browser, from the page and from its worker: a fetch to another site, a fetch and an XMLHttpRequest with a body, a WebSocket, an EventSource, a WebRTC connection, a beacon, a picture and a script from another site, an inline script, code made from text, and a worker inside the worker are refused; normal use causes no violation; and the policy itself stops attempts, not only the lock-down (24 checks). After the walk no browser holds a stored note, a cookie, a database, a cache or a service worker, and no trace of a file name (the storage checks of the page and of the walk).

### 5.8 Workers, encryption, and the end of memory

| Browser | Longest pause of the page while a worker computes, ms | Cancel: until the page knows, ms | New worker and the next task, ms | Browser's AES-256, encrypt, MB/s | Engine's AES-256, encrypt, MB/s | Browser's AES-256, decrypt, MB/s | Engine's AES-256, decrypt, MB/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chrome | 12 | 0.7 | 44 | 156 | 21 | 181 | 67 |
| Edge | 12 | 0.7 | 53 | 358 | 20 | 721 | 64 |
| Brave | 14 | 0.6 | 45 | 462 | 26 | 821 | 86 |
| Firefox | 13 | 0 | 64 | 476 | 26 | 846 | 62 |
| WebKit (Windows) | 53 | 0 | 158 | 83 | 16 | 76 | 33 |

As in step 2a: the pool makes no worker before the first task and never more than the device class allows; a cancelled task ends its worker and the next one gets a new worker; a defect made on purpose is reported as a failure of the engine with its message and the worker is replaced; a worker that falls silent is noticed; a wrong password is an answer, and the worker stays. The browser's own AES is used for large streams and gives the same bytes as the engine's (section 5.1); on a page without it - a plain HTTP address - the engine's AES does the work, which the browser test exercises through another address of the computer.

## 6. Regression: nothing else broke

| Check | Command | Result | Time |
| --- | --- | --- | --- |
| Type check | `npx tsc --noEmit` | no errors |  |
| Lint | `npx eslint .` | no errors, no warnings |  |
| Rust unit tests | `cargo test --workspace` in `local-engine/` | 64 passed, 0 failed (the core 48) |  |
| Nothing is kept between two files | `cargo test -p paperloom-core --features trace-alloc --test keeps_nothing` | passed |  |
| Engine tests, Python engine | `npm run test:engine` | 351 passed, 0 failed | 5 min 49 s |
| Engine tests, Rust engine for the 16 tools | `PAPERLOOM_ENGINE=rust npm run test:engine` | 351 passed, 0 failed | 6 min 17 s |
| Local engine without a browser | `npm run test:local` | 185 of 185 passed | 16 s |
| HTTP tests, all 46 tools through the server | `npm run test:api` | 136 of 136 passed, in 32 groups | 9 min 16 s, with the build |
| Browser test, headless Chrome, three screen sizes | `npm run test:ui` | 62 of 62 checks passed | 10 min 04 s |
| Desktop verification | `node scripts/verify-desktop.mjs` | Chrome 33 of 33; Edge 33 of 33; Brave 33 of 33; Firefox 33 of 33; WebKit (Windows) 32 of 33 | 6 min 53 s for the three Chromium browsers |
| Engine files against their manifest | `npm run check:engine` | as recorded |  |
| Reference against the native engine | `npm run check:reference` | unchanged |  |
| Licences | `npm run check:licences` | 77 packages in the modules, all accepted; the licence texts name every one |  |
| Advisories | `npm run check:advisories`, `npm audit` | 101 Rust packages: nothing known; npm: 0 vulnerabilities |  |

The HTTP tests still run all 46 tools through the server, the 16 included: the server path of a tool stays in the build with a server until phase 5, and the automatic mode of Crop PDF uses it. The browser test uses the 16 tools the way the pages now do, on the device.

The checks of the browser test, in the order it runs them:

1. Pages render without sideways scrolling (desktop)
2. Pages render without sideways scrolling (tablet)
3. Pages render without sideways scrolling (mobile)
4. Homepage has the hero upload, popular tools, six categories, how-it-works and FAQ
5. Homepage tool explorer: category tabs and the search box narrow the list
6. Desktop navigation: the mega menu lists every tool and navigates, and a new page starts at its top
7. Mobile navigation: the drawer opens, expands a category and navigates
8. Unknown addresses show the not-found page
9. All 46 tool pages on a phone: title, upload area, nothing wider than the screen
10. Every kind of workspace fits a phone: files, pages, crop, editor, forms, compare, HTML
11. Remove pages on a phone, by touch: tap two pages, run
12. Add text on a phone, by touch: choose the tool, tap the page, type, run
13. Opened through another address over plain HTTP, as from a phone on the same network: pages are alive, a task runs
14. Merge: homepage upload, tool chooser, reorder by drag, run, download
15. Upload validation: wrong type, too many files, remove and replace
16. Remove pages: thumbnails, click and shift-click selection, range box, run
17. Organize: drag a page, rotate, delete, add a blank page, run
18. Compress on a phone: options, progress, result with savings
19. Password-protected file: prompt, wrong password, right password, unlock
20. A damaged file gives a readable error, not a broken page
21. Preview: the full-size viewer turns pages and zooms, on a desktop and on a phone
22. Drag and drop: files dropped on the upload box are added once, and more can be dropped anywhere
23. Result: pass the file on to another tool, then delete everything from the server
24. Every tool that works on the device has a run from files to result
25. On this device: Merge PDF: two files become one, in the order given
26. On this device: Split PDF: every five pages, three files, downloaded as one ZIP archive
27. On this device: Remove pages: four of twelve, typed as a range
28. On this device: Extract pages: three pages, each as a file of its own
29. On this device: Organize pages: turn one, delete one, add a blank one
30. On this device: Rotate PDF: two files in one task, every page turned
31. On this device: Add page numbers: a text of one's own with the number and the total
32. On this device: Add page numbers in Cyrillic and Chinese: the fonts are fetched when the text needs them
33. On this device: Add watermark: a text across every page
34. On this device: Add watermark: a PNG picture, read by the picture decoders that are fetched for it
35. On this device: Crop PDF: 20 mm off the left and the right, 10 mm off the top and the bottom
36. On this device: Repair PDF: a file whose table of contents is destroyed
37. On this device: Remove metadata: the details are shown first, and are gone afterwards
38. On this device: JPG to PDF: two photos, one page each
39. On this device: PNG to PDF: a PNG and a TIFF of three pages
40. On this device: Protect PDF: a password, typed twice
41. On this device: Unlock PDF: the file asks for its password; a wrong one is refused, the right one opens it
42. On this device: Change permissions: printing and form filling allowed, copying not, behind a permissions password
43. On this device: A file that is not a PDF is turned away with a readable message
44. On this device: A text file is not accepted by a PDF tool
45. On this device: A running task is cancelled; the next one runs in a new worker
46. On this device: The limit of the device: shown, a file above it refused, a large task asked about first
47. On this device: A task that ended with the page is said once, and the device gets a lower limit
48. On this device, tablet size: merge, split, rotate, page numbers, protect, unlock
49. On this device, mobile size: merge, split, rotate, page numbers, protect, unlock
50. All 46 tool pages say where they work: 16 on this device, 30 on the server of this build
51. Crop, automatic trimming: the one task of a local tool that still uses the server says so, and uploads only when it starts
52. A result is passed on: between local tools without a request, to a server tool by uploading it, and back by downloading it
53. Editor toolbar: every control is visible without scrolling, on desktop, tablet and phone
54. Add text: place, type, restyle, drag, run
55. Edit: shapes by dragging, undo and redo, delete with the keyboard
56. Sign: draw a signature in the dialog, place it, run
57. Redact: search finds the text, areas are marked, the text is gone afterwards
58. Crop: resize the frame by its handle, run
59. Fill a form: type, tick, choose, run, values are in the file
60. HTML to PDF: paste code, run; private addresses are refused with a clear message
61. Protect: the password must be typed twice before the action unlocks
62. No accounts: no sign-in, pricing or history anywhere, and the old addresses are gone

**The development server** (`npm run dev`) was started and checked from outside and with a browser: 12 checks, all passed. Its routes answer; the page of a local tool says that files stay on the device, and the page of a server tool that they are sent to the server; six runs of the walk - Merge, Split with its ZIP archive, page numbers in Cyrillic and Chinese with their fonts, a watermark from a PNG picture, Protect, and Unlock with its password prompt - work on the device through the development bundler, which starts the engine's worker in another way than a build does, and send nothing to the server; and a tool that uses the server uploads its file and gives its result. **The production server** (`npm start`) is what the HTTP tests and the browser test run against.

That check passed three times in a row - after it had failed the first time. On its first start since step 2a the development server served pages that did not come to rest, as a page does that reloads again and again; after a restart it never did so again, and five attempts to produce it failed. The same was seen once after phase 1. The cause is not found; what is known, what was tried, and the precaution that was taken - the development server now keeps nothing from one start to the next - is in `docs/05-testing.md`, section 11. It concerns `npm run dev` only: a build has no such mechanism.

**A fresh clone.** The commit of step 2b (`9611180`) was cloned into another folder and installed with `npm ci`, with no Rust toolchain on the path and no Python environment of the project: type check and lint clean, `npm run test:local` 185 of 185, the engine files as their manifest records them, and `npm run build:static` gave the build that went through the browsers - 404 of its 429 files byte for byte once the name of the build is set aside, its 24 pages equal apart from that name and the checksums of the inline scripts that carry it, and the build report apart from its date. After `npm run build` the server of the clone started and answered: its health, the page of a local tool and the page of a server tool with their notes, and the core module as `application/wasm`. The suites that need the server's engine, and the browsers, were not repeated there.

## 7. Found on the way

| Finding | What was done |
| --- | --- |
| **A file protected by MuPDF could not be opened at all.** With the right password the engine said "wrong password"; without one, that the file had no readable pages. Found by the browser walk, whose marked files are written with MuPDF; the engine tests protect their samples with qpdf and saw nothing | A PDF names the description of its protection in its trailer. Most programs write it as an object of its own; MuPDF writes it into the trailer itself. Both are allowed; the PDF library reads only the first form. Such a file is now brought into that form before it is read, in the engine's memory and without moving a byte of it (`trailer.rs`, 4 unit tests). Five files from other programs joined the reference, 12 cases use them, and 17 tests hold both engines to it (section 5.2). Tried with MuPDF (AES-256, AES-128, RC4, with object streams, with only an owner password, after an incremental save), Ghostscript, LibreOffice and qpdf |
| **A merged file was no longer a form.** The fields of a merged file, and of a file organized from several files, were drawn with their values, but the document's list of fields stayed behind with the catalogs of the source files, so no reader offered them for filling in. The server engine keeps them fillable. No existing test looked; the plan had listed "form fields carried through a merge" as not verified anywhere | The list is read from every file before its catalog is left behind and written again for the pages of the new document (`forms.rs`, 3 unit tests). A field of a page that did not come along is not listed, and nothing of it stays in the file. Fields with the same name in two files get names of their own - two filled copies of one form keep both answers - and the result says so. Three tests hold both engines to it; one case joined the reference, and two changed by the 80 to 90 bytes of the list |
| **A task with files of different sizes took half as much memory again as its largest file** (104 MB for ten files of 8 to 32 MB) | Islands: the few bytes kept about each file lay between the files. One list for everything a job keeps (`kept.rs`); section 5.4, finding 3. A feature of the engine's allocator lists what is held (`trace-alloc`, never part of a shipped module), a script shows it for any job in the browser build (`scripts/experiments/trace-allocations.mjs`), and a test fails if a tool keeps anything else between two files |
| **The static build named this computer as the address of the site**: every page carried `http://localhost:3000` as its canonical address, because the build with a server needs an address and the static build inherited the default | A static build names no canonical address unless `APP_URL` is given, and refuses an address of the build computer. The build check knows the site's own host when it is given |
| **The advisory check reported `ttf-parser`**, the crate that read the font tables: no longer maintained (RUSTSEC-2026-0192; a notice, not a vulnerability) | Taken out. The fonts module reads the few tables itself (`crates/fonts/src/sfnt.rs`). Before the crate went, both were compared on the five font files: the glyph of every character from U+0000 to U+10FFFF, the width of every glyph number, every measure and the names - all the same; the reference came out unchanged, and a test pins the result with a checksum per font. The module became 6 kB smaller |
| **The modules shipped without the licences of what is compiled into them.** MIT, BSD and Apache licences ask that their text travels with every copy | `npm run build:engine` writes `public/engine/THIRD-PARTY-LICENSES.txt`: every package in a module, with version, licence, source, the modules it is part of and the licence texts the package itself ships (77 packages, 86 texts). The static build fails without it, the licence check fails if it does not name a package, and the terms page links to it and to the licences of the fonts |
| **The development server served pages that reloaded without end**, on its first start since step 2a; the check of the development server failed on it. Seen once before, after phase 1 | Not explained. A restart ended it, and it could not be produced again in five attempts (`docs/05-testing.md`, section 11). Both times the server had started on what an earlier development server, ended by force, had left in `.next/dev`. As a precaution `npm run dev` keeps nothing from one start to the next any more (`next.config.ts`); the first page after a start takes about five seconds longer. Builds are not concerned |
| Local tools took their limit on the number of files from the server's settings | They take it from the tool (`use-uploads.ts`): a server setting says nothing about what a device can do |
| A page fetched a part of its typeface after files had been chosen - the Cyrillic letters, when Cyrillic text was typed - which the rule of the plan did not allow | The rule was too narrow, not the page wrong (section 5.7; plan, section 15.2). The privacy page now says that the host can tell which parts of the site were needed |
| The check page called its fax sample "a TIFF of 2 pages" | It has 3 pages and always gave 3. The label is corrected |
| The control on a server tool could not be made in a run of the WebKit build alone | It is made in the first browser of every run, the WebKit build included; its record reports the upload as the others do |
| Next.js writes the source text of the engine's worker script into the build as a file of its own (`out/_next/static/media/worker.<checksum>.ts`), besides the script a browser runs | Nothing fetches it - no record of any run holds it - and it is the project's own open source. Left as it is and noted here, so that it surprises nobody |

## 8. Dependencies

Nothing was added to the JavaScript packages of the application in this step (`package.json` is unchanged). What is new is in the engine:

| Module | Packages from other authors | Bytes | Brotli | Mainly |
| --- | ---: | ---: | ---: | --- |
| `core` | 48 | 870,798 | 277,940 | `lopdf` (PDF structure), the RustCrypto crates `aes`, `cbc`, `ecb`, `sha2`, `md-5` (encryption), `flate2` with `miniz_oxide` (compression), `wasm-bindgen` and `js-sys` (browser interface), and what they need |
| `images` | 30 | 853,013 | 235,287 | `image` with its PNG, WebP, GIF, BMP and TIFF decoders, `tiff`, and what they need |
| `fonts` | 6 | 153,758 | 59,940 | `subsetter` (cuts a font down to the glyphs used) and `rustc-hash`; the font tables are read by this project's own code |
| `brotli` | 7 | 207,151 | 59,221 | `brotli-decompressor` 4 and its allocator crates |
| `saslprep` | 8 | 167,986 | 64,233 | the Unicode crates `unicode-normalization`, `unicode-bidi`, `unicode-properties`, `tinyvec`, behind a copy of `stringprep` 0.1.5 |

- **77 packages from other authors** are compiled into the modules, 10 more only run while the modules are built (procedural macros), and 6 more are only in the native test runner. The full list, per module, with version, licence and source: `docs/verification/phase-2b/rust-dependencies.json`. By licence: 63 x MIT or Apache-2.0 (a choice, some with a third); 7 x MIT; 2 x BSD-3-Clause; 2 x Unlicense OR MIT; 2 x BSD-3-Clause OR Apache-2.0; 1 x BSD-3-Clause/MIT. Every licence a package names has to be on the list of accepted ones, also where the package offers a choice (`scripts/check-engine-licences.mjs`).
- **Two stand-ins** of this project take the place of crates in the PDF library's dependency tree: `brotli-decompressor` (no code from elsewhere) and `stringprep`, which holds a copy of `stringprep` 0.1.5 (MIT or Apache-2.0, texts next to it) that is compiled only into the module `saslprep` and the native program.
- **Five font files**: Noto Sans Regular, Bold, Italic and Bold Italic (SIL Open Font License 1.1) and Droid Sans Fallback (Apache License 2.0), unchanged, with their licences in `public/engine/FONT-LICENSES.txt`.
- **Audits**: osv.dev, which includes the RustSec advisories, was asked about all 101 packages of `local-engine/Cargo.lock` in their exact versions on 2026-12-02: nothing known. The check fails on notices as well as on vulnerabilities, so that a person looks at each; that is how `ttf-parser` was found. `npm audit`: 0 vulnerabilities. `cargo audit` and `clippy` are not installed on this computer and were not run.
- **For tests only, outside the repository**: a portable Firefox, and a WebKit build for Windows with its driver. MuPDF, qpdf, Ghostscript and LibreOffice are development checkers and sample writers; none is shipped with the local tools.
- **Not added**: analytics, error reporting, fonts or scripts from other hosts, any service.

Not done in this step, and to be done before the site is published: the same list of licence texts for the JavaScript packages that are part of the pages (React, Next.js, PDF.js, the typeface Inter and others). They were part of the application before this step and are unchanged by it.

## 9. The first version: untouched

Decided for this step (`docs/09-phase-2-plan.md`, section 15.1): the tag and the archive of the first version stay exactly as they are, with the note of `docs/10-phase-2-verification.md`, section 7, that they lack five source files which a rule of `.gitignore` had hidden. Checked at the end of the step: the tag `v1-server` names commit `2b74c8d`, as before, and `paperloom-v1-server.zip` has 5,699,252 bytes and the SHA-256 `BF507330D7A7341BF30D50B4526151B86441DE8B8BBA1F8736F0737A17A79576`, as before. No second archive was made.

## 10. Deferred, and open

**Deferred by decision** (`docs/09-phase-2-plan.md`, sections 13 and 15.1). None of these was checked, and no result on this page stands for them:

- **Every phone.** No Android phone and no iPhone was used. The memory classes for phones are the provisional values of the plan; whether a phone's browser gives a page 256 MB, or takes the tab away first, is not known. The tools are built so that these numbers can change without changing a tool.
- **Safari**, on an iPhone, an iPad or a Mac. The WebKit build for Windows passes everything and is not Safari.
- **A real host**: HTTPS, the response headers as a host sends them, what a visitor downloads at the host's compression, and whether the host serves the font files. What the host has to do is in `docs/04-deployment.md`, section 8.

How to make these checks when the devices and the host are there: put `out/` on the host as it is, open `https://<the site>/engine-check?auto=1&heavy=1` on each device, wait for the verdict, press **Save the report**, and add the files to `docs/verification/phase-2b/`. The page writes down each step of the memory checks before it takes it, so its answer survives a tab that is taken away. Then use the tools by hand with large files of the device's own. The build that went through the five browsers is in the hand-over folder as `paperloom-static-step-2b.zip` (429 files, 15.6 MB); what is inside the archive is what goes on the host. It includes the sample files of the engine check (22 MB), which a build for visitors does not need.

**Open, and not a matter of devices:**

- The automatic mode of Crop PDF needs to see what a page draws and comes with the render module of phase 3. Until then it uses the server in the build that has one and is absent from the static build.
- Files of text and structure need 5 to 9 times their size and are not covered by the estimate (section 5.4, finding 6).
- The estimate for pictures that are not JPEG is a guess of twelve times the file size until the decoders read the dimensions first.
- The licence texts of the JavaScript packages in the pages (section 8).
- The other 30 tools still upload. "No tool sends a file" is a statement about 16 tools until phase 5.

## 11. Repeating it

```bash
npm run check:prepare          # the samples of the engine check, for the static build
npm run build:static           # out/
npm run build                  # the build with a server: the control of the verification uses it
node scripts/verify-desktop.mjs                                   # Chrome, Edge, Brave
node scripts/verify-desktop.mjs --browsers firefox --firefox <path to firefox.exe>
node scripts/verify-desktop.mjs --browsers webkit --playwright <folder that holds node_modules/playwright-core>

npm test                       # engine, local engine, HTTP and browser tests
PAPERLOOM_ENGINE=rust npm run test:engine      # the 16 tools through the native Rust engine (needs the built program)
node scripts/measure-engine-memory.mjs         # memory of 74 jobs in Node
npm run check:engine && npm run check:licences && npm run check:advisories
```

After a change to the Rust code: `npm run build:engine`, then `npm run check:reference` - which says "unchanged" when the native engine still gives the committed results - and the commands above. The verification writes its reports to `docs/verification/phase-2b/` unless `--out` names another folder.

## 12. Files of this verification

| File | Holds |
| --- | --- |
| `docs/verification/phase-2b/chrome.json`, `edge.json`, `brave.json`, `firefox.json`, `webkit.json` | The report of each browser: every step, the control, the report of the engine check page with all its checks and measurements, every run of the walk with what it fetched, the memory ramp, the interrupted task |
| `docs/verification/phase-2b/*.png` | The engine check page at the end of each run |
| `docs/verification/phase-2b/summary.json` | Steps and checks per browser |
| `docs/verification/phase-2b/engine-memory-node.json` | Memory of 74 jobs, measured in Node |
| `docs/verification/phase-2b/result-sizes.json` | Size of the results, server engine and local engine |
| `docs/verification/phase-2b/rust-dependencies.json`, `rust-advisories.json` | Packages per module with licences; the answer of the advisory database |
| `tests/engine/reference/` | The 31 sample files and what the native engine makes of the 137 cases |
| `public/engine/` | The five modules and five fonts that were verified, with their manifest and licences |
