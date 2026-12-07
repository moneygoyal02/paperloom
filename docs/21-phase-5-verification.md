# Phase 5 - the server leaves: the site is plain files

Written on 7 December 2026. It follows `docs/08-local-processing-plan.md`, section 9, and the word of 7 December 2026 (section 10 there): EPUB to PDF ships in version 1 with one sentence on its page about links inside a book, phase 5 follows at once, and phones, Safari and a live host stay deferred. After this phase the repository holds **no server**: no route, no database, no queue, no Python engine, no container. `npm run build` writes a folder of files, and that folder is the site.

**Read sections 2, 5, 7 and 9 first.** Section 2 is what left and what stayed. Section 5 is what became of Python, which is still used - by the checks, never by the site. Section 7 is what the last verification found: two notices of the database of known faults that are a day old, a check of the browser test that had read a page before it was drawn, and one notice about a tool of the linter. Section 9 is what is left for the owner.

## 1. What is verified, and what is not

| | State |
| --- | --- |
| The repository holds no server: no route, no code of one, no database, no package one would need | Verified: by tests that read the repository (`tests/engine/site.test.ts`), by the checks of the build, and by a fresh clone that is built with nothing but Node (sections 3 and 8) |
| All 43 tools work from the files of the build | Verified: the browser test, 108 of 108 checks, and the walk through every tool in five desktop browsers (section 8) |
| Nothing is transmitted: no file, no name, no password, no line of text | Verified in five browsers with 110 markers, three records of every request, and the control that shows the records see an upload (section 8) |
| The page of EPUB to PDF says first, in one sentence, that links inside a book are plain text in the PDF | Verified: a test in Node, the browser test, the walk in five browsers, and the check of the development server (section 4) |
| The engine gives the results it gave before the phase | Verified: its modules were built again for three sentences (section 6), and the 503 cases of the reference give the same bytes |
| The tests of the engine as a native program pass without the Python engine | Verified: 313 passed, and every test that left or came is named (section 5) |
| The reader that judges results now gives the answers of the one that left with the Python engine | Verified before that one was deleted: 675 questions on 67 files, every answer equal (section 5) |
| The development server (`npm run dev`) | Verified with a one-off script: 40 checks, nine tools among them (section 8) |
| A real host: the files behind HTTPS, with the headers as a host sends them | **Not tried.** Deferred by decision. The guide (`docs/04-deployment.md`) describes three hosts from their documentation; none was used |
| Phones and Safari | Deferred by decision, as before |
| The site without a connection, once it was opened ("offline mode") | **Not built.** The plan named it as optional |
| The commands for people who work on the site, on anything but Windows | **Not run.** The scripts are written for Linux and macOS as well; nobody tried them there |

## 2. What left, and what stayed

| What left | Files | Lines |
| --- | --- | --- |
| The server: `server.mjs`, `src/server` (uploads, tasks, the queue and its workers, the storage and its clean-up, the limits, the checks of what is uploaded and fetched), the nine routes under `src/app/api`, `src/instrumentation.server.ts` | 28 | 2,713 |
| The Python engine, `engine/pdfengine` | 11 | 5,066 |
| The HTTP tests, `tests/api` (131 tests) | 8 | 3,211 |
| The database: `db/migrations`, and the package that read it | 2 | 205 |
| The container: `Dockerfile`, `docker-compose.yml`, `.dockerignore` | 3 | 150 |
| The scripts of the server and of its engine: `scripts/worker.ts`, `migrate.ts`, `env.ts`, `setup-tools.ps1`, `setup-engine.mjs`, `run-engine-tests.mjs` | 6 | 254 |

With them went what only they used: in `src/lib` the validation of a task's options for the server (`tools/validate.ts`), the limits of an upload (`limits.ts`) and the question which of two builds this is (`build-target.ts`); four experiments that compared the engine with the Python engine (`scripts/experiments/compare-edits.py`, `compare-form-fields.py`, `result-sizes.py`, `time-server-engine.py` - what they found stays in `docs/verification`); and the folder `tools/` of the development computer, with LibreOffice, Ghostscript and the language data of a server, which was never in a commit.

