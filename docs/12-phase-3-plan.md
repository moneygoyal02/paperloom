# Phase 3 plan - the tools that have to see the pages

Status: written on 3 December 2026, together with the first of its three steps, and brought up to date when the second and the third were done. Phase 3 of the local-processing plan (`docs/08-local-processing-plan.md`, sections 6 and 9) moves 19 tools and one part of a twentieth into the browser. This page says how: the scope, the three steps, the decisions the steps made and the measurements behind them, the acceptance criteria, and what is open. **All three steps are built and verified on desktop browsers** (`docs/13-phase-3a-verification.md`, `docs/14-phase-3b-verification.md`, `docs/15-phase-3c-verification.md`): phase 3 is complete there. Section 4 keeps the three kinds of statement apart: what the shipped code was measured to do, what only a trial outside the application showed, and what is intended.

Phones, Safari and a real host stay deferred, as decided for phase 2 (`docs/09-phase-2-plan.md`, section 15.1). The limits for phones stay provisional.

## 1. Scope

The 19 tools of phase 3, from the table of `docs/08-local-processing-plan.md`, section 6, and the automatic mode of Crop PDF that phase 2 left on the server:

| Step | Tools | What they need that phase 2 did not have |
| --- | --- | --- |
| **3a - done** | PDF to JPG, PDF to PNG, PDF to TXT (the text a PDF holds), Crop PDF: white margins found automatically | A renderer: pages as pixels, the pictures inside a file, the text of a page with its place on the page |
| **3b - done** | Edit PDF, Add text, Add images, Add shapes, Add signatures, Highlight text, Draw on PDF, Add annotations (the eight tools of the editor), Fill PDF forms, Flatten PDF | A writer for what the editor puts on a page (text in any script, pictures, shapes, ink, annotations with their appearance), the appearance of form fields, finding text on a page |
| **3c - done** | Redact PDF, Compare PDF, PDF to HTML, TXT to PDF, Compress PDF, Optimize PDF, and in PDF to TXT the recognition of scanned text | Removing what lies under a mark and proving it is gone; text differences and page overlays; a text layout of its own; scaling and re-encoding the pictures of a file; two borrowed engines (Tesseract for text recognition, qpdf for "fast web view") |

That is 3 + 10 + 6 = 19 tools. After step 3c, 35 of the 46 tools of the development build work on the device (the 16 of phase 2 and the 19 of phase 3), and the static build holds exactly those 35. PDF to Word, PDF to Excel and PDF to PDF/A stay on the server path of development builds until phase 4 and never become local.

Two parts of two local tools stayed on the server through steps 3a and 3b, and became local with step 3c:

- **Recognising the text of scanned pages** in PDF to TXT (step 3a). It needs a borrowed engine.
- **The eraser of Edit PDF** (step 3b). Everything else in the editor puts something on a page; the eraser takes content out of it for good - the text, the pictures and the drawing under the mark - which is the work of Redact PDF and needs its proof (criterion 9). It was built once, with that tool.

Until then a development build offered both and said, as soon as one was chosen, that this task uses the server; a static build offered neither. Since step 3c no part of a local tool uses a server.

## 2. The order of the steps, and why

1. **3a first: the renderer.** Everything else in this phase needs to see a page - to find text for a highlight, to prove a redaction, to compare two documents, to scale a picture. The step had the largest unknown of the phase (a young rendering library, its size, its memory) and the tools that show its quality most plainly. It was to be measured before anything was built on it.
2. **3b: writing onto pages.** The editor interface exists and stays; what changes is who writes its elements into the file. Ten tools share one writer, so they move together.
3. **3c: the delicate and the borrowed.** Redaction is the tool where a mistake costs most, and it needs both the writer of 3b and the reader of 3a. Compress and Optimize change the pictures of a file, which is where memory is tightest. The two borrowed engines are fetched only by the tools that need them.

Each step ends like the steps of phase 2: the application complete and runnable, the acceptance criteria of section 5 checked and recorded, a commit and a tag.

## 3. Decisions of step 3a

### 3.1 A module of its own for the tools that see pages

