# Phase 3, step 3a - pages as pictures and as text in the browser, and their desktop verification

Status: built and verified on 3 December 2026, on desktop browsers, as decided for phase 2 and kept for phase 3 (`docs/12-phase-3-plan.md`). This page is the record of step 3a: what was built, what was run, what was measured, what was found on the way, and what is still open. Every figure here is a result of the code that ships - the engine in `local-engine/`, its WebAssembly build in `public/engine/`, the application in `src/` - on one computer. Nothing on this page is a prototype figure, and nothing that was not checked is presented as passed: phones, Safari and a real host are **deferred**, and section 11 says exactly what that leaves open.

The plan of phase 3 with its acceptance criteria is `docs/12-phase-3-plan.md`. The step before this one, with its own verification, is `docs/11-phase-2b-verification.md`.

## 1. The acceptance criteria

The criteria of the plan (`docs/12-phase-3-plan.md`, section 5), each with what was found. They are the fourteen criteria of phase 2 read for this step, with two added for what a renderer does - drawing and text - and one for redaction, which belongs to step 3c.

| Criterion | Result | Evidence |
| --- | --- | --- |
| 1. Scope | **Met.** | PDF to JPG, PDF to PNG, PDF to TXT and the automatic margins of Crop PDF run in the browser. 19 of the 46 tools are local; the other 27 use the server as before. The static build holds exactly these 19 tool pages - checked by the build itself and, in every browser, by a step of the verification that reads the pages. The one part that is not local is kept apart at every level: recognising the text of scanned pages is offered by a build with a server, which says that this choice uses the server and uploads the file only when the task starts (a browser test); a static build does not offer it and says in the help text of the tool that it is not part of this version yet (a build check and a step of the verification); and the engine answers such a request with `TOOL_UNAVAILABLE` instead of running anything (a case of the reference) |
| 2. Function | **Met.** | The existing engine tests pass against the Rust engine: 351 of 351, with 247 jobs in 173 tests run by its native program - 30 jobs more than in step 2b. No test and no assertion was changed (section 5.10). The WebAssembly build gives the reference for all 179 cases in Node and in each of the five browsers. For the 18 cases whose results are pictures the reference is the WebAssembly build's own files, as the plan says, and each of the 51 pictures was compared with the native build's picture pixel by pixel (section 5.1) |
| 3. Drawing | **Met: 120 of 125 pages within the thresholds, the other 5 explained by name.** | 53 files, drawn by the engine and by MuPDF: 52 written by five other programs, and one page put together by hand for the encodings in which scanners and archives store pictures - fax, JBIG2, JPEG 2000 - which the engine draws like MuPDF and unpacks bit for bit. Four pages of fine line drawings are beyond the thresholds because the engine draws a line thinner than a pixel one pixel wide, which is a decision of the plan; one page holds Chinese, Japanese and Korean text in a font that is not part of the file, which the engine cannot draw yet and says so in the result (section 5.2) |
| 4. Text | **Met: the same words in the same order on 775 of 789 pages as the file stores them, and on 768 in reading order; each of the 21 pages that differ is explained by name.** | 95,612 words. On 9 of the 21 pages the engine gives the characters the page shows and MuPDF does not; 3 are an effect of how the comparison asks MuPDF, and with the page asked for as it is the words are the same; 8 differ in order or spacing only - turned text, a line from right to left, labels that lie over each other; 1 is the gap of criterion 3 (section 5.3) |
| 5. Workflows | **Met.** | The browser test passes with the 19 tools on the local path, at three screen sizes: 69 of 69 checks (section 6). Each tool is used from choosing files to reading the result in 29 runs, six of them new, in the browser test and again in each of the five browsers. A result is looked at with programs that had no part in making it: every picture of a page is opened by Pillow and compared with MuPDF's picture of the same page, a text file with the words MuPDF reads, and a cropped PDF goes through qpdf's check and MuPDF without repair (section 5.8) |
| 6. No transmission, and the policy | **Met on desktop browsers.** | While all 19 tools are used, three records of every request hold nothing but GET requests for files of the build; none of 55 markers put into the files and typed into the tools occurs in any address, header or body; nothing reaches another origin; the browser keeps nothing afterwards; no page reports a violation of the policy. The control on a tool that uses the server reports the upload and finds the markers in it (section 5.9) |
| 7. Loading | **Met, with one module 162 bytes above its target.** | The module that draws pages is 1.42 MB compressed (target 1.6, limit 1.76), the core 0.297 MB (target 0.30). The pictures module is 250,162 bytes against a target of 250,000 and a limit of 270,000 - an effect of this step, named in the plan as open. In every browser a task that does not have to see the pages never fetches the module that draws them, a task that has to fetches that module instead of the core, and no engine file is fetched before a task needs it (section 5.4) |
| 8. Memory | **Met, with the exceptions the plan names.** | Of 111 jobs measured in Node none that the estimate covers took more than its estimate; in the five browsers the nine jobs of this step took between 14 % and 64 % of theirs. Three jobs are not covered and are guarded as the plan says: the text of 5,000 pages (a file of text and structure, as in phase 2) and a sheet of A0 at two resolutions, which the limit of 40 million pixels and the engine's look before it draws keep at about 200 MB - it was 1.4 GB. At the limit the engine answers and stays usable, and the page works on (sections 5.5 and 8) |
| 9. Redaction | Not part of this step. | Step 3c |
| 10. Devices | **Desktop part completed. Phones and Safari deferred.** | Chrome, Edge, Brave and Firefox on the development computer pass every step; so does the WebKit build for Windows, recorded as that and not as Safari. No phone and no Safari was used; the limits for phones stay provisional, and for the tools of this step they matter more than before (sections 8 and 11) |
| 11. Nothing else broke | **Met.** | Type check and lint are clean. The server's engine tests pass (351), the HTTP tests pass for all 46 tools on the server path (136 of 136), the browser test passes (69 of 69), and the development and the production server run (section 6) |
| 12. Dependencies | **Met.** | 113 Rust packages are compiled into the six modules; each is listed with its licence, per module. Their licence texts travel with the modules, including those of the fonts and colour profiles that the renderer carries and of the software whose arithmetic the JPEG writer follows. The advisory database knows nothing about any of the 148 packages of the lock file in the version used; `npm audit` reports nothing (section 9) |
| 13. Texts and documentation | **Met.** | Every tool page says where its files are processed - 19 "on this device", 27 "on the server of this build" - and a browser test reads all 46. What a tool cannot do yet is said in the tool: a result carries a note when text could not be drawn or read or when a sheet was drawn at a lower resolution, the help texts of the three tools name the known gaps, and PDF to TXT says where the recognition of scans stands. The documents: the plan (`docs/12`), this page, architecture (`docs/02`, section 9), testing (`docs/05`), features and limitations (`docs/06`), the phase log (`docs/07`), the local-processing plan (`docs/08`, section 9), deployment (`docs/04`) and the README |
| 14. Untouched | **Met.** | The tag `v1-server` still names commit `2b74c8d`, and the archive `paperloom-v1-server.zip` has the size and the SHA-256 it had before the step (section 10) |

## 2. What step 3a built

- **A renderer in the engine** (`local-engine/crates/render`): the library `hayro` 0.9.0 reads a PDF and draws its pages; around it the engine's own code opens files the way the core does (passwords, repairs), draws pages into one canvas that all pages of a job share (`draw.rs`), writes PNG files and - with a writer of its own - JPEG files (`encode.rs`, `jpeg.rs`), takes the pictures out of a file (`to_images.rs`), puts the text of a page together from its glyphs (`text.rs`, `to_text.rs`) and finds the white margins of a page by looking at it (`crop_auto.rs`).
- **A sixth module**, `render`, built from `local-engine/crates/wasm-render`. It holds the core as well, because automatic cropping reads a page with the renderer and writes the PDF with the core. A job fetches either the core or this module, never both; the four helper modules of step 2b work with either.
- **Four tasks on the device**: PDF to JPG and PDF to PNG (pages as pictures at 96, 150 or 300 dots per inch, all pages or a range, in colour or grey, PNG also on a transparent ground; or the pictures a file holds, taken out), PDF to TXT (the text a PDF holds, in reading order or as the file stores it), and the automatic margins of Crop PDF.
- **The page side** (`src/engine`, `src/components/tool`): `engineKindOf` decides by the tool and its options which module a job needs; the estimate of a task takes the options into account - resolution, format, and whether pages are drawn or pictures taken out - and so does the memory line next to the file list; several pictures are packed into a ZIP archive in the worker.
- **Notes in results**: when something on a page could not be drawn or read, or a sheet was drawn at a lower resolution than asked for, the result says so and names the file and the page.
- **The static build** holds 19 tool pages (27 pages in all, 457 files with the samples of the engine check). Its checks refuse the choice that needs a server.
- **Tests**: the reference grew from 137 to 179 cases and from 31 to 39 sample files; the engine check page checks what the sixth module fetches, times six jobs of this step and measures the memory of nine; `tests/ui/local-tools.mjs` grew from 23 to 29 runs; the desktop verification from 33 to 34 steps. Two comparisons with MuPDF, for drawing and for text, are scripts of the repository (`scripts/experiments/compare-rendering.py`, `compare-text.py`).
- **One compression library for every build** (`zlib-rs`), so that a PDF written by the core, by the module that draws and by the native program is the same file (`docs/12-phase-3-plan.md`, section 3.7).

## 3. What was run

### 3.1 Computer and browsers

One computer: Windows 11 Pro (10.0.26340), 12th Gen Intel(R) Core(TM) i5-12500H, 16 logical processors, 31.7 GB of memory, Node v22.14.0. All browsers ran without a window (headless), each with a profile of its own in a temporary folder.

| Browser | Version | Engine | `deviceMemory` | `hardwareConcurrency` | Device class the page used |
| --- | --- | --- | --- | --- | --- |
| Google Chrome | Chrome/139.0.7258.139 | Chromium (Blink, V8) | 8 GB | 16 | Computer, large: 2,048 MB, 4 workers |
| Microsoft Edge | Edg/159.0.4402.36 | Chromium (Blink, V8) | 32 GB | 16 | Computer, large: 2,048 MB, 4 workers |
| Brave | Chrome/158.0.8127.92 | Chromium (Blink, V8) | 4 GB | 12 | Computer, medium: 1,024 MB, 2 workers |
| Mozilla Firefox (portable copy for tests) | firefox/161.0 | Gecko (SpiderMonkey) | not reported | 16 | Computer, medium (assumed): 1,024 MB, 2 workers |
| WebKit for Windows (Playwright build) - NOT Safari | WebKit 27.2 (Playwright build for Windows) | WebKit (JavaScriptCore) | not reported | 8 | Computer, medium (assumed): 1,024 MB, 2 workers |