**In numbers.** Outside `docs/`, the commit that removes the server (`09a7077`) changes 200 files, removes 15,909 lines and adds 2,488; the repository had 812 files before it and has 766 after it. `package.json` names 11 packages the site is built from (16 before: the database driver, the archive writer and the validation library left, and the browser driver and the TypeScript runner are named as what they are, tools for development); the lock file has 506 packages, six fewer. `.env.example` has five settings where it had 31. The Python environment names 11 packages where it named 13: the three that turned PDFs into Word documents, Word documents into web pages and read old workbooks for the server left, and one that was always there because another needs it is named, since a script of the samples uses it itself.

**What stayed, and why it is no server.**

- **`npm run dev`** starts the development server of Next.js. It serves the pages while somebody works on them, and nothing else: no address of it takes a file, and what the routes answered is "not found" now, asked six ways (section 8).
- **`scripts/serve-static.mjs`** (`npm run serve`) hands out the files of a build with the headers the build wrote, as a host would. The browser test and the verification use it; it is for looking at a build, not for publishing one.
- **Python** is the language of the checks (section 5), and **the native program of the engine** (`local-engine/crates/cli`) is what those checks and the reference run. Neither is in a build.
- **The tag `v1-server`** names the whole first version, with its server; nothing of this phase touched it.

**In the interface** nothing reaches for a server any more, so the words and the parts that did are gone: a tool has no `execution` in the registry - it is the engine's work, or the one that the browser prints -, the files of a task are "chosen", not "uploaded" (`use-chosen-files.ts`), a result has no "delete from the server" and no time after which it is deleted, and no page sets a cookie. `tests/engine/registry.test.ts` holds that no tool speaks of a server that takes files, of uploading, of a queue or of files that are kept.

## 3. One build, and what it is checked for

There were two builds - one with a server, one of plain files. There is one now: `npm run build` (`scripts/build.mjs`) copies the files of PDF.js, compares the engine's files with their manifest, lets Next.js export the pages (`output: "export"` in `next.config.ts`), and then `scripts/harden-static.ts` writes the policy into every page and into the header files of static hosts, puts the lock in front of every script, and refuses a build that breaks a rule. What it writes: **51 pages, 43 of them tools - 42 the work of the engine in the visitor's browser, one printed by the browser itself -, 695 files, 81.2 MB**, of which 116 files and 23.8 MB are the samples of the page that checks the engine in a visitor's browser.

What the build is checked for is what it was checked for since phase 2 (`docs/09-phase-2-plan.md`): the policy, the checksums of the scripts, the sizes of the modules against their limits, the addresses of other sites in the built files. New with this phase:

- every tool of the registry has its page, and the three tools that left with step 4b have none;
- the build has no folder `/api`;
- **no built script or page names a route of the first server** (`/api/uploads`, `/api/jobs`, `/api/inspect`, `/api/session`, `/api/health`) - a script that still asked for one would be code of the server's time that had stayed;
- no built page holds a sentence of that time: "sends your files to the server", "deleted automatically after", "Delete files now", "files are still uploading" and three more.

`next.config.ts` is one configuration instead of two: for a build it says "export" and nothing else; for the development server it adds the headers of a policy - this site only, no form to post, nothing framed - and the hosts that may reach it from the network. The rule of the linter that forbids a request or a connection of any kind covers all of `src/` now, but for the one module that fetches the engine's own files, the one that closes these interfaces and so has to name them, the generated code of the modules, and the page that checks the engine, which tries the doors that have to be shut (`eslint.config.mjs`).

## 4. What the site says of itself now

**EPUB to PDF.** The first thing its page says, in one sentence: "Links inside the book - from its table of contents to a chapter, from a number to its footnote - are plain text in the PDF, not links." The sentence is the first note of the tool in the registry, so it stands at the top of the notes on the page; the answer to "Do the links and the table of contents work?" says the same in the same words, and the result of a conversion still counts the links of the book that became text. Held by `tests/engine/registry.test.ts` (it is the first note, it is one sentence, it names the table of contents and the footnotes), by the run of the tool in the browser test and in the walk of five browsers, which read the first note of the page and compare it letter for letter, and by the check of the development server.