The renderer is 1.42 MB compressed, nearly five times the core. It is a module of its own, `render`, which **holds the core as well**: a tool that reads a page with the renderer and writes a PDF with the core - automatic cropping now; redaction, comparing and compressing later - needs both in one memory. A job fetches one of the two modules, never both: `engineKindOf` in `src/engine/protocol.ts` decides by the tool and, for Crop PDF, by the way of cropping. The 16 tools of phase 2 never fetch the larger module; a browser test and a step of the desktop verification check that for every tool.

| Module | Compressed (Brotli) | Target | Limit | Fetched by |
| --- | --- | --- | --- | --- |
| core | 297,323 bytes | 300,000 | 330,000 | the 16 tools of phase 2, Crop PDF by frame or margins |
| render | 1,422,221 bytes | 1,600,000 | 1,760,000 | PDF to JPG, PDF to PNG, PDF to TXT, Crop PDF with automatic margins |
| images, fonts, brotli, saslprep | 250,162 / 59,940 / 59,221 / 64,233 bytes | as in step 2b | | the job that needs them, with either of the two |

The module is built for speed where it draws (`[profile.wasm-render]` in `local-engine/Cargo.toml`) and for size elsewhere.

**The core stays the module of the 16 tools of phase 2.** It is 2.7 kB below its target of 0.30 MB. What the later steps of this phase add - the writer of step 3b, the tools of step 3c - is therefore compiled into the module that draws or into modules of their own, and not into the core, so that a visitor who merges or rotates a file keeps fetching 0.30 MB.

### 3.2 The renderer

`hayro` 0.9.0 (MIT or Apache-2.0), with the version fixed. It is written in Rust without unsafe code, reads a PDF without changing it, and draws with the CPU rasteriser of the Vello project. It brings stand-ins for the 14 fonts every PDF reader has to supply, and decoders for the encodings a PDF can store pictures in (JPEG, JPEG 2000, JBIG2, fax encodings).

The library is young. So what it draws is compared, page by page, with a second renderer that shares no code with it: MuPDF, used as a program from outside and only while developing - it is not part of the application and nothing of it is copied (its licence would not allow that). The comparison runs on a set of 53 files with 153 pages, built to cover what pages consist of: text in the standard fonts and in embedded ones, eleven scripts, shapes, dashes, transparency, pictures as programs store them and as scanners and archives do, pages that are turned or cut, forms, annotations, and files that are protected in every way the engine opens. 52 of the files are written by five other programs (PyMuPDF, LibreOffice, Chromium, Ghostscript, qpdf). None of these writes the encodings of scanners - fax, JBIG2, JPEG 2000 - so one page is put together by hand, stream by stream; that MuPDF reads it is what shows it to be sound.

Two numbers judge a page, with thresholds fixed before the tools were built on the renderer:

- the **mean difference** of the two pictures, of 255: at most 4.0. Two renderers do not draw the edge of a letter alike, and a page full of small text comes to 2 or 3 without anything being wrong;
- the **share of the page that looks different when looked at coarsely** (both pictures reduced to a quarter, differences above 32 of 255): at most 0.5 %. This is what remains when edges are averaged out: a missing word, a picture in the wrong place, another colour.

What the comparison found is in `docs/13-phase-3a-verification.md`, section 5.2. Two things in it are decisions:

- **Lines thinner than a pixel** are drawn one pixel wide, as Acrobat and PDF.js draw them; MuPDF draws them fainter. Four pages of fine line drawings are beyond the thresholds for this reason alone. The result is kept as it is.
- **Chinese, Japanese and Korean text in a font that is not part of the file** cannot be drawn or read yet: it needs character tables and a font that the module does not bring. The engine notices such text and says so in the result; automatic cropping refuses such a file, because it could not see what it would cut. Closing the gap is planned for step 3c (section 7).

When something of a page cannot be drawn - a font the renderer cannot read, a picture it cannot decode - the job does not stop and does not pass over it in silence: the result carries a note that names the file and what is missing.

### 3.3 Reading text

The text of a page is put together by the engine itself from what the renderer reports while it reads a page: every glyph with its place, its size and the character it stands for. Glyphs become lines, lines become blocks, and the blocks are given in one of two orders - as the file stores them, or as they stand on the page (rows from the top, columns side by side, gaps as spaces). Text that runs from right to left is given in the order it is read; text that a page hides (outside the page, clipped away) is left out; text that is printed twice to look bold is read once; the letters of a ligature are given as letters.