The WebKit build for Windows is the one Playwright provides. **It is not Safari**: no Apple memory limits, no iOS, another network and graphics stack. A failure there would have been a warning about Safari; its pass proves nothing about Safari. Brave reports other values about the device from run to run - 4 GB and 15 processors in step 2b, 16 GB and 10 in an earlier run of this step, 4 GB and 12 processors in the run recorded here - and the page puts it in the class that fits what it reports. Firefox and WebKit report no memory, so the page puts them in the medium class.

### 3.2 Test files

- **The reference** (`tests/engine/reference/`): 39 sample files, 22.6 MB, and what the engine makes of 179 cases. Eight samples are new, all taken from the set below: shapes; pictures as programs store them - JPEG in colour, grey and CMYK, packed pixels with a palette, with transparency, of one bit; pictures as scanners and archives store them; eleven scripts; two columns with a table; turned lines and turned pages; pages that are cut and turned; and East Asian text in a font that is not part of the file. None is a real document.
- **The comparison set** (`scripts/make-render-samples.py`, written to `tests/.tmp/render-samples`, not stored): 53 files with 153 pages. 52 are written by five other programs. PyMuPDF: the fonts every reader brings, fonts in the file, shapes, pictures, annotations, form fields, layers, page boxes and rotations (11 files). LibreOffice: a text document, a workbook with a chart, a presentation (3). Chromium: printed web pages with system fonts, gradients, SVG and many scripts (3). Ghostscript: the examples that come with it (17). qpdf: three of these files rewritten for fast web view and without object streams, and protected in four ways (18). One file is put together by the script itself, stream by stream: a page of pictures in the encodings of scanners and archives, which none of these programs writes (section 5.2).
- **Large files** (`scripts/make-large-render-samples.py`, written to `tests/.tmp/large-render`, not stored): two albums of photographs of 12 megapixels, one to a page as a phone takes them (7 photographs, 17 MB; 26 photographs, 64 MB); a scan of 38 sheets, A4 at 300 dots per inch (64 MB); one sheet of A0 with the lines and labels of a building plan; 5,000 pages of text (3.2 MB). The large files of step 2b hold bytes that are not pictures, which a tool that only moves pages never notices and a tool that draws them does.
- **Marked files** for the walk through the tools (`tests/ui/make_local_files.py --markers`): PDF files and pictures whose names, text, details and passwords carry unique random strings; with what the walk types into the tools there are 55 markers.

### 3.3 The cases

What each task of this step was run with. "Jobs of the existing tests" counts the jobs that the server engine's test suite sent to the native Rust engine instead of the Python engine.

| Task | Cases of the reference | of which must be refused | Jobs of the existing tests | Runs in a browser, from files to result |
| --- | ---: | ---: | ---: | --- |
| PDF to JPG `pdf-to-jpg` | 6 | 2 | 9 | three pages become three pictures, in one ZIP archive; the four photographs of a file are taken out of it |
| PDF to PNG `pdf-to-png` | 16 | 2 | 8 | one page of a protected file, for the screen, on a transparent ground |
| PDF to TXT `pdf-to-txt` | 14 | 3 | 12 | the text of two files, one text file each; a scan has no text of its own, and the answer says so |
| Crop PDF, white margins `crop-pdf` | 6, and 1 that fixed margins stay with the core | 1 | 1 | the white margins are found by looking at the pages |
| **New in this step** | **43** | **8** | **30** | **6 runs** |
| The 16 tools of phase 2 and the questions about a file | 136 | 44 | 217 | 23 runs, as in step 2b |
| **Together** | **179** | **52** | **247** | **29 runs** |

One case of step 2b is gone: it said that automatic cropping is not local. What the 43 new cases cover: pages of text, photographs, grey pages of a range, a transparent ground, shapes, pictures as programs and as scanners store them - drawn on a page and taken out of the file -, annotations and a form, pages that are cut and turned, eleven scripts, files protected by two programs, a damaged file, a file with Brotli streams, text in reading order and as stored, columns and a table, turned lines, 600 pages, two files in one task, the fields of a form, white margins of turned pages, of one page, of a protected file and of pictures - and the refusals: a page that is not there, a file without pictures, a missing and a wrong password, a file that is not a PDF, a scan without text, the recognition that is not here, and margins of a page whose text cannot be drawn.

## 4. How it was checked

| Level | How | What it shows |
| --- | --- | --- |
| The engine, native | Rust unit tests (`cargo test --workspace` in `local-engine/`) | The parts work by themselves: the JPEG writer against a second encoder and two decoders, the text of a page from its glyphs, the canvas, large pages and the limit of the job |
| The renderer against a second renderer | `scripts/experiments/compare-rendering.py`, `compare-text.py`: the native engine and MuPDF on the same pages | What the engine draws and reads is what a renderer that shares no code with it draws and reads |
| The engine against the tests of the server engine | `PAPERLOOM_ENGINE=rust npm run test:engine`: the 19 tools run through the native program of the Rust engine, everything else through the Python engine | The local tools do what the server tools do, by the tests that defined it |
| The WebAssembly build without a browser | `npm run test:local`: the job code of the browser worker in Node, with the modules that ship | The browser build gives the reference; which module a job fetches; limits, failures, the registry |
| The WebAssembly build in browsers | `/engine-check` of the static build, driven by `scripts/verify-desktop.mjs` | The same in each browser, plus loading, timings, memory, the closed ways out, what is left behind |
| The tools as a visitor uses them | The walk of `tests/ui/local-tools.mjs`: in the browser test (build with a server) and in the verification (static build, five browsers, marked files, three records) | The pages work end to end, and nothing of a file leaves the page |
| Memory and time of large jobs | `node scripts/measure-engine-memory.mjs`: 111 jobs, each in a process of its own | What a job takes, against what the page estimates before it starts |
| The rest of the application | `npm run test:engine`, `npm run test:api`, `npm run test:ui`, type check, lint | Nothing else broke |

A status code or a green tick is not taken as proof anywhere. Pictures are opened and compared with a second renderer's picture of the same page (`tests/ui/check_picture.py`), text is compared word by word, and PDF results are parsed strictly by qpdf and opened by MuPDF without repair (`tests/ui/check_pdf.py`, `engine/tests/conftest.py`). MuPDF is a development tool here: it is not part of the application, and nothing of it is copied.

## 5. Results

### 5.1 The same files everywhere, and the pictures

The reference holds what the engine makes of 179 cases: 127 that give files and 52 that must be refused with a given code. For results that are PDF or text files, the files of the reference are those of the native build, and the WebAssembly build has to give the same bytes (compared by SHA-256). For the 18 cases whose results are pictures they are the files of the WebAssembly build as it ships (`docs/12-phase-3-plan.md`, section 3.6), and every browser has to reproduce them byte for byte.

| Where | The cases | All checks of the engine check page | Steps of the verification |
| --- | --- | --- | --- |
| Node (`npm run test:local`) | 179 of 179 |  |  |
| Google Chrome | 179 of 179 | 354 pass, 0 fail, 18 for information | 34 of 34 pass |
| Microsoft Edge | 179 of 179 | 354 pass, 0 fail, 18 for information | 34 of 34 pass |
| Brave | 179 of 179 | 354 pass, 0 fail, 18 for information | 34 of 34 pass |
| Mozilla Firefox (portable copy for tests) | 179 of 179 | 354 pass, 0 fail, 18 for information | 34 of 34 pass |
| WebKit for Windows (Playwright build) - NOT Safari | 179 of 179 | 354 pass, 0 fail, 18 for information | 33 of 34 pass, 1 cannot be run there |

The one step that cannot be run in the WebKit build is ending the page's process from outside, which its driver does not offer; the note such an end leaves behind is checked there by writing it. `npm run check:reference` runs the native build over all cases again and says "unchanged" when it still gives what the reference records; it did, at the end of the step.

**The native build and the WebAssembly build do not draw the same pixels.** The native build draws, decodes and scales with the widest instructions of its processor and rounds some pixels differently. When the reference is made, each of the 51 pictures of the WebAssembly build is compared with the native build's picture of the same case, pixel by pixel; the reference is refused if a PNG differs by more than 3 of 255 in any pixel or a JPEG by more than 0.5 on average. What was found is recorded with each case:

| Kind | Pictures | The native build's file, byte for byte | Others: largest difference in a pixel, of 255 | Others: largest mean difference |
| --- | ---: | ---: | ---: | ---: |
| PNG | 38 | 25 | 3 | 0.26 |
| JPEG | 13 | 8 | 12 | 0.002 |

Where they differ: on pages that are cut and turned, 32 pixels on five of eight pages, by one level; one level on the page of shapes and two on the page of pictures; up to three levels in pictures that were taken out of a file, the largest in a picture stored in CMYK, whose colours have to be converted; one level in a JPEG 2000 picture stored with loss; and in JPEG files of photographs, where a pixel that differs by one level before compression can differ by up to 12 after it. No picture shows anything else than its counterpart. The other results of step 3a - text files and cropped PDFs - are the native build's bytes, like every result of phase 2.

**The results of phase 2 after the change of the compression library** (`docs/12-phase-3-plan.md`, section 3.7): of the 92 cases of step 2b that give files, 81 give the bytes they gave then. 11 changed, by other choices inside the compression: together 777 bytes more in 32.5 MB. Each of them was parsed and compared again as in step 2b, by the engine tests of section 5.10.

### 5.2 Drawing, compared with MuPDF

`scripts/experiments/compare-rendering.py` has the native build of the engine and MuPDF draw the pages of the comparison set at 96 dots per inch - every page of a file, and of the one file with more than 12 pages 12 that are spread over it: 125 of 153 pages in 53 files. Two numbers judge a page, with thresholds that were fixed before the tools were built on the renderer (`docs/12-phase-3-plan.md`, section 3.2): the mean difference of the two pictures, at most 4.0 of 255, and the share of the page that still looks different when both pictures are reduced to a quarter, at most 0.5 %. The whole table is `docs/verification/phase-3a/rendering-vs-mupdf.json`.

| | |
| --- | --- |
| Pages within both thresholds | **120 of 125** |
| Mean difference of half of the pages | at most 1.17 |
| Largest mean difference of a page within the thresholds | 3.01 (`handmade-picture-encodings.pdf`) |
| Largest coarse difference of a page within the thresholds | 0.36 % (`mupdf-columns-table.pdf`) |
| Pages beyond a threshold | 5 |

A mean difference of 1 to 3 is what two renderers leave between them on a page of text: neither draws the edge of a letter like the other. The five pages beyond a threshold, each looked at side by side:

| File | Mean | Coarse | What differs |
| --- | ---: | ---: | --- |
| `gs-escher.pdf` (an example of Ghostscript) | 6.45 | 6.09 % | A drawing whose outlines are thinner than a pixel. The engine draws such a line one pixel wide, MuPDF fainter. Every shape, colour and position is the same |
| `gs-tiger.pdf` (the same) | 3.64 | 3.95 % | The same: the outlines of whiskers and fur |
| `gs-golfer.pdf` (the same) | 2.60 | 3.01 % | The same: outlines and rows of fine hatching |
| `mupdf-shapes.pdf` | 1.04 | 1.00 % | The same: lines of the least width a file can ask for |
| `mupdf-cjk-builtin.pdf` | 1.68 | 1.56 % | Chinese, Japanese and Korean text in a font that is not part of the file is not drawn. The result carries a note: "“east-asian.pdf” has Chinese, Japanese or Korean text in a font that is not part of the file. This application cannot read such text yet: it is missing from the pictures." (the same file is a sample of the reference under that name) |

So four pages differ by a rule that was chosen, and one by a gap that is known, reported by the engine and planned for step 3c. Thin lines are a decision of the plan: Acrobat and PDF.js draw them at least a pixel wide as well; a visitor who compares with a reader built on MuPDF or Ghostscript sees fine line drawings a little heavier here.

**Pictures in the encodings of scanners and archives.** The samples of other programs hold their pictures as JPEG or as packed pixels. Scanners and archives write fax encodings (CCITT group 3 and 4), JBIG2 and JPEG 2000, and the renderer has a decoder of its own for each. No program at hand writes them into a PDF, so one page was put together stream by stream (`handmade-picture-encodings.pdf`, written by `scripts/make-render-samples.py`): a fax picture of each group, a JBIG2 picture coded as fax rows and one coded arithmetically, the second also used as a stencil that is painted in a colour, JPEG 2000 without and with loss, LZW, run lengths, and a picture written into the page itself. MuPDF reads every one of them, which is what shows that the file is sound. The engine draws the page within the thresholds (mean 3.01, coarse 0.22 %), and the nine pictures it takes out of the file are, pixel for pixel, the pictures that were coded - for the eight that are stored without loss - and within one level of MuPDF's for the one that is not. The file is a sample of the reference, so the WebAssembly build decodes the same streams in every browser (two cases, ten pictures; section 5.1). Not covered by any sample: JBIG2 pictures that are stored as a dictionary of symbols, which is how some scanners store pages of text, and fax pictures that mix the two ways of coding a row (section 11).

**In a browser** the walk through the tools compares every picture of a page with MuPDF's picture of the same page at the same resolution (`tests/ui/check_picture.py`): the three pages of PDF to JPG at 150 dots per inch differ from MuPDF's by 0.30 to 0.31 on average, in every browser.

### 5.3 Text, compared with MuPDF

`scripts/experiments/compare-text.py` reads every page with the native build of the engine and with MuPDF, once in the order of the file and once in reading order, and compares the words and their order. It was given 84 files: the 53 of section 5.2 and the PDF samples of the reference. 55 have text that both read: **789 pages with 95,612 words**. 12 have no text for either - drawings, pictures, the scan - and the engine answers each of them with `NO_TEXT`. 8 are a file of the first folder under another name and were not compared twice. 7 are protected samples of the reference for which the comparison had no password, and 2 are not PDF files; protected files are part of the comparison through twelve files of the first folder. The whole table is `docs/verification/phase-3a/text-vs-mupdf.json`.

| Order | Pages with the same words in the same order | Pages that differ |
| --- | ---: | ---: |
| As the file stores the text | **775 of 789** | 14 |
| As it stands on the page (reading order) | **768 of 789** | 21 |

21 pages differ in one order or in both. Each was looked at:

| What differs | Pages | Where | Which is the text of the page |
| --- | ---: | --- | --- |
| Text in the fonts Symbol and ZapfDingbats | 9 | `mupdf-text-fonts.pdf` and its six rewritten copies, page 1; `gs-example-annots.pdf`, page 6; `mupdf-annotations.pdf`, page 1 | The engine gives the characters the page shows - α β χ δ, ❁ ❂ ❃, a tick in a check box. MuPDF, as it is called here, gives the letters and digits that stand for them in the file: a b c d, 3 |
| Pages that are cut and turned | 3 | `mupdf-boxes-rotation.pdf`, pages 5 to 7 | An effect of the comparison, not a difference: it asks MuPDF to turn a page upright before reading, and for a page that is also cut this changes which part is visible. Asked for the page as it is, MuPDF reads the same words as the engine in the same order - 90, 55 and none: the text of page 7 lies in the part that is cut away, and both renderers draw that page without text |
| Turned lines, and pages shown turned, in reading order | 4 | `mupdf-rotated-text.pdf`, pages 1 to 4 | The engine reads every line in its own direction and keeps a turned block together. MuPDF sorts all lines by their place and mixes the words of blocks that run in different directions. As the file stores the text, all four pages agree |
| A line with a Latin label and Hebrew text | 1 | `chrome-scripts.pdf`, page 1 | The engine gives the label and then the Hebrew words in the order they are read. MuPDF gives the whole line from right to left, the label last |
| The order of words that share a height, and spaces | 3 | `chrome-graphics.pdf`, page 1; `gs-waterfal.pdf`, page 1; `office-slides.pdf`, page 2 - in reading order only | Two words of an SVG drawing in the other order; words that the page shows apart and MuPDF joins ("Courier6"); labels of a slide that lie over each other, which MuPDF interleaves letter by letter. As stored, the three pages agree |
| Chinese, Japanese and Korean text in a font that is not part of the file | 1 | `mupdf-cjk-builtin.pdf`, page 1 | MuPDF. The engine cannot read this text yet; the result says so (section 5.2) |

In no case did the engine lose or invent text on a page it can read. The one real gap is the one of section 5.2.

**In a browser** the walk compares the text files of PDF to TXT with the words MuPDF reads from the same pages, and a file cropped to its white margins with the words it held before: the same on every page, in every browser.

### 5.4 Size of the modules, and loading

| Module | Bytes | gzip | Brotli, highest setting | Target | Limit | Fetched by |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `core` | 923,430 | 379,736 | **297,323** | 300,000 | 330,000 | the first task of one of the 16 tools of phase 2, and Crop PDF by frame or fixed margins |
| `render` | 5,147,040 | 1,918,684 | **1,422,221** | 1,600,000 | 1,760,000 | the first task of PDF to JPG, PDF to PNG, PDF to TXT, and Crop PDF with automatic margins - instead of the core, which it holds |
| `images` | 904,428 | 322,666 | **250,162** | 250,000 | 270,000 | the first picture that is not a JPEG - as a page of a PDF or as a watermark |
| `fonts` | 153,758 | 69,226 | **59,940** | 60,000 | 80,000 | the first text outside the Latin alphabet, together with a font file |
| `brotli` | 207,151 | 96,819 | **59,221** | 90,000 | 110,000 | the first file whose streams are compressed with Brotli and have to be read |
| `saslprep` | 167,986 | 84,031 | **64,233** | 90,000 | 110,000 | the first password beyond plain letters, digits and signs |

The module that draws pages is 1.42 MB compressed: the core, the renderer with its rasteriser, stand-ins for the 14 fonts every PDF reader has to bring, the decoders of the pictures a PDF can hold, colour conversion, and the writers of PNG and JPEG. It is within its target. Two modules of phase 2 grew through the change of the compression library: the core from 277,940 to 297,323 bytes - together with the code that lets a tool give results that are not PDF files - and the pictures module from 235,287 to 250,162 bytes. The core is 2,677 bytes below its target. **The pictures module is 162 bytes above its target** and well within its limit; the build says so ("above the target, within the limit") and fails only above a limit. The plan lists this for a decision (`docs/12-phase-3-plan.md`, section 8). The five font files are unchanged.

What a browser fetched, as the check page saw it (the times include fetching from the same computer, so no download time):

| Browser | The module that draws, fetched by a worker that already held the core: bytes received | Fetching and compiling it | In a worker of its own: bytes received | Fetching and compiling | The whole first task there (two files, three pages as PNG) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Chrome | 1,608,671 | 1567 ms | 0 | 90 ms | 174 ms |
| Edge | 1,608,671 | 115 ms | 0 | 91 ms | 196 ms |
| Brave | 1,608,671 | 133 ms | 0 | 108 ms | 259 ms |
| Firefox | 1,608,671 | 116 ms | 0 | 74 ms | 141 ms |
| WebKit (Windows) | 1,608,671 | 204 ms | not reported by this browser | 71 ms | 205 ms |

The test server compresses a file when it is first asked for, as hosts do (Brotli setting 9): the module that draws went over the network in 1,608,671 bytes, against 1,422,221 at the highest setting, and the core in 331,589 against 297,323. What a visitor really downloads is decided by the host and is to be read off when the real host is checked. Chrome was the first browser of the run, and its time includes the server compressing 5 MB for the first time. In the second measurement the browsers answered from their own store - the module had been fetched a minute earlier - so nothing came over the network; WebKit does not report the figure.

In every browser the page passes these checks, in addition to those of step 2b: after 18 tasks of the tools of phase 2 the worker holds the core and its four helpers and not the module that draws; the first task that has to see the pages fetches that module and only that; reading text, finding white margins and cropping by fixed margins fetch nothing after that; a worker whose first task draws pages fetches that module and not the core, and a page compressed with Brotli then fetches the Brotli decoder and still not the core; the page itself never fetches an engine module. In the walk through the tools the same is judged from the records of the requests, for every run: 20 runs fetched the core (four of them one helper as well), 6 the module that draws, 3 no module at all because the page turned the file away before a task began, and none fetched both.

### 5.5 Memory

Two numbers are kept apart, as in phase 2. "Counted peak" is what the engine's allocator counted at most. "Memory" is the size of the WebAssembly memory after the job - what the device really gave, holes included; it never shrinks, so every measurement runs in a worker of its own. The estimate is what `src/engine/limits.ts` predicts from the tool, its options and the sizes of the files before a task starts. Megabytes are millions of bytes.

**In the five browsers** (the engine check page):