**The security page.** `docs/20-phase-4c-verification.md`, section 10, named one sentence that said a little more than is closed: "A page that cannot send your files anywhere". What holds is said now, in two places. The principle is headed "No connection to anyone else": the policy lets a page fetch files of this site and nothing else, the interfaces a page could send data with are switched off before any other script runs, and "what remains is asking this site for its own files, which is how the pages and the program arrive; the site puts nothing of a document into such a request". And "What we cannot promise" says the two things no policy can: that whoever serves a copy of the files could serve changed ones - "the checksums guard the program against damage on the way, not against the host that hands out both" -, and that the policy "cannot rule out every request to this site itself", so that nothing of a document goes into one "is a property of the site's code: its tests record every request while each tool is used, and look for anything of the files in them".

**The other pages.** The privacy page describes a site that consists of files: what a host learns from a request, that a part fetched on demand tells the host that it was needed and not for which file, no cookie, the two small notes a browser may keep, and no third party. The terms name the licences that travel with the build, the Office module's among them. The homepage, the list of tools and every tool page say one thing where they said one of two: the files stay on the device. `tests/engine/site.test.ts` holds the sentences, and that no page says what was true of the version with a server.

**Three sentences of the engine** spoke of uploading: a page order "refers to a file that was not uploaded", an image element likewise, and a picture written into a task was "too large" with the advice to "upload" it. They say now: "The page order refers to a file that is not part of the task.", "An image element refers to a file that is not part of the task." and "An inline image is too large. Add it as a file instead." That is why the modules were built again (section 6).

## 5. Python: no part of the site, a tool of the checks

The folder `engine/` is gone. What it held were two things of different kinds, and only one of them was the server's.

**The Python engine** (`engine/pdfengine`, 5,066 lines) did the work of the tools on the server, with PyMuPDF. It is deleted. Nothing in a build ever came from it.

**The tests that were written against it** became the tests of the engine as a native program, in `tests/native` (`npm run test:native`). They had run both engines since phase 2, the Python engine by default and the Rust engine's native program on request; now they run the native program and nothing else. The program holds the 36 tools the engine's four modules hold; the other seven are tested where they work - Word, Excel, PowerPoint and EPUB to PDF as the Office module, Linearize PDF and PDF to PowerPoint as the worker puts them together (`tests/engine`), HTML to PDF as the browser prints it (`tests/ui`).

| | Tests |
| --- | --- |
| Before the phase (`engine/tests`, with the Rust engine for the tools it holds) | 347 |
| Left, because only the Python engine could run them: Linearize PDF 8 and PDF to PowerPoint 7 - their own tests, and their share of the tests every tool is given -; the converters of the server for Word, Excel, PowerPoint, EPUB and a first HTML renderer 18; "two files of the same name" for those converters 5, of which the one for TXT to PDF stays as a test of its own; the command line of the Python program 5; one about the Python engine's own noise when it writes a file again 1 | − 44 |
| New: the same-name test for TXT to PDF 1; how the native program is spoken to - one line as the answer, codes that stay, nothing but the answer on a damaged file, names and options in any script - 4 (`test_program_and_robustness.py`); the second reader itself 5 (`test_second_reader.py`) | + 10 |
| Now (`tests/native`) | **313**, all passed |

\[ 347 - 44 + 10 = 313 \]

Of the 313, 304 give the program jobs - 442 of them, of 38 kinds: the 36 tools and the two questions a page asks of a file -, which are the 304 tests and the 442 jobs that went through the Rust engine before the phase (`docs/19-phase-4b-verification.md`, section 11). The other nine are the four that speak to the program directly and the five that test the second reader. Nothing that was tested of the engine left; what left are tests of code that is gone. The tools those tests also touched are held where they work: Linearize PDF by `tests/engine/web-view.test.ts` and 18 cases of the reference, PDF to PowerPoint by `slides.test.ts` and 16 cases, the conversions of Office documents and books by `office.test.ts`, `book.test.ts` and 64 cases - and each by its run in the browsers.

**One thing only the server's tests had held** was found while their list was gone through: two presentations in one task of PowerPoint to PDF. The HTTP tests gave every batch tool two files, and no case of the reference gives this tool two. `tests/engine/office.test.ts` holds it for the converter of the device now - two presentations, one of them saved as a show, a PDF for each, and each the file its presentation gives alone -, and with it each of the 25 tools that take more than one file is run with at least two that give a result: 23 in cases of the reference, PDF to JPG in `tests/native`, PowerPoint to PDF here (`docs/05-testing.md`, section 6).