It is compared with what MuPDF reads from the same pages: 789 pages with 95,612 words. The measure is the words and their order (`docs/13-phase-3a-verification.md`, section 5.3).

### 3.4 Pictures as files

- **PNG** is written with the `png` crate, the rows as they are and compressed at a middle level - the settings of the first version of this application, which give the smallest files for pages of text.
- **JPEG is written by the engine itself** (`local-engine/crates/render/src/jpeg.rs`), with colour at full resolution and code tables made for each picture. Tables made for the picture matter: with those of the standard a page of text comes out half as large again. An encoder usually pays for them with memory - the whole picture kept a second and third time, nine bytes for every pixel. The first build of this step used such an encoder (`jpeg-encoder`), and a page at 300 dots per inch took 78 MB for it. The engine's own writer keeps what it will write as symbols of a byte or two instead, a megabyte for the same page, and is two to three times as fast; the files have the same size (within 0.1 %) and show the same picture. Its transform has the arithmetic of the Independent JPEG Group's software, which the notices of the build say (`public/engine/THIRD-PARTY-LICENSES.txt`).

### 3.5 Memory

A page as pixels is large: 35 MB for a sheet of A4 at 300 dots per inch, four bytes a pixel. Five rules keep a job within what a device gives it:

1. **One canvas for all pages.** The pixels of one page are drawn over by the next. Memory that is given back is seldom in one piece when the next page asks for as much; without this rule the engine's memory grew with every page.
2. **Results leave as they are made.** Small pictures are handed to the page several at a time (up to 8 MB), a large one as soon as it is finished.
3. **The renderer forgets.** It keeps what every page it has read draws, unpacked, for as long as the file is open. After 256 pages, or 16 MB of such content, the job lets it start over from the same bytes.
4. **No picture has more than 40 million pixels** - a sheet of A4 at 600 dots per inch, of A2 at 300, of A0 at 150 - nor a side longer than 12,000 pixels. A larger sheet is drawn at a lower resolution, and the result says at which. (The first version, on a server, only had the limit of 12,000 pixels a side: a sheet of A0 at 300 dots per inch took 1.4 GB there.)
5. **The engine looks before it draws.** It knows the limit of its job (the budget of the device). A page whose pixels cannot fit is answered with `TOO_LARGE_FOR_DEVICE` and a message that names the page, before anything is taken; the engine stays usable. Running into the limit while drawing ends the job the way it does for every tool, with a clean "out of memory".

The estimate the page makes before a job starts (`src/engine/limits.ts`) follows the measurements: 2.25 times the largest file and 16 MB, as for the tools of phase 2, and on top of that what the pages need - the pixels of a common page (as wide as Letter, as high as A4) at the chosen resolution, times 1.15 for JPEG and 1.75 for PNG, and 48 MB for a photograph of 12 megapixels on the page. Taking the pictures out of a file counts 128 MB instead; automatic cropping 2.9 times the file and 64 MB. A larger sheet or a larger photograph is not covered by the estimate; rule 5 and the engine's limit are the guard for those, as the engine's limit is for files of text and structure since phase 2.

### 3.6 The same result everywhere, and the one exception

The WebAssembly build still has to give what the native build gives, byte for byte: for every PDF and every text file it does (`tests/engine/conformance.test.ts`). **Pictures are the exception.** The native build draws, decodes and scales with the widest instructions of its processor and rounds some pixels differently - a handful of edge pixels by one level of 255 on a page of text, more on photographs. For the cases whose results are pictures, the expected files are therefore those of the WebAssembly build as it ships, which every browser has to reproduce byte for byte; when the reference is made, each of them is compared with the native picture pixel by pixel (at most 3 of 255 in any pixel of a PNG, at most 0.5 on average for a JPEG), and the difference is recorded with the case.

### 3.7 One compression library for every build

