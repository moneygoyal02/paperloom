# Phase 3, step 3c - the delicate and the borrowed, and its desktop verification

Status: built and verified on 3 and 4 December 2026, on desktop browsers, as decided for phase 2 and kept for phase 3 (`docs/12-phase-3-plan.md`). This page is the record of step 3c: what was built, what was run, what was measured, what was found on the way, and what is still open. Every figure here is a result of the code that ships - the engine in `local-engine/`, its WebAssembly build and the two helpers in `public/engine/`, the application in `src/` - on one computer. Nothing on this page is a prototype figure, and nothing that was not checked is presented as passed: phones, Safari and a real host are **deferred**, and section 11 says exactly what that leaves open.

**With this step phase 3 is complete on desktop browsers: 35 of the 46 tools process files in the browser**, and no part of any of them uses a server. The other eleven use the server until phase 4, where eight of them become local and three leave the interface (`docs/08-local-processing-plan.md`, section 6).

The plan of phase 3 with its acceptance criteria is `docs/12-phase-3-plan.md`; its section 7 holds the decisions of this step. The steps before this one, with their own verifications, are `docs/13-phase-3a-verification.md` and `docs/14-phase-3b-verification.md`.

## 1. The acceptance criteria

The criteria of the plan (`docs/12-phase-3-plan.md`, section 5), each with what was found.

| Criterion | Result | Evidence |
| --- | --- | --- |
| 1. Scope | **Met.** | Redact PDF, Compare PDF, PDF to HTML, TXT to PDF, Compress PDF and Optimize PDF run in the browser, and so do the two parts of older tools that had stayed on the server: recognising the text of scanned pages in PDF to TXT, and the eraser of Edit PDF. 35 of the 46 tools are local; the other eleven use the server as before. The static build holds exactly these 35 tool pages - checked by the build itself and, in every browser, by a step of the verification that reads the pages - and nothing in it is held back: the mark by which a part of a local tool could ask for a server is gone from the registry. Four things the plan named for this step beside the tools were not built, and section 11 lists them: East Asian text in fonts that are not part of a file, other languages for the recognition of text, a result that is written piece by piece, and several workers for one file |
| 2. Function | **Met, without a changed assertion.** | The existing engine tests pass against the Rust engine: 352 of 352, with 399 jobs in 275 tests run by its native program - 77 jobs more than in step 3b (section 5.11). The WebAssembly build gives the reference for all 338 cases in Node and in each of the five browsers (section 5.1) |
| 3. Drawing | Unchanged since step 3a, and compared again. | The renderer and its version did not change. Because the engine writes every PDF differently since this step (section 7), the comparison with MuPDF was run again: the same 5 of 125 pages beyond the thresholds, the same pages (section 5.1) |
| 4. Text | **Met for printed English. Other languages are not read, and the tool says so.** | Text that was recognised was compared with the text the scanned pages were made from: every word of a report and of four pages of prose from 100 dots per inch up, 98 to 100 % of two columns and a table, 79 to 100 % of small print depending on the resolution, and 12 of 48 words in five other languages (section 5.4). The reader has learned English and nothing else |
| 5. Workflows | **Met.** | The browser test passes with the 35 tools on the local path, at three screen sizes: 97 of 97 checks (section 6). Each tool is used from choosing files to reading the result in 55 runs, ten of them new, in the browser test and again in each of the five browsers; a result is looked at with programs that had no part in making it (section 5.9). Beyond that, the results of the new tools were judged on 53 files that other programs wrote, by qpdf, MuPDF and Python's HTML parser (sections 5.2 and 5.3) - which is where three faults were found that every test had passed (section 7) |
| 6. No transmission, and the policy | **Met on desktop browsers.** | While all 35 tools are used, three records of every request hold nothing but GET requests for files of the build; none of 81 markers put into the files and typed into the tools occurs in any address, header or body; nothing reaches another origin; the browser keeps nothing afterwards; no page reports a violation of the policy. The control on a tool that uses the server reports the upload and finds the markers in it. The two helpers run under the same policy, and what in them could have fetched or sent anything was taken out when they were brought in (section 5.10) |
| 7. Loading | **Met. One point is left to the real host.** | Every module is within its target: the core 0.298 MB compressed (target 0.300), the module of the tools that put something on pages 0.356 MB (0.360), the module that draws pages 1.584 MB (1.600). qpdf (0.355 MB) is fetched by the first file that is to be arranged for fast web view, Tesseract (0.569 MB) with what it has learned about English (1.633 MB) by the first page without text of its own when recognition is asked for - and by nothing else, in the engine check page and in the walk of every browser. The language data travels at 4.11 MB from a host that does not compress a file of its kind, as the test server does not (section 5.6) |
| 8. Memory | **Met, with the exceptions the plan names and one that is new.** | Of 52 jobs measured in Node, none that the estimate covers took more than its estimate; in the five browsers the 16 covered jobs of this step took between 4 % and 78 % of theirs. Not covered, by design: files of text and structure, as in phase 2 - and, new, a web page made of sheets that are stored far smaller than a web page can hold them. Both are guarded by the engine's own limit. At the limit the engine answers and stays usable, and the page works on. **One estimate was only just met and for a reason that did not hold for every file; the tool was changed** (sections 5.7 and 7) |
| 9. Redaction | **Met.** | What lies under a mark is taken out of the instructions of the page - letters, pictures, drawings -, and out of what else in the file repeats it: remarks, links and fields a mark touches, the details of the document, the reading order where letters went. The tool proves every page it changed by reading its result again, replaces a page it cannot prove by a picture of itself and says which, and refuses a file in which nothing could be proven. Two programs that had no part in it found nothing in 145 redacted files (section 5.2); in every browser what was redacted is looked for in every byte of the result, and the pixels of a photograph under a box are looked at (section 5.9) |
| 10. Devices | **Desktop part completed. Phones and Safari deferred.** | Chrome, Edge, Brave and Firefox on the development computer pass every step; so does the WebKit build for Windows, recorded as that and not as Safari. No phone and no Safari was used; the limits for phones stay provisional (sections 8 and 11) |
| 11. Nothing else broke | **Met.** | Type check and lint are clean. The server's engine tests pass (352), the HTTP tests pass for all 46 tools on the server path (135 of 136; the one that converts a public web page was skipped in the full run, because that page did not answer in the six seconds the test gives it, and passed when it was run alone afterwards), the browser test passes (97 of 97), and the development and the production server run (section 6) |
| 12. Dependencies | **Met, with one thing to do before the application is published.** | The 113 Rust packages compiled into the seven modules are the 113 of step 3b, each listed with its licence. Two helpers from other authors are new, as decided: Tesseract and qpdf, compiled to WebAssembly by two npm packages at exact versions, their files pinned by checksum, their licences shipped with the build. The advisory database knows nothing about the 148 Rust packages or the two npm packages; the programs inside the helpers were looked up by hand. **The licence texts of the helpers are to be compared with the files of their projects**, which could not be reached from the computer of this step (section 9) |
| 13. Texts and documentation | **Met.** | Every tool page says where its files are processed - 35 "on this device", 11 "on the server of this build" - and a browser test reads all 46. What a tool cannot do is said in the tool: that the recognition reads English, what a search for redaction does not find, that a page can become a picture and why, that a comparison takes 500 pages and shows no remarks, what a web page leaves out. The documents: the plan (`docs/12`), this page, architecture (`docs/02`, section 9), testing (`docs/05`), features and limitations (`docs/06`), the phase log (`docs/07`), the local-processing plan (`docs/08`), deployment (`docs/04`) and the README |
| 14. Untouched | **Met.** | The tag `v1-server` still names commit `2b74c8d`, and the archive `paperloom-v1-server.zip` has the size and the SHA-256 it had before the step (section 10) |

## 2. What step 3c built

- **Redact PDF, and the eraser of Edit PDF** (`local-engine/crates/render/src/redact.rs`, 2,600 lines with 15 tests, on `lex.rs`, `content.rs`, `pattern.rs` and `find.rs`). The tool does not paint over what is to go; it takes it out of the instructions of the page. It reads those instructions with a reader of its own that keeps the place of every byte (`lex.rs`), follows them with a small machine that knows where every letter of every font lands (`content.rs`), and writes the page again without the letters that a mark takes - every byte of what it leaves alone as it was. A letter goes when a mark covers its middle or a quarter of it. A picture that lies under a mark as a whole goes; one that a mark covers in part is unpacked, has that part blanked and is packed again - a photograph at the quality it had, a picture of one bit a pixel as that. A drawing that lies inside a mark goes (with the strict choice, also one that only touches it). A form that a page draws is given a copy of its own before it is changed, so that other pages keep theirs. A remark, a link or a field that a mark touches goes as a whole, with what it says. What the document says about itself goes unless the visitor keeps it, and so does what a file says about the order and the meaning of its text when letters were removed.
- **The proof** (the same file, `Redactor::check`). Every page that was changed is written out as it will be in the result and read again by the renderer of step 3a: no letter may be left where a mark takes one; what was searched for may not be found any more; every letter that no mark came near has to be where it was; no picture the file came with may be drawn under a mark; and drawn small, the page has to look as before outside the marks. **A page that does not pass is replaced by a picture of itself** at 200 dots per inch with the marks painted into its pixels, and the result says which pages and why. A file in which a mark lies on text that neither the tool nor the renderer can read - Chinese, Japanese or Korean in a font that is not part of the file - is refused, because nothing could prove what was done to it.
- **The search of Redact PDF on the device** (`find.rs`, `pattern.rs`): where a phrase stands - also across the end of a line -, and what looks like an e-mail address, a phone number, a card number (with its check digit), a social security number, a date, a web address or an IBAN, with a small matcher of its own for the patterns the server engine used. The page asks the engine (`find-text`, a question like the one about the fields of a form), shows the marks for review, and the file goes nowhere.
- **Compare PDF** (`compare.rs`, `diff.rs`, and `local-engine/crates/pixels/src/overlay.rs`): the text of both documents, the passages that were changed, added or removed, and a report with a first page that lists them and one sheet for every pair of pages - the old page on the left, the new one on the right, the passages marked; or, for scans and drawings, the pages drawn at 110 dots per inch and laid over each other, with what only one of them has in colour.
- **PDF to HTML** (`to_html.rs`): one web page that needs no other file - the text of every page in its place ("layout") or as paragraphs, headings, lists and tables that flow ("flow"), and the pictures of the file inside the page, a photograph as the JPEG file it is. Nothing in the page runs, and nothing in it leads anywhere.
- **TXT to PDF** (`local-engine/crates/edit/src/txt.rs`): text in UTF-8, UTF-16 or the code page of Windows, broken into lines and pages on the sheet, in the face and with the spacing and margins that were chosen; the fonts of step 2b for Greek, Cyrillic, Chinese, Japanese and Korean, fetched when the text has been read. It is part of the module `edit` and costs a visitor 0.36 MB.
- **Compress PDF and Optimize PDF** (`compress.rs`): the pictures of a file are scaled down to the resolution they are shown at, and packed again as JPEG where that is smaller; streams that are stored without compression are compressed; what nothing refers to is left out and what is there twice is kept once. A picture is never made larger, a file that cannot get smaller is said to be so and not returned, and a picture in print colours (CMYK) or of one bit a pixel is left as it is. The work on pixels is a crate of its own, `local-engine/crates/pixels` (the JPEG writer of step 3a, scaling, the overlay of Compare).
- **Recognising the text of scanned pages** in PDF to TXT (`ocr.rs`, `to_text.rs`): a page without text of its own is drawn at 300 dots per inch - at most 12 million pixels - and handed to a reader the page brings: **Tesseract**, compiled to WebAssembly by the package `tesseract-wasm`, with what it has learned about English. Pages that have their text are not touched by it, and a file whose pages all have their text never fetches it.
- **Fast web view** in Optimize PDF: the file the engine wrote goes through **qpdf**, compiled to WebAssembly by the package `@neslinesli93/qpdf-wasm`, in the worker of the task.
- **The two helpers, brought in by a script and pinned** (`scripts/engine-helpers.mjs`, `scripts/vendor-helpers.mjs`, `npm run build:helpers`, `npm run check:helpers`): the programs are the unchanged files of the two packages, served under names that carry their checksums and fetched with those checksums; their JavaScript sides are cut down to what is used, and everything in them that would fetch a file, start a worker or read from the computer is taken out. The licences travel in `public/engine/HELPER-LICENSES.txt`.
- **The page side** (`src/engine`, `src/components/tool`): 35 tools on the local path and no detour to a server left in any of them (the mark `needsServer` is gone from the registry); the reader of scanned pages and qpdf as things a worker fetches when a task turns out to need them (`helpers.ts`, `worker.ts`, `jobs.ts`); an estimate for each new kind of task (`limits.ts`); the search of the redaction page asked of the engine; the eraser in the toolbar of every build.
- **A fault of the core since step 2a, closed**: the engine wrote the object streams of every PDF without compressing them (section 7). Every unprotected PDF any tool writes is smaller for it.
- **The static build** holds 35 tool pages (43 pages in all, 574 files with the samples of the engine check).
- **Tests**: the reference grew from 253 to 338 cases and from 43 to 50 sample files; the engine check page checks when the two helpers are fetched, times fourteen jobs of this step and measures the memory of seventeen; `tests/ui/local-tools.mjs` grew from 45 to 55 runs; the desktop verification from 35 to 36 steps; the browser test from 87 to 97 checks. Five scripts let programs that had no part in the work judge it (`scripts/experiments/redaction-third-opinion.py`, `compare-reports.py`, `compare-compressed.py`, `compare-web-pages.py`, `compare-recognition.py`), and one times the server engine on the large jobs (`time-server-engine.py`).

What the plan named for this step and this step did **not** build is listed in section 11: East Asian text in fonts that are not part of a file, other languages for the recognition of text, a result of Flatten PDF that is written piece by piece, several workers for one file, and faster drawing through SIMD instructions.

## 3. What was run

### 3.1 Computer and browsers

One computer: Windows 11 Pro (10.0.26340), 12th Gen Intel(R) Core(TM) i5-12500H, 16 logical processors, 31.7 GB of memory, Node v22.14.0. All browsers ran without a window (headless), each with a profile of its own in a temporary folder.