| Job | Estimate | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Three pages of text as JPEG pictures at 150 dots per inch | 77.4 MB | 12.3 MB | 12.3 MB | 12.3 MB | 12.3 MB | 12.3 MB |
| Three pages of text as PNG pictures at 300 dots per inch | 129.8 MB | 40.2 MB | 40.2 MB | 40.2 MB | 40.2 MB | 40.2 MB |
| A picture file (8 MB) as JPEG pictures at 300 dots per inch | 126.4 MB | 75.5 MB | 74.1 MB | 75.1 MB | 74.1 MB | 75.2 MB |
| A picture file (8 MB) as PNG pictures at 300 dots per inch | 147.8 MB | 91.4 MB | 88 MB | 91.8 MB | 95 MB | 88.1 MB |
| A scan (12 MB) as JPEG pictures at 300 dots per inch | 134.4 MB | 77.5 MB | 77.3 MB | 77.1 MB | 75.9 MB | 77 MB |
| The photographs out of a picture file (8 MB) | 169.1 MB | 32.9 MB | 32.2 MB | 32.7 MB | 31.2 MB | 32.3 MB |
| 600 pages of text as JPEG pictures at 96 dots per inch (0.5 MB) | 72.4 MB | 9.8 MB | 9.8 MB | 9.8 MB | 9.8 MB | 9.8 MB |
| The text of 600 pages (0.5 MB) | 17.9 MB | 6.7 MB | 6.7 MB | 6.7 MB | 6.7 MB | 6.7 MB |
| The white margins of a picture file (8 MB) | 90.4 MB | 34.8 MB | 34.8 MB | 34.7 MB | 34.1 MB | 34.3 MB |

For eight of the nine jobs the figures agree between the browsers to within 1.7 MB, and with those measured in Node: they are a property of the engine, not of the browser. One job varies more: a picture file (8 MB) as PNG pictures at 300 dots per inch took 88 to 95 MB. The cause was not looked for; its estimate is far above all of them.

**In Node** (`node scripts/measure-engine-memory.mjs`, 111 jobs, each in a process of its own: the 74 of step 2b and 37 of this step; the whole table is `docs/verification/phase-3a/engine-memory-node.json`). The last column is the first build of this step, before the changes that the findings below describe:

| Job | File | Memory taken | Estimate of the page | Time | First build of this step: memory, time |
| --- | ---: | ---: | ---: | ---: | ---: |
| 3 pages of text to JPG, 150 dpi | 0.0 MB | 12.3 MB | 77 MB | 0.2 s | 37 MB, 0.5 s |
| 3 pages of text to PNG, 300 dpi | 0.0 MB | 40.2 MB | 130 MB | 0.6 s | 77 MB, 0.9 s |
| 3 pages of text to PNG, 600 dpi | 0.0 MB | 151.4 MB | 318 MB | 2.3 s | 301 MB, 2.6 s |
| 4 pages with photographs (8 MB) to JPG, 96 dpi | 8.0 MB | 32.3 MB | 89 MB | 1.5 s | 32 MB, 1.7 s |
| The same, 150 dpi | 8.0 MB | 41.0 MB | 96 MB | 1.5 s | 50 MB, 2.0 s |
| The same, 300 dpi | 8.0 MB | 75.2 MB | 126 MB | 2.5 s | 163 MB, 3.5 s |
| The same to PNG, 300 dpi | 8.0 MB | 88.1 MB | 148 MB | 3.2 s | 110 MB, 3.3 s |
| 3 scanned sheets (11.6 MB, raw pixels) to PNG, 150 dpi | 11.6 MB | 44.0 MB | 109 MB | 0.5 s | 44 MB, 0.6 s |
| The same to JPG, 300 dpi | 11.6 MB | 77.0 MB | 134 MB | 1.0 s | 165 MB, 1.9 s |
| 600 pages of text (0.5 MB) to JPG, 96 dpi | 0.5 MB | 9.8 MB | 72 MB | 9.6 s | 22 MB, 26.0 s |
| The same to PNG, 150 dpi | 0.5 MB | 15.6 MB | 84 MB | 25.0 s | 32 MB, 30.9 s |
| The 4 photographs out of the 8 MB file, as JPG | 8.0 MB | 32.3 MB | 169 MB | 1.7 s | 71 MB, 2.0 s |
| The 3 sheets out of the scan, as PNG | 11.6 MB | 26.6 MB | 177 MB | 0.2 s | 27 MB, 0.2 s |
| 8 pictures of several kinds out of a file (0.5 MB), as PNG | 0.5 MB | 19.9 MB | 152 MB | 0.9 s | 33 MB, 0.7 s |
| The text of 600 pages (0.5 MB) | 0.5 MB | 6.7 MB | 18 MB | 0.6 s | 9 MB, 0.6 s |
| The text of a page in eleven scripts | 0.2 MB | 4.4 MB | 17 MB | 0.1 s | 4 MB, 0.2 s |
| White margins of 3 pages of text | 0.0 MB | 4.4 MB | 67 MB | 0.1 s | 4 MB, 0.2 s |
| White margins of the 8 MB file of photographs | 8.0 MB | 34.3 MB | 90 MB | 1.2 s | 32 MB, 1.4 s |
| White margins of the scan (there are none) | 11.6 MB | 26.6 MB | 101 MB | 0.3 s | 27 MB, 0.4 s |
| White margins of 600 pages | 0.5 MB | 10.7 MB | 69 MB | 2.6 s | 11 MB, 3.2 s |
| Album of 7 photographs of 12 megapixels (17 MB) to JPG, 150 dpi | 17.2 MB | 78.5 MB | 116 MB | 6.8 s | 74 MB, 6.2 s |
| Album of 26 such photographs (64 MB) to JPG, 96 dpi | 64.0 MB | 168.0 MB | 215 MB | 19.5 s | 168 MB, 18.9 s |
| The same, 150 dpi | 64.0 MB | 168.0 MB | 221 MB | 21.9 s | 168 MB, 21.6 s |
| The same, 300 dpi | 64.0 MB | 202.8 MB | 252 MB | 29.7 s | 238 MB, 72.0 s |
| The same to PNG, 300 dpi | 64.0 MB | 202.8 MB | 274 MB | 44.2 s | 238 MB, 54.9 s |
| Both albums in one task to JPG, 150 dpi | 81.3 MB | 142.5 MB | 221 MB | 23.3 s | 138 MB, 37.2 s |
| Scan of 38 sheets, A4 at 300 dpi (64 MB) to JPG, 150 dpi | 63.7 MB | 129.9 MB | 221 MB | 8.4 s | 130 MB, 13.8 s |
| The same to PNG, 300 dpi | 63.7 MB | 199.5 MB | 273 MB | 54.9 s | 200 MB, 77.6 s |
| The 26 photographs out of the album, as JPG | 64.0 MB | 168.0 MB | 295 MB | 26.8 s | 240 MB, 30.8 s |
| The 38 sheets out of the scan, as PNG | 63.7 MB | 129.9 MB | 294 MB | 24.1 s | 130 MB, 20.1 s |
| The text of the album (a caption on each page) | 64.0 MB | 131.9 MB | 161 MB | 0.2 s | 132 MB, 0.3 s |
| The text of 5,000 pages (3.2 MB) | 3.2 MB | 76.5 MB | 24 MB - **not covered** | 13.9 s | 123 MB, 18.7 s |
| White margins of the album | 64.0 MB | 170.0 MB | 253 MB | 18.9 s | 168 MB, 18.9 s |
| White margins of the scan of 38 sheets (there are none) | 63.7 MB | 149.9 MB | 252 MB | 5.5 s | - |
| White margins of 5,000 pages | 3.2 MB | 48.8 MB | 76 MB | 52.9 s | 102 MB, 60.4 s |
| One sheet of A0 to PNG, 150 dpi (35 million pixels) | 0.0 MB | 179.4 MB | 83 MB - **not covered** | 1.5 s | 173 MB, 1.8 s |
| One sheet of A0 to JPG, 300 dpi (drawn at 161 dpi: 40 million pixels) | 0.0 MB | 206.2 MB | 108 MB - **not covered** | 1.7 s | 1432 MB, 7.3 s |

The script's own verdict: `111 jobs, 0 failed, 0 above their estimate.` It ends with an error if a job that the estimate covers takes more than its estimate, and marks the three that it does not cover as "guarded by the engine's limit". One job has no figure in the last column: a scan has no white margins, the engine says so instead of giving a file, and the first run of the script counted that answer as a failure.

Findings:

1. **A page as pixels is what a drawing job takes, once.** A sheet of A4 is 8.7 MB of pixels at 150 dots per inch, 35 MB at 300 and 139 MB at 600. Three pages of text took 12 MB as JPEG at 150 dots per inch and 40 and 151 MB as PNG at 300 and 600 - one page and what its file needs, however many pages follow: 600 pages at 96 dots per inch took 10 MB. In the first build of the step the same jobs took 37, 78 and 301 MB, and more with every page. Memory that is given back is seldom in one piece when the next page asks for as much; the pixels of all pages of a job now lie in one canvas that is drawn over (`draw.rs`).
2. **Writing a JPEG file no longer needs the picture three times.** The encoder the first build used kept every pixel in two further forms, nine bytes for each. The engine's own writer keeps what it will write as symbols of one to three bytes and takes about a megabyte for a page of A4 at 300 dots per inch (section 7). With this and the first change, the four pages of photographs at 300 dots per inch went from 163 to 75 MB.
3. **A file is held twice while it is opened, and once from then on.** The core opens the file - it knows passwords and repairs - and the renderer reads what the core made of it. 64 MB of photographs took 132 MB when only their text was read, 2.06 times the file; the scan of 64 MB took 130 MB when it was drawn at 150 dots per inch. This is the "2.25 times the largest file and 16 MB" of phase 2, and the estimate keeps it.
4. **A photograph on a page has to be unpacked to be drawn.** A photograph of 12 megapixels is 36 to 48 MB while the page it lies on is drawn, whatever the resolution of the result: the album of 64 MB took 168 MB at 96 and at 150 dots per inch and 203 MB at 300. The estimate counts 48 MB for it.
5. **Results leave the engine as they are made**, a large picture at once and small ones up to 8 MB together. Taking the 26 photographs out of the album took 168 MB; in the first build, where they waited for each other, 240 MB.
6. **The renderer forgets what it has read.** It keeps what every page draws, unpacked, as long as a file is open. After 256 pages or 16 MB of such content a job lets it start over. The text of 5,000 pages went from 124 to 77 MB, their white margins from 102 to 49 MB.
7. **A sheet larger than A2 is drawn at a lower resolution.** One sheet of A0 at 300 dots per inch would be 139 million pixels; the first build drew 102 million of them - its only limit was 12,000 pixels a side, as on the server - and took 1.4 GB. No picture has more than 40 million pixels now; the sheet is drawn at 161 dots per inch, takes 206 MB, and the result says "Page 1 of “plan-a0.pdf” is very large and was drawn at 161 dpi instead of 300."
8. **What the estimate does not cover.** Three of the 37 jobs took more than the page had estimated: the text of 5,000 pages (77 MB against 24), a file of text and structure as in phase 2, and the sheet of A0 at both resolutions (179 and 206 MB against 83 and 108), because the estimate assumes a common page and cannot know the size of a sheet before the file is read. For these the engine's own limit is the guard, as the plan says, and for pages it looks before it draws: a page whose pixels cannot fit into what the job may still take is answered with `TOO_LARGE_FOR_DEVICE` and a sentence that names the page, before anything is taken, and the engine stays usable for the next task (`local-engine/crates/render/tests/large_pages.rs`, `tests/engine/failure.test.ts`).
9. **The estimate is generous for small files.** It adds the pixels of a common page and a photograph of 12 megapixels to every job, because the page cannot know what a file holds before it is read: three pages of text at 150 dots per inch are estimated at 77 MB and took 12. No job of this step that the estimate covers took more than 82 % of it. `tests/engine/limits.test.ts` holds the measured values of the large jobs and fails if an estimate is below what was taken. What this means for each kind of device is section 8.