The renderer needs the `zlib-rs` implementation of the common compression. All builds of the engine now use it, so that a PDF written by the core alone, by the module that draws, and by the native program is the same file. For 11 of the 92 cases of phase 2 that give files, this changed the bytes of the result (other choices inside the compression; together 777 bytes more in 32.5 MB). It also made two modules of phase 2 larger: the core went from 277,940 to 297,323 bytes (together with the code that lets a tool give results that are not PDF files), and the pictures module from 235,287 to 250,162 bytes, which is 162 bytes above its target of 250,000 (limit 270,000); see section 8.

## 4. What is measured, what is tried, what is planned

| Statement | Kind | Where |
| --- | --- | --- |
| The four tasks of step 3a run in the browser; 19 tools are local; the static build holds exactly those | **Result of the shipped code**, five desktop browsers | `docs/13-phase-3a-verification.md` |
| Sizes of the modules; what each task fetches | **Result of the shipped code** | the same, section 5.4 |
| Drawing compared with MuPDF: 120 of 125 pages within the thresholds, the other 5 explained | **Result of the shipped code** (native build) | the same, section 5.2 |
| Text compared with MuPDF: the same words in the same order on 775 of 789 pages as stored, 768 in reading order, every difference explained | **Result of the shipped code** (native build) | the same, section 5.3 |
| Memory and time of the jobs of step 3a | **Result of the shipped code**, in Node and in the browsers of the verification | the same, sections 5.5 and 5.6 |
| The ten tools of step 3b run in the browser; 29 tools are local; the static build holds exactly those; the eraser of Edit PDF is the named exception | **Result of the shipped code**, five desktop browsers | `docs/14-phase-3b-verification.md` |
| What the ten tools write, page by page, against what the server engine writes for the same jobs; the fields of a form as both engines describe them | **Result of the shipped code** (native build) | the same, section 5.2 |
| Sizes of the seven modules; that the core is the file of step 3a, byte for byte; what each task fetches | **Result of the shipped code** | the same, section 5.4 |
| Memory and time of the jobs of step 3b; what a placed picture costs, before and after the decoders were changed | **Result of the shipped code**, in Node and in the browsers of the verification | the same, sections 5.5 and 5.6 |
| The six tools of step 3c, the recognition of scanned text and the eraser run in the browser; 35 tools are local; the static build holds exactly those; no part of a local tool uses a server | **Result of the shipped code**, five desktop browsers | `docs/15-phase-3c-verification.md` |
| What Redact PDF removes, looked for by MuPDF and qpdf in 145 redacted files; the reports of Compare PDF drawn and compared with the pages they show; files made smaller drawn before and after; web pages parsed and their letters counted | **Result of the shipped code** (native build), judged by programs that had no part in it | the same, sections 5.2 and 5.3 |
| Text recognised by Tesseract compiled to WebAssembly, compared with the text the scans were made from: printed English whole from 150 dots per inch, other languages not | **Result of the shipped code** (native build with the WebAssembly file a browser fetches) | the same, section 5.4 |
| Sizes of the modules and of the two helpers; that a helper is fetched by the task that needs it and by no other | **Result of the shipped code**, five desktop browsers | the same, section 5.6 |
| Memory and time of the jobs of step 3c, on files of up to 128 MB | **Result of the shipped code**, in Node and in the browsers of the verification | the same, sections 5.7 and 5.8 |
| Phones, Safari, a real host | **Not tested** | section 8 |
| East Asian text in fonts that are not part of a file; other languages for the recognition of text; a result written piece by piece; several workers for one file; faster drawing through SIMD instructions | **Planned for step 3c and not built** | section 8 |

## 5. Acceptance criteria

The fourteen criteria of phase 2 (`docs/09-phase-2-plan.md`, section 10) hold for every step of phase 3, read for the tools of that step. What phase 3 adds or sharpens:

| | Criterion | For step 3a | For the later steps |
| --- | --- | --- | --- |
| 1 | **Scope.** The tools of the step run in the browser, the static build holds exactly the local tools, and a part of a tool that is not local is neither offered in a static build nor run locally in a development build | The four tasks of section 1; recognition of scanned text is the named exception | 3b: ten tools; the eraser of Edit PDF is the named exception. 3c: six tools, the recognition and the eraser |
| 2 | **Function.** The existing engine tests pass against the Rust engine without a changed assertion; the WebAssembly build gives the reference in Node and in every browser | With pictures compared as in section 3.6 | The same |
| 3 | **Drawing.** Compared with MuPDF on the set of section 3.2: every page within the thresholds, or explained by name | Section 3.2 | Whenever the renderer or its version changes |
| 4 | **Text.** Compared with MuPDF: the same words in the same order, or explained by name | Section 3.3 | 3c: text that was recognised is compared with the text the scanned pages were made from |
| 5 | **Workflows.** Every tool is used in a browser from choosing files to reading the result, and the result is looked at with programs that had no part in making it | Pictures are compared with MuPDF's picture of the same page; text with the words MuPDF reads; a cropped PDF is parsed by qpdf and MuPDF | The same, per tool |
| 6 | **No transmission, and the policy.** As in phase 2: three records of every request while every tool is used, markers in the files, nothing to another origin, nothing kept in the browser | For the 19 tools | For all local tools of the step |
| 7 | **Loading.** Every module within its target or limit; a task of the core never fetches the module that draws pages; a borrowed engine is fetched only by the task that needs it | Section 3.1 | 3b: the tools that put something on pages have a module of their own, and the core does not grow (section 6.1). 3c: Tesseract and qpdf, and the language data, only on first use |
| 8 | **Memory.** The estimate covers the measured jobs; what it does not cover is guarded by the engine's limit and ends cleanly; the page survives | Section 3.5 | 3b: the pictures a task places and the pages it turns into pictures (section 6.4). 3c: scaling pictures of a large file |
| 9 | **Redaction (3c).** What lies under a mark is gone from the file - text, pictures, and what other objects say about it - and the tool proves it by reading the result again; where it cannot prove it, the page is replaced by its picture, and the result says so | - | 3c |
| 10 | **Devices.** Chrome, Edge, Brave and Firefox on the development computer, and the WebKit build for Windows as an early sign; phones, Safari and the real host deferred and named as open | | |
| 11 | **Nothing else broke.** Type check, lint, the server's engine tests, the HTTP tests of all 46 tools on the server path, the browser test | | |
| 12 | **Dependencies.** Every package compiled into a module is listed with its licence, the texts travel with the build, the advisory database knows nothing about them | Including the fonts and colour profiles the renderer carries | Including the borrowed engines and the language data |
| 13 | **Texts and documentation.** Every tool page says where it works; what a tool cannot do yet is said in the tool, not only here | | |
| 14 | **Untouched.** The tag `v1-server` and its archive | | |

## 6. Step 3b - writing onto pages (done)

Built and verified on desktop browsers on 3 December 2026; the record is `docs/14-phase-3b-verification.md`. The editor, the form filler and Flatten write through one new part of the engine, `local-engine/crates/edit`:

- **What the editor places**: text (in the standard fonts, and in the fonts of step 2b for other scripts, cut down to the glyphs used), pictures (JPEG as it is, others through the pictures module), shapes, freehand ink, marks that follow the lines of the text, and the annotations of the eight tools - each with an appearance of its own, so that every reader shows it the same way.
- **Form fields**: reading the fields of a form, setting values, and writing the appearance of text, check, radio and choice fields; optional flattening.
- **Flatten**: the appearances of form fields and annotations become part of the page. The mode that turns pages into pictures uses the renderer of step 3a.
- **Finding text** for highlights: the text reader of step 3a, with the place of every glyph.

The measure was the one of phase 2: the existing tests of these tools against the Rust engine, the results parsed strictly by qpdf and opened by MuPDF, and what MuPDF draws of an edited page compared with what the server engine's result looks like. The decisions of the step:

### 6.1 A module of their own for the tools that put something on pages

The core was 2.7 kB below its target, and these tools are 52 kB of compressed code. They are a module of their own, `edit`, which - like the module that draws - **holds the core as well**. A job fetches exactly one of three modules (`engineKindOf` in `src/engine/protocol.ts`):