**The second reader.** A test does not ask the engine whether the engine was right. Results are read by MuPDF and qpdf, and the browser tests used to ask the Python engine's own inspector to do that reading (`pdfengine.inspection`). That inspector is replaced by a file that stands alone, `tests/ui/inspect_pdf.py`: what a file is, where phrases and patterns stand in it, the fields of a form - MuPDF and nothing of the project. **Before the old one was deleted the two were asked the same 675 questions**, on the 67 PDFs of the reference and of the browser test - three questions each, without a password, with a wrong one, and for protected files with seven more -, and every answer was the same, compared as text. Five tests hold the new one to what it says (`tests/native/test_second_reader.py`).

**What Python is for now**, all of it in `tests/.venv` (`npm run setup:checks`, from `tests/requirements.txt`: MuPDF, qpdf, pyHanko, Pillow and the writers of the Office samples):

- the tests of the native program (`tests/native`);
- the second opinions of the browser test and of the verification about a result (`tests/ui/*.py`: a PDF, a picture, a presentation, a signature);
- the scripts that make sample documents (`scripts/make-*.py`) and the experiments that compare results (`scripts/experiments`).

None of it is needed to install, build or publish the site: `npm ci` and `npm run build` need Node and nothing else, which the fresh clone shows (section 8). `scripts/checks-python.mjs` is the one place that knows where the environment is; a script that needs it and does not find it says how to make it. The programs of the server's time that some scripts for samples still call - LibreOffice, Ghostscript - are looked for where the computer has them (`SOFFICE_PATH`, `GHOSTSCRIPT_PATH`, the path), never in the repository; the tests need neither.

## 6. The engine was built again - for three sentences

The three sentences of section 4 are in the Rust code of the core and of the module that puts things on pages, so the four modules that run tasks were built again (`npm run build:engine`), and their names, which carry their checksums, changed:

| Module | Before | Now | Size as it travels (Brotli), before and now |
| --- | --- | --- | --- |
| core | `core-0b77ea6c0ca4a906.wasm` | `core-ba1d48f0b7a93a68.wasm` | 299,008 and 298,922 bytes, of a target of 300,000 |
| edit | `edit-4d2e97718bcc80b9.wasm` | `edit-3c8d772b36d423e6.wasm` | 358,368 and 358,681 bytes, of 360,000 |
| render | `render-ce1cb4a732f0cf51.wasm` | `render-94d96d2aa5f293e3.wasm` | 1,590,762 and 1,590,256 bytes, of 1,600,000 |
| sign | `sign-ba06839f10ec7fec.wasm` | `sign-8f12d5ecdd6c997f.wasm` | 456,814 and 456,736 bytes, of 460,000 |

The other modules - picture decoders, fonts, the Brotli decoder, the password preparation -, the two helpers and the Office module are the files they were, byte for byte.

**The results are the results they were.** `npm run check:reference` built the native program from the same sources and wrote the reference again: of its 503 cases, the expected bytes of every one are unchanged, and the manifest differs in the two messages that changed and in its date. The 696 tests in Node then compare the new modules with that reference, and every browser of the verification does the same on its engine page.

## 7. What the last verification found

### 7.1 Two notices of the database of known faults, a day old

`npm run check:advisories` asks the database of known faults about every package of the two lock files, in the version that is used. On 7 December it failed, as it is made to when it meets something nobody has looked at: **two notices published on 6 December 2026 about `serde_json` 1.0.154**, the package that reads and writes JSON.

| | What it says |
| --- | --- |
| RUSTSEC-2026-0649 | Where a program reads a `RawValue` - a piece of JSON kept as text - out of a map of values that was made from somebody else's text, the piece can be something that is not one valid value |
| RUSTSEC-2026-0650 | The reader stops at 128 levels of nesting so that a text cannot use up the stack; a text that uses the key by which a `RawValue` is recognised could start the count anew at every level, and end the program |

Both are mended in 1.0.157, which came out on 7 December at 03:08 UTC - hours before the check ran, and the third version in nine hours.

**Neither touches anything of this project, because the code they are about is not compiled into it.** Four things were looked at:

1. **The source.** `RawValue`, and the key `$serde_json::private::RawValue`, exist only where `serde_json` is built with its feature `raw_value`: in the source of 1.0.154 every line that handles the key stands behind that feature.
2. **What is built.** `cargo tree -e features -i serde_json` names the features "default" and "std" and no other - for the Office module, built for WebAssembly, and for the engine's workspace.
3. **The file a browser fetches.** The published Office module (46,168,646 bytes unpacked, the file `local-engine/office/published.json` records by its checksum) was searched for the key. It is not there; the messages of the JSON reader, searched for as a control, are.
4. **Who reads JSON at all.** In the Office module nothing reads JSON text that comes out of a visitor's document: the converter makes JSON values of what it has read from the XML of a document, and the typesetter reads JSON text only where a text in its own language loads a data file or names a package, neither of which the converter writes. In the engine's workspace the package is part of the native program for tests alone, and of no module a browser fetches.

**What was done.** Both notices are written down in `local-engine/office/advisories.json` with this, as looked at and accepted on the assessment - as the nine of step 4a were, which the owner then confirmed. The check passes again: 11 findings, each with its entry (`docs/verification/phase-5/rust-advisories.json`).

**What was not done: taking the mended version now.** It would make the Office module another file than the one that was measured against Microsoft Office in step 4a and went through five browsers today, and would build it on a release that was hours old - for nothing a visitor can reach. It belongs with the next build of that module: `cargo update -p serde_json --precise 1.0.157` in `local-engine` and in `local-engine/office`, `node scripts/build-office.mjs`, `npm run build:engine`, `npm run check:reference` - which shows whether every result is still the same file -, and the tests. The two entries then leave the list. **This is the owner's to overrule**: an entry set to "open" makes the check fail until it is settled (section 9).

### 7.2 A check of the browser test read a page before it was drawn

The first run of the browser test on the last build passed 107 of 108 checks. The one that failed opens the full-size viewer and says "page 1 is an upright page" - and had measured a page that was wider than high.

**The cause was in the check, not in the viewer**, and it was measured rather than assumed (a one-off script; twelve openings of the viewer, six at the size of a desktop and six at that of a phone, with the processor slowed down by nothing, by four and by eight). The dialog shows its canvas at once and draws the page into it a moment later; until then the canvas is empty and has the size every empty canvas has, 300 by 150 pixels, and a spinner turns in the dialog. The check had waited for "a canvas wider than 100 pixels" - which the empty one is.

| | Frames with a canvas | Of them accepted as "the page is there" | Of those, the empty canvas |
| --- | --- | --- | --- |
| The check as it was | 735 | 735 | **27** - two or three frames of every opening, over 2 to 64 milliseconds |
| The check as it is: the page is there when the spinner is gone | 735 | 694 | 0 |

So every run of the check had two or three frames in which it could read the empty canvas, and on a computer that was busy with other work it did, once. It waits for the spinner to go now (`tests/ui/smoke.mjs`); it passed three times alone and in the second full run, 108 of 108. The build did not change between the two runs. The other checks that wait for a canvas either wait first for something that exists only once a page is drawn, or measure nothing of the canvas.

One thing it showed about the application, which was left as it is: for those few frames the viewer - and likewise the editor, the crop tool and the form view - shows a small white sheet of 300 by 150 pixels where the page is about to appear. It is not wrong, and not pretty.

### 7.3 One notice about a tool of the linter

The fresh clone of the phase's first commit (`09a7077`) installed its packages with `npm ci`, and npm ended with a line of its own: "1 low severity vulnerability". `npm audit` names it: `minimatch` 11.0.9, the package that matches file names against patterns, in a notice of 4 December 2026 (GHSA-3924-r96c-gp9w) - whoever can hand it a prepared set of options can change what a later match of the same pattern answers.

It is in the repository through the linter alone - ESLint, and the reader of TypeScript the linter uses; the lock file marks it as a package of development -, it is given the project's own patterns, and nothing of it is in a build. The mended version, 11.0.10, is a week old and needs the same two packages. **The lock file names it now**: three lines - the version, the address and the checksum, which `npm ci` compares with what it fetches. With it `npm audit` finds nothing, and the linter reads the same 142 files as before and finds nothing in them.

`npm run check:advisories` asks about the Rust packages and the two helpers. For the packages from npm the tool is `npm audit`; `docs/04-deployment.md`, section 7, names it now, and says which of its findings concern what a visitor fetches: those in the 28 packages the pages are built from.