**At the limit.** Memory taken until the browser gives no more ends as in phase 2: a clean "out of memory", a new worker, and a page that works on - a step of the verification in every browser.

### 5.6 Time

On the engine check page, in each browser (the middle one of five runs; the module is already there):

| Job | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | ---: | ---: | ---: | ---: | ---: |
| PDF to JPG: 3 pages of text at 150 dpi | 92 ms | 115 ms | 113 ms | 104 ms | 105 ms |
| PDF to JPG: 4 pages with a photograph each at 96 dpi (8 MB) | 1425 ms | 1281 ms | 1332 ms | 1302 ms | 1325 ms |
| PDF to PNG: a page with eight pictures of several kinds at 150 dpi (0.5 MB) | 375 ms | 364 ms | 376 ms | 321 ms | 389 ms |
| PDF to PNG: a page in eleven scripts at 96 dpi | 62 ms | 60 ms | 61 ms | 59 ms | 62 ms |
| PDF to TXT: 600 pages (0.5 MB) | 439 ms | 458 ms | 455 ms | 395 ms | 417 ms |
| Crop PDF: the white margins of 3 pages | 14 ms | 11 ms | 14 ms | 10 ms | 18 ms |

A job takes about the same time in every browser, because their engines run the same module: for the five jobs that take longer than a twentieth of a second, the fastest and the slowest browser are at most 24 % apart; the sixth takes 10 to 18 milliseconds.

**Against the server engine.** The same files through the WebAssembly build, in Node, and through the server engine of this application, which draws and reads with MuPDF as a native program (`engine/pdfengine`, run by its test runner; one run each, on the same computer, both on one processor core):

| Job | Local engine (WebAssembly, in Node) | For each page or picture | Server engine (MuPDF, native) | For each |
| --- | ---: | ---: | ---: | ---: |
| 600 pages of text to JPG, 96 dpi | 9.6 s | 16 ms | 33.7 s | 56 ms |
| 600 pages of text to PNG, 150 dpi | 25.0 s | 42 ms | 37.9 s | 63 ms |
| 26 pages with a photograph of 12 megapixels each to JPG, 150 dpi | 21.9 s | 0.84 s | 7.8 s | 0.30 s |
| The same, 300 dpi | 29.7 s | 1.14 s | 26.2 s | 1.01 s |
| The same to PNG, 300 dpi | 44.2 s | 1.70 s | 29.4 s | 1.13 s |
| 38 scanned sheets (A4 at 300 dpi) to JPG, 150 dpi | 8.4 s | 0.22 s | 12.1 s | 0.32 s |
| The same to PNG, 300 dpi | 54.9 s | 1.44 s | 125.2 s | 3.29 s |
| 26 photographs of 12 megapixels out of a file, as JPG | 26.8 s | 1.03 s | 10.4 s | 0.40 s |
| The text of 600 pages | 0.6 s | 1.0 ms | 4.6 s | 7.6 ms |
| The text of 5,000 full pages | 13.9 s | 2.8 ms | 169.4 s | 34 ms |
| White margins of 600 pages | 2.6 s | 4.3 ms | 2.6 s | 4.3 ms |
| White margins of 5,000 full pages | 52.9 s | 11 ms | 26.7 s | 5.3 ms |
| One sheet of A0 to JPG (40 million pixels here; the server engine draws 102 million) | 1.7 s | 1.70 s | 6.6 s | 6.63 s |

The local engine is faster where pages are text - 3.5 times for pictures of text pages at screen resolution, 1.5 times as PNG at 150 dots per inch, 7 to 12 times for reading text - and for scans (1.4 and 2.3 times). It is slower where a page holds a large photograph: 2.8 times at 150 dots per inch, 1.1 times as JPEG and 1.5 times as PNG at 300, and 2.6 times for taking such photographs out of a file. The pattern fits what MuPDF is known to do: it unpacks a JPEG photograph at a reduced size when a page needs fewer pixels, where the renderer here unpacks all of it and scales it down; at 300 dots per inch, where nearly every pixel is needed, the two are close. Finding the margins takes the same time for 600 pages and twice as long for 5,000. The module uses one processor core and none of the wide instructions a native program has; both are named in the plan as work of step 3c, to be decided by measuring (`docs/12-phase-3-plan.md`, sections 7 and 8).

Time was also won inside the step: 600 pages as JPEG went from 26 to 10 seconds and the album at 300 dots per inch from 72 to 30 when the JPEG writer was replaced (section 7).

### 5.7 Size of the results

The same input through the server engine and through the native build of the local engine (`scripts/experiments/result-sizes.py`, `docs/verification/phase-3a/result-sizes.json`; the table there also holds the 28 comparisons of step 2b, which the change of the compression library left within a few bytes):

| Task | Files | Options | Server engine | Local engine | Local / server |
| --- | --- | --- | ---: | ---: | ---: |
| pdf-to-jpg | report.pdf | quality: normal | 169,226 | 184,168 | 1.09 |
| pdf-to-jpg | report.pdf | quality: high | 528,519 | 569,221 | 1.08 |
| pdf-to-jpg | photos.pdf | quality: normal | 650,827 | 676,849 | 1.04 |
| pdf-to-jpg | scanned.pdf | quality: normal | 161,630 | 178,313 | 1.10 |
| pdf-to-jpg | large-600-pages.pdf | quality: screen | 30,342,854 | 33,788,146 | 1.11 |
| pdf-to-jpg | mixed-sizes.pdf | quality: normal, grayscale: true | 455,362 | 515,408 | 1.13 |
| pdf-to-png | report.pdf | quality: normal | 112,112 | 117,185 | 1.05 |
| pdf-to-png | photos.pdf | quality: normal | 3,458,053 | 3,500,662 | 1.01 |
| pdf-to-png | scripts.pdf | quality: normal | 105,710 | 115,424 | 1.09 |
| pdf-to-png | mixed-sizes.pdf | quality: screen, transparent: true | 211,634 | 183,489 | 0.87 |
| pdf-to-jpg | photos.pdf | mode: extract | 3,888,718 | 4,262,512 | 1.10 |
| pdf-to-png | pictures.pdf | mode: extract | 2,044,612 | 2,063,817 | 1.01 |
| pdf-to-txt | report.pdf | - | 736 | 713 | 0.97 |
| pdf-to-txt | large-600-pages.pdf | - | 399,382 | 392,183 | 0.98 |
| pdf-to-txt | columns.pdf | order: raw | 1,890 | 1,838 | 0.97 |
| crop-pdf | report.pdf | mode: auto | 2,590 | 2,460 | 0.95 |
| crop-pdf | photos.pdf | mode: auto | 8,044,796 | 8,044,959 | 1.00 |

Pictures of pages are 4 to 13 % larger than the server's as JPEG and 1 to 9 % as PNG, at the same settings: the two renderers do not draw the same edges, and a sharper edge costs bytes. A PNG on a transparent ground is smaller. Pictures taken out of a file are 10 % larger as JPEG at the same quality setting. As PNG they were 2.55 times the server's size in the first build of the step; they are now written with the rows predicted from each other, which is what suits photographs, and are within 1 %. Text files are 2 to 3 % smaller for a reason that has nothing to do with the text: on this Windows computer the server engine ends a line with two characters (CR and LF), the local engine with one (LF) on every system; the words and lines are the same. Cropped PDFs are within a few hundred bytes of the server's, or smaller.

### 5.8 The tools, used like a visitor does

`tests/ui/local-tools.mjs` holds 29 runs: the 23 of step 2b and six of this step. Each opens a tool page, chooses files as a visitor does, sets options, starts the task, waits for the result and then reads the result itself. For the new runs that means: every picture of a page is opened by Pillow - its kind, its size in pixels, the resolution it says it has - and compared with MuPDF's picture of the same page (`tests/ui/check_picture.py`); a picture on a transparent ground has to be clear where the page shows nothing and not where it shows something; pictures taken out of a file have to have the size they have inside it; a text file has to name every page and hold the words MuPDF reads from it; a file cropped to its white margins has to be smaller on every side, hold the same words, and pass qpdf's check and MuPDF without repair; and a scan has to be answered with a sentence that says it has no text.

Seconds from opening the page to the result that was read, per browser:

| Run | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Merge PDF: two files become one, in the order given | 2.3 | 2.4 | 2.2 | 1.6 | 2.4 |
| Split PDF: every five pages, three files, downloaded as one ZIP archive | 4.0 | 4.3 | 4.0 | 3.5 | 3.9 |
| Remove pages: four of twelve, typed as a range | 2.6 | 2.8 | 2.4 | 2.1 | 2.8 |
| Extract pages: three pages, each as a file of its own | 4.0 | 4.1 | 3.6 | 3.3 | 4.3 |
| Organize pages: turn one, delete one, add a blank one | 2.4 | 2.3 | 2.2 | 1.7 | 2.7 |
| Rotate PDF: two files in one task, every page turned | 3.3 | 3.2 | 2.8 | 2.4 | 3.4 |
| Add page numbers: a text of one's own with the number and the total | 2.2 | 2.3 | 2.3 | 1.8 | 2.7 |
| Add page numbers in Cyrillic and Chinese: the fonts are fetched when the text needs them | 2.4 | 2.4 | 2.3 | 2.0 | 2.6 |
| Add watermark: a text across every page | 2.4 | 2.3 | 2.2 | 1.8 | 3.0 |
| Add watermark: a PNG picture, read by the picture decoders that are fetched for it | 2.4 | 2.2 | 2.1 | 1.6 | 2.5 |
| Crop PDF: 20 mm off the left and the right, 10 mm off the top and the bottom | 2.4 | 2.4 | 2.2 | 1.9 | 2.8 |
| Crop PDF: the white margins are found by looking at the pages | 3.0 | 3.2 | 2.8 | 2.4 | 3.3 |
| Repair PDF: a file whose table of contents is destroyed | 2.2 | 2.3 | 1.9 | 1.6 | 2.3 |
| Remove metadata: the details are shown first, and are gone afterwards | 2.6 | 2.8 | 2.7 | 2.7 | 3.3 |
| JPG to PDF: two photos, one page each | 2.3 | 2.1 | 1.9 | 1.6 | 2.1 |
| PNG to PDF: a PNG and a TIFF of three pages | 2.2 | 2.1 | 2.0 | 1.6 | 2.3 |
| PDF to JPG: three pages become three pictures, in one ZIP archive | 3.7 | 3.9 | 3.5 | 3.3 | 4.0 |
| PDF to PNG: one page of a protected file, for the screen, on a transparent ground | 3.4 | 3.2 | 3.3 | 2.9 | 3.8 |
| PDF to JPG: the four photographs of a file are taken out of it | 6.1 | 6.4 | 6.7 | 6.3 | 6.1 |
| PDF to TXT: the text of two files, one text file each | 2.9 | 3.1 | 2.8 | 2.4 | 3.2 |
| PDF to TXT: a scan has no text of its own, and the answer says so | 2.1 | 2.4 | 2.2 | 1.6 | 2.7 |
| Protect PDF: a password, typed twice | 3.1 | 3.3 | 3.1 | 2.8 | 3.7 |
| Unlock PDF: the file asks for its password; a wrong one is refused, the right one opens it | 3.6 | 3.7 | 3.5 | 3.0 | 4.2 |
| Change permissions: printing and form filling allowed, copying not, behind a permissions password | 3.5 | 3.5 | 3.5 | 2.8 | 3.8 |
| A file that is not a PDF is turned away with a readable message | 1.5 | 1.4 | 1.4 | 1.0 | 1.6 |
| A text file is not accepted by a PDF tool | 1.2 | 1.5 | 1.2 | 0.8 | 1.3 |
| A running task is cancelled; the next one runs in a new worker | 7.2 | 7.4 | 6.8 | 7.1 | 6.9 |
| The limit of the device: shown, a file above it refused, a large task asked about first | 6.4 | 6.5 | 6.5 | 5.8 | 6.2 |
| A task that ended with the page is said once, and the device gets a lower limit | 2.5 | 2.3 | 2.1 | 1.4 | 1.8 |
| **All 29 runs** | **90** | **92** | **86** | **75** | **96** |

Every run passed in every browser; the 29 runs gave 37 result files in each. The same runs are part of the browser test (`npm run test:ui`), there against the build with a server and at three screen sizes; section 6 has its result.

### 5.9 Nothing leaves the page

As in step 2b the verification serves the static build with the response headers a host would send and keeps three records of everything a browser asks for: (a) the browser's own record of requests, those of workers included; (b) the log of the file server, with headers and the beginning of every body; (c) a listener on another port, for anything addressed to another origin. Allowed is a GET request for a file of the build, without a body. Before a browser is judged the records are shown to see a leak: by four requests the script sends itself, and by the same walk on a tool that still uses the server (Linearize PDF, in the build with a server), where the upload is reported and the markers are found in it.

Then the 19 tools, while every run of section 5.8 is made with marked files:

| | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Requests the browser recorded while the tools were used | 753 | 758 | 753 | 688 | 838 |
| Requests that reached the file server in that time | 65 | 65 | 65 | 65 | 636 |
| Markers looked for, in how many written forms | 55 in 440 | 55 in 440 | 55 in 440 | 55 in 440 | 55 in 440 |
| Markers found | 0 | 0 | 0 | 0 | 0 |
| Requests to another origin | 0 | 0 | 0 | 0 | 0 |
| Not a GET for a file of the build, or with a body | 0 | 0 | 0 | 0 | 0 |
| Fetched after the files were chosen and not of an allowed kind | 0 | 0 | 0 | 0 | 0 |
| Errors or policy violations in a page | 0 | 0 | 0 | 0 | 0 |
| Requests over the whole run of the browser | 164 | 164 | 164 | 164 | 811 |

The two counts of requests differ because a browser answers most requests from its own store and never asks the server; both records are judged. Every marker is looked for in eight written forms - as it is, in small letters, as hexadecimal digits in both cases, as two-byte characters, and as Base64 at each of its three alignments - in every address (also with its escapes undone), header and body of every record.

What a page fetches after files are chosen is, as in step 2b, a file of the build that is the same for every visitor: an engine module or a font, a script of the build, a part of the pages' typeface, PDF.js and its data, router data of the site's own pages. The module that draws pages is one more such file. What such a request can tell the host is that this part of the site was needed - that someone turned pages into pictures or read their text - and not which file, which name or which text.

The closed ways out of a page and of its worker (24 checks), and what is left behind in the browser afterwards - no stored note, cookie, database, cache or service worker, and no trace of a file name - pass in every browser as in step 2b.

### 5.10 The existing tests against the Rust engine

`engine/tests` is the test suite of the server's Python engine. With `PAPERLOOM_ENGINE=rust` its runner sends every job of the 19 local tools to the native program of the Rust engine instead (`engine/tests/conftest.py`); what a test asserts is untouched. One kind of job stays with the Python engine: PDF to TXT with the recognition of scanned text.

| Run | Result | Time |
| --- | --- | --- |
| Python engine (`npm run test:engine`) | 351 passed, 0 failed | 7 min 05 s |
| Rust engine for the 19 tools | 351 passed, 0 failed; 247 jobs in 173 tests went through the Rust engine | 6 min 53 s |

The 351 tests are those of step 2b; none was added, changed or removed in this step, and the only file of `engine/` that changed is the runner. The 30 jobs that are new on the Rust engine are the tests that defined what the server tools do: 9 of PDF to JPG, 8 of PDF to PNG, 12 of PDF to TXT and the automatic cropping. They hold the engine to what the server engine gives: the number and names of the pictures, their size in pixels at 150 and 300 dots per inch, that the text of a page is really drawn, grey pictures, a transparent ground, a page range, the pictures inside a file and the answer for a file that has none, text with each kind of page separator, the text of pages that are turned, the answers for a scan, for a protected file and for a file that is not a PDF, and margins that are cut without losing text.

## 6. Regression: nothing else broke

| Check | Command | Result | Time |
| --- | --- | --- | --- |
| Type check | `npx tsc --noEmit` | no errors |  |
| Lint | `npx eslint .` | no errors, no warnings |  |
| Rust unit tests | `cargo test --workspace --profile quick` in `local-engine/` | 91 passed, 0 failed (the core 48, the renderer 27) |  |
| Nothing is kept between two files | `cargo test -p paperloom-core --features trace-alloc --test keeps_nothing` | passed |  |
| Engine tests, Python engine | `npm run test:engine` | 351 passed, 0 failed | 7 min 05 s |
| Engine tests, Rust engine for the 19 tools | `PAPERLOOM_ENGINE=rust npm run test:engine` | 351 passed, 0 failed | 6 min 53 s |
| Local engine without a browser | `npm run test:local` | 237 of 237 passed | 26 s |
| HTTP tests, all 46 tools through the server | `npm run test:api` | 136 of 136 passed, in 32 groups | 7 min 26 s, with the build |
| Browser test, headless Chrome, three screen sizes | `npm run test:ui` | 69 of 69 checks passed | 13 min 30 s |
| Desktop verification | `node scripts/verify-desktop.mjs` | Chrome 34 of 34; Edge 34 of 34; Brave 34 of 34; Firefox 34 of 34; WebKit (Windows) 33 of 34 | 19 min 54 s for the five browsers |
| Engine files against their manifest | `npm run check:engine` | as recorded |  |
| The engine built again from its sources | `npm run build:engine` | the six modules and their loaders came out the same, byte for byte |  |
| Reference against the native engine | `npm run check:reference` | unchanged |  |
| Licences | `npm run check:licences` | 113 packages in the modules, all accepted; the licence texts name every one |  |
| Advisories | `npm run check:advisories`, `npm audit` | 148 Rust packages: nothing known; npm: 0 vulnerabilities |  |

The Rust tests were run with the profile for working on the engine (`--profile quick`), which optimises like a release: the tests of the JPEG writer encode photographs and read them back with two decoders. The HTTP tests still run all 46 tools through the server, the 19 included: the server path of a tool stays in the build with a server until phase 5. The browser test uses the 19 tools the way the pages now do, on the device.

Every row of this table is a run on the tree as it was committed. The last change of the step - the page of scanner encodings with its two cases - came after a first complete round of all checks, and everything was run again after it. The browser test took 13 min 30 s in that round, with the computer in use for other work; the round before took 9 min 35 s for the same 69 checks.

The browser test has 69 checks, seven more than in step 2b. New are the six runs of section 5.8 that belong to this step, each as a check of its own, and one that a scan given to PDF to TXT without text recognition stays on the device and is answered there. Four were adapted: the runs at tablet and at phone size now include pages as pictures; all 46 tool pages are read to say where they work, 19 on this device and 27 on the server of this build; and the check of the one task of a local tool that still uses the server - it says so, and uploads only when it starts - is now about the recognition of scanned text in PDF to TXT, where it was about the automatic mode of Crop PDF. The other 58 are those listed in `docs/11-phase-2b-verification.md`, section 6.

**The development server** (`npm run dev`) was started and checked from outside and with a browser: 15 checks, all passed at the first start. Its routes answer; the page of a tool of phase 2 and the page of a tool of this step say that files stay on the device, and the page of a server tool that they are sent to the server; seven runs of the walk work on the device through the development bundler, which starts the engine's worker in another way than a build does, send nothing to the server, and fetch the module they are meant to fetch - Merge and Crop by fixed margins the core, PDF to JPG, PDF to PNG, the pictures out of a file, PDF to TXT and Crop by white margins the module that draws; the recognition of scanned text says that it uses the server, uploads the file once and only when the task starts, and gives the text; and a tool that uses the server uploads its file and gives its result. The pages that reloaded without end on the first start of the development server in step 2b (`docs/05-testing.md`, section 11) were not seen. **The production server** (`npm start`) is what the HTTP tests and the browser test run against.

**A fresh clone.** The commit of step 3a (`5fe1b0d`) was cloned into another folder and installed with `npm ci`, with no Rust toolchain on the path and no Python environment of the project: type check and lint clean, `npm run test:local` 237 of 237, the engine files as their manifest records them, and `npm run build:static` gave the build that went through the browsers - 299 of its 457 files byte for byte, 130 more once the name of the build is set aside, its 27 pages equal apart from that name and the checksums of the inline scripts that carry it, and the build report apart from its date. After `npm run build` the server of the clone started and answered: its health, the pages of three local tools and of a server tool with their notes, and the core and the module that draws pages as `application/wasm`. The suites that need the server's engine, and the browsers, were not repeated there.