| Module | Compressed (Brotli) | Target | Limit | Fetched by |
| --- | --- | --- | --- | --- |
| core | 297,323 bytes - the file of step 3a, byte for byte | 300,000 | 330,000 | the 16 tools of phase 2, Crop PDF by frame or margins |
| edit | 349,425 bytes | 360,000 | 396,000 | the eight tools of the editor, Fill PDF forms, Flatten PDF, and the question about the fields of a form |
| render | 1,476,919 bytes | 1,600,000 | 1,760,000 | PDF to JPG, PDF to PNG, PDF to TXT, Crop PDF with automatic margins - and the two jobs of the tools above that have to see the pages |
| images, fonts, brotli, saslprep | 251,886 / 59,940 / 59,221 / 64,233 bytes | 255,000 / 60,000 / 90,000 / 90,000 | | the job that needs them, with any of the three |

Two jobs of these tools have to see the pages, and nothing in the module `edit` can: **a mark that follows the lines of the text** (a highlight, an underline, a strike-out, a phrase that is looked for) has to read the text, and **Flatten PDF to images** has to draw the pages. Such a job runs in the module that draws, which holds these tools as well; every other job of theirs never fetches it. Typing text onto a page, filling a form or flattening it costs a visitor 0.35 MB, not 1.5 MB. The page and the engine decide the same way (`needsPages`, `needs_pages`), and a job that reaches the wrong module is refused there with a sentence, not run badly.

The core module did not change at all: its file has the checksum of step 3a. A visitor who merges or rotates keeps fetching the same 0.30 MB.

### 6.2 What a tool writes is judged against the server engine, not copied from it

The two engines are not meant to give the same file. They put the same things in the same places; how a note, a highlight or the text of a field is drawn is each engine's own. The results of both engines were drawn by MuPDF and compared page by page, their words and remarks and fields listed and compared (`scripts/experiments/compare-edits.py`, `docs/14-phase-3b-verification.md`, section 5.2). Where the local engine does something else on purpose, the verification says so by name - for example: the outline of a rectangle lies inside the box that was dragged, as the editor shows it; a sticky note sits centred on the point that was clicked; a file that has nothing to flatten is left out of a batch and named, instead of being written out unchanged under a name that says it was flattened.

**The appearance of a form field** follows rules that readers apply differently, which the plan named as a risk. The engine writes an appearance for every field it fills, so that a reader that does not fill forms shows the value; it sizes text the way Acrobat and PDF.js do; and where a form says that its reader draws the fields, it draws all of them and says so in the file. A form in the XFA language only is refused with a sentence; from a form that exists twice, the XFA copy is taken out when the other is filled, because it would show the old values.

### 6.3 The eraser stays on the server until Redact PDF is local

Named in section 1. The eraser removes content; a tool that removes content has to prove that it is gone (criterion 9), and that proof is the work of step 3c. Building a weaker eraser now and a stronger one then would have meant two ways of taking text out of a page, and one of them one that could leave it readable in the file.

### 6.4 Memory: what a task holds besides its file is counted where the page knows it

A tool of this step reads a file, changes it and writes it, and takes what the tools of phase 2 take: 2.03 to 2.07 times a file of 64 MB. Two things come on top, and the estimate of the page (`src/engine/limits.ts`) now counts both from what the page knows when a task starts, instead of assuming them for every job:

- **The pictures a task places.** The editor knows the pixels of every picture it shows. A JPEG goes into the file as it is and costs its size; any other picture is unpacked - four bytes a pixel - and packed again. While this step was measured, the picture decoders of step 2b turned out to hold a picture up to five times; they were changed, and a photograph of 12 megapixels stored as PNG now takes 107 MB instead of 189, a drawing of as many pixels 52 MB instead of 160. A picture with more pixels than the device can unpack is refused before any of it is unpacked.
- **Pages that are turned into pictures.** The result of Flatten PDF to images is held until its last page is drawn, and it grows with every page: 5,000 pages of text became 610 MB. The page has opened the file for its preview and knows the number of pages; the estimate counts a quarter of a byte for every pixel of every page, and a task that cannot fit is refused or asked about before anything is drawn. Writing such a result piece by piece, so that it never has to be held, is possible and was not built in this step (section 8).

## 7. Step 3c - the delicate and the borrowed (done)

What was planned, as it stood before the step:

- **Redact PDF**: remove the text, the pictures and the drawing under each mark from what the page draws; remove what else in the file repeats it (the text of annotations, form values, document details where asked for); read the result again and compare with the marks; replace the page by its picture where the proof fails. This is criterion 9. **The eraser of Edit PDF** is the same work with a white ground instead of a black one, and becomes local with it (section 6.3).
- **Compare PDF**: the text of both documents by the reader of step 3a, their differences, and the pages drawn over each other.
- **PDF to HTML** and **TXT to PDF**: both judged against the quality bar of `docs/08-local-processing-plan.md`, section 6, when built; a tool that does not reach it is held back.
- **Compress PDF** and **Optimize PDF**: scale and re-encode the pictures of a file (with the JPEG writer of step 3a, which was built with this use in mind), pack streams, drop what is not used. "Fast web view" through qpdf compiled to WebAssembly.
- **Recognising scanned text**: Tesseract compiled to WebAssembly, fetched with its language data when a visitor first asks for it; pages drawn by the renderer of step 3a.
- **East Asian text** in fonts that are not part of a file (the gap of section 3.2): the character tables as a file of their own, fetched when a PDF needs them, and the fallback font the build already ships for watermarks.
- **Several workers for one file**: the pool of phase 2 can give page ranges of one file to several workers. Every worker holds the file, so this is a trade of memory for time; it is decided by measuring on computers with a large budget, not assumed.

The first five were built, and all six tools reached the quality bar; the record is `docs/15-phase-3c-verification.md`. **The last two were not built**, and neither were three things section 8 had set down for this step: other languages for the recognition of text, a result that is written piece by piece, and the measurement of faster drawing through SIMD instructions. Section 8 lists them as open. The decisions the step made:

### 7.1 A redaction is proven by a reader that had no part in it

The tool takes what lies under a mark out of the instructions of the page, with a reader of those instructions that is its own and keeps every byte it does not remove. It then reads every page it changed again, from the file as it will be written, **with the renderer of step 3a, which shares no code with what removed the letters**: no letter under a mark, what was searched for not found, every other letter where it was, and the page - drawn small - as before outside the marks. A page that does not pass is replaced by a picture of itself, and the result says which and why. A file in which a mark lies on text that neither can read is refused. What the proof costs is time: every changed page is drawn twice (`docs/15-phase-3c-verification.md`, sections 5.8 and 11).

The rule for a letter is the tool's own and not the server engine's: a letter goes when a mark covers its middle or a quarter of it. The server engine takes a letter that a mark touches by a tenth, and its search made every mark larger than the words it found; the local search marks exactly the letters it found.

### 7.2 The two borrowed programs are taken as their packagers built them

Tesseract and qpdf are not compiled by this project. Two npm packages provide them as WebAssembly files - `tesseract-wasm` 0.11.0 (Tesseract 5.3.0 with Leptonica, in a build with SIMD instructions and one without) and `@neslinesli93/qpdf-wasm` 0.3.1 (qpdf 12.2.0) - and what Tesseract has learned about English is the file `eng.traineddata` of the Tesseract project's `tessdata_fast`, the one the server engine uses. The build copies these files unchanged, pins each by its checksum, and writes the JavaScript sides of the two programs again without anything that could fetch, start a worker or make code from text (`scripts/vendor-helpers.mjs`). Building the programs here would have needed a C++ toolchain for WebAssembly and their sources, which could not be fetched on the computer of this step. The price: the versions are those the packagers chose, and they are older than what the projects publish.

The engine does not hold the helpers and does not know them. It draws a page and asks its surroundings for a reader of pictures; it writes a file that the worker hands to qpdf. A helper is fetched by the first job that turns out to need it.

### 7.3 Where the tools live

Five of the six tools have to see pages and are part of the module that draws them; TXT to PDF lays text out with the writer of step 3b and is part of that module. No new module: the three that run tasks stay three. The module that draws pages passed its target with the tools in it, and came back under it by building the tools for size and only the work on pixels - now a crate of its own - for speed.

### 7.4 Memory: an estimate for each kind of task, from what was measured

A web page, a comparison, a redaction, a file made smaller, text as pages, a scan that is read and a file arranged for fast web view each have a model of their own in `src/engine/limits.ts`, set from measurements on files of 64 and 128 MB. Two kinds of file are not covered and are guarded by the engine's own limit: files of text and structure, as in phase 2, and a web page made of sheets that a PDF stores far smaller than a web page can (a long fax). The recognition of text and a redaction have large fixed parts - a page as pixels with Tesseract, unpacked photographs with the proof -, which makes them tasks that ask first on the smallest phone class whatever the file (`docs/15-phase-3c-verification.md`, section 8).