| Browser | Version | Engine | `deviceMemory` | `hardwareConcurrency` | Device class the page used |
| --- | --- | --- | --- | --- | --- |
| Google Chrome | Chrome/139.0.7258.139 | Chromium (Blink, V8) | 8 GB | 16 | Computer, large: 2,048 MB, 4 workers |
| Microsoft Edge | Edg/159.0.4402.36 | Chromium (Blink, V8) | 32 GB | 16 | Computer, large: 2,048 MB, 4 workers |
| Brave | Chrome/158.0.8127.92 | Chromium (Blink, V8) | 8 GB | 11 | Computer, large: 2,048 MB, 4 workers |
| Mozilla Firefox (portable copy for tests) | firefox/161.0 | Gecko (SpiderMonkey) | not reported | 16 | Computer, medium (assumed): 1,024 MB, 2 workers |
| WebKit for Windows (Playwright build) - NOT Safari | WebKit 27.2 (Playwright build for Windows) | WebKit (JavaScriptCore) | not reported | 8 | Computer, medium (assumed): 1,024 MB, 2 workers |

The WebKit build for Windows is the one Playwright provides. **It is not Safari**: no Apple memory limits, no iOS, another network and graphics stack. A failure there would have been a warning about Safari; its pass proves nothing about Safari. Brave reports other values about the device from run to run, and the page puts it in the class that fits what it reports. Firefox and WebKit report no memory, so the page puts them in the medium class. The tools are used in a window of 1280 by 720 pixels in every browser, which is the layout of a computer; the layouts of a tablet and of a phone are walked by the browser test (section 6).

All five have the SIMD instructions of WebAssembly, so all five fetch the build of Tesseract that uses them. **The build for browsers without those instructions was fetched by no browser of this verification**; it is run by a test in Node and reads the same text there (section 5.1).

### 3.2 Test files

- **The reference** (`tests/engine/reference/`): 50 sample files, 22.7 MB, and what the engine makes of 338 cases. Seven samples are new. Three come from the test suite of the server engine: a customer record with a name, an e-mail address, a phone, a card and a social security number, a row of sixteen digits that is no card number, and a photograph; the report in a second version, with two words changed on its second page and a page added; a page with a table. Four are plain text: notes with a line that has to be broken, a tab, three other alphabets and a mark that starts a new page, the same kind of notes in UTF-16 and in the code page of Windows, and a file with nothing in it. None is a real document.
- **The comparison set of step 3a** (`scripts/make-render-samples.py`, 53 PDFs written by Chromium, LibreOffice, Ghostscript and MuPDF, in `tests/.tmp/render-samples`): what the second readers of section 5.2 and 5.3 judge the new tools on.
- **Large files** (`scripts/make-large-render-samples.py`, written to `tests/.tmp/large-render`, not stored): those of the earlier steps - an album of 26 photographs of 12 megapixels (64 MB), the same after a review with 130 remarks and a form of 52 fields, a scan of 38 sheets (64 MB), 5,000 pages of text (3.2 MB) - and new: an album of 52 photographs (128 MB), to see whether what was measured at 64 MB holds at twice the size; a fax of 400 printed sheets, black and white, packed with the method of fax machines (CCITT group 4, 22.5 MB), written object by object because no program at hand puts a picture into a PDF packed that way; and plain text of 1 and 4 MB made on the spot.
- **Scans for the recognition of text** (`scripts/experiments/compare-recognition.py`): pages of the samples drawn by MuPDF at 300, 200, 150 and 100 dots per inch and stored as grey JPEG pictures without any text - and once as a sheet-fed scanner or a phone gives them: at 200 dots per inch, turned by a little more than a degree, slightly out of focus, grainy and packed hard -, and two pages made for the purpose: one in German, French, Spanish, Polish and Czech, one in print from 12 down to 5 points.
- **Marked files** for the walk through the tools (`tests/ui/make_local_files.py --markers`): PDF files, pictures and a text file whose names, text, details and passwords carry unique random strings; with what the walk types into the tools there are 81 markers.

### 3.3 The cases

| Tool or question | Cases | Of them refused on purpose | Of them with pictures the engine made |
| --- | ---: | ---: | ---: |
| TXT to PDF | 9 | 4 | - |
| PDF to HTML | 15 | 2 | 2 |
| Compress PDF | 12 | 3 | 7 |
| Optimize PDF | 10 | 2 | 2 |
| Compare PDF | 10 | 3 | 2 |
| Redact PDF | 17 | 4 | 4 |
| Where a text stands (the question of the redaction page) | 7 | 2 | - |
| PDF to TXT with recognition | 3 new (16 in all) | - | - |
| The eraser, in Edit PDF and in another editor | 5 new (5 and 10 in all) | 1 | 1 |

That is 88 new cases; three cases of step 3b are gone, because they said that the recognition of text and the eraser are not here. The other 250 cases are those of the earlier steps, and 106 of them give other bytes than they did: every PDF they write is smaller (section 5.1).

What the new cases cover, tool by tool: text in three encodings, on two sheets, in two faces, with a mark that starts a new page, several files, and what is no text at all - a PDF, a picture - turned away; a web page as the pages look and as text that flows, columns and a table, eleven scripts, turned lines and pages, a photograph, pictures of every kind, scans, a form with what was typed into it, a remark typed onto a page, two files of which one is protected; photographs at three levels, scans, pictures as scanners store them, a file of text that gets smaller by how it is written, a file that cannot get smaller, a protected file that stays protected; every switch of Optimize PDF, fast web view on a short and on a long file, and the same job without it, which must fetch no helper; two versions of a report by their text and by their look, a file with itself, two different documents, columns against a table, scans by their look and - refused - by their text, a protected file; redaction by a search and by boxes, over text, over half of a photograph, on pages that are shown turned, on lines that run at a slant, on scans, over remarks and fields, strictly over drawings, over pictures of one bit a pixel, on a page that has to become a picture, in 600 pages, in a protected file, with nothing marked, nothing found, a pattern that does not exist, and over text that cannot be read; the search on its own, in a scan, in a protected file, at a slant; the text of scans recognised, recognition asked for where every page has its text, and one file of each kind in one task.

## 4. How it was checked

1. **The engine against itself**: 213 tests in the crates of the engine, 76 of them in the files of this step - among them five that run a redaction from one end to the other and then look for what was redacted in every byte of the result, with every stream unpacked, and three that read the report of a comparison back and count the pages it shows (`local-engine/crates/render/tests/redact.rs`, `compare.rs`).
2. **The tests of the server engine, run against the Rust engine** (`engine/tests`, 352 tests; section 5.11): the tools of this step are judged by the assertions that were written for the engine they replace.
3. **The reference**: the native build runs all 338 cases; the WebAssembly build has to give the same files, byte for byte, in Node and in every browser. For the 39 cases whose files hold pictures the engine made, the expected files are those of the WebAssembly build, and how far the native pictures are from them is recorded with the case (`scripts/make-engine-reference.mjs`, `scripts/compare-pictures.py`). Where a case needs one of the two helpers, the native build is given the WebAssembly file a browser fetches, run by Node (`scripts/engine-helper.mjs`).
4. **Second readers** (section 5.2 to 5.4): the reference only says that two builds of the same code agree. Whether the code is right is asked of programs that had no part in it - qpdf, MuPDF, Python's HTML parser - on the 53 files of the comparison set: what was redacted is looked for, the reports of comparisons are drawn and compared with the pages they claim to show, compressed files are drawn before and after, web pages are parsed and their letters counted, recognised text is compared with the text the scans were made from. **This layer found three faults that the first three had passed** (section 7).
5. **The server engine as a measure, not as a model** (section 5.5): the same jobs through both engines, their results compared by size and by what a reader shows.
6. **The tools used like a visitor does** (section 5.9): 55 runs in the browser test and in each of the five browsers, every result read by qpdf and MuPDF in the test process.
7. **The network** (section 5.10): three records of every request while all 35 tools are used, with markers in the files.

## 5. Results

### 5.1 The same files everywhere

The reference holds what the engine makes of 338 cases: 236 that give files or answers and 102 that must be refused with a given code. For results that are PDF, text or web pages, the files of the reference are those of the native build, and the WebAssembly build has to give the same bytes (compared by SHA-256). For the 39 cases whose files hold pictures the engine made - the 21 of the earlier steps, and 18 of this step: files made smaller, web pages with pictures packed again, reports of comparisons by the look, redactions that cut into a picture or turn a page into one - they are the files of the WebAssembly build as it ships (`docs/12-phase-3-plan.md`, section 3.6), and every browser has to reproduce them byte for byte.

| Where | The cases | All checks of the engine check page | Steps of the verification |
| --- | --- | --- | --- |
| Node (`npm run test:local`) | 338 of 338 |  |  |
| Google Chrome | 338 of 338 | 563 pass, 0 fail, 20 for information | 36 of 36 pass |
| Microsoft Edge | 338 of 338 | 563 pass, 0 fail, 20 for information | 36 of 36 pass |
| Brave | 338 of 338 | 563 pass, 0 fail, 20 for information | 36 of 36 pass |
| Mozilla Firefox (portable copy for tests) | 338 of 338 | 563 pass, 0 fail, 20 for information | 36 of 36 pass |
| WebKit for Windows (Playwright build) - NOT Safari | 338 of 338 | 563 pass, 0 fail, 20 for information | 35 of 36 pass, 1 cannot be run there |

The one step that cannot be run in the WebKit build is ending the page's process from outside, which its driver does not offer; the note such an end leaves behind is checked there by writing it. `npm run check:reference` runs the native build over all cases again and says "unchanged" when it still gives what the reference records; it did, at the end of the step.

**Pictures.** The 39 cases hold 75 pictures. When the reference is made they are compared with the native build's: 46 of them are its files byte for byte; the others differ by at most 29 of 255 in a pixel and 0.26 on average - the two builds round differently where a picture is scaled or packed as JPEG, as step 3a found for pages (`docs/13-phase-3a-verification.md`, section 5.1).

**Recognised text is part of the reference.** The two cases that read scanned sheets give the same text in Node and in all five browsers. All of them have the SIMD instructions of WebAssembly and start the build of Tesseract that uses them; the build for browsers without them is started by a test of its own, in Node, and reads the same bytes (`tests/engine/conformance.test.ts`). The native program of the engine is given the same WebAssembly files through Node for these cases (`scripts/engine-helper.mjs`), and so is qpdf for the case with fast web view: a helper is the same program everywhere.

**106 results of the earlier steps have other bytes than they had**, all of them smaller: every unprotected PDF the engine writes now has its table of objects compressed (section 7). No case of the earlier steps gives a larger file, and none another page, text or picture: the cases whose results are pictures or text give the bytes they gave. The comparison of what the renderer draws and reads with MuPDF was run again because of it (`scripts/experiments/compare-rendering.py`, `compare-text.py`): the same 5 of 125 pages beyond the thresholds as in step 3a, the same pages; and of 800 pages, the same text as MuPDF on 783 read as they stand and on 776 in reading order - the pages of step 3a as then, and three pages of the samples of step 3b that had never been compared (section 7).

### 5.2 Redaction: the proof, and a third opinion

Criterion 9 asks that what lies under a mark is gone from the file, and that the tool proves it. The proof is part of the tool (section 2). Whether the proof can be believed was asked of two programs that had no part in it (`scripts/experiments/redaction-third-opinion.py`, record: `docs/verification/phase-3c/redaction-third-opinion.json`). Every one of the 53 files of the comparison set - those with a password included - was redacted three times by the native build: a box in the middle of each of its pages, a band across the top of each, and a word of its first page wherever it stands (40 files have such a word); of a longer file the first twelve pages are marked. For every result qpdf checks the file, MuPDF opens it without repairing anything, and MuPDF looks for what should be gone:

| Round | Files | Clean | Refused by the engine | With a finding |
| --- | ---: | ---: | ---: | ---: |
| A box in the middle of each page | 53 | 53 | 0 | 0 |
| A band across the top of each page | 53 | 52 | 1 | 0 |
| A word wherever it stands | 40 | 40 | 0 | 0 |

"Clean" means all of: no character with its middle in a box; the word is not found any more; every character that was clear of the boxes is still where it was; the boxes are filled with their colour; and drawn at 50 dots per inch, the pages look as they did outside the boxes. In one file a page was replaced by its picture - the page of scanner encodings, on which one picture is written into the instructions of the page itself and cannot be cut - and the result says so. The file that was refused has Chinese, Japanese and Korean text in fonts that are not part of the file under the band: neither the tool nor the renderer can read that text, so nothing could prove what a mark did to it, and the engine says so instead of guessing (`UNSUPPORTED_FILE`). A box in the middle of the same page, which touches no such text, is done and clean.

What the walk through the tools adds in every browser (section 5.9): after a redaction by search, the five things that were searched for and what the document said about itself are looked for **in every byte of the result with every stream unpacked** - written plainly, as UTF-16, and as the numbers of their letters - and are not there; and after a box over a part of a photograph, the photograph is taken out of the result and looked at: its pixels under the box are one colour, with no difference between the darkest and the brightest of them.

**What the rule for letters is, and what it is not.** A letter goes when a mark covers its middle or a quarter of it. The server engine (MuPDF) takes a letter when a mark covers about a tenth of its box, and the search of the server engine made its marks 0.6 points larger than the words it found - so a redaction by search also took narrow letters next to a match, and parts of the lines above and below. The marks of the local search are exactly the boxes of the letters that were found; they are drawn 0.6 points larger and remove nothing more.

**What a search finds.** A phrase is found across the end of a line and across a hyphen that divides a word, as MuPDF finds it. A word that a file breaks in two without a hyphen is not found by either; the page shows every mark before anything is removed, and a box can be drawn over what a search missed. The tool says so in its questions and answers.

### 5.3 Compare, web pages, smaller files: second readers

The reference says that two builds of one piece of code agree. For the tools whose results cannot be checked by a count of pages or a search for a word, three scripts let other programs judge the results on the 44 files of the comparison set that need no password.

**The reports of Compare PDF** (`scripts/experiments/compare-reports.py`, `docs/verification/phase-3c/compare-reports-second-reader.json`). A file compared with itself has no passage that differs, so no mark is drawn, and every sheet has to show the page twice, exactly as MuPDF draws that page. The two halves of each sheet were cut out of MuPDF's picture of the sheet and compared with its picture of the page, pixel by pixel:

| | Reports |
| --- | ---: |
| Files with text to compare, each compared with itself | 33 |
| Every page on both sides as MuPDF draws it, pixel for pixel | 26 |
| A fraction of a percent of a page differs on the right side (thin lines drawn a part of a pixel further right: the sheet does not start on a whole pixel) | 5 |
| Pages with remarks or form fields: the sheet shows the page without them | 2 |
| Files compared with the next file, by text (39) and by the look (44): qpdf finds no fault, MuPDF draws every sheet without a complaint, every sheet names exactly its pages | 83 of 83 |

This comparison is where a fault of the new tool was found: in the first build of this step, a page of the old file could be missing from its sheet, and a layer that a file keeps switched off was shown (section 7). Both are closed, and three tests of the engine now read a report back and look for the pages on it. The two files with remarks are a property of the tool and not a fault: a report shows what the pages themselves hold. The tool says so.

**Compress PDF and Optimize PDF** (`scripts/experiments/compare-compressed.py`, `docs/verification/phase-3c/compressed-second-reader.json`). Every file was made smaller three ways; qpdf checks the result, MuPDF opens it without repair, the pages and their text are counted, and every page is drawn by MuPDF before and after and compared in grey:

| Round | Files made smaller | All of them, before and after | The largest part of a page that looks clearly different | With a finding |
| --- | ---: | ---: | ---: | ---: |
| Compress PDF, extreme | 44 of 44 | 4.10 MB to 3.00 MB | 0.00 % | 0 |
| Compress PDF, recommended | 44 of 44 | 4.10 MB to 3.24 MB | 0.02 % | 0 |
| Optimize PDF: 72 dots per inch, quality 40, grey, everything removed | 44 of 44 | 4.10 MB to 2.81 MB | 0.08 % | 0 |

The files of this set are documents, not albums: most of what they lose is in how they are written. What the tools do to photographs is in section 5.5 and in the walk (section 5.9), where a file of four photographs comes out at 1.5 % of its size with no more than 3 % of any page looking clearly different, and the same file arranged for fast web view passes qpdf's own check of that arrangement.

**The web pages of PDF to HTML** (`scripts/experiments/compare-web-pages.py`, `docs/verification/phase-3c/web-pages-second-reader.json`), in both ways the tool offers:

| | "Layout" | "Flow" |
| --- | ---: | ---: |
| Web pages | 44 | 44 |
| Read by Python's HTML parser without a tag left open or closed out of order | 44 | 44 |
| With a script, a frame, a form, a link, a reaction to an event, or an address that is not a picture inside the page | 0 | 0 |
| Letters in the pages | 145,175 | 145,175 |
| Letters of PDF to TXT that a web page lacks | 12 | 12 |
| Pictures inside the pages | 32 | 32 |

The twelve letters are three signs of a list in four copies of one document: the file numbers them in a range that is set aside for private use, which no font of a browser can show, and the web page shows the sign they mean. A PDF made to break out of a web page - text that reads as a script, a title that closes its tag, a font whose name closes the style sheet, a link that runs a script - comes out as a page that shows those words as words (tried by hand; the title, the text and the names of fonts are the only words of a file that reach the page, and each is escaped or reduced to letters, digits, spaces and hyphens).

**TXT to PDF** is judged in the walk (section 5.9): MuPDF reads the pages and finds every word of the text file in its order - Cyrillic, Japanese and Greek among them -, the mark that starts a new page starts one, and the fonts in the file are the typewriter face every reader has and the parts of two fonts that the other alphabets need.

### 5.4 Recognised text

Criterion 4 asks for this step that text which was recognised is compared with the text the scanned pages were made from (`scripts/experiments/compare-recognition.py`, `docs/verification/phase-3c/recognised-text.json`; the native build with the reader a browser fetches). Pages were drawn by MuPDF, stored as grey JPEG pictures without any text, and given to PDF to TXT with recognition; a word counts when it comes back as it was written, capital letters and punctuation included.

| Pages | Words | 300 dpi | 200 dpi | 150 dpi | 100 dpi | 200 dpi, as a sheet-fed scanner gives it |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Three pages of a report | 105 | 105 | 105 | 105 | 105 | 105 |
| Four pages of prose | 388 | 388 | 388 | 388 | 388 | 387 |
| Two columns and a table | 307 | 307 | 307 | 307 | 300 | 306 |
| A record: name, e-mail address, numbers | 29 | 27 | 27 | 29 | 29 | 29 |
| Print from 12 down to 5 points | 78 | 78 | 78 | 77 | 62 | 75 |
| **A sentence each in German, French, Spanish, Polish, Czech and English** | 59 | 23 | 23 | 23 | 23 | 23 |

Printed English is read whole from a clean scan of 150 dots per inch or more, and nearly whole from one that is turned by a little more than a degree, slightly out of focus, grainy and packed hard (that scan is made with random grain, so its figures move by a word from run to run). At 100 dots per inch small print is lost: 62 of 78 words of a page in print from 12 down to 5 points.

**Other languages are not read.** The last row is a page with one sentence in each of five other languages and one in English, set in a font that has their letters. Sentence by sentence, from a clean scan at 300 dots per inch:

| Sentence | Words | Came back as written | What was read |
| --- | ---: | ---: | --- |
| German | 11 | 4 | Ein Café in Zurich: schéne GriiBe, StraRe, UbergréBe, Apfel und Ol. |
| French | 12 | 4 | Un café a Paris: gargon, naive, facade, éléve, ou, coeur, déja vu. |
| Spanish | 11 | 4 | Un sefior en Espafia: manana, nifo, corazon, ¢qué tal?, afo nuevo. |
| Polish | 8 | 0 | Zazotc gesla jazn: zdzbto, piec, todz, swieto, maka. |
| Czech | 6 | 0 | Prilis Zlutoucky kd upél dabelské ddy. |
| English | 11 | 11 | The quick brown fox jumps over the lazy dog, 1234567890 times. |

Of 48 words in the five other languages 12 came back as written - short words, mostly without an accented letter - and none of the Polish and the Czech sentence. The reader has learned English and nothing else; the tool says "It reads English" next to its switch and names accented letters in its questions and answers, and other languages are open (section 11). No handwriting and no photograph of a sheet was tried.

In the browsers, the sheets of the scanned sample come back with the heading and the sentences they were made from (section 5.9), and that text is part of the reference: every browser gives the same bytes (section 5.1).

### 5.5 What the tools write, compared with the server engine

The server engine is not the measure of what is right - sections 5.2 to 5.4 ask other programs for that - but it is what these tools did until this step. The same jobs were given to both, and their results compared by size (`scripts/experiments/result-sizes.py`, `docs/verification/phase-3c/result-sizes.json`; the record also holds the 61 comparisons of the earlier steps):

| Task | File | What is asked | File, bytes | Server engine | Local engine | Local / server |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| txt-to-pdf | notes.txt | notes in four alphabets | 3,016 | 1,741,392 | 9,391 | 0.01 |
| txt-to-pdf | notes-windows.txt | a few lines in the code page of Windows, in a serif face | 111 | 44,376 | 923 | 0.02 |
| pdf-to-html | report.pdf | as the pages look | 3,450 | 3,126 | 2,869 | 0.92 |
| pdf-to-html | large-600-pages.pdf | as text that flows | 498,933 | 412,661 | 411,476 | 1.00 |
| pdf-to-html | photos.pdf | as the pages look, four photographs | 8,045,671 | 11,056,600 | 10,721,439 | 0.97 |
| pdf-to-html | columns.pdf | as text that flows, columns and a table | 5,853 | 2,613 | 2,829 | 1.08 |
| compress-pdf | photos.pdf | low compression | 8,045,671 | 889,410 | 917,736 | 1.03 |
| compress-pdf | photos.pdf | recommended | 8,045,671 | 295,033 | 291,274 | 0.99 |
| compress-pdf | photos.pdf | extreme | 8,045,671 | 125,651 | 121,789 | 0.97 |
| compress-pdf | scanned.pdf | recommended, three scanned sheets | 11,610,718 | 88,860 | 70,028 | 0.79 |
| compress-pdf | pictures.pdf | recommended, pictures of every kind | 514,443 | 244,336 | 293,916 | 1.20 |
| compress-pdf | picture-encodings.pdf | extreme, pictures as scanners store them | 113,138 | 24,723 | 41,900 | 1.69 |
| compress-pdf | large-600-pages.pdf | recommended, 600 pages of text | 498,933 | 245,302 | 110,614 | 0.45 |
| compress-pdf | scripts.pdf | recommended, eleven scripts | 189,332 | 84,536 | 147,115 | 1.74 |
| compress-pdf | annotated.pdf | recommended, remarks | 3,078 | 2,155 | 2,338 | 1.08 |
| optimize-pdf | photos.pdf | as the tool is set | 8,045,671 | 327,607 | 327,026 | 1.00 |
| optimize-pdf | photos.pdf | 96 dpi, quality 50, grey | 8,045,671 | 556,955 | 61,363 | 0.11 |
| optimize-pdf | large-600-pages.pdf | pictures kept, bookmarks removed | 498,933 | 100,940 | 110,614 | 1.10 |
| compare-pdf | report.pdf, report-v2.pdf | two versions, by their text | 8,553 | 74,060 | 5,445 | 0.07 |
| compare-pdf | report.pdf, report-v2.pdf | two versions, by their look | 8,553 | 135,221 | 70,113 | 0.52 |
| compare-pdf | scanned.pdf, scanned.pdf | a scan with itself, by its look | 23,221,436 | 153,318 | 108,136 | 0.71 |
| redact-pdf | customer-letter.pdf | a name and four kinds of numbers, searched for | 61,286 | 59,778 | 59,680 | 1.00 |
| redact-pdf | large-600-pages.pdf | a word, wherever it stands in 600 pages | 498,933 | 229,134 | 331,615 | 1.45 |
| redact-pdf | photos.pdf | a box on each of four photographs | 8,045,671 | 22,293,860 | 6,497,488 | 0.29 |
| redact-pdf | scanned.pdf | a band across each of three scanned sheets | 11,610,718 | 23,343 | 25,949 | 1.11 |
| edit-pdf | report.pdf | the eraser over a heading | 3,450 | 2,491 | 1,991 | 0.80 |
| edit-pdf | photos.pdf | the eraser over a part of each of four photographs | 8,045,671 | 22,294,265 | 6,496,978 | 0.29 |

- **Photographs that are made smaller come out the same size**: within 3 % of the server engine at each of the three levels, 8.0 MB becoming 0.92, 0.29 and 0.12 MB. Both scale a picture to the same resolution and pack it as JPEG at the same quality. Three scanned sheets come out a fifth smaller.
- **Where the local result is larger, it is because the tool leaves something alone.** A file of pictures of every kind is a fifth larger and one of pictures as scanners store them two thirds larger (42 kB against 25 kB): a picture in print colours (CMYK) or of one bit a pixel is left as it is, and the server engine packs some of them again. A page in eleven scripts is 1.74 times the server engine's file: that file is mostly fonts, and the server engine cuts fonts down to the letters used - and loses the three colour emoji of the page while it does (section 7). The local engine does not touch fonts. Cutting them down was part of the plan for this tool and was not built (section 11).
- **A file of text gets smaller by how it is written**: 600 pages come out at 111 kB where the server engine gives 245 kB. Since this step every unprotected PDF of the engine has its table of objects compressed (section 7).
- **Pictures turned grey**: 61 kB against 557 kB. The server engine stores a picture it has turned grey without loss, whatever quality was asked for; the local engine packs it as a grey JPEG at that quality.
- **The report of a comparison by text** is 5 kB against 74 kB: it shows the pages of both files as the pages they are, with the marks drawn over them; the server engine's report holds pictures of the pages.
- **A redaction over photographs**: 6.5 MB against 22.3 MB for a file of 8.0 MB. The server engine stores a picture it has cut without loss; the local engine packs a photograph again as JPEG at the quality it had, with its colours at full resolution - which is also why the same boxes on an album of 64 MB give a file of 68 MB (section 5.7). A word taken out of 600 pages of text gives 332 kB against 229 kB: the local engine writes every byte of a page that it does not remove as it was, and the server engine writes the instructions of the page again in a shorter form.
- **Text as pages**: 9 kB against 1.74 MB for notes in four alphabets. The server engine puts its whole fallback font into the file; the local engine the letters that are used, as for text typed onto pages in step 3b.

**The results of the older tools are smaller than they were**, for the same reason as the 600 pages above. Of the 61 comparisons of the earlier steps, 40 changed and none grew: a merge of four files of 600 pages is 157 kB (436 kB in step 3b, 1.43 MB from the server engine), and for files of text the tools of phase 2 now write between a tenth and two thirds of what the server engine writes. Files of photographs are what they were: the pictures are the file.

### 5.6 Size of the modules and of the helpers, and loading

| Module | Bytes | gzip | Brotli, highest setting | Target | Limit | Fetched by |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `core` | 923,430 | 379,736 | **297,571** | 300,000 | 330,000 | the first task of one of the 16 tools of phase 2, and Crop PDF by frame or fixed margins |
| `edit` | 1,109,520 | 457,714 | **356,099** | 360,000 | 396,000 | the first task of one of the eight tools of the editor, of Fill PDF forms or of Flatten PDF, the question about the fields of a form, and - new - TXT to PDF. It holds the core |
| `render` | 5,649,771 | 2,141,050 | **1,584,232** | 1,600,000 | 1,760,000 | the first task that has to see the pages: PDF to JPG, PDF to PNG, PDF to TXT, Crop PDF with automatic margins, a mark that follows the text, Flatten PDF to pictures - and, new, PDF to HTML, Compress PDF, Optimize PDF, Compare PDF, Redact PDF with its search, and the eraser of an editor. It holds the core and the tools of `edit` |
| `images` | 911,120 | 324,986 | **251,886** | 255,000 | 270,000 | the first picture that is not a JPEG - as a page of a PDF, as a watermark, or placed on a page |
| `fonts` | 153,758 | 69,226 | **59,940** | 60,000 | 80,000 | the first text outside the Latin alphabet, together with a font file |
| `brotli` | 207,151 | 96,819 | **59,221** | 90,000 | 110,000 | the first file whose streams are compressed with Brotli and have to be read |
| `saslprep` | 167,986 | 84,031 | **64,233** | 90,000 | 110,000 | the first password beyond plain letters, digits and signs |

**The core changed by one setting and not in size**: it has the 923,430 bytes it had and is 248 bytes more when compressed, because every PDF it writes now has its table of objects compressed (section 7). The module of the tools that put something on pages grew by 6.7 kB compressed: it holds TXT to PDF, which lays text out with the writer of step 3b. The module that draws pages grew by 107 kB to 1.58 MB, within its target of 1.6 MB; it holds the other tools of this step, and it had passed that target at first (section 7). The picture decoders, the font module, the Brotli decoder and the password preparation are the files of step 3b, and so are the five font files.