## 7. Found on the way

| Finding | What was done |
| --- | --- |
| **Writing a JPEG file took nine bytes of memory for every pixel of the page.** The encoder of the first build (`jpeg-encoder`) keeps the whole picture a second and third time when it makes code tables for the picture - and without such tables a page of text is half as large again. A page of A4 at 300 dots per inch took 78 MB for it | The engine writes JPEG files itself (`local-engine/crates/render/src/jpeg.rs`): colour at full resolution, code tables made for each picture, and what it will write kept as symbols of one to three bytes - about a megabyte for the same page. The files have the size the other encoder gave (within 0.08 %) and show the same picture; writing is two to three times as fast. Four tests compare it with that encoder and read its files back with two decoders that share no code (`tests/jpeg.rs`). Its transform has the arithmetic of the Independent JPEG Group's software, which the notices of the build say |
| **The memory of a job grew with every page it drew.** Pixels that are given back are seldom in one piece when the next page asks for as much | One canvas for all pages of a job (`draw.rs`); section 5.5, finding 1 |
| **The renderer keeps what every page it has read draws**, unpacked, for as long as the file is open: the text of 5,000 pages took 124 MB | After 256 pages or 16 MB of such content a job lets the renderer start over from the same bytes (`doc.rs`); 77 MB |
| **One sheet of A0 at 300 dots per inch took 1.4 GB.** The only limit was the 12,000 pixels a side of the server version | No picture has more than 40 million pixels; a larger sheet is drawn at a lower resolution and the result says at which. The engine looks before it draws: a page that cannot fit into what its job may take is answered with `TOO_LARGE_FOR_DEVICE`, and the engine stays usable. Three tests hold the sizes that are drawn (`tests/large_pages.rs`), and a test of the WebAssembly build holds the answer and that the engine goes on (`tests/engine/failure.test.ts`). The limit is listed in the plan for a decision |
| **The native build and the WebAssembly build do not draw the same pixels** - 32 pixels on five of eight pages of one sample, by one level, and more in photographs. The rule of phase 2, that the WebAssembly build gives the native build's bytes, cannot hold for pictures | For the cases whose results are pictures the reference holds the files of the WebAssembly build, which every browser has to reproduce byte for byte; when the reference is made, each is compared with the native picture pixel by pixel and the difference is recorded (section 5.1; `scripts/make-engine-reference.mjs`, `scripts/compare-pictures.py`) |
| **Pictures taken out of a file as PNG were 2.55 times the size the server engine gives.** Pages of text compress best with their rows as they are; photographs do not | Pictures that come out of a file are written with each row predicted from its neighbours; pages keep the rows as they are (`encode.rs`). Within 1 % of the server's size (section 5.7) |
| **The memory line next to the file list ignored the options of a task**: a page at 300 dots per inch as PNG was estimated like a page at 96 as JPEG | The estimate takes the tool's options - resolution, format, pages or pictures - and the line follows them as they are changed (`src/engine/limits.ts`, `client.ts`, `tool-workspace.tsx`); `tests/engine/limits.test.ts` holds it to the measured jobs |
| **Licence texts that a package keeps below its top folder were missing from the notices of the build**: those of the fonts and colour profiles the renderer carries. The script only looked at the top folder | It looks below as well and stops at a text nobody has looked at. Five are known: three cover what is part of the module - the 14 stand-in fonts (from PDFium), the colour profiles for CMYK and Lab, those for JPEG 2000 pictures - and two belong to files that are not compiled in. 113 packages, 107 distinct texts (section 9) |
| **The test server sent the module that draws pages as it is, 5 MB**: it left files above 4 MB uncompressed, which no host does | An engine module is compressed whatever its size (`scripts/serve-static.mjs`); the verification now measures 1.6 MB on the wire |
| **The change of the compression library changed 11 results of phase 2 and made two of its modules larger.** The renderer needs `zlib-rs`; with two libraries a PDF written by the core alone would have differed from the same PDF written by the module that draws | One library for every build. 777 bytes more in 32.5 MB of results; the core grew to 297,323 bytes, still within its target; the pictures module to 250,162, which is 162 bytes above its target (section 5.4) |
| **No sample held a picture in the encodings that scanners and archives write** - fax, JBIG2, JPEG 2000 - although the renderer has a decoder for each and the plan spoke of pictures of every kind. Noticed when this page was written | One page was put together stream by stream, with a few lines that code JBIG2 because no program at hand does. MuPDF and the engine show every picture as it was coded; the file joined the comparison set and the reference (section 5.2). The plan now says what the samples hold |
| **The comparison of text counts three pages that do not differ.** It asks MuPDF to turn a page upright before reading it, and for a page that is also cut this changes what is visible | Left as it is and explained (section 5.3): asked for the page as it is, MuPDF reads what the engine reads. The count of the comparison therefore understates the agreement by three pages |
| **A decoder of another author misreads some very small JPEG pictures.** `zune-jpeg` 0.5.15, which the renderer uses for JPEG pictures inside a PDF, gives wrong lower rows for colour pictures that are stored one colour after the other instead of interleaved, when they are at most 17 pixels wide and more than 8 high (and for one of 64 by 16). Found by the tests of the JPEG writer, which read small pictures back; pictures of 200 and 333 pixels were read correctly, and so were grey ones | **Not fixed, and open.** Cameras, scanners and the common libraries store colours interleaved, and the pictures concerned are the size of an icon. The tests of the writer read their files back with a second decoder as well. To be reported to the authors of the package, and looked at again when its version changes |
| The same tests found that the encoder they compare with (`jpeg-encoder`, no longer part of a module) rounds a value that lies within a few percent of half a step the wrong way at coarse steps | The engine's writer divides exactly. The comparison allows for the difference and says so |
| A record of this verification named a folder of this computer: MuPDF's message about a file it cannot open holds the whole path | The script keeps the name of the file only (`compare-text.py`); no file of `docs/verification/phase-3a/` names a folder |
| `scripts/verify-desktop.mjs` wrote to the folder of step 2b unless told otherwise. Every run of this step named its own folder, so nothing was overwritten | It writes to the folder of the step that is being verified |
| A profile entry of the engine's build named the encoder that is no longer compiled in | Removed (`local-engine/Cargo.toml`); the modules built again are the same files |

## 8. What each kind of device takes

The page estimates the memory of a task before it starts, shows the largest file the device can take, asks before a task above half of the budget of its device class and refuses one above all of it. For the tasks of this step the estimate is `src/engine/limits.ts`, checked against section 5.5. What follows from it - the largest file that runs without a question, and the largest that runs at all:

| Task | Phone, small (256 MB) | Phone, medium (384 MB) | Phone, large (512 MB) | Computer, small (384 MB) | Computer, medium (1024 MB) | Computer, large (2048 MB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| PDF to JPG, 96 dpi | 26 / 83 MB | 55 / 140 MB | 83 / 197 MB | 55 / 140 MB | 197 / 424 MB | 424 / 879 MB |
| PDF to JPG, 150 dpi | 24 / 80 MB | 52 / 137 MB | 80 / 194 MB | 52 / 137 MB | 194 / 422 MB | 422 / 877 MB |
| PDF to JPG, 300 dpi | 10 / 67 MB | 39 / 124 MB | 67 / 181 MB | 39 / 124 MB | 181 / 409 MB | 409 / 864 MB |
| PDF to PNG, 150 dpi | 21 / 78 MB | 50 / 135 MB | 78 / 192 MB | 50 / 135 MB | 192 / 420 MB | 420 / 875 MB |
| PDF to PNG, 300 dpi | 1 / 58 MB | 30 / 115 MB | 58 / 172 MB | 30 / 115 MB | 172 / 400 MB | 400 / 855 MB |
| Pictures out of a PDF | 0 / 49 MB | 21 / 106 MB | 49 / 163 MB | 21 / 106 MB | 163 / 391 MB | 391 / 846 MB |
| PDF to TXT | 49 / 106 MB | 78 / 163 MB | 106 / 220 MB | 78 / 163 MB | 220 / 448 MB | 448 / 903 MB |
| Crop PDF, white margins | 22 / 66 MB | 44 / 110 MB | 66 / 154 MB | 44 / 110 MB | 154 / 331 MB | 331 / 684 MB |
| Crop PDF, frame or margins | 49 / 106 MB | 78 / 163 MB | 106 / 220 MB | 78 / 163 MB | 220 / 448 MB | 448 / 903 MB |

The classes are those of phase 2 (`docs/09-phase-2-plan.md`, section 6). A computer whose browser reports no memory - Firefox, Safari - is put in the medium class.

- **On a computer** of the medium class a file of up to about 190 MB is turned into pictures without a question, and one of up to about 420 MB after one; on the large class these are about 420 and 880 MB. These numbers rest on the measurements of this page.
- **On a phone the numbers rest on nothing yet.** The budgets of 256, 384 and 512 MB are the provisional values of the plan, and no phone was used. On the smallest class a PDF of 24 MB becomes JPEG pictures at 150 dots per inch without a question and one of 80 MB after one.
- **On the smallest phone class two tasks ask first for nearly every file**: PNG pictures at 300 dots per inch for any file above 1 MB, and taking the pictures out of a file for every file. The fixed part of their estimate - a page as pixels, a photograph of 12 megapixels - is half of 256 MB before the file is counted. That is the price of estimating before the pages are seen, on a class whose budget is itself a guess. It is to be settled with real phones: either the budget is larger than assumed, or the page should read the sizes of pages and pictures before it estimates (section 11).
- **What the estimate does not cover is guarded by the engine**: a sheet much larger than a common page, a photograph much larger than 12 megapixels, a file of thousands of pages of text. The engine has the budget of the device as its limit, looks before it draws, and answers instead of failing (section 5.5, finding 8).
- **A task that is silent for 45 seconds is ended by the page**, which takes it for a worker that has stopped. The engine reports after every page; the slowest pages measured here took under two seconds on this computer. Whether a slow phone stays within the 45 seconds on a page of 40 million pixels is to be measured on one.

## 9. Dependencies

Nothing was added to the JavaScript packages of the application in this step (`package.json` is unchanged). What is new is in the engine:

| Module | Packages from other authors | Bytes | Brotli | Mainly |
| --- | ---: | ---: | ---: | --- |
| `core` | 49 | 923,430 | 297,323 | as in step 2b, and `zlib-rs` |
| `render` | 96 | 5,147,040 | 1,422,221 | the 49 of the core; `hayro` 0.9.0 with its parts for reading a PDF, its fonts, its colours and the fax, JBIG2 and JPEG 2000 encodings; the rasteriser `vello_cpu` with `kurbo`, `peniko` and `color`; `skrifa` and `read-fonts` (font files); `zune-jpeg` (JPEG pictures); `moxcms` (colour profiles); `pic-scale` (scaling); `png` |
| `images` | 31 | 904,428 | 250,162 | as in step 2b, and `zlib-rs` |
| `fonts` | 6 | 153,758 | 59,940 | unchanged |
| `brotli` | 7 | 207,151 | 59,221 | unchanged |
| `saslprep` | 8 | 167,986 | 64,233 | unchanged |

- **113 packages from other authors** are compiled into the modules (77 in step 2b): 35 that only the module that draws pages holds, and `zlib-rs`, which the core and the pictures module hold as well. 17 more only run while the modules are built, and 6 are only in the native test runner. The full list, per module, with version, licence and source: `docs/verification/phase-3a/rust-dependencies.json`. By licence: 79 x MIT or Apache-2.0 as a choice; 8 x the same choice with a third (Zlib, 0BSD or BSD-2-Clause); 9 x MIT; 3 x BSD-3-Clause or Apache-2.0; 3 x (MIT or Apache-2.0) and Unicode-3.0; 2 x Unlicense or MIT; 2 x BSD-3-Clause; 2 x Zlib; 2 x Unicode-3.0; 1 x Apache-2.0; 1 x BSD-3-Clause/MIT; 1 x (Apache-2.0 or MIT) and BSD-3-Clause. Every licence a package names has to be on the list of accepted ones, also where the package offers a choice (`scripts/check-engine-licences.mjs`).
- **The renderer's version is fixed**: `hayro = "=0.9.0"`. The library is young; what it draws and reads was compared with MuPDF for exactly this version, and the comparison is to be repeated whenever the version changes (`docs/12-phase-3-plan.md`, section 5, criterion 3).
- **What the renderer carries besides code**, with its licence text in the notices of the build: the 14 fonts that stand in for the fonts every PDF reader has to bring (from PDFium, BSD-3-Clause), and compact colour profiles for CMYK, Lab and JPEG 2000 colours (CC0). Not compiled in: the character tables for Chinese, Japanese and Korean text, which is the gap of section 5.2.
- **Code that follows software of other authors**: the JPEG writer (`local-engine/crates/render/src/jpeg.rs`) is this project's own code; its transform has the arithmetic of `jfdctint.c` and its code tables are made the way `jchuff.c` makes them, both files of the Independent JPEG Group's software. The group's licence asks for the sentence "This software is based in part on the work of the Independent JPEG Group", which is in `public/engine/THIRD-PARTY-LICENSES.txt` with the text of the licence (`local-engine/crates/render/LICENSE-IJG`). The copy of `stringprep` of step 2b is unchanged.
- **The notices of the build** (`public/engine/THIRD-PARTY-LICENSES.txt`, 359 kB): 113 packages with version, licence, source, the modules they are part of and their licence texts, 107 distinct texts. The static build fails without the file, and the licence check fails if it does not name a package.
- **Audits**: osv.dev, which includes the RustSec advisories, was asked about all 148 packages of `local-engine/Cargo.lock` in their exact versions on 3 December 2026: nothing known, no notice. `npm audit`: 0 vulnerabilities. `cargo audit` and `clippy` are not installed on this computer and were not run.
- **For tests and development only**: three packages that only the tests of the JPEG writer use (`jpeg-encoder`, `zune-jpeg` as a decoder of its own, `jpeg-decoder`); MuPDF, qpdf, Ghostscript, LibreOffice, Pillow and pikepdf as checkers and sample writers; the portable Firefox and the WebKit build of step 2a. None is shipped with the local tools.
- **Not added**: analytics, error reporting, fonts or scripts from other hosts, any service.

Still not done, and to be done before the site is published: the same list of licence texts for the JavaScript packages that are part of the pages (React, Next.js, PDF.js, the typeface Inter and others). They are unchanged by this step.

## 10. The first version: untouched

As decided in step 2b, the tag and the archive of the first version stay exactly as they are. Checked at the end of this step: the tag `v1-server` names commit `2b74c8d`, as before, and `paperloom-v1-server.zip` has 5,699,252 bytes and the SHA-256 `BF507330D7A7341BF30D50B4526151B86441DE8B8BBA1F8736F0737A17A79576`, as before.

## 11. Deferred, and open

**Deferred by decision**, as in phase 2. None of these was checked, and no result on this page stands for them:

- **Every phone.** No Android phone and no iPhone was used. The tools of this step need more memory for the same file than those of phase 2 - a page as pixels, a photograph unpacked - so the budgets of the phone classes, which are still the provisional values of the plan, decide more here than there (section 8). They can change without changing a tool.
- **Safari**, on an iPhone, an iPad or a Mac. The WebKit build for Windows passes everything and is not Safari.
- **A real host**: HTTPS, the response headers as a host sends them, what a visitor downloads at the host's compression - 1.42 MB for the module that draws pages at the highest setting, 1.61 MB at the setting of the test server - and whether the host serves the font files.

How to make these checks when the devices and the host are there: put `out/` on the host as it is, open `https://<the site>/engine-check?auto=1&heavy=1` on each device, wait for the verdict, press **Save the report**, and add the files to `docs/verification/phase-3a/`. The page writes down each step of the memory checks before it takes it, so its answer survives a tab that is taken away. Then use PDF to JPG, PDF to PNG and PDF to TXT by hand with large files of the device's own - a long scan, an album of photographs - and note where the page asks, where it refuses and where the tab is taken away. The build that went through the five browsers is in the hand-over folder as `paperloom-static-step-3a.zip`; it includes the sample files of the engine check (22.6 MB), which a build for visitors does not need.

**Open, and not a matter of devices:**

- **Chinese, Japanese and Korean text in a font that is not part of the file** is neither drawn nor read. The engine notices it and says so in the result; automatic cropping refuses such a file. Text in a font that is part of the file - which is what most programs write - is drawn and read. Planned for step 3c, with a decision asked for in the plan.
- **Recognising the text of scanned pages** is not local. A static build does not offer it. Step 3c.
- **Pictures stored as JBIG2 with a dictionary of symbols**, and fax pictures that mix the two ways of coding a row, are not in any sample: no program at hand writes them. The decoders are part of the module; what they give for such files was not compared with anything.
- **Very small colour JPEG pictures stored one colour after the other** can be read wrongly by the JPEG decoder (section 7).
- **The estimate does not know what a file holds.** It assumes a common page and a photograph of 12 megapixels; a file of text is estimated too high and a sheet of A0 too low (sections 5.5 and 8). The page could read the sizes of pages and pictures first, as it reads the page count now.
- **Speed where pages hold large photographs** (section 5.6): unpacking a JPEG at a reduced size, several workers for one file, and the wide instructions of current browsers are the three known means; none is built.
- **The pictures module is 162 bytes above its target** (section 5.4).
- From phase 2, unchanged: files of text and structure need 5 to 9 times their size and are not covered by the estimate; the estimate for pictures that are not JPEG is a guess; the licence texts of the JavaScript packages in the pages.
- The other 27 tools still upload. "No tool sends a file" is a statement about 19 tools until phase 5.

The five questions the plan asks before the next steps are in `docs/12-phase-3-plan.md`, section 8.

## 12. Repeating it

```bash
npm run check:prepare          # the samples of the engine check, for the static build
npm run build:static           # out/
npm run build                  # the build with a server: the control of the verification uses it
node scripts/verify-desktop.mjs                                   # Chrome, Edge, Brave
node scripts/verify-desktop.mjs --browsers firefox --firefox <path to firefox.exe>
node scripts/verify-desktop.mjs --browsers webkit --playwright <folder that holds node_modules/playwright-core>

npm test                       # engine, local engine, HTTP and browser tests
PAPERLOOM_ENGINE=rust npm run test:engine      # the 19 tools through the native Rust engine (needs the built program)
node scripts/measure-engine-memory.mjs         # memory and time of 111 jobs in Node
npm run check:engine && npm run check:licences && npm run check:advisories

# the comparisons with MuPDF (development tools: Python with PyMuPDF, Pillow and pikepdf; LibreOffice, Chromium and Ghostscript for the samples)
engine/.venv/Scripts/python scripts/make-render-samples.py       # the comparison set, in tests/.tmp/render-samples
engine/.venv/Scripts/python scripts/experiments/compare-rendering.py --json docs/verification/phase-3a/rendering-vs-mupdf.json tests/.tmp/render-samples
engine/.venv/Scripts/python scripts/experiments/compare-text.py --json docs/verification/phase-3a/text-vs-mupdf.json tests/.tmp/render-samples tests/engine/reference/files
engine/.venv/Scripts/python scripts/experiments/result-sizes.py
```

After a change to the Rust code: `npm run build:engine`, then `npm run check:reference` - which says "unchanged" when the engine still gives the committed results - and the commands above. The verification writes its reports to `docs/verification/phase-3a/` unless `--out` names another folder. The comparison set is written again by its script; the documents that LibreOffice and Chromium print are not the same bytes every time, so the figures of a later run can differ in the last digit from those recorded here. The seven samples of the reference that come from the set, and the page of scanner encodings, are kept in the repository.

## 13. Files of this verification

| File | Holds |
| --- | --- |
| `docs/verification/phase-3a/chrome.json`, `edge.json`, `brave.json`, `firefox.json`, `webkit.json` | The report of each browser: every step, the control, the report of the engine check page with all its checks and measurements, every run of the walk with what it fetched and which engine module, the memory ramp, the interrupted task |
| `docs/verification/phase-3a/*.png` | The engine check page at the end of each run |
| `docs/verification/phase-3a/summary.json` | Steps and checks per browser |
| `docs/verification/phase-3a/rendering-vs-mupdf.json` | Every compared page of the 53 files with its two numbers |
| `docs/verification/phase-3a/text-vs-mupdf.json` | Every page of text in both orders: the number of words, whether they are the same, and the first difference where they are not |
| `docs/verification/phase-3a/engine-memory-node.json` | Memory and time of 111 jobs, measured in Node |
| `docs/verification/phase-3a/result-sizes.json` | Size of the results, server engine and local engine |
| `docs/verification/phase-3a/rust-dependencies.json`, `rust-advisories.json` | Packages per module with licences; the answer of the advisory database |
| `tests/engine/reference/` | The 39 sample files and what the engine makes of the 179 cases |
| `public/engine/` | The six modules and five fonts that were verified, with their manifest and licences |