## 8. Tests

All on 7 December 2026, one after the other. The build is the one the repository gives: after it was made and went through the browsers, four files outside `docs/` changed, none of them part of a build - the check of section 7.2, the list of section 7.1, the test of two presentations (section 5) and the lock file with the linter's package (section 7.3) -, and the type check, the lint and the tests in Node were run again after each.

| Suite | Result |
| --- | --- |
| Type check, lint | clean |
| Tests of the tools in Node (`npm run test:local`) | 696 of 696 (about a minute): the 503 cases of the reference, each compared with what the new modules make of it; six tests more than before the phase - the five of `site.test.ts`, and one more of the registry, whose tests about "where a tool runs" became tests about what a tool is |
| Rust tests (`cargo test --workspace` in `local-engine`) | 263 passed, none failed |
| Tests of the native program (`npm run test:native`) | 313 passed (47 s); 442 jobs (section 5) |
| The files of the engine, of the Office module and of the helpers against their records (`check:engine`, `check:helpers`) | as recorded |
| Licences (`check:licences`) | 140 packages in the modules a browser fetches, 349 in the Office module, every one named in the files that travel with the build |
| Known faults (`check:advisories`) | 11 findings, each looked at: the nine of step 4a and the two of section 7.1 |
| Known faults of the packages from npm (`npm audit`) | none, since the lock file names the mended version of one tool of the linter (section 7.3) |
| The build (`npm run build`) | 51 pages, 43 tools, 695 files; every check of section 3 passes |
| Browser test in Chrome at three screen sizes (`npm run test:ui`) | 108 of 108 checks (13 min 9 s), on the second run; 107 on the first (section 7.2) |
| The development server (`npm run dev`), with a one-off script | 40 checks: what the routes of the first version answered is "not found", asked six ways; the server sends its policy; the homepage says that nothing is uploaded and counts 43 tools; the pages of seven tools say that the files stay on this device, and the page of EPUB to PDF says its sentence first; the three tools that left and a page of phase 1 answer "not found"; the four modules that run tasks, the decoder, qpdf and the two files of the Office module arrive with the bytes of the manifest; nine runs go through it on the device, each fetching what it should and nothing else of the engine; a Word document with a text box and two shapes, and a book that is protected against copying, are answered when they are chosen; no warning or error in its log |
| A fresh clone of the commit (`28adc55`), installed and built with nothing but Node - no Rust toolchain on the path, no Python environment, no file of the working copy | `npm ci` finds no known fault among the packages; the type check and the lint are clean; 696 of 696 tests pass; the engine files, the Office module and the two helpers are as they are recorded; `npm run build:helpers` leaves no file changed; and `npm run build` gives the build that went through the browsers - 393 of its 695 files byte for byte, 250 more once the name of the build is set aside, its 51 pages equal apart from that name and the checksums of the inline scripts that carry it, and the build report apart from its date. Then the Python environment of the checks was made in the clone (`npm run setup:checks`), and with it ten checks of the browser test passed on the clone's own build - the pages, the 43 tool pages, and Merge PDF, Redact PDF, Word to PDF, Sign PDF, EPUB to PDF and the recognition of a scan from files to a result that MuPDF reads - and the tests of the native program, given the program of the working copy since the clone has no Rust: 312 passed, and the one that needs Ghostscript was skipped. No file of the clone differed from the commit afterwards |

**Five browsers on one computer** (Windows 11 Pro 10.0.26300, Intel Core i5-12500H with 16 logical processors, 31.7 GB of memory, Node.js 22.14.0), each with a profile of its own, on the build with the headers a host would send (`scripts/serve-static.mjs`). `docs/verification/phase-5/` holds the report of each.