**Two helpers from other authors** (section 9) are fetched like the modules: by the worker, when a task needs them, each under a name that carries its checksum and with that checksum.

| File | Bytes | gzip | Brotli, highest setting | Fetched by |
| --- | ---: | ---: | ---: | --- |
| `qpdf-69a17eecb26ef73e.wasm` | 1,334,286 | 449,654 | **355,462** | the first file that Optimize PDF is to arrange for fast web view |
| `tesseract-3822dc6ee83d507f.wasm` | 1,839,004 | 736,686 | **569,373** | the first page without text of its own, when PDF to TXT is asked to recognise text - in a browser that has the SIMD instructions of WebAssembly |
| `tesseract-plain-94d9ce820d31a758.wasm` | 1,808,229 | 729,588 | **564,085** | the same, in a browser without them; a browser fetches one of the two |
| `tesseract-eng-7d4322bd2a774972.traineddata` | 4,113,088 | 1,962,155 | **1,633,293** | together with either of them |

A visitor who compresses, compares or redacts fetches the module that draws pages and nothing else. A visitor who asks for fast web view fetches 0.36 MB more, once. A visitor who asks PDF to TXT to read a scan fetches 0.57 MB of program and what it has learned about English: 1.63 MB if the host compresses that file, 4.11 MB if it does not. **That "if" is open.** The file of language data has an ending that no host knows (`.traineddata`), hosts decide what they compress by the kind of a file, and the test server of this project does not compress it either: in the table below it travelled whole. It is to be settled with the real host (section 11, and `docs/04-deployment.md`, section 8).

What a browser fetched, as the engine check page saw it (the times include fetching from the same computer, so no download time):

| Browser | qpdf: bytes received | Fetching it | Tesseract: the build that was fetched | Its bytes received | What it has learned about English: bytes received | Fetching both | The whole first task (three scanned sheets) | The same task again |
| --- | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| Chrome | 398,760 | 852 ms | with SIMD instructions | 642,091 | 4,113,388 | 2,560 ms | 8.0 s | 3.6 s |
| Edge | 398,760 | 33 ms | with SIMD instructions | 642,091 | 4,113,388 | 162 ms | 3.8 s | 2.3 s |
| Brave | 398,760 | 515 ms | with SIMD instructions | 642,091 | 4,113,388 | 1,618 ms | 5.7 s | 4.3 s |
| Firefox | 398,760 | 267 ms | with SIMD instructions | 642,091 | 4,113,388 | 891 ms | 4.1 s | 2.0 s |
| WebKit (Windows) | 398,760 | 332 ms | with SIMD instructions | 642,091 | 4,113,388 | 981 ms | 5.9 s | 3.2 s |

The test server compresses a file when it is first asked for, as hosts do (Brotli setting 9): qpdf went over the network in 398,760 bytes against 355,462 at the highest setting, Tesseract in 642,091 against 569,373. Chrome, Brave, Firefox and the WebKit build each ran against a server that had just been started, and their times include the server compressing the files for the first time; Edge came after Chrome. The language data arrived whole in every browser: 4,113,088 bytes and the headers of the answer.

In every browser the page passes these checks, in addition to those of the earlier steps: after the 25 tasks of the earlier steps the worker holds all seven modules, and eight tasks of the tools of this step - compressing, a web page, a comparison, blacking out, the eraser, the question where a text stands, plain text as pages, optimizing - fetch nothing after that, no module and no helper; all 33 tasks ran in one worker. Then, in a worker of its own: optimizing a file fetches the module that draws pages and no helper; the first file that is to be arranged for fast web view fetches qpdf, and only that; the next such file fetches nothing; recognising text that is asked for and not needed - every page has its text - fetches nothing; the first page without text of its own fetches Tesseract and what it has learned about English, and only those; the next scan fetches nothing; and that worker ends with the module that draws pages and the files of both helpers, each fetched once.

In the walk through the tools the same is judged from the records of the requests, for every run (section 5.9): 20 runs fetched the core, 13 the module of the tools that put something on pages, 18 the module that draws, 4 no module at all because no task was started, and none fetched two of the three. qpdf was fetched by one run - Optimize PDF with fast web view - and Tesseract with its data by one - PDF to TXT of a scan with recognition -, and by no other; that is a step of the verification in every browser.

### 5.7 Memory

Two numbers are kept apart, as before. "Counted peak" is what the engine's allocator counted at most. "Memory" is the size of the WebAssembly memory after the job - what the device really gave, holes included; it never shrinks, so every measurement runs in a worker of its own, and where a job uses the engine and a helper it is the sum of both. The estimate is what `src/engine/limits.ts` predicts before a task starts from the tool, its options, the sizes of the files and what the page knows besides. Megabytes are millions of bytes.

**In the five browsers** (the engine check page; the files are those of the earlier steps - four pages with a photograph each, three scanned sheets, 600 pages of text):

| Job | Estimate | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Plain text (1.3 MB) as pages | 29.4 MB | 9.9 MB | 10.9 MB | 10.9 MB | 10 MB | 10 MB |
| A picture file (8 MB) as a web page | 107.3 MB | 44.2 MB | 43.9 MB | 43.5 MB | 45.1 MB | 43.5 MB |
| A scan (12 MB) as a web page | 125.2 MB | 30.5 MB | 30.5 MB | 30.5 MB | 30.1 MB | 30.5 MB |
| 600 pages of text as a web page (0.5 MB) | 69.6 MB - **not covered** | 8.3 MB | 8.3 MB | 8.3 MB | 8.3 MB | 8.3 MB |
| A picture file (8 MB) made smaller | 90.4 MB | 39.5 MB | 39.6 MB | 39.8 MB | 38.8 MB | 39.5 MB |
| A scan (12 MB) made smaller as far as it goes | 100.8 MB | 27.3 MB | 27 MB | 26.9 MB | 25.9 MB | 26.6 MB |
| A picture file (8 MB), a report and a scan (12 MB) made smaller in one task | 100.8 MB | 39.8 MB | 39.3 MB | 39.3 MB | 38.8 MB | 39.5 MB |
| A picture file (8 MB) optimized | 90.4 MB | 39.5 MB | 39.6 MB | 39.5 MB | 38.7 MB | 39.5 MB |
| A picture file (8 MB) optimized and arranged for fast web view | 143.8 MB | 39.5 MB | 39.7 MB | 38.7 MB | 38.7 MB | 39.5 MB |
| A picture file (8 MB) and a scan (12 MB) compared by their look | 108.4 MB | 52 MB | 52.2 MB | 52.1 MB | 50.7 MB | 51.8 MB |
| Two versions of a report compared by their text | 67.1 MB | 2.6 MB | 2.6 MB | 2.6 MB | 2.6 MB | 2.6 MB |
| A box blacked out on each page of a picture file (8 MB) | 171.6 MB | 69.9 MB | 69.8 MB | 69.9 MB | 69.9 MB | 69.9 MB |
| A box blacked out on each page of a scan (12 MB) | 184.4 MB | 31 MB | 31.3 MB | 31.5 MB | 30.1 MB | 30.9 MB |
| A word blacked out wherever it stands in 600 pages of text (0.5 MB) | 144.4 MB | 10.6 MB | 10.6 MB | 10.6 MB | 10.6 MB | 10.6 MB |
| A part of each page of a picture file (8 MB) erased in the editor | 171.6 MB | 59.6 MB | 59.6 MB | 59.4 MB | 59.4 MB | 59.4 MB |
| The places of a word in 600 pages of text (0.5 MB) | 17.9 MB | 6.1 MB | 6.1 MB | 6.1 MB | 6.1 MB | 6.1 MB |
| The text of a scan (12 MB) recognised | 219.1 MB | 171.2 MB | 171.8 MB | 171 MB | 169.8 MB | 170.9 MB |

The figures agree between the browsers to within 2 MB - and, where the job is the same, with those measured in Node: they are a property of the engine, not of the browser. The sixteen jobs that the estimate covers took between 4 % and 78 % of theirs; the 78 % are the scan that is read, whose estimate is mostly the fixed part for a page as pixels and Tesseract.

**In Node** (`node scripts/measure-engine-memory.mjs --step 3c`: 52 jobs, each in a process of its own; the whole table is `docs/verification/phase-3c/engine-memory-node.json`). The large files are an album of 26 photographs of 12 megapixels (64.0 MB), the same after a review - 130 remarks and a form of 52 fields -, a scan of 38 sheets (63.7 MB), 5,000 pages of text (3.2 MB), and two that are new with this step: an album of 52 photographs (128.0 MB) and a fax of 400 sheets, black and white, packed the way fax machines and office scanners pack them (22.5 MB). The table is of a run while nothing else ran on the computer. A run beside other measurements of this step had taken up to one and a half times as long - and more than twice as long for the web page of the fax - with the same memory in every row.

Text as pages, and a PDF as a web page:

| Job | File | Result | Memory taken | Estimate of the page | Time |
| --- | ---: | ---: | ---: | ---: | ---: |
| TXT to PDF: plain text of 1 MB | 1.0 MB | 0.1 MB | 9.6 MB | 27 MB | 0.3 s |
| Plain text of 4 MB | 4.2 MB | 0.1 MB | 34.3 MB | 57 MB | 1.1 s |
| Four files of 1 MB in one task | 4.2 MB | 0.3 MB | 9.6 MB | 27 MB | 0.9 s |
| PDF to HTML: a report of three pages | 0.0 MB | 0.0 MB | 2.2 MB | 67 MB | 0.1 s |
| 600 pages of text, as text that flows | 0.5 MB | 0.4 MB | 8.3 MB | 70 MB - **not covered** | 1.0 s |
| 4 pages with a photograph each | 8.0 MB | 10.7 MB | 43.5 MB | 107 MB | 0.2 s |
| 3 scanned sheets | 11.6 MB | 0.1 MB | 30.5 MB | 125 MB | 0.2 s |
| The album of 26 photographs | 64.0 MB | 85.3 MB | 307.6 MB | 387 MB | 0.7 s |
| The scan of 38 sheets | 63.7 MB | 84.9 MB | 304.2 MB | 386 MB | 0.8 s |
| The album, without the pictures | 64.0 MB | 0.0 MB | 131.9 MB | 161 MB | 0.3 s |
| 5,000 pages of text | 3.2 MB | 15.2 MB | 73.3 MB | 83 MB - **not covered** | 23.7 s |
| An album of 52 photographs | 128.0 MB | 170.7 MB | 611.9 MB | 707 MB | 2.0 s |
| A fax of 400 sheets | 22.5 MB | 57.5 MB | 175.6 MB | 180 MB - **not covered** | 55.9 s |

Compress PDF and Optimize PDF:

| Job | File | Result | Memory taken | Estimate of the page | Time |
| --- | ---: | ---: | ---: | ---: | ---: |
| Compress PDF: 4 pages with a photograph each | 8.0 MB | 0.3 MB | 39.5 MB | 90 MB | 1.5 s |
| 3 scanned sheets, extreme | 11.6 MB | 0.0 MB | 26.6 MB | 101 MB | 0.3 s |
| 600 pages of text | 0.5 MB | 0.1 MB | 6.6 MB | 69 MB - **not covered** | 0.3 s |
| The album of 26 photographs, recommended | 64.0 MB | 7.1 MB | 185.3 MB | 253 MB | 18.9 s |
| The same, low compression | 64.0 MB | 18.6 MB | 206.2 MB | 253 MB | 23.2 s |
| The scan of 38 sheets, extreme | 63.7 MB | 3.0 MB | 142.3 MB | 252 MB | 6.0 s |
| Three such albums in one task | 192.1 MB | 21.4 MB | 185.3 MB | 253 MB | 57.2 s |
| 5,000 pages of text | 3.2 MB | 2.2 MB | 35.6 MB | 76 MB - **not covered** | 2.8 s |
| An album of 52 photographs | 128.0 MB | 14.3 MB | 314.1 MB | 438 MB | 38.8 s |
| A fax of 400 sheets (nothing to make smaller) | 22.5 MB | 22.4 MB | 50.7 MB | 133 MB | 0.3 s |
| Optimize PDF: 4 pages with a photograph each | 8.0 MB | 0.3 MB | 39.5 MB | 90 MB | 1.4 s |
| The same, arranged for fast web view | 8.0 MB | 0.3 MB | 39.5 MB | 144 MB | 1.5 s |
| The album of 26 photographs | 64.0 MB | 7.9 MB | 185.3 MB | 253 MB | 20.2 s |
| The album, its pictures kept as they are | 64.0 MB | 64.0 MB | 131.9 MB | 253 MB | 0.3 s |
| The same, arranged for fast web view | 64.0 MB | 64.0 MB | 131.9 MB | 502 MB | 1.2 s |

Compare PDF:

| Job | File | Result | Memory taken | Estimate of the page | Time |
| --- | ---: | ---: | ---: | ---: | ---: |
| Two short documents, by their text | 0.0 MB | 0.0 MB | 2.6 MB | 67 MB | 0.2 s |
| 3 scanned sheets with themselves, by their look | 23.2 MB | 0.1 MB | 46.9 MB | 116 MB | 0.6 s |
| The album and the album after a review, by their text | 128.1 MB | 64.0 MB | 260.8 MB | 336 MB | 0.6 s |
| The same two, by their look | 128.1 MB | 14.5 MB | 234.6 MB | 336 MB | 38.3 s |
| An album of 52 photographs and the album of 26, by their text | 192.1 MB | 128.1 MB | 387.4 MB | 470 MB | 0.8 s |

Redact PDF, its search, and the eraser of an editor:

| Job | File | Result | Memory taken | Estimate of the page | Time |
| --- | ---: | ---: | ---: | ---: | ---: |
| Redact PDF: a word in a report of three pages | 0.0 MB | 0.0 MB | 4.3 MB | 143 MB | 0.2 s |
| A word wherever it stands in 600 pages (1,800 places) | 0.5 MB | 0.3 MB | 10.8 MB | 144 MB - **not covered** | 6.2 s |
| A box on each of 4 photographs | 8.0 MB | 5.5 MB | 55.0 MB | 172 MB | 4.1 s |
| A box on each of 3 scanned sheets | 11.6 MB | 0.1 MB | 30.9 MB | 184 MB | 0.7 s |
| A box on each of the 26 photographs of the album | 64.0 MB | 68.2 MB | 315.6 MB | 373 MB | 57.0 s |
| One box, on one page of the album | 64.0 MB | 64.2 MB | 213.9 MB | 373 MB | 2.9 s |
| A word on each page of the album | 64.0 MB | 64.0 MB | 274.4 MB | 373 MB | 33.6 s |
| A box on each of the 38 sheets of the scan | 63.7 MB | 52.4 MB | 230.6 MB | 372 MB | 23.5 s |
| A box over the caption, a remark and two fields on each page of the reviewed album | 64.1 MB | 76.9 MB | 344.9 MB | 373 MB | 55.9 s |
| A word wherever it stands in 5,000 pages (134,450 places) | 3.2 MB | 3.6 MB | 53.3 MB | 154 MB - **not covered** | 264 s |
| A box on each of 52 photographs | 128.0 MB | 136.3 MB | 516.1 MB | 604 MB | 111 s |
| A box on each of the 400 sheets of a fax | 22.5 MB | 26.6 MB | 125.2 MB | 224 MB | 76.6 s |
| The search alone: a word in 600 pages | 0.5 MB | 0.0 MB | 6.1 MB | 18 MB - **not covered** | 0.8 s |
| The search alone: a word in the album | 64.0 MB | 0.0 MB | 131.9 MB | 161 MB | 0.3 s |
| Edit PDF with the eraser: a box in a report | 0.0 MB | 0.0 MB | 4.2 MB | 143 MB | 0.2 s |
| The eraser on each of the 26 photographs of the album | 64.0 MB | 68.2 MB | 282.1 MB | 373 MB | 57.1 s |

Recognising text:

| Job | File | Result | Memory taken | Estimate of the page | Time |
| --- | ---: | ---: | ---: | ---: | ---: |
| PDF to TXT with recognition: 3 scanned sheets | 11.6 MB | 0.0 MB | 170.9 MB (77.0 MB the engine, 93.9 MB the reader) | 219 MB | 3.6 s |
| Recognition asked for, every page has its text | 0.0 MB | 0.0 MB | 2.1 MB | 193 MB | 0.1 s |
| Two such scans in one task | 23.2 MB | 0.0 MB | 170.9 MB (77.0 MB the engine, 93.9 MB the reader) | 219 MB | 6.2 s |

The script's own verdict: `52 jobs, 0 failed, 0 above their estimate.` It ends with an error if a job that the estimate covers takes more than its estimate, and marks those that it does not cover as "guarded by the engine's limit".

Findings:

1. **A PDF as a web page takes 4.8 times its file - and took up to 8.7 times until this verification looked.** The pictures of a file stand in a web page written out as text, a third larger than they are. The first build of the tool gathered the web page in one text that grew page by page, and a text that is full is moved to a place of twice its size: 8 MB of photographs took 70 MB against an estimate of 73, a scan of 64 MB 423 MB, and which of two files of nearly the same size took more depended on where the doubling fell. Now every page is a text of its own and the web page is put together once, at exactly its size (section 7): the album takes 308 MB where it took 346, the scan 304 MB where it took 423, the four photographs 44 MB where they took 70, and 128 MB of photographs take 612 MB - 4.8 times the file at every size. The estimate is five times the largest file, 16 MB and room to unpack one picture that is no JPEG.
2. **What a web page cannot hold as small as the PDF does is not covered.** A fax of 400 sheets is 22.5 MB as a PDF, because the method fax machines use packs black and white very small, and 58 MB as a web page, which has to hold the sheets as PNG pictures written out as text. It took 176 MB against an estimate of 180 MB; a longer one takes more than its estimate - seven times its size, where the estimate reckons with five. The page cannot know how a file packs its pictures. Like files of text, such a task is guarded by the engine's own limit: it is given the budget of its device and ends with a sentence when it would need more.
3. **Making pictures smaller takes about three times the file, and the size of the result does not matter.** The file is open twice - once to be read by the renderer, once to be changed -, one picture at a time is unpacked, scaled and packed again, and the new pictures are kept until the file is written: 185 to 206 MB for the album of 64 MB, 314 MB for 128 MB (2.45 times), 142 MB for the scan. Three albums in one task take what one takes. A file that keeps its pictures takes twice its size, like a tool of phase 2. The estimate is that of Crop PDF with automatic margins, which has the same shape: 2.9 times the largest file, 16 MB and one unpacked photograph.
4. **Fast web view costs nothing in the engine and three and a half times the file beside it.** qpdf itself takes 16 MB for a file of 64 MB, but its files are held in the memory of the worker: the one that goes in, the one that comes out, and the pieces in which the result is handed on. The memory of the engine, which has written the file by then, does not shrink meanwhile. The table shows the engine alone; the estimate adds 3.5 times the file and 24 MB for qpdf, from a measurement of the process as a whole (4.3 times the file at most before the browser tidies up).
5. **A comparison holds both files twice**: 261 MB for two files of 64 MB by their text, 235 MB by their look, 387 MB for 128 and 64 MB - twice the two files together. The estimate is 2.1 times both files, 16 MB and one unpacked photograph.
6. **A redaction takes four to five times the file where it cuts into every photograph.** The file is open twice; a picture under a mark is unpacked, blanked and packed again; every page that was changed is drawn before and after, as its proof; and the new pictures are kept until the file is written - and come to more than the old ones, because a photograph is packed again with its colours at full resolution (68 MB for an album of 64 MB). A box on each of the 26 photographs took 316 MB, 345 MB where the pages also had remarks and fields that the marks touch, and 516 MB for 52 photographs of 128 MB; one box on one page took 214 MB; a word on each page, which cuts no picture, 274 MB. The estimate is 3.6 times the largest file, 16 MB and two and a half unpacked photographs. **It is the closest of this step**: 92 % for the reviewed album.
7. **The eraser of an editor is that work**, and is reckoned like it whichever of the eight editors it is used in: 282 MB for the album.
8. **The search of the redaction page reads the file like PDF to TXT**: twice the file, and nothing for the pictures.
9. **Recognising text needs 171 MB, of which the file is the smallest part.** A page is drawn at 300 dots per inch, at most 12 million pixels of four bytes each, and handed to Tesseract, which holds 28 MB with what it has learned about English, 90 MB after a sheet of A4 and 115 MB after the largest page it is given. Two scans in one task take what one takes. The estimate adds 168 MB to what PDF to TXT takes - and adds it whenever recognition is asked for, also where no page turns out to need it, because the page cannot know that before the file is read. That is what makes this task a large one on the smallest phones (section 8).
10. **Text as pages takes eight to nine times the text**: every line is laid out and written as instructions of a page. Text files are small; 4 MB of text - 1,814 pages - took 34 MB. The estimate is nine and a half times the largest file and 16 MB.
11. **Not covered, as before: files of text and structure.** 600 and 5,000 pages are small files that open into many objects. Here they stayed within what the page would have assumed, because the fixed parts of the estimates of this step are large; they are marked as not covered all the same, since nothing in the estimate grows with the number of pages.

**At the limit.** Memory taken until the browser gives no more ends as in phase 2: a clean "out of memory", a new worker, and a page that works on - a step of the verification in every browser. `tests/engine/limits.test.ts` holds the measured values of this table and fails if an estimate is below what was taken, or far above it for the large files.

### 5.8 Time

On the engine check page, in each browser (the middle one of five runs; the module and the helper are already there):

| Job | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | ---: | ---: | ---: | ---: | ---: |
| TXT to PDF: notes in four alphabets | 7.7 ms | 5.7 ms | 4.5 ms | 4.0 ms | 12.0 ms |
| PDF to HTML: a report, as its pages look | 5.9 ms | 4.8 ms | 3.4 ms | 3.0 ms | 11.0 ms |
| PDF to HTML: three scanned sheets (12 MB) | 167 ms | 163 ms | 130 ms | 168 ms | 157 ms |
| Compress PDF: four photographs (8 MB) | 1.6 s | 1.5 s | 1.5 s | 1.3 s | 1.6 s |
| Compress PDF: 600 pages of text (0.5 MB) | 127 ms | 115 ms | 103 ms | 111 ms | 116 ms |
| Optimize PDF with fast web view: a report | 15.7 ms | 13.2 ms | 13.2 ms | 9.0 ms | 33 ms |
| Compare PDF: two versions of a report, by their text | 9.5 ms | 9.7 ms | 9.4 ms | 7.0 ms | 19.0 ms |
| Compare PDF: the same, by their look | 192 ms | 186 ms | 209 ms | 166 ms | 216 ms |
| The search of the redaction page: a name and four kinds of numbers | 3.4 ms | 3.9 ms | 4.3 ms | 3.0 ms | 8.0 ms |
| Redact PDF: what that search found, in a letter with a photograph | 34 ms | 38 ms | 35 ms | 34 ms | 41 ms |
| Redact PDF: a band across three scanned sheets (12 MB) | 450 ms | 483 ms | 417 ms | 473 ms | 464 ms |
| Redact PDF: a word wherever it stands in 600 pages | 8.0 s | 6.2 s | 7.3 s | 7.2 s | 7.3 s |
| Edit PDF with the eraser: over a part of a photograph | 49 ms | 44 ms | 53 ms | 47 ms | 53 ms |
| PDF to TXT with recognition: three scanned sheets | 3.8 s | 3.3 s | 3.4 s | 3.6 s | 4.0 s |

A job of these tools on a file of a few pages takes a few thousandths of a second. What takes longer is what works on pixels: four photographs of 4.3 megapixels are made smaller in a second and a half, three scanned sheets are read in three and a half - a little more than a second a sheet, by Tesseract - and blacked out in half a second. **Redaction by search is the slow one**: a word that stands three times on each of 600 pages takes six to eight seconds, a hundredth of a second and more for a page, because every page that was changed is drawn before and after as the proof of what was done. That is the price of criterion 9, and section 11 names what could lower it. The computer was in use while the browsers ran. In Node, while nothing else ran, the same redaction takes 6.2 seconds and the same three sheets are read in 3.6 (section 5.7).

**Against the server engine.** The same files through the WebAssembly build, in Node, and through the server engine of this application, which works with MuPDF, Tesseract and qpdf as native programs (`scripts/experiments/time-server-engine.py`, `docs/verification/phase-3c/server-engine-times.json`; one run each, on the same computer, one after the other while nothing else ran; neither engine spreads a job over several processor cores):

| Job | Local engine (WebAssembly, in Node) | Its result | Server engine (native) | Its result |
| --- | ---: | ---: | ---: | ---: |
| TXT to PDF: 4 MB of text (1,814 pages) | 1.1 s | 0.1 MB | 24 s | 1.1 MB |
| PDF to HTML: the album of 26 photographs (64 MB) | 0.7 s | 85 MB | 2.1 s | 88 MB |
| PDF to HTML: the scan of 38 sheets (64 MB) | 0.8 s | 85 MB | 1.8 s | 88 MB |
| PDF to HTML: 5,000 pages of text | 24 s | 15 MB | 8.1 s | 15 MB |
| PDF to HTML: a fax of 400 sheets | 56 s | 58 MB | 64 s | 77 MB |
| Compress PDF: the album, recommended | 19 s | 7.1 MB | 11 s | 7.1 MB |
| Compress PDF: the album, low compression | 23 s | 19 MB | 16 s | 18 MB |
| Compress PDF: the scan, extreme | 6.0 s | 3.0 MB | 6.2 s | 3.0 MB |
| Compress PDF: 5,000 pages of text | 2.8 s | 2.2 MB | 6.2 s | 1.8 MB |
| Compress PDF: an album of 52 photographs (128 MB) | 39 s | 14 MB | 21 s | 14 MB |
| Optimize PDF: the album | 20 s | 7.9 MB | 10 s | 7.8 MB |
| Optimize PDF: the album, pictures kept, fast web view | 1.2 s | 64 MB | 0.7 s | 64 MB |
| Compare PDF: the album and the reviewed album, by their text | 0.6 s | 64 MB | 1.0 s | 128 MB |
| Compare PDF: the same, by their look | 38 s | 14 MB | 34 s | 16 MB |
| Redact PDF: a box on each of the 26 photographs | 57 s | 68 MB | 48 s | 724 MB |
| Redact PDF: one box, on one page of the album | 2.9 s | 64 MB | 2.3 s | 89 MB |
| Redact PDF: a word on each page of the album | 34 s | 64 MB | 0.8 s | 64 MB |
| Redact PDF: a box on each of the 38 sheets of the scan | 24 s | 52 MB | 24 s | 192 MB |
| Redact PDF: a word in 5,000 pages (134,450 places) | 264 s | 3.6 MB | 307 s | 2.0 MB |
| Redact PDF: a box on each of the 400 sheets of a fax | 77 s | 27 MB | 37 s | 27 MB |
| Redact PDF: a word in 600 pages (1,800 places) | 6.2 s | 0.3 MB | 4.4 s | 0.2 MB |
| Edit PDF with the eraser on each of the 26 photographs | 57 s | 68 MB | 46 s | 724 MB |
| PDF to TXT with recognition: three scanned sheets | 3.6 s | 0.0 MB | 2.0 s | 0.0 MB |

- **Where pixels take the time, the two engines are within a factor of two.** Making the photographs of the album smaller takes the local engine 19 seconds and the server engine 11, at 128 MB 39 and 21: the same work, done by WebAssembly on one side and by native libraries on the other. A scan made smaller, a comparison by the look and boxes on the sheets of a scan take the same time in both (6.0 and 6.2 seconds, 38 and 34, 24 and 24). A box on each of 26 photographs takes 57 seconds against 48 - for a result of 68 MB where the server engine writes 724 MB. The fax is where the local engine is twice as slow: 77 seconds against 37 for boxes on 400 sheets, each of which it unpacks, blanks and packs again, a bit a pixel.
- **The proof costs most where the server engine has nearly nothing to do.** A word taken out of the caption of each of 26 photographs takes 34 seconds against 0.8: each of the 26 pages is drawn before and after, with its photograph of 12 megapixels, to show that nothing but the word changed. In a file of text the two are close: a word in 600 pages 6.2 seconds against 4.4, a word that stands 134,450 times in 5,000 pages 264 seconds against 307. The native build of the local engine takes 4.3 and 103 seconds for these two (measured apart, the same way): WebAssembly costs a factor of one and a half to two and a half here.
- **Where no pixel is touched the local engine is mostly the faster one**: 4 MB of text become 1,814 pages in 1.1 seconds, where the server engine takes 24; the web page of an album is written in 0.7 seconds against 2.1; a comparison by text takes 0.6 against 1.0, and 5,000 pages of text are packed in 2.8 against 6.2. The exception is a web page of 5,000 pages as text that flows: 24 seconds against 8.
- **Reading scans**: 3.6 seconds against 2.0 for three sheets - Tesseract as WebAssembly, with the SIMD instructions, against the Tesseract inside MuPDF.