## 8. Open

**Deferred by decision, unchanged**: every check on a phone, in Safari, and on the real host. The limits for phones are provisional; the tools of phase 3 need more memory for the same file than those of phase 2 where they draw pages or unpack pictures, so these limits matter more here than there. `docs/13-phase-3a-verification.md`, `docs/14-phase-3b-verification.md` and `docs/15-phase-3c-verification.md`, each in its section 8, list what each device class takes. New for the real host with step 3c: whether it compresses the language data of the text recognition, which is 4.11 MB as it is and 1.63 MB compressed (`docs/04-deployment.md`, section 8).

**Decided on 3 December 2026**, before step 3b: the five questions of this section were answered as recommended. What became of them:

1. **East Asian text in fonts that are not part of the file**: the character tables as a file of their own, fetched only by a PDF that needs them. Step 3c. **Not built.** Such text is still neither drawn nor read, the tools say so, and Redact PDF refuses a mark on it.
2. **The target of the pictures module** was raised from 250,000 to 255,000 bytes (limit 270,000, unchanged). The module is 251,886 bytes, unchanged in step 3c.
3. **Text recognition ships with English at first**; other languages as files of their own, chosen in the tool. Step 3c. **English is built; other languages are not**, and the tool says that it reads English. *Decided on 4 December 2026: English only in the first version. The languages are a list of the build now: a file and one entry add a language, a choice appears in the tool by itself, and the engine is not built for it (`docs/16-two-faults-closed.md`, section 4).*
4. **Faster drawing through SIMD instructions** is measured in step 3c and decided then. **Not measured.**
5. **The limit of 40 million pixels for one picture** stays.

**From step 3b, and what became of it:**

1. **The eraser of Edit PDF** is local since step 3c, with Redact PDF.
2. **Flatten PDF to images holds its result until the last page.** The estimate counts it and turns away a task that cannot fit (section 6.4); the tool itself does not get by with less. A result written piece by piece would: the pages of a PDF can be written one after the other. It needs a way for a tool to hand over parts of a result while it works, which the engine does not have. It was recommended for step 3c, together with Compress PDF, **and was not built**: the tools of step 3c hold their results whole as well, and their estimates count it.
3. **A watermark picture is held twice** while a task with several files runs: the tool keeps it for the next file, and the file it is working on holds a copy. The estimate counts it. It could be given away with the last file; that is a change to the core module.
4. **Pictures that are not JPEG still cost up to 10 bytes a pixel** while they are placed: unpacked, and packed again. Unpacking and packing row by row would bring that down to what the packed picture needs; it is a larger change to the decoders and was not needed for the sizes people place on pages.

**New from step 3c** (`docs/15-phase-3c-verification.md`, section 11, has the whole list):

1. **The licence texts of the two helpers are to be compared with the files of their projects** before the application is published, and the helpers are older than what their projects publish; the look-up of their known faults was made by hand.
2. **A form field or a remark that brings no picture of itself is neither drawn nor read** by the tools that see pages. Since step 3a, measured in step 3c. Recommended for the start of phase 4: give such a field its picture before a page is drawn, with the writer of step 3b. *Closed on 4 December 2026, before phase 4 (`docs/16-two-faults-closed.md`).*
3. **Merge, Organize, Split, Extract pages and Remove pages do not carry over which layers a file hides.** Since phase 2, found in step 3c. Recommended for the start of phase 4; it changes the core module. *Closed on 4 December 2026, before phase 4, with the core at 298,771 bytes of its 300,000 (`docs/16-two-faults-closed.md`).*
4. **A redaction is slow where it changes many pages or pages with large photographs**, because every changed page is drawn twice for its proof. Sharing what the two drawings need was not tried.
5. **Compress PDF does not cut fonts down, and leaves pictures in print colours and of one bit a pixel as they are**; one worker works on a file.
6. **The language data of the text recognition could be shipped compressed** and unpacked in the worker, so that its size on the wire does not depend on the host. To be decided with the real host.

Without an answer the recommendations are followed.