| Browser | Steps | Checks of the engine page | Tools walked |
| --- | --- | --- | --- |
| Google Chrome 139.0.7258.139 | 38 of 38 | 740 passed, none failed; 21 more are for information | 66 runs through all 43 tools, every one as expected; no marker in any request, nothing to another origin |
| Microsoft Edge 159.0.4402.43 | 38 of 38 | 740 passed, none failed; 21 more are for information | 66 runs through all 43 tools, every one as expected; no marker in any request, nothing to another origin |
| Brave (Chromium 158.0.8127.108) | 38 of 38 | 740 passed, none failed; 21 more are for information | 66 runs through all 43 tools, every one as expected; no marker in any request, nothing to another origin |
| Mozilla Firefox 161.0.1, the portable copy for tests | 38 of 38 | 740 passed, none failed; 21 more are for information | 66 runs through all 43 tools, every one as expected; no marker in any request, nothing to another origin |
| WebKit 27.2, the Playwright build for Windows - **not Safari** | 37 of 38, and one that cannot be run in it: the test has no way to end the process of this browser's page from outside | 740 passed, none failed; 21 more are for information | 66 runs through all 43 tools, every one as expected; no marker in any request, nothing to another origin |

These are the runs of 7 December on the last build of the phase; a run took seven and a half to ten and a half minutes. In each the control came first: the page's own `fetch` refused to send the book - "This application does not send data" -, the `fetch` of an empty frame sent it and was answered with "method not allowed", and the records showed the request and the markers in it. After the run of Firefox the folders and the keys its copy leaves outside its own folder were removed again (`docs/05-testing.md`, section 16).

What a run does is what it did in step 4c (`docs/20-phase-4c-verification.md`, sections 7 and 9), on a build that has no other kind: the control first - a page of the site sends the site a marked book on purpose, and the records have to show it -, then the pages and their policy, the 740 checks of the engine page, and the walk of 66 runs through all 43 tools with marked files, the run of EPUB to PDF now reading the sentence of section 4 on its page.

## 9. For the owner, and what is left

1. **The licence is a choice again.** The repository is marked AGPL-3.0-or-later. That was a consequence of the first version, whose server ran MuPDF and could call Ghostscript. The site as it is contains neither: what a browser fetches is Paperloom's own code and packages under permissive licences, and MuPDF is used by the checks alone. Nothing was changed about the licence in this phase; whether the project keeps it is the owner's decision (`README.md`, "Licence").
2. **The two notices about `serde_json`** (section 7.1) are accepted on the assessment that their code is not in any module, and the mended version is left for the next build of the Office module. Say so if it is to be taken now: it is a build of that module, the reference, and the five browsers again.
3. **A host.** The plan says phase 5 is done when the tests that inspect every request pass "on the chosen host". They pass on the files, served on this computer with the headers the build writes for a host. No host was chosen or used, by decision. `docs/04-deployment.md` describes hosts from their documentation; the first deployment is where it is tried, and section 6 of that page says what to look at then: the engine page (`/engine-check`) in a browser there, the headers of a page and of a module, one tool of each kind, and the network while a tool works.
4. **The site without a connection** - opened once, used later offline - is not built. The plan named it as optional; it would need a service worker, which the policy and the verification ("the browser keeps nothing") would have to learn about.
5. **Phones and Safari**: deferred as before. The limits for phones are still the cautious ones nobody has confirmed on a phone.
6. As before: the print dialog of each browser used by a person; Adobe Acrobat's verdict on a signature; a warning in the other tools when a file they write anew carried a signature.

**Decided by the owner on 7 December 2026**, after this page was written (`docs/08-local-processing-plan.md`, section 10):

- **Point 1, the licence: the MIT License.** `LICENSE`, `package.json` and the Cargo manifests name it; the terms page says so and links to the text, which is a file of every build (`LICENSE.txt`), and the build refuses to be made without it. `README.md`, "Licence", says what goes with the choice: the licences of the software from other authors, which stay theirs; one font of the Office module that is under the GPL with an exception the MIT License meets; and MuPDF, which the checks still use.
- **Point 2, the two notices about `serde_json`: they stay recorded as assessed**, and the mended version is taken with the next build of the Office module.
- **Point 3, a host**: the owner puts a build with the samples of the engine check on Cloudflare Pages for the checks that were deferred - the real host, an Android phone, an iPhone with Safari. `docs/04-deployment.md`, section 2, says how that build and the one for visitors are made side by side.

After these decisions the engine was built once more, from the sources as they are, in the folder the repository has now: its eight modules are the files that are committed, byte for byte, and so are the manifest and the texts of the licences (`npm run build:engine`, in another folder of the computer than the one it had been built in before): naming a licence in the Cargo manifests changes nothing in a module, and neither does the folder the engine is built in.