These are single runs on one computer: an order of magnitude, not a benchmark. Both were run a first time beside other measurements of this step; most jobs then took between the same and one and a half times as long, and the picture was the same.

### 5.9 The tools, used like a visitor does

`tests/ui/local-tools.mjs` holds 55 runs: the 45 of step 3b and ten of this step. Each opens a tool page, chooses files as a visitor does, works on the page the way a visitor's hand does - the mouse is moved, pressed, dragged and let go at points of the page, and text is typed on the keyboard -, starts the task, waits for the result and then reads the result itself, with programs that had no part in making it: qpdf's check, MuPDF without repair, Pillow for a picture, Python's own reader for an archive. For the new runs that means:

- **PDF to TXT of a scan, with recognition**: the page of the scan that has text of its own gives that text as it is; the two that are pictures come back with their heading and two sentences that the sheets said before they were scanned; the result page says how many pages were read from their pictures. The run fetches Tesseract and its language data, and no other run does.
- **TXT to PDF**: MuPDF finds every word of the text file on the pages, in their order - Cyrillic, Japanese and Greek among them, a line that had to be broken and one after a tab; the mark that starts a new page starts one; the sheets are A4; the fonts in the file are the typewriter face every reader has and the parts of two fonts that the other alphabets need.
- **PDF to HTML**: two files, two web pages. Each begins and ends as a web page does, holds no script, frame, form or link, reacts to nothing, and every address in it is a picture inside the page itself; the sheets of the report hold the words MuPDF reads on its pages; the four photographs of the other file are taken out of the web page again and are JPEG files of 2400 by 1800 pixels - the files the PDF holds.
- **Compress PDF**: a file of four photographs and one of 600 pages, at the strongest level. Both keep their pages and their text; the photographs come out at 1.5 % of their size (8.05 MB to 0.12 MB), each with fewer pixels than it had; every page is drawn by MuPDF before and after, and no more than 3 % of any page looks clearly different.
- **Optimize PDF**: pictures at 96 dots per inch and in grey, the details of the document removed, and fast web view. The photographs of the result are grey and less than half as wide; what the document said about itself is gone; and **qpdf's own check of the arrangement for fast web view finds no fault** - in a file that qpdf, compiled to WebAssembly and run in the worker, has written. The run fetches qpdf, and no other run does.
- **Compare PDF by text**: the result page lists the two words that were changed and the page that was added. The report has a first page and a sheet for each of the four pairs of pages; MuPDF finds on every sheet the heading of the page of the old and of the new version - which is the check that would have caught the fault of section 7 -, the old and the new wording on the sheet of page 2, and "no page 4" beside the page that was added.
- **Compare PDF by the look**: the pages that look different are named, the page that does not is not, and each pair of pages is one picture in the report.
- **Edit PDF with the eraser**: a heading is dragged over with the eraser and a line is typed in the same task. The heading is not found on any page, **and it is nowhere in the bytes of the file** with every stream unpacked; the other pages keep theirs; the text under the heading is kept; the typed line is there; the place of the heading is empty, and the rest of the page looks as it did.
- **Redact PDF by search**: a name is typed, four kinds of numbers are ticked, and five marks appear for review - the row of sixteen digits that is no card number gets none. Before the task, the run shows that its inspector finds all five things in the file as it came. After it, MuPDF finds none of them on the page, **none of them is anywhere in the bytes of the result** - written plainly, as two-byte characters, or as the numbers of their letters, with every stream unpacked -, what the document said about itself is gone, the words in front of what was removed are kept, and so is the photograph that no mark touched.
- **Redact PDF with a box on a photograph**: the text of the pages is as it was, every page keeps its photograph with the pixels it had - the page was not replaced by a picture of itself -, and the photograph, taken out of the result, **is of one colour under the box**: no difference between its darkest and its brightest pixel there.

Seconds from opening the page to the result that was read, per browser, for the runs of this step:

| Run | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | ---: | ---: | ---: | ---: | ---: |
| PDF to TXT: the text of a scan is recognised on the device, by a reader that is fetched when a page needs it | 4.5 | 4.5 | 5.2 | 6.2 | 9.2 |
| TXT to PDF: notes in four alphabets become pages; the fonts for three of them are fetched when the text has been read | 2.1 | 2.2 | 2.1 | 2.7 | 2.9 |
| PDF to HTML: a report and a file of photographs, each as one web page that needs no other file and leads nowhere | 6.7 | 6.7 | 6.9 | 12.2 | 10.3 |
| Compress PDF: a file of photographs and one of 600 pages get smaller, and their pages still show what they showed | 9.1 | 8.7 | 9.1 | 10.8 | 12.4 |
| Optimize PDF: pictures at 96 dpi and in grey, the details removed, and the file arranged for fast web view by qpdf | 4.6 | 4.4 | 4.5 | 4.7 | 7.8 |
| Compare PDFs: two versions of a report - the changed wording and the added page are listed, and marked on sheets that show both | 2.3 | 2.2 | 2.2 | 2.1 | 4.8 |
| Compare PDFs by laying the pages over each other: the pages that look different are named, and shown as pictures | 2.4 | 2.5 | 2.8 | 2.4 | 5.2 |
| Edit PDF with the eraser: a heading is taken out of the page - out of its text too, not only out of sight - and a line is typed in the same task | 3.7 | 3.6 | 3.7 | 3.9 | 7.5 |
| Redact PDF: a name and what looks like an e-mail address, a phone, a card and a social security number are found, marked and taken out of the file | 3.5 | 3.3 | 3.5 | 3.2 | 5.5 |
| Redact PDF: a box drawn over a part of a photograph - the picture in the file has no pixels there any more | 7.2 | 7.9 | 7.3 | 7.9 | 7.9 |
| **The 10 runs of this step** | **46** | **46** | **47** | **56** | **73** |
| **All 55 runs** | **195** | **198** | **205** | **223** | **277** |

Every run passed in every browser; the 55 runs gave 65 result files in each. The same runs are part of the browser test (`npm run test:ui`), there against the build with a server and - for eleven of them - also at the size of a tablet and of a phone; section 6 has its result.

### 5.10 Nothing leaves the page

As in the earlier steps the verification serves the static build with the response headers a host would send and keeps three records of everything a browser asks for: (a) the browser's own record of requests, those of workers included; (b) the log of the file server, with headers and the beginning of every body; (c) a listener on another port, for anything addressed to another origin. Allowed is a GET request for a file of the build, without a body. Before a browser is judged the records are shown to see a leak: by four requests the script sends itself, and by the same walk on a tool that still uses the server (Linearize PDF, in the build with a server), where the upload is reported and the markers are found in it.

Then the 35 tools, while every run of section 5.9 is made with marked files:

|  | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Requests the browser recorded while the tools were used | 1,505 | 1,510 | 1,505 | 1,397 | 1,647 |
| Requests that reached the file server in that time | 128 | 128 | 128 | 128 | 1,292 |
| Markers looked for, in how many written forms | 81 in 648 | 81 in 648 | 81 in 648 | 81 in 648 | 81 in 648 |
| Markers found | 0 | 0 | 0 | 0 | 0 |
| Requests to another origin | 0 | 0 | 0 | 0 | 0 |
| Not a GET for a file of the build, or with a body | 0 | 0 | 0 | 0 | 0 |
| Fetched after the files were chosen and not of an allowed kind | 0 | 0 | 0 | 0 | 0 |
| Errors or policy violations in a page | 0 | 0 | 0 | 0 | 0 |
| Requests over the whole run of the browser | 249 | 249 | 249 | 255 | 1,498 |

The two counts of requests differ because a browser answers most requests from its own store and never asks the server; both records are judged. Every marker is looked for in eight written forms - as it is, in small letters, as hexadecimal digits in both cases, as two-byte characters, and as Base64 at each of its three alignments - in every address (also with its escapes undone), header and body of every record. Nine of the 81 markers are new with this step: the name of the file, the two details and a line of text of the letter that is redacted and of the second version of the report that is compared, and a line of the text file that becomes pages. None of them occurs anywhere.

What a page fetches after files are chosen is, as before, a file of the build that is the same for every visitor: an engine module, a font or - new - a helper with its language data, a script of the build, a part of the pages' typeface, PDF.js and its data, router data of the site's own pages. What such a request can tell the host is that this part of the site was needed - that someone asked for the text of a scan, or for fast web view - and not which file, which name, which text or which picture.

**The two helpers cannot send anything either.** They are WebAssembly programs that run in the worker of the task, under the policy of the page, and everything in their JavaScript that could fetch a file, start a worker or make code from text was taken out when they were brought in; the build fails if any of it is back (section 9). The search of the redaction page, which asked the server until this step, asks the engine in the worker. The closed ways out of a page and of its worker (25 checks), and what is left behind in the browser afterwards - no stored note, cookie, database, cache or service worker, and no trace of a file name - pass in every browser as before.

### 5.11 The existing tests against the Rust engine

`engine/tests` is the test suite of the server's Python engine. With `PAPERLOOM_ENGINE=rust` its runner sends every job of the 35 local tools to the native program of the Rust engine instead (`engine/tests/conftest.py`); what a test asserts is the same for both. **No kind of job stays with the Python engine any more**: the two that step 3b kept back - PDF to TXT with recognition, and Edit PDF with the eraser - go to the Rust engine with this step.

| Run | Result | Time |
| --- | --- | --- |
| Python engine (`npm run test:engine`) | 352 passed, 0 failed | 6 min 58 s |
| Rust engine for the 35 tools | 352 passed, 0 failed; 399 jobs in 275 tests went through the Rust engine | 6 min 44 s |

77 jobs are new on the Rust engine: 72 of the six tools of this step, in 48 tests - Compress PDF 22, Redact PDF 16, PDF to HTML 11, Optimize PDF 10, Compare PDF 8, TXT to PDF 5 -, the three questions where a text stands, in two tests, which the runner now puts to the Rust engine as well, and the two kinds of job that step 3b had kept back, one job each: the text of a scan recognised, and every kind of element of the editor with the eraser among them. They are the tests that defined what the server tools do: text that is wrapped, broken into pages and keeps its letters in other alphabets, text in older encodings, and an empty file; a web page in both ways; files of pictures that get smaller at every level, with pictures of fewer pixels, a file that cannot get smaller and is said to be so, a batch in which one file cannot, a protected file that stays protected, and a long document; every switch of Optimize PDF, and a file that is left as it is; the changed passages of two versions, a file compared with itself, scans compared by their look, and what a comparison refuses; the search of the redaction page - an e-mail address, a phone number, a card number told from another row of sixteen digits by its check digit, a social security number, a name; a redaction after which the name, the address and the numbers are neither on the page nor in the bytes of the file with every stream unpacked, and the half of a photograph under a box has no pixels left; redaction on scans and on turned pages; the text of scans, recognised; and for each of these tools what all tools share - the password of a protected file is asked for, two kinds of files that are not PDFs are turned away, a scan is handled, a batch gives each file its own result.

**What was changed in the tests: no assertion.** The runner changed, as the plan says: six tools were added to those that go to the Rust engine, nothing is kept back, and the question where a text stands is put to the Rust engine when Redact PDF is. One fixture - the report in a second version - moved from one test file to the shared ones, so that the samples of the engine check can be made from it. The two helpers are given to the native program by the runner as small programs: for fast web view the qpdf of the development environment (`engine/tests/linearize_helper.py`), for the text of scans its Tesseract (`engine/tests/ocr_helper.py`). In this suite they are the native programs, not the WebAssembly files a browser fetches; those are what the reference and every browser run (section 5.1).

## 6. Regression: nothing else broke

| Check | Command | Result | Time |
| --- | --- | --- | --- |
| Type check | `npx tsc --noEmit` | no errors |  |
| Lint | `npx eslint .` | no errors, no warnings |  |
| Rust unit tests | `cargo test --workspace --profile quick` in `local-engine/` | 213 passed, 0 failed (the core 49, the tools that put something on pages 49, the module that draws with the tools of this step 87, the work on pixels 8, fonts 6, picture decoders 4, Brotli 2, password preparation 8) | 1 min 48 s |
| Nothing is kept between two files | `cargo test -p paperloom-core --features trace-alloc --test keeps_nothing` | passed |  |
| Engine tests, Python engine | `npm run test:engine` | 352 passed, 0 failed | 6 min 58 s |
| Engine tests, Rust engine for the 35 tools | `PAPERLOOM_ENGINE=rust npm run test:engine` | 352 passed, 0 failed; 399 jobs in 275 tests went through the Rust engine | 6 min 44 s |
| Local engine without a browser | `npm run test:local` | 413 of 413 passed | 1 min 22 s |
| HTTP tests, all 46 tools through the server | `npm run test:api` | 135 of 136 passed, in 32 groups; one skipped - the conversion of a public web page, which did not answer in the six seconds the test gives it; run alone afterwards, that test passed | 8 min 01 s, with the build |
| Browser test, headless Chrome, three screen sizes | `npm run test:ui` | 97 of 97 checks passed | 13 min 20 s |
| Desktop verification | `node scripts/verify-desktop.mjs` | Chrome 36 of 36 steps; Edge 36 of 36; Brave 36 of 36; Firefox 36 of 36; WebKit (Windows) 35 of 36, and one that cannot be run there | 8 to 12 min a browser, about 50 min for the five |
| Engine files against their manifest | `npm run check:engine` | as recorded |  |
| The two helpers against their packages | `npm run check:helpers` | as the packages give them; their JavaScript as it was cut |  |
| Reference against the native engine | `npm run check:reference` | unchanged |  |
| Licences | `npm run check:licences` | 113 packages in the modules, all accepted; the licence texts name every one; the four files of the two helpers as they were reviewed |  |
| Advisories | `npm run check:advisories`, `npm audit` | 148 Rust packages and the two npm packages of the helpers: nothing known; npm: 0 vulnerabilities |  |

The Rust tests were run with the profile for working on the engine (`--profile quick`), which optimises like a release. The HTTP tests still run all 46 tools through the server, the 35 included: the server path of a tool stays in the build with a server until phase 5. The browser test uses the 35 tools the way the pages now do, on the device.

Every row of this table is a run on the code as it was committed. **The desktop verification was run twice.** A first complete round passed in all five browsers, every step that can be run in each. Then the web pages of PDF to HTML were found to take more memory than they need (section 7); the tool and its estimate were changed, the module that draws pages was built again, and every check of this table was run again on the new build. The figures of this page are those of the second round. That round was run in two sittings on the same build: Chrome and Edge, and - after the run was ended from outside while the third browser was at work - Brave, Firefox and the WebKit build. After the browsers a test was added (the build of Tesseract for browsers without SIMD instructions, in Node), a comment in a source file was corrected and the documents were written; the type check, the lint, the suite in Node, the Rust tests and both runs of the engine tests are from after that.

The browser test has 97 checks, ten more than in step 3b. New are the ten runs of section 5.9, each as a check of its own. Changed: the recognition of scanned text and the eraser of Edit PDF, which step 3b checked for saying that they use the server and for uploading only when a task starts, are now checked for sending nothing; the chain that passes a result on from tool to tool goes from Optimize PDF, on the device, to Linearize PDF, on the server, and back to Compress PDF; the runs at tablet and at phone size include a comparison and a redaction; and all 46 tool pages are read to say where they work, 35 on this device and 11 on the server of this build.

**The development server** (`npm run dev`) was started and checked from outside and with a browser: 32 checks, all passed, and its log holds no warning and no error. Its routes answer - the homepage with "35 tools work on your device", the pages of the six tools of this step, each saying that it works on this device, the page of a tool that uses the server with its note, a page that was removed in phase 1 with 404 - and it serves the three modules that run tasks and the three programs of the helpers as `application/wasm`, and the language data, each with the bytes of the manifest. Eleven runs of the walk work on the device through the development bundler, which starts the engine's worker - and a helper inside it - in another way than a build does: they send nothing to the server, and each fetches the one module that is to run its task and the helper it is meant to fetch, and no other helper - Merge the core; TXT to PDF the module of the tools that put something on pages (and the font module, for its three other alphabets); PDF to HTML, Compress PDF, both comparisons, both redactions and the eraser of Edit PDF the module that draws; Optimize PDF with fast web view that module and qpdf; PDF to TXT of a scan that module, Tesseract and its language data. A tool that uses the server (Linearize PDF) uploads its file and gives its result. **The production server** (`npm start`) is what the HTTP tests and the browser test run against.

**A fresh clone.** The commit of this step (`ad0dc72`) was cloned into another folder and installed with `npm ci`, with no Rust toolchain on the path and no Python environment of the project: type check and lint clean, `npm run test:local` 413 of 413 - the test that starts the build of Tesseract without SIMD instructions among them -, the engine files as their manifest records them, the two helpers as their packages give them, and `npm run build:static` gave the build that went through the browsers - 320 of its 574 files byte for byte, 210 more once the name of the build is set aside, its 43 pages equal apart from that name and the checksums of the inline scripts that carry it, and the build report apart from its date. After `npm run build` the server of the clone started and answered: its health, the homepage with "35 tools work on your device", the pages of eleven local tools - the six of this step among them - and of a server tool with their notes, the three modules that run tasks and the three programs of the helpers as `application/wasm`, and the language data, each with the size of its file. The suites that need the server's engine, and the browsers, were not repeated there.

## 7. Found on the way

| Finding | What was done |
| --- | --- |
| **The report of a comparison could lack a page of the old file.** Found late, by a second reader and not by a test: MuPDF, asked to read a report in a check of the browser walk, said that something a sheet draws is not something that can be drawn. In a comparison by text the pages of both files come into the report with new numbers for everything they hold; the pages of the old file were then added under numbers that the first objects of the new file took a moment later. With the two versions of the sample report, the sheet "Old - page 3" was empty; with other files, other pages. The native build and the WebAssembly build agreed on it byte for byte, and the tests of the server engine count the pages of a report and read its first page | The numbers of the second file start after what was added for the first (`compare.rs`). Three tests read a report back - every page of both files has to be on its sheet, also where both files hold the same page - and two of them fail without the change (`local-engine/crates/render/tests/compare.rs`). The comparison of section 5.3 draws every sheet of 33 reports and compares it with the pages; a check of the walk counts the heading of every page on its sheet, in every browser |
| **A layer that a file keeps switched off was shown in the report of a comparison.** Found by the same comparison. What a file says about its layers stands in its catalog, and the catalog does not come along when pages are taken into another document | What both files say about their layers travels with their pages and becomes one statement of the report: every layer of both, and switched off those their file does not show (`compare.rs`, with a test). **The same is true of Merge, Organize, Split, Extract and Remove pages since phase 2**, where it was not noticed: a file made of the pages of another shows the layers its source hides. That is not closed in this step - it changes the core module - and is listed in section 11 and in `docs/06` |
| **Object streams were written without compression since step 2a.** Found when Compress PDF made a file of text less small than the server engine does. The PDF library starts its settings for writing at "no compression", and the engine never asked for more: the table of objects of every unprotected PDF that any tool wrote was stored as plain text | The engine asks for compression (`local-engine/crates/core/src/pdf.rs`, with a test). 106 cases of the earlier steps give smaller files than they did and none a larger one - a merge of four files of 600 pages 157 kB instead of 436 kB - and their records were made again (section 5.1) |
| **A web page held its file up to eight and a half times.** Found last of all, while this record was written: a file of four photographs took 70 MB where the page had estimated 73, and that was close enough to ask why. The tool gathered the web page in one text that grew page by page, and a text that is full is moved to a place of twice its size - with the pictures of the file in it, written out as text. What a file took depended on where the doubling fell: 4.8 times its size for an album of 16 photographs, 7.2 times for one of 17, and by reckoning up to ten times for a file that also has many fonts. Every job that had been measured was within its estimate; a file of another size need not have been | Every page is written as a text of its own, and the web page is put together once, at exactly its size; a picture is written straight into its page and no longer by way of a sentence that held it a second time (`to_html.rs`). The web pages are the same, byte for byte - 22 of them were compared before and after, and the reference is unchanged. 4.8 times the file at every size from 7 to 128 MB (section 5.7). The estimate became five times the file, 16 MB and one unpacked picture, where it was seven times and 16 MB; the module that draws pages was built again, and every check of section 6 was run again on it |
| **A scan that is packed as a fax machine packs it grows when it becomes a web page**: 22.5 MB to 58 MB for 400 sheets. Found by asking what the estimate above does not know. A web page has to hold such a sheet as a PNG picture written out as text, and nothing packs black and white as small as the fax methods do | Not covered by the estimate, and said so (section 5.7): the page cannot know how a file packs its pictures. The engine's own limit is the guard. A sample of this kind is part of the measurements now (`scripts/make-large-render-samples.py`) |
| **Text that was typed into a form or onto a page as a remark was missing from the web page** PDF to HTML wrote, though PDF to TXT reads it. Found by counting the letters of both for the same files (section 5.3) | The web page holds what a reader shows on the pages, remarks and fields included (`to_html.rs`); two cases of the reference hold it |
| **The inspector of the browser walk looked at numbers instead of objects**, and so found nothing in what a document says about itself: asked whether an author's name is anywhere in a file, it looked at the number an object is known by. Found because it said that a name was gone from a file that had not been redacted yet | It reads every object itself (`tests/ui/check_pdf.py`). The run of the walk now first shows that the inspector finds all five things in the file as it came, and then that it finds none of them in the result |
| **The server engine loses the colour emoji of a page when it compresses it.** Three emoji of the page of scripts are drawn with a font whose letters are small drawings; MuPDF drops what those drawings use when it tidies a file. Found by drawing the results of both engines | Not copied: the local result is the original page, pixel for pixel. The server engine was left as it is; it goes with phase 5 |
| **The server engine makes a file of photographs nearly three times as large when a box is drawn on each photograph** (8.0 MB to 22.3 MB): it stores the pictures it has cut without loss | The local tool packs a photograph again at the quality it had, with its colours at full resolution: 6.5 MB (section 5.5) |
| **The server engine removes more than was marked** (section 5.2) | Not copied |
| **A text file that is no text was turned into pages of signs.** TXT to PDF took any bytes - a PDF, a picture - as text in the code page of Windows | A file that is no text is refused with a sentence (`txt.rs`, two cases of the reference) |
| **A redaction by search grew its boxes twice**: the page added room around a match, and the engine did again | The page marks exactly what was found and says that these are marks of a search; the engine draws such a box 0.6 points larger and removes nothing more for it (`editor-view.tsx`, `redact.rs`) |
| **The module that draws pages passed its target** with the tools of this step in it (1.63 MB against 1.60 MB) | The tools of the crate are built for size like the core; drawing, the picture codecs and the project's own work on pixels - now a crate of its own - keep full optimisation. 1.58 MB. Jobs that pack pictures take the time they took; the logic of the tools is 5 to 16 % slower than at full optimisation (section 5.8) |
| **The question "large for this device" spoke of files** where a task is large for another reason - a reader of scanned pages, pages that become pictures | "This task is large for this device", in the question, in the refusal and in the engine's own words |
| **The text comparison of step 3a had never seen the samples of step 3b.** Run again for this step, it finds three pages on which MuPDF reads more than the local engine: what a reader draws by itself for a form field or a stamp **that brings no picture of itself**. The renderer draws and reads a remark or a field only from the picture it carries | Not closed; it concerns PDF to JPG, PDF to PNG, PDF to TXT and PDF to HTML since step 3a. Section 11 and `docs/06` name it. On the pages that were compared in step 3a the figures are the ones of then (section 5.1) |
| The verification script wrote into the folder of the step before when it was first run for this step | The three files it touched were restored from the repository; the script writes to `docs/verification/phase-3c/` |
| A check of the engine check page compared two files of 600 pages, which Compare PDF refuses: it takes documents of up to 500 pages | The check compares two versions of the report. The limit is that of the server engine and is said in the tool |
| **The language data of the text recognition is not compressed by the test server**, which compresses what hosts compress: its ending is known to no one. 4.11 MB travel where 1.63 MB could. Found in the record of what a browser fetched | Recorded as it is (section 5.6). Whether the real host compresses the file is to be seen there; shipping it compressed and unpacking it in the worker is the way out if it does not (section 11) |
| **Firefox stayed on the computer after its verification**: ten processes, with the profile of the test. A browser whose page processes were ended from outside - a step of the verification - does not always go when it is asked to | The script ends the processes of a browser it started when the browser has not gone by itself (`scripts/verify-desktop.mjs`) |

## 8. What each kind of device takes

The page estimates the memory of a task before it starts, shows the largest file the device can take, asks before a task above half of the budget of its device class and refuses one above all of it. For the tasks of this step the estimate is `src/engine/limits.ts`, checked against section 5.7. What follows from it - the largest file that runs without a question, and the largest that runs at all:

| Task | Phone, small (256 MB) | Phone, medium (384 MB) | Phone, large (512 MB) | Computer, small (384 MB) | Computer, medium (1024 MB) | Computer, large (2048 MB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Redact PDF, and the eraser of Edit PDF | 0 / 34 MB | 16 / 72 MB | 34 / 109 MB | 16 / 72 MB | 109 / 258 MB | 258 / 556 MB |
| PDF to TXT with the text of scans recognised | 0 / 33 MB | 3 / 93 MB | 33 / 152 MB | 3 / 93 MB | 152 / 391 MB | 391 / 868 MB |
| PDF to TXT without it (step 3a) | 52 / 111 MB | 82 / 171 MB | 111 / 231 MB | 82 / 171 MB | 231 / 469 MB | 469 / 946 MB |
| Compress PDF, Optimize PDF | 23 / 69 MB | 46 / 115 MB | 69 / 161 MB | 46 / 115 MB | 161 / 347 MB | 347 / 717 MB |
| Optimize PDF with fast web view | 6 / 27 MB | 17 / 48 MB | 27 / 69 MB | 17 / 48 MB | 69 / 153 MB | 153 / 321 MB |
| Compare PDF: both files together | 31 / 95 MB | 63 / 159 MB | 95 / 223 MB | 63 / 159 MB | 223 / 479 MB | 479 / 990 MB |
| PDF to HTML | 13 / 40 MB | 26 / 67 MB | 40 / 93 MB | 26 / 67 MB | 93 / 201 MB | 201 / 416 MB |
| PDF to HTML without the pictures | 52 / 111 MB | 82 / 171 MB | 111 / 231 MB | 82 / 171 MB | 231 / 469 MB | 469 / 946 MB |
| TXT to PDF | 12 / 26 MB | 19 / 40 MB | 26 / 54 MB | 19 / 40 MB | 54 / 111 MB | 111 / 224 MB |

The classes are those of phase 2 (`docs/09-phase-2-plan.md`, section 6). A computer whose browser reports no memory - Firefox, Safari - is put in the medium class. For Compare PDF the sizes are those of both files together.

- **On a computer these tools take files of the sizes people have.** In the medium class: a file of 161 MB is made smaller without a question and one of 347 MB after one; 109 and 258 MB are redacted; two files of 223 MB together are compared, 479 MB after a question; a scan of 152 MB is read. In the large class the figures are about twice that.
- **Redact PDF and the recognition of text ask first on the smallest phones, whatever the file.** Their estimates begin at 143 and 193 MB before the file is counted - two and a half unpacked photographs for the one, a page of 12 million pixels and Tesseract for the other - and half of what that class is given is 134 MB. A file above 34 MB is not redacted there and one above 33 MB not read. On a phone of the medium class 16 MB are redacted and 3 MB read without a question, 72 and 93 MB after one.
- **Fast web view is what makes Optimize PDF a large task**: three and a half times the file for qpdf on top of what the engine takes. 69 MB without a question on a medium computer where the same file without that switch may have 161 MB; 27 MB at most on the smallest phone.
- **A web page takes five times its file**, and the pictures are what costs: without them it takes what PDF to TXT takes.
- **Text files are small**: the 54 MB that a medium computer turns into pages without a question are about 23,000 pages.
- **On a phone the numbers rest on nothing yet.** The budgets of 256, 384 and 512 MB are the provisional values of the plan, and no phone was used. For this step they decide more than for any before: whether a visitor on a small phone is asked before every redaction and every scan, and how large a file may be.

## 9. Dependencies

**Rust packages.** 113 packages from other authors are compiled into the seven modules, the same 113 as in steps 3a and 3b; the tools of this step are the project's own code, and its new crate `pixels` holds the JPEG writer that was part of the crate `render` before (with the notice of the Independent JPEG Group, whose method it follows). Each package is listed with its licence and the modules it is part of in `docs/verification/phase-3c/rust-dependencies.json`; `public/engine/THIRD-PARTY-LICENSES.txt` names every one. The advisory database (OSV, which includes RustSec) knows nothing about any of the 148 packages of the lock file in the version used (`docs/verification/phase-3c/rust-advisories.json`).

| Module | Packages compiled into it | In step 3b |
| --- | ---: | ---: |
| `core` | 53 | 53 |
| `edit` | 54 | 54 |
| `render` | 103: one crate of the project more | 102 |
| `images`, `fonts`, `brotli`, `saslprep` | 38, 7, 8, 10 | the same |

**Two helpers from other authors are new**, as decided for this phase (`docs/08-local-processing-plan.md`, decision D2). They are development dependencies of the project at exact versions; what a visitor's browser fetches are four files that the build copies out of them unchanged:

| File a browser fetches | Bytes | Compressed (Brotli) | What it is | From | Licences |
| --- | ---: | ---: | --- | --- | --- |
| `tesseract-<checksum>.wasm` | 1,839,004 | 569,373 | Tesseract 5.3.0 with Leptonica | npm package `tesseract-wasm` 0.11.0 | BSD-2-Clause (the package), Apache-2.0 (Tesseract), the licence of Leptonica |
| `tesseract-plain-<checksum>.wasm` | 1,808,229 | 564,085 | the same for a browser without the SIMD instructions of WebAssembly; a browser fetches one of the two | the same | the same |
| `tesseract-eng-<checksum>.traineddata` | 4,113,088 | 1,633,293 | what Tesseract has learned about English (`eng.traineddata` of tessdata_fast) | the Tesseract project | Apache-2.0 |
| `qpdf-<checksum>.wasm` | 1,334,286 | 355,462 | qpdf 12.2.0 with zlib and libjpeg-turbo 2.1.1 | npm package `@neslinesli93/qpdf-wasm` 0.3.1 | ISC (the package), Apache-2.0 (qpdf), zlib, IJG and BSD-3-Clause (libjpeg-turbo) |

- **The files are pinned.** `scripts/engine-helpers.mjs` holds the checksum of each file and of the two scripts of the packages; `npm run check:helpers` fails when a package gives another file, and `npm run check:licences` when the manifest of the engine lists a helper file that was not reviewed. A browser fetches each file with its checksum.
- **Their JavaScript is cut down** (`scripts/vendor-helpers.mjs`, which says what and why): everything that would fetch a file, start a worker, read from the computer or make code from text is taken out, and the build checks that none of it is left. What remains starts the program from the bytes the worker hands it.
- **Their licences travel with them**: `public/engine/HELPER-LICENSES.txt`. **One thing about it has to be said**: the source of the two packages and of the programs is on GitHub, which could not be reached from the computer of this step. The texts of the licences of the two packages are those the packages ship; the texts of the Apache, BSD, MIT, zlib and IJG licences are those of the SPDX licence list (through the npm package `spdx-license-list`), and the copyright lines of Tesseract, Leptonica, qpdf, zlib and libjpeg-turbo are as their projects publish them. **They should be compared once with the files `LICENSE` and `NOTICE` of the five projects** before the application is published; the file says where each text is from.
- **Advisories.** OSV knows nothing about the two npm packages. The programs inside them are no packages of any registry, so no database lists them by the version an npm package was built from; they were looked up by hand in the National Vulnerability Database on 3 December 2026 (`docs/verification/phase-3c/helper-advisories.json`). For Tesseract it lists fourteen entries of 2026: thirteen need a crafted model file, a file of pre-adapted templates or the older of its two engines, and one is in code that 5.3.0 does not have. The model here is one file of the build, fetched with its checksum; a visitor cannot give Tesseract another, and only the newer engine is used. For Leptonica it lists two entries of November 2026, both in code that reads a file; the helper is given pixels. For qpdf nothing newer than a fault of version 11.9.0. For libjpeg-turbo faults in pictures of 12 bits a sample and in the readers of its command-line tools; qpdf decodes no picture when it arranges a file. The version of zlib inside qpdf is not stated by its package and was not looked up by number. **None of the entries that were read can be reached through a visitor's file as the helpers are used here** - and both helpers run as WebAssembly in the worker of a task, which cannot make a request: a fault in them can end the task or give a wrong result, and nothing else. **What remains true**: the two packages hold older versions than their projects publish today (Tesseract 5.3.0 against 5.5.4), no newer version of either package exists, and this look-up is not repeated by any script. Section 11 lists it.
- `npm audit` reports no vulnerability. No other JavaScript package was added.

## 10. The first version: untouched

The tag `v1-server` names commit `2b74c8d`, as before the step. The archive `paperloom-v1-server.zip` in the hand-over folder has 5,699,252 bytes and the SHA-256 `BF507330D7A7341BF30D50B4526151B86441DE8B8BBA1F8736F0737A17A79576`, as before the step.

## 11. Deferred, and open

**Deferred by decision, unchanged since phase 2:**

- **Phones.** No Android phone and no iPhone was used. The limits for phones are provisional, and for the tools of this step they decide more than for any before: on the smallest class every redaction and every scan that is to be read asks first, whatever the file (section 8).
- **Safari.** The WebKit build for Windows is not Safari. An older Safari, or any browser without the SIMD instructions of WebAssembly, would read scans with the second build of Tesseract, which no browser of this verification fetched.
- **The real host**: HTTPS, the response headers, compression of the modules, the content type of `.wasm` - and, new, **whether the host compresses the language data of the text recognition** (`.traineddata`, 4.11 MB as it is, 1.63 MB compressed). Hosts decide by the kind of a file, and this kind has no name. If the host does not, the file can be shipped compressed and unpacked by the worker; that is a small change, to be made when the host is known.
- **Dragging with a finger.** The marks of Redact PDF and of the eraser are dragged with a mouse in every run.

**Open from this step:**

1. **The licence texts of the two helpers are to be compared with the files of their projects** before the application is published (section 9). GitHub could not be reached from the computer of this step.
2. **The helpers are older than what their projects publish** (Tesseract 5.3.0 against 5.5.4; qpdf 12.2.0), no newer version of either package exists, and the look-up of known faults for the programs inside them was made by hand and is repeated by no script (section 9).
3. **Text recognition reads English.** Of 48 words in five other languages, 12 came back (section 5.4). Other languages as files of their own, chosen in the tool, were decided for this step (`docs/12-phase-3-plan.md`, section 8) and not built. No handwriting and no photograph of a sheet was tried. *Decided on 4 December 2026: English only in the first version; the languages became a list to which a file can be added without building the engine (`docs/16-two-faults-closed.md`, section 4).*
4. **East Asian text in fonts that are not part of a file** is still not read (`docs/13-phase-3a-verification.md`, section 11): the character tables as a file of their own were planned for this step and not built. For Redact PDF this means a refusal instead of a guess: a mark on such text cannot be proven, and the file is turned away with a sentence (section 5.2).
5. **Compress PDF leaves three things alone** that the plan named or the server engine does: fonts are not cut down to the letters used; pictures in print colours (CMYK) and pictures of one bit a pixel are left as they are; and one file is worked on by one worker (section 5.5). Each makes some results larger than the server engine's, none makes a result wrong.
6. **Flatten PDF to pictures still holds its result until the last page**, and so does every tool of this step: a way for a tool to hand over parts of a result while it works was recommended for this step and not built.
7. **Faster drawing through SIMD instructions** was to be measured in this step and was not.
8. **A redaction is slow where it changes many pages**, because every page that was changed is drawn twice for its proof: a hundredth of a second a page in a browser for three marks on a page, and 264 seconds in Node for a word that stands 134,450 times on 5,000 pages (103 seconds for the native build, 307 for the server engine; section 5.8). More than half of the time of a page is its proof (7.7 of 13.5 thousandths of a second in the native build, measured while the tool was built), and the proof opens what it needs for every page anew. Sharing that between the pages of a file was not tried: it changes the tool where a mistake costs most, and was not to be done at the end of a step.
9. **What a redaction cannot cut becomes a picture of the page**, and the result says which pages: a page on which a picture is written into the instructions of the page itself, or painted as a pattern, under a mark. And **a remark, a link or a form field that a mark touches goes as a whole**, also where the mark covers a corner of it.
10. **The search of Redact PDF does not find a word that a file breaks in two without a hyphen** (section 5.2); the tool says so, shows every mark before anything is removed, and a box can be drawn over what a search missed.
11. **Compare PDF takes documents of up to 500 pages**, as the server engine does, and compares what the pages themselves hold: remarks and form fields are neither compared nor shown on the sheets (section 5.3).
12. **PDF to HTML has no drawings**: lines, shapes and what is drawn with them are not in the web page - text and pictures are. And **a web page of sheets that are stored far smaller than a web page can hold them** - a long fax - takes more memory than the page estimates (section 5.7).
13. **A form field or a remark that brings no picture of itself is neither drawn nor read**, by PDF to JPG, PDF to PNG, PDF to TXT and PDF to HTML: the renderer shows a field or a remark from the picture it carries, and where a file leaves that to the reader, nothing is shown. Since step 3a; measured for the first time in this step, on three pages (section 7). Most files carry these pictures. Recommended: give such a field its picture before a page is drawn, with the writer of step 3b - which also closes the empty frame of a flattened field (`docs/14-phase-3b-verification.md`, section 11). *Closed on 4 December 2026, before phase 4: `docs/16-two-faults-closed.md`, section 3.*
14. **Merge, Organize, Split, Extract pages and Remove pages do not carry over which layers a file hides**: a file made of the pages of another shows them all. Since phase 2, found in this step (section 7), and closed in this step only for the report of a comparison. It changes the core module, and belongs to the start of the next phase. *Closed on 4 December 2026, before phase 4: `docs/16-two-faults-closed.md`, section 2 - where the new tests also show that Remove pages, Extract pages into one file and Organize PDF within one file never had the fault.*
15. From step 3b, unchanged: the picture of a watermark is counted by its file and held twice while a task has several files; pictures that are not JPEG cost up to 10 bytes a pixel while they are placed; a wavy underline without a picture of itself is flattened as a straight one; fields that a script of a form works out are not worked out.

## 12. Repeating it

```bash
npm install
npm run setup:engine                      # the Python environment of the server engine and of the development tools
npm run check:prepare                     # the samples of the engine check, for a build that is to be verified
npm run build:static                      # the static build that the browsers are given
npm run build                             # the build with a server, for the control and for the browser test
node scripts/verify-desktop.mjs                                          # Chrome, Edge and Brave
node scripts/verify-desktop.mjs --browsers firefox --firefox <firefox.exe>
node scripts/verify-desktop.mjs --browsers webkit --playwright <folder with playwright-core>
npm run test:local                        # the WebAssembly build in Node, against the reference
npm run test:ui                           # the browser test, three screen sizes
PAPERLOOM_ENGINE=rust npm run test:engine # the tests of the server engine against the Rust engine
node scripts/measure-engine-memory.mjs --step 3c --json docs/verification/phase-3c/engine-memory-node.json
npm run check:helpers                     # the two helpers are the files of their packages
npm run check:licences
npm run check:advisories
# the second readers (development tools: Python with PyMuPDF and Pillow, qpdf; cargo build --release in local-engine first)
cd engine
.venv/Scripts/python ../scripts/experiments/redaction-third-opinion.py
.venv/Scripts/python ../scripts/experiments/compare-reports.py
.venv/Scripts/python ../scripts/experiments/compare-compressed.py
.venv/Scripts/python ../scripts/experiments/compare-web-pages.py
.venv/Scripts/python ../scripts/experiments/compare-recognition.py
.venv/Scripts/python ../scripts/experiments/result-sizes.py
.venv/Scripts/python ../scripts/experiments/time-server-engine.py
```

With arguments, call the scripts with `node` as above: the npm of Windows PowerShell drops the `--` of `npm run ... -- ...`. The reports are written to `docs/verification/phase-3c/`; the folders of the earlier steps are their records and are not written to again. The second readers use the 53 files of `scripts/make-render-samples.py`, which that script writes to `tests/.tmp/render-samples`.

## 13. Files of this verification

| File | What it holds |
| --- | --- |
| `docs/verification/phase-3c/chrome.json`, `edge.json`, `brave.json`, `firefox.json`, `webkit.json` | For each browser: every step with its result, the report of the engine check page (all checks with their values), every run of the walk with what it fetched - modules and helpers - and what was found in its requests, the three records in numbers, and the control |
| `docs/verification/phase-3c/*.png` | The top of the engine check page when it had finished, in each browser |
| `docs/verification/phase-3c/summary.json` | The five browsers in short |
| `docs/verification/phase-3c/engine-memory-node.json` | Memory and time of the 52 jobs measured in Node |
| `docs/verification/phase-3c/redaction-third-opinion.json` | The 146 jobs of section 5.2, each with what qpdf and MuPDF found |
| `docs/verification/phase-3c/compare-reports-second-reader.json` | The reports of comparisons, drawn by MuPDF and compared with the pages they show |
| `docs/verification/phase-3c/compressed-second-reader.json` | 44 files made smaller three ways, drawn before and after |
| `docs/verification/phase-3c/web-pages-second-reader.json` | 88 web pages, parsed, with their letters counted |
| `docs/verification/phase-3c/recognised-text.json` | The words that came back from scans of six kinds of pages at five qualities, and five sentences in other languages as they were read |
| `docs/verification/phase-3c/rendering-vs-mupdf.json`, `text-vs-mupdf.json` | What the renderer draws and reads, compared with MuPDF again |
| `docs/verification/phase-3c/result-sizes.json` | The sizes of results, server engine and local engine |
| `docs/verification/phase-3c/server-engine-times.json` | The time of the server engine for the large jobs |
| `docs/verification/phase-3c/rust-dependencies.json`, `rust-advisories.json`, `helper-advisories.json` | The packages of the modules and the helpers with their licences; what the advisory database says; the look-up for the programs inside the helpers |
| `tests/engine/reference/manifest.json`, `tests/engine/reference/files/` | The 338 cases with what the engine has to make of them, and the 50 sample files |
