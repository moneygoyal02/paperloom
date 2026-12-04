# Phase 3, step 3b - writing onto pages in the browser, and its desktop verification

Status: built and verified on 3 December 2026, on desktop browsers, as decided for phase 2 and kept for phase 3 (`docs/12-phase-3-plan.md`). This page is the record of step 3b: what was built, what was run, what was measured, what was found on the way, and what is still open. Every figure here is a result of the code that ships - the engine in `local-engine/`, its WebAssembly build in `public/engine/`, the application in `src/` - on one computer. Nothing on this page is a prototype figure, and nothing that was not checked is presented as passed: phones, Safari and a real host are **deferred**, and section 11 says exactly what that leaves open.

The plan of phase 3 with its acceptance criteria is `docs/12-phase-3-plan.md`; its section 6 holds the decisions of this step. The step before this one, with its own verification, is `docs/13-phase-3a-verification.md`.

## 1. The acceptance criteria

The criteria of the plan (`docs/12-phase-3-plan.md`, section 5), each with what was found.

| Criterion | Result | Evidence |
| --- | --- | --- |
| 1. Scope | **Met, with the one exception the plan names.** | The eight tools of the editor - Edit PDF, Add text, Add images, Add shapes, Add signatures, Highlight text, Draw on PDF, Add annotations -, Fill PDF forms and Flatten PDF run in the browser. 29 of the 46 tools are local; the other 17 use the server as before. The static build holds exactly these 29 tool pages - checked by the build itself and, in every browser, by a step of the verification that reads the pages. The exception is **the eraser of Edit PDF**, which takes content out of a page and comes with Redact PDF in step 3c. It is kept apart at every level: a build with a server offers it, says as soon as a mark of the eraser is on a page that this task uses the server, and uploads the file only when the task starts (two checks of the browser test); a static build does not have it in its toolbar (a build check and a step of the verification in every browser); and the engine refuses a job that holds such a mark with a sentence instead of running anything (a case of the reference) |
| 2. Function | **Met. One assertion of the existing tests was widened, and one test was split in two; both are named in section 5.10.** | The existing engine tests pass against the Rust engine: 352 of 352, with 322 jobs in 225 tests run by its native program - 75 jobs more than in step 3a, 73 of them jobs of the ten tools. The WebAssembly build gives the reference for all 253 cases in Node and in each of the five browsers (section 5.1) |
| 3. Drawing | Unchanged since step 3a. | The renderer and its version did not change. What the tools of this step put on a page is judged by criterion 5 and by the comparison of section 5.2 |
| 4. Text | Unchanged since step 3a. | The marks of this step that follow text use the text reader of step 3a |
| 5. Workflows | **Met.** | The browser test passes with the 29 tools on the local path, at three screen sizes: 87 of 87 checks (section 6). Each tool is used from choosing files to reading the result in 45 runs, 16 of them new, in the browser test and again in each of the five browsers. A result is looked at with programs that had no part in making it: qpdf's check and MuPDF without repair; the words and remarks and fields MuPDF finds in it; and its pages drawn by MuPDF and compared with the pages of the file it was made from, which have to differ where something was put and nowhere else (section 5.8). What the ten tools write was also compared, job by job and page by page, with what the server engine writes for the same jobs (section 5.2) |
| 6. No transmission, and the policy | **Met on desktop browsers.** | While all 29 tools are used, three records of every request hold nothing but GET requests for files of the build; none of 72 markers put into the files and typed into the tools occurs in any address, header or body; nothing reaches another origin; the browser keeps nothing afterwards; no page reports a violation of the policy. The control on a tool that uses the server reports the upload and finds the markers in it (section 5.9) |
| 7. Loading | **Met.** | Every module is within its target. The tools of this step have a module of their own, `edit`, of 0.349 MB compressed (target 0.36, limit 0.396); the core is the file of step 3a, byte for byte (0.297 MB); the module that draws grew to 1.48 MB (target 1.6), because it holds these tools as well; the pictures module is 251,886 bytes against its target of 255,000. In every browser a job fetches exactly one of the three modules that run tasks, and the right one, and no engine file is fetched before a task needs it (section 5.4) |
| 8. Memory | **Met, with the exceptions the plan names.** | Of 66 jobs measured in Node, none that the estimate covers took more than its estimate; in the five browsers the nine covered jobs of this step took between 8 % and 82 % of theirs. Eight jobs are not covered, by design: six on files of text and structure, as in phase 2; a drawing whose pixels the estimate was not told; and one sheet of A0. Three of the eight took more than the page had estimated. They are guarded by the engine's own limit, by the limit on the pixels of a picture, and by the engine's look at a page before it draws it. At the limit the engine answers and stays usable, and the page works on (sections 5.5 and 8) |
| 9. Redaction | Not part of this step. | Step 3c, together with the eraser of Edit PDF |
| 10. Devices | **Desktop part completed. Phones and Safari deferred.** | Chrome, Edge, Brave and Firefox on the development computer pass every step; so does the WebKit build for Windows, recorded as that and not as Safari. No phone and no Safari was used; the limits for phones stay provisional (sections 8 and 11) |
| 11. Nothing else broke | **Met.** | Type check and lint are clean. The server's engine tests pass (352), the HTTP tests pass for all 46 tools on the server path (136 of 136), the browser test passes (87 of 87), and the development and the production server run (section 6) |
| 12. Dependencies | **Met.** | No package from another author was added: 113 Rust packages are compiled into the seven modules, the same 113 as in step 3a, each listed with its licence, per module. The advisory database knows nothing about any of the 148 packages of the lock file in the version used; `npm audit` reports nothing (section 9) |
| 13. Texts and documentation | **Met.** | Every tool page says where its files are processed - 29 "on this device", 17 "on the server of this build" - and a browser test reads all 46. What a tool cannot do yet is said in the tool: the hint of the eraser says that it still uses the server, a static build does not show it, and the results carry notes - for annotations that could not be made part of a page, for a file that had nothing to flatten, for a form with fields that a script works out. The documents: the plan (`docs/12`), this page, architecture (`docs/02`, section 9), testing (`docs/05`), features and limitations (`docs/06`), the phase log (`docs/07`), the local-processing plan (`docs/08`, section 9), deployment (`docs/04`) and the README |
| 14. Untouched | **Met.** | The tag `v1-server` still names commit `2b74c8d`, and the archive `paperloom-v1-server.zip` has the size and the SHA-256 it had before the step (section 10) |

## 2. What step 3b built

- **A writer in the engine** (`local-engine/crates/edit`, about 4,100 lines with 41 tests of its own). It reads what the editor placed (`elements.rs`) and writes it: text in the fonts every reader brings and - for other scripts - in the fonts of step 2b, cut down to the letters used, several faces in one job (`letters.rs`, `paint.rs`); pictures, a JPEG as it is and any other through the pictures module, turned the way the camera held it, see-through where asked, stored once however often they are shown (`place.rs`); rectangles, ellipses, lines, arrows and freehand drawing; the remarks of Add annotations - notes, typed comments, shapes, drawings, marks - as annotations with a picture of themselves, so that every reader shows them the same way (`annotations.rs`); marks that follow the lines of the text, and every occurrence of a phrase (`marks.rs`).
- **Forms** (`forms.rs`): the fields of a form as the page needs them to show them - kind, place, choices, value, limits; setting values; and writing the picture of a text field, a field in cells, a drop-down, a list, a check box and a radio button, in the font and size the field asks for.
- **Flatten** (`bake.rs`): annotations and fields drawn into their pages and taken away as annotations and fields. The choice that turns every page into a picture is in the module that draws (`local-engine/crates/render/src/flatten_images.rs`).
- **Two things the module that draws does for these tools** (`local-engine/crates/render`): it reads the lines of a page with their places for the marks (`marks.rs`, over the text reader of step 3a), and it turns pages into pictures for Flatten PDF.
- **A seventh module**, `edit`, built from `local-engine/crates/wasm-edit`. Like the module that draws it holds the core. A job fetches exactly one of three modules - `core`, `edit` or `render` - and the page and the engine decide which in the same way (`engineKindOf` and `needsPages` in `src/engine/protocol.ts`, `needs_pages` in the engine).
- **Ten tools on the device**, and the question a page asks about a form - which fields it has - answered on the device too.
- **The page side** (`src/engine`, `src/components/tool`): pictures that the editor places stay on the device and go to the engine as the files they are; a signature that was drawn travels inside its element and is taken out of it by the worker; the estimate of a task counts the pictures it places, with their pixels, and the pages it turns into pictures (`limits.ts`), and the memory line next to the options says what makes a task large; a picture with more pixels than the device can unpack is refused before any of it is unpacked.
- **The picture decoders of step 2b, changed** (`local-engine/crates/images`): they held a picture up to five and a half times while it was unpacked and packed again; now they hold it about twice (section 5.5).
- **The eraser of Edit PDF stays on the server** in a build that has one, and is not in the toolbar of a static build (section 1, and `docs/12-phase-3-plan.md`, section 6.3).
- **The static build** holds 29 tool pages (37 pages in all, 523 files with the samples of the engine check).
- **Tests**: the reference grew from 179 to 253 cases and from 39 to 43 sample files; the engine check page checks what the seventh module fetches and when, times eight jobs of this step and measures the memory of ten; `tests/ui/local-tools.mjs` grew from 29 to 45 runs; the desktop verification from 34 to 35 steps. The comparison with the server engine is a script of the repository (`scripts/experiments/compare-edits.py`).

## 3. What was run

### 3.1 Computer and browsers

One computer: Windows 11 Pro (10.0.26340), 12th Gen Intel(R) Core(TM) i5-12500H, 16 logical processors, 31.7 GB of memory, Node v22.14.0. All browsers ran without a window (headless), each with a profile of its own in a temporary folder.

| Browser | Version | Engine | `deviceMemory` | `hardwareConcurrency` | Device class the page used |
| --- | --- | --- | --- | --- | --- |
| Google Chrome | Chrome/139.0.7258.139 | Chromium (Blink, V8) | 8 GB | 16 | Computer, large: 2,048 MB, 4 workers |
| Microsoft Edge | Edg/159.0.4402.36 | Chromium (Blink, V8) | 32 GB | 16 | Computer, large: 2,048 MB, 4 workers |
| Brave | Chrome/158.0.8127.92 | Chromium (Blink, V8) | 32 GB | 5 | Computer, large: 2,048 MB, 2 workers |
| Mozilla Firefox (portable copy for tests) | firefox/161.0 | Gecko (SpiderMonkey) | not reported | 16 | Computer, medium (assumed): 1,024 MB, 2 workers |
| WebKit for Windows (Playwright build) - NOT Safari | WebKit 27.2 (Playwright build for Windows) | WebKit (JavaScriptCore) | not reported | 8 | Computer, medium (assumed): 1,024 MB, 2 workers |

The WebKit build for Windows is the one Playwright provides. **It is not Safari**: no Apple memory limits, no iOS, another network and graphics stack. A failure there would have been a warning about Safari; its pass proves nothing about Safari. Brave reports other values about the device from run to run - 32 GB and 5 processors in the run recorded here, 4 GB and 12 in step 3a - and the page puts it in the class that fits what it reports. Firefox and WebKit report no memory, so the page puts them in the medium class.

The tools are used in a window of 1280 by 720 pixels in every browser, which is the layout of a computer. Until this step the window was whatever each driver takes by itself, and that was not the same everywhere (section 7).

### 3.2 Test files

- **The reference** (`tests/engine/reference/`): 43 sample files, 22.6 MB, and what the engine makes of 253 cases. Four samples are new, put together by hand, object by object, because no program at hand writes them (`scripts/make-edit-samples.py`): a form with every kind of field - names in several parts, a field in cells, a field of several lines, a password, a limit on the length, check boxes and radio buttons with states of their own, a drop-down that stores other words than it shows, one that also takes typed text, a list, a field that cannot be changed, one that two pages show, one that is turned, one on a turned page, a place for a signature and a button; a form whose fields have no pictures of themselves and ask their reader to draw them, and which exists a second time in another form language (XFA); a form in that language only; and a page of annotations that say what they are and bring no picture, with a hidden one, the window of a note, an attached file and a link. None is a real document.
- **The comparison with the server engine** (`scripts/experiments/compare-edits.py`): the 39 cases of the reference for the ten tools that give files, on the sample files of the reference; 710 pages.
- **Large files** (`scripts/make-large-render-samples.py`, written to `tests/.tmp/large-render`, not stored): those of step 3a - an album of 26 photographs of 12 megapixels (64 MB), a scan of 38 sheets (64 MB), one sheet of A0, 5,000 pages of text (3.2 MB) - and new: the album after a review, with 130 remarks of five kinds and a form of 52 fields on it (64 MB); one photograph of 4000 by 3000 pixels as a camera stores it (JPEG, 2.5 MB) and as programs do that keep every pixel (PNG, 17.6 MB; WebP, 1.1 MB; PNG that fades out to one side, 20.3 MB); a drawing of as many pixels in few colours, whose file of 0.05 MB says nothing about its pixels; and a screenshot of 3840 by 2160 pixels (0.03 MB). The files of 64 and 128 MB of step 2b, whose pages show pictures that are never looked at, serve where the pages are not looked at.
- **Marked files** for the walk through the tools (`tests/ui/make_local_files.py --markers`): PDF files and pictures whose names, text, details and passwords carry unique random strings; with what the walk types into the tools - onto pages, into a sticky note and a comment, into the fields of a form - there are 72 markers.

### 3.3 The cases

What each task of this step was run with. "Jobs of the existing tests" counts the jobs that the server engine's test suite sent to the native Rust engine instead of the Python engine.

| Task | Cases of the reference | of which must be refused | Jobs of the existing tests | Runs in a browser, from files to result |
| --- | ---: | ---: | ---: | --- |
| Edit PDF `edit-pdf` | 3 | 1 | 6 | text, a picture, a shape, a drawing, a highlight and a note in one task |
| Add text `add-text` | 9 | 5 | 13 | typed where the page was clicked, and today's date on another page; Cyrillic and Greek letters bring a font with them |
| Add images `add-images` | 6 | 4 | 3 | a PNG on one page and a JPEG on another; a large picture is refused on a small device and a small one in its place runs; a picture that is large for the device is asked about first |
| Add shapes `add-shapes` | 4 | 3 | 6 | a rectangle, an ellipse, a line and an arrow, drawn by dragging |
| Add signatures `add-signatures` | 4 | 3 | 1 | drawn in the dialog, placed on the page, with the date beside it |
| Highlight text `highlight-text` | 10 | 2 | 10 | every occurrence of a phrase, and a line that was dragged over |
| Draw on PDF `draw-on-pdf` | 2 | 1 | 7 | two strokes of the pen |
| Add annotations `add-annotations` | 6 | 1 | 6 | a sticky note, a typed comment, a rectangle and an arrow, as remarks a reader lists |
| Fill PDF forms `fill-pdf-forms` | 13 | 6 | 10 | the fields are read on the device, filled in, and stay fields; filled in and locked, the answers are part of the page |
| Flatten PDF `flatten-pdf` | 11 | 3 | 11 | the remarks of one file and the form of another become part of their pages; every page becomes a picture of itself; 600 pages as pictures are judged by their number before anything is drawn |
| The fields of a form, asked by the page `form-fields` | 6 | 1 | 2 | part of the runs of Fill PDF forms |
| **New in this step** | **74** | **30** | **75** | **16 runs** |
| The 19 tools of the earlier steps and the questions about a file | 179 | 52 | 247 | 29 runs, as in step 3a |
| **Together** | **253** | **82** | **322** | **45 runs** |

No case of step 3a is gone, and three of them give other bytes than they did (section 5.1). What the 74 new cases cover: every kind of element the editor places, alone and together; text on turned pages, in each of the twelve faces, in Cyrillic, Greek and Chinese beside Latin; pictures of four kinds - a photograph the camera stored sideways, shown twice and once half see-through, a PNG with a see-through ground, a WebP, the first frame of a GIF - and a JPEG that goes into the file as it is; shapes and a drawing by hand; a signature that was drawn, with a date; marks under boxes that were dragged, every occurrence of a phrase, a phrase in other scripts, on turned lines and turned pages, in two columns, in 600 pages, made part of the page, and in protected files; the remarks of a reviewer, with marks on the text, in other alphabets, made part of the page, on turned pages; a form filled in completely, filled and locked, with every kind of field, with nothing (unticking, choosing nothing and emptying a field are values too), in other alphabets, and one whose fields the reader draws; flattening remarks, a form, several files of which one has nothing to flatten, annotations without pictures, and pages into pictures - with remarks and fields on them, and of a protected file; the fields of a form as the page asks for them. And the refusals: the eraser; nothing placed; a page that is not there; an element the tool does not take; a place that is not a number; a missing password; a file that is not a picture, a damaged picture, a picture that was not given, an element without one; shapes too small to be seen, a colour that is none; a drawing without a line; a signature that is no picture, one that is cut short, one of another kind; a phrase that is not there, and a scan, which has no text to mark; a note without text; a value that is not one of the choices, one longer than its field allows, a field that is not there, no values at all, a file without a form, a form in the other language; a reviewed file whose form is asked for and has none, a file with nothing to flatten, and nothing chosen to flatten.

## 4. How it was checked

| Level | How | What it shows |
| --- | --- | --- |
| The engine, native | Rust unit tests (`cargo test --workspace` in `local-engine/`) | The parts work by themselves: reading the elements, the instructions that are written for text, shapes and pictures, the pictures of annotations and of fields, finding a phrase in the lines of a page, flattening, and the picture decoders against their own files |
| The engine against the server engine | `scripts/experiments/compare-edits.py`, `compare-form-fields.py`: the native engine and the server engine on the same jobs, their results drawn and read by MuPDF | What the engine puts on a page is what the server engine puts there, in the same place; where it is not, the difference is known by name |
| The engine against the tests of the server engine | `PAPERLOOM_ENGINE=rust npm run test:engine`: the 29 tools run through the native program of the Rust engine, everything else through the Python engine | The local tools do what the server tools do, by the tests that defined it |
| The WebAssembly build without a browser | `npm run test:local`: the job code of the browser worker in Node, with the modules that ship | The browser build gives the reference; which module a job fetches; pictures that travel inside a job; limits, failures, the registry |
| The WebAssembly build in browsers | `/engine-check` of the static build, driven by `scripts/verify-desktop.mjs` | The same in each browser, plus loading, timings, memory, the closed ways out, what is left behind |
| The tools as a visitor uses them | The walk of `tests/ui/local-tools.mjs`: in the browser test (build with a server) and in the verification (static build, five browsers, marked files, three records) | The pages work end to end - clicking, typing and dragging on a page included -, and nothing of a file leaves the page |
| Memory and time of large jobs | `node scripts/measure-engine-memory.mjs --step 3b`: 66 jobs, each in a process of its own | What a job takes, against what the page estimates before it starts |
| The rest of the application | `npm run test:engine`, `npm run test:api`, `npm run test:ui`, type check, lint | Nothing else broke |

A status code or a green tick is not taken as proof anywhere. A result is parsed strictly by qpdf and opened by MuPDF without repair; the words, the annotations and the fields MuPDF finds in it are compared with what was put there; and its pages are drawn and compared with the pages of the file it was made from: inside the regions where something was placed a given share of the pixels has to have changed, and outside them at most 0.2 % may have (`tests/ui/check_pdf.py`, `engine/tests/conftest.py`). MuPDF is a development tool here: it is not part of the application, and nothing of it is copied.

## 5. Results

### 5.1 The same files everywhere

The reference holds what the engine makes of 253 cases: 171 that give files or answers and 82 that must be refused with a given code. For results that are PDF or text files, the files of the reference are those of the native build, and the WebAssembly build has to give the same bytes (compared by SHA-256). For the 21 cases whose results are pictures - the 18 of step 3a, and three of Flatten PDF with the choice that turns pages into pictures - they are the files of the WebAssembly build as it ships (`docs/12-phase-3-plan.md`, section 3.6), and every browser has to reproduce them byte for byte.

| Where | The cases | All checks of the engine check page | Steps of the verification |
| --- | --- | --- | --- |
| Node (`npm run test:local`) | 253 of 253 |  |  |
| Google Chrome | 253 of 253 | 448 pass, 0 fail, 19 for information | 35 of 35 pass |
| Microsoft Edge | 253 of 253 | 448 pass, 0 fail, 19 for information | 35 of 35 pass |
| Brave | 253 of 253 | 448 pass, 0 fail, 19 for information | 35 of 35 pass |
| Mozilla Firefox (portable copy for tests) | 253 of 253 | 448 pass, 0 fail, 19 for information | 35 of 35 pass |
| WebKit for Windows (Playwright build) - NOT Safari | 253 of 253 | 448 pass, 0 fail, 19 for information | 34 of 35 pass, 1 cannot be run there |

The one step that cannot be run in the WebKit build is ending the page's process from outside, which its driver does not offer; the note such an end leaves behind is checked there by writing it. `npm run check:reference` runs the native build over all cases again and says "unchanged" when it still gives what the reference records; it did, at the end of the step.

**Pages turned into pictures.** The three new cases give four PDF files whose pages are pictures. When the reference is made they are compared with the native build's files like the pictures of step 3a: all four are the native build's files byte for byte - the pages are pages of text, and for those the two builds draw the same pixels. The 51 pictures of step 3a compare as they did there: 33 of them are the native build's files, the others differ by at most 12 of 255 in a pixel and 0.26 on average.

**Three results of step 3a have other bytes than they had**: a PDF made of a PNG, a WebP, a GIF and a TIFF (27 bytes smaller), three pictures as a PDF each (35 bytes smaller) and a PNG picture as a watermark (35 bytes smaller). The picture decoders hand the pixels of a picture to the compression in other pieces than before (section 5.5), and the compression library chooses a little differently for the same pixels in other pieces. The twelve pictures in the three results that are not JPEG files were read back with MuPDF and compared with the files they were made from, read by Pillow: the same, pixel for pixel. The other 176 cases of step 3a give the bytes they gave.

### 5.2 What the tools write, compared with the server engine

The two engines are not meant to give the same file (`docs/12-phase-3-plan.md`, section 6.2). They are meant to put the same things in the same places. `scripts/experiments/compare-edits.py` runs the 39 cases of the ten tools that give files through both engines - the local one as its native program, the server one as the tests call it - and looks at every page of every result with MuPDF: drawn at 72 dots per inch and compared pixel by pixel, the words on it, the annotations that are left by kind, the fields of a form with what they hold, and the number of pictures. A pixel "differs clearly" when it differs by more than 64 of 255 in a colour - not an edge that was drawn a shade lighter. The whole record is `docs/verification/phase-3b/edits-vs-server-engine.json`.

| | |
| --- | ---: |
| Jobs that both engines ran to a result | 39 of 39 |
| Pages drawn from both results | 710 |
| Pages without a pixel that differs clearly | 667 |
| Pages where up to 0.05 % of the pixels differ clearly | 12 |
| Pages where up to 0.5 % do | 22 |
| Pages where up to 2 % do | 7 |
| Pages where more do (3.4 %) | 2 |
| Pages with the same words | 705 |
| Pages with the same annotations left | 709 |
| Pages with the same number of pictures | 710 |

Every page above 0.05 % was looked at, both results side by side (`--pictures` writes them). What differs, by name - none of it is a thing that is missing or in another place:

- **A photograph that the camera stored sideways** (the two pages with 3.4 %). The local engine turns it the way the camera held it, which is how the editor shows it and how every browser shows such a file. The server engine places it as it is stored: lying, and stretched into the frame of the upright picture. The frame is the same in both results, to a tenth of a point.
- **The outline of a rectangle or an ellipse** that becomes part of the page lies inside the box that was dragged, as the editor draws it. The server engine centres the line on the edge of the box, so its shape is wider and higher by one line width.
- **A sticky note** sits centred on the point that was clicked, where the editor shows it; the server engine puts its upper left corner there. The two engines draw another small picture for it.
- **The tip of an arrow** is as large as the editor draws it; MuPDF's is about twice that.
- **A highlight** is a plain rectangle over each line; MuPDF rounds its ends. **A wavy underline** in a file that brings no picture for it is drawn as a straight one.
- **Text in Cyrillic, Greek or Chinese** is set in Noto Sans and Droid Sans Fallback in the style that was asked for - bold, italic, both; the server engine sets a bold italic line in a serif face of its own.
- **The text of a form field** is set in the font the field asks for (a field that asks for Times in bold or italic gets it; the server engine sets everything in Helvetica), and - where a field leaves the size to the reader - in the size Acrobat and PDF.js choose, from the height of the field and so that the text fits its width. MuPDF fills the height, so its text is about a third larger.
- **A password field** shows one asterisk for every character. The server engine writes the password itself onto the page, readable.
- **Check boxes and radio buttons** keep the pictures their form brings for "on" and "off", and only change state. The server engine replaces them with marks of its own and leaves a button that is off without any picture: on the sample, the boxes of the two sizes that are not chosen disappear.
- **A drop-down that stores other words than it shows** (it shows "Blue" and stores "b") gets the stored word as its value and shows the other, as the format says. The server engine stores the word that is shown, and where such a field already holds a value it shows the stored one ("g" for "Green", "pro" for "Professional").
- **A list** shows the entry that is chosen, marked; the server engine shows the top of the list, where the chosen entry may not be.
- **An emptied drop-down or list is empty.** Given nothing for such a field, the server engine leaves the value it had.
- **An annotation that brings no picture of itself** is made part of the page where its look follows from what it says - a mark on text, a rectangle, an ellipse, a line or an arrow, a drawing by hand. One of another kind - a stamp, a note - whose look is the reader's choice is left as an annotation, and the result says how many were; MuPDF draws its own stamp and its own note and makes them part of the page. **An attached file** stays an annotation in the local result, because a page cannot hold a file; in the server's result the annotation is gone.
- **A file with nothing to flatten** is left out of a task with several files and named in a note, as Unlock PDF does with a file that needs no unlocking. The server engine writes it out unchanged under a name that says it was flattened.
- **Pages turned into pictures** differ by up to 0.09 % of their pixels: the two renderers do not draw the same edges (`docs/13-phase-3a-verification.md`, section 5.2).

Two differences are in what a result reports, not in what a page shows. The number of matches of a phrase is the number of stretches of text that were marked, and MuPDF cuts a line into more stretches than the engine does: 5 against 10 in a text of several scripts, 6 against 18 in two columns; the pages of both results are the same, pixel for pixel. And a picture that is shown several times, or see-through, is stored once in the local result; the server engine stores it again for every strength of see-through.

**One difference is a gap of the local engine**, found by this comparison and not closed in this step. A field that holds nothing and brings no picture of itself - an empty text field, a button - in a form that does not ask its reader to draw the fields, leaves nothing on a flattened page: not the frame or the ground, and for a button not the words on it, that the description of the field asks for and a reader draws while it is a field. The server engine draws them, and for an empty place for a signature a flag of MuPDF's own ("SIGN"). The form that shows it was put together by hand for this step; a form that brings a picture for every field, as the common programs write them, or that asks its reader to draw the fields, is flattened with its frames. It is listed in section 11.

**The fields of a form, as a page is told about them** (`scripts/experiments/compare-form-fields.py`, `docs/verification/phase-3b/form-fields-vs-server-engine.json`): for the four form samples and a file without a form, both engines name the same 34 fields in the same order, and of 363 values - kind, place on the page, choices, value, limits - 360 are the same. The three that differ are in the form that leaves drawing to its reader: the size of the text of two fields, which the local engine reads from the field (11) and MuPDF gives as 0; and the name of the state in which a check box without pictures is on.

### 5.3 The one thing that is not local: the eraser

The eraser of Edit PDF takes what lies under a mark out of the page for good. That is the work of Redact PDF, which has to prove that what it took out is gone (`docs/12-phase-3-plan.md`, sections 6.3 and 7), and it becomes local with that tool. Until then it is kept apart at every level, and each level has a check:

| Where | What happens | Checked by |
| --- | --- | --- |
| The registry of the tools | `needsServer("edit-pdf", options)` is true when an element of the task is a mark of the eraser, and false for every other task of the eight tools | `tests/engine/registry.test.ts` |
| A build with a server | The eraser is in the toolbar; its hint says that it still uses the server. As soon as a mark of it is on a page, the page says that this task uses the server, and the file and the pictures that were placed are uploaded when the task starts, not before. Taking the mark away brings the task back to the device | two checks of the browser test |
| A static build | The eraser is not in the toolbar, the description of the tool does not speak of erasing, and the answer to "Can I change text that is already in the PDF?" says that taking text out of a page is not part of this version, and that a shape put over text hides nothing | the build's own check of its pages (`scripts/harden-static.ts`); a step of the verification in each of the five browsers |
| The engine | A job of Edit PDF with such a mark is refused with `INVALID_OPTIONS`, "Erasing content is not part of this version yet.", before any file is read | a case of the reference; a unit test of the engine |
| The existing tests | The one test of the server engine that uses the eraser stays with the server engine; the same job without the eraser runs through both engines (section 5.10) | `engine/tests/conftest.py`, `test_edit.py` |

### 5.4 Size of the modules, and loading

| Module | Bytes | gzip | Brotli, highest setting | Target | Limit | Fetched by |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `core` | 923,430 | 379,736 | **297,323** | 300,000 | 330,000 | the first task of one of the 16 tools of phase 2, and Crop PDF by frame or fixed margins |
| `edit` | 1,087,244 | 448,701 | **349,425** | 360,000 | 396,000 | the first task of one of the eight tools of the editor, of Fill PDF forms or of Flatten PDF, and the question about the fields of a form - instead of the core, which it holds |
| `render` | 5,339,238 | 2,000,438 | **1,476,919** | 1,600,000 | 1,760,000 | the first task that has to see the pages: PDF to JPG, PDF to PNG, PDF to TXT, Crop PDF with automatic margins - and, of the tools of this step, a mark that follows the text, a phrase that is looked for, and Flatten PDF to pictures. It holds the core and the tools of `edit` |
| `images` | 911,120 | 324,986 | **251,886** | 255,000 | 270,000 | the first picture that is not a JPEG - as a page of a PDF, as a watermark, or placed on a page |
| `fonts` | 153,758 | 69,226 | **59,940** | 60,000 | 80,000 | the first text outside the Latin alphabet, together with a font file |
| `brotli` | 207,151 | 96,819 | **59,221** | 90,000 | 110,000 | the first file whose streams are compressed with Brotli and have to be read |
| `saslprep` | 167,986 | 84,031 | **64,233** | 90,000 | 110,000 | the first password beyond plain letters, digits and signs |

**The core is the file of step 3a**: `core-839364cc39a98c5e.wasm`, the same 923,430 bytes with the same checksum. Nothing was added to it; a visitor who merges or rotates fetches what was fetched before. The tools of this step are 52 kB of compressed code on top of the core, which had 2.7 kB left to its target - hence a module of their own (`docs/12-phase-3-plan.md`, section 6.1). The module that draws grew from 1,422,221 to 1,476,919 bytes, because the two jobs of these tools that have to see the pages run there. The pictures module grew by 1,724 bytes to 251,886, through the change of its decoders, and is within the target that was raised to 255,000 before this step (`docs/12-phase-3-plan.md`, section 8). The fonts, Brotli and password modules and the five font files are the files of step 3a.

What a browser fetched, as the check page saw it (the times include fetching from the same computer, so no download time):

| Browser | The module of the tools that put something on pages, fetched by a worker that already held the core: bytes received | Fetching and compiling it | The module that draws, fetched by the same worker afterwards: bytes received | Fetching and compiling it | The first of the two again, in a worker of its own: fetching and compiling | The whole first task there (a reviewer's remarks on three pages) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Chrome | 393,787 | 205 ms | 1,672,944 | 1324 ms | 17 ms | 30 ms |
| Edge | 393,787 | 22 ms | 1,672,944 | 79 ms | 18 ms | 29 ms |
| Brave | 393,787 | 25 ms | 1,672,944 | 80 ms | 20 ms | 34 ms |
| Firefox | 393,787 | 174 ms | 1,672,944 | 1277 ms | 20 ms | 31 ms |
| WebKit (Windows) | 393,787 | 192 ms | 1,672,944 | 1265 ms | 18 ms | 53 ms |

The test server compresses a file when it is first asked for, as hosts do (Brotli setting 9): the module of this step went over the network in 393,787 bytes, against 349,425 at the highest setting; the module that draws in 1,672,944 against 1,476,919; the core in 331,589 against 297,323. What a visitor really downloads is decided by the host and is to be read off when the real host is checked. Chrome, Firefox and WebKit each ran against a server that had just been started, and their times include the server compressing 1 MB and 5 MB for the first time; Edge and Brave came after Chrome. In the last two columns the browsers answered from their own store - the module had been fetched a minute earlier.

In every browser the page passes these checks, in addition to those of step 3a: after 18 tasks of the tools of phase 2 the worker holds the core and its four helpers and neither of the two larger modules; the first task that puts something on pages fetches the module of those tools and only that; a drawn signature, filling a form, flattening and the question about a form fetch nothing after that, and none of them needed the module that draws; the first task that has to see the pages fetches that module and only that; reading text, finding white margins, marking a phrase, turning pages into pictures and cropping by fixed margins fetch nothing after that; the worker ends with all seven modules, each fetched once, after 25 tasks; a worker whose first task puts something on pages fetches that module and not the core, and there the first mark that follows the text fetches the module that draws, and still not the core; the page itself never fetches an engine module.

In the walk through the tools the same is judged from the records of the requests, for every run: 20 runs fetched the core, 12 the module of this step, 9 the module that draws - among them Highlight text, Flatten PDF to pictures, and Edit PDF with a mark on a line of text -, 4 no module at all because no task was started, and none fetched two of the three.

A job that reaches a module which cannot do it is refused there and not run badly: the module of this step answers a mark that follows the text, and Flatten PDF to pictures, with `UNSUPPORTED_ON_DEVICE` and a sentence (unit tests of the engine; `tests/engine/conformance.test.ts` holds that the page never sends such a job there).

### 5.5 Memory

Two numbers are kept apart, as before. "Counted peak" is what the engine's allocator counted at most. "Memory" is the size of the WebAssembly memory after the job - what the device really gave, holes included; it never shrinks, so every measurement runs in a worker of its own, and where a job uses two modules it is the sum of both. The estimate is what `src/engine/limits.ts` predicts before a task starts from the tool, its options, the sizes of the files, and - new in this step - from what the page knows besides: the pictures a task places, with their pixels, and the number of pages of a file. Megabytes are millions of bytes.

**In the five browsers** (the engine check page):

| Job | Estimate | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Text typed on a page of a file of 64 MB (67.1 MB) | 167.8 MB | 136.6 MB | 137 MB | 136.6 MB | 136.6 MB | 136.6 MB |
| Text, a rectangle and a drawing on a picture file (8 MB) | 34.9 MB | 18.7 MB | 19.3 MB | 18.7 MB | 17.4 MB | 18.5 MB |
| A PNG picture on each page of a scan (12 MB) | 44 MB | 28.8 MB | 28.7 MB | 28.8 MB | 27.5 MB | 28.6 MB |
| A note and a typed comment on each page of a picture file (8 MB) | 34.9 MB | 18.7 MB | 18.7 MB | 18.8 MB | 17.4 MB | 18.5 MB |
| A phrase highlighted wherever it stands in 600 pages of text (0.5 MB) | 17.9 MB - **not covered** | 11.6 MB | 11.6 MB | 11.6 MB | 11.6 MB | 11.6 MB |
| A line of text underlined in a file of three pages | 16.8 MB | 2.2 MB | 2.2 MB | 2.2 MB | 2.2 MB | 2.2 MB |
| A form with every kind of field filled in and locked | 16.8 MB | 1.4 MB | 1.4 MB | 1.4 MB | 1.4 MB | 1.4 MB |
| The remarks of one file and the form of another made part of their pages | 16.8 MB | 1.4 MB | 1.4 MB | 1.4 MB | 1.4 MB | 1.4 MB |
| A picture file (8 MB) flattened to pictures at 200 dots per inch | 107.5 MB | 47.9 MB | 48 MB | 46.7 MB | 46.7 MB | 47.8 MB |
| 600 pages of text flattened to pictures at 96 dots per inch (0.5 MB) | 209.9 MB | 46 MB | 46 MB | 46 MB | 46 MB | 46 MB |

The figures agree between the browsers to within 1.9 MB, and with those measured in Node: they are a property of the engine, not of the browser.

**In Node** (`node scripts/measure-engine-memory.mjs --step 3b`: 66 jobs, each in a process of its own - those of this step, and those of the earlier steps that the change of the picture decoders touches; the whole table is `docs/verification/phase-3b/engine-memory-node.json`). First the tools on files without anything placed that has to be unpacked. The files of 64 and 128 MB are those of step 2b (67.1 and 134.3 MB): 32 pages with pictures that these tools never look at.

| Job | File | Result | Memory taken | Estimate of the page | Time |
| --- | ---: | ---: | ---: | ---: | ---: |
| Text, shapes and a drawing on a report of three pages | 0.0 MB | 0.0 MB | 1.7 MB | 17 MB | 0.1 s |
| A line of text on each of 600 pages | 0.5 MB | 0.3 MB | 4.7 MB | 18 MB - **not covered** | 0.1 s |
| A rectangle on each of 600 pages | 0.5 MB | 0.2 MB | 4.8 MB | 18 MB - **not covered** | 0.1 s |
| A phrase highlighted wherever it stands in 600 pages | 0.5 MB | 0.4 MB | 11.6 MB | 18 MB - **not covered** | 0.7 s |
| A mark under a dragged box on each of 600 pages | 0.5 MB | 0.3 MB | 10.8 MB | 18 MB - **not covered** | 0.7 s |
| A drawing on each of 3 scanned sheets | 11.6 MB | 0.1 MB | 25.9 MB | 43 MB | 0.2 s |
| The remarks of a reviewer on a report | 0.0 MB | 0.0 MB | 1.7 MB | 17 MB | 0.1 s |
| A form with every kind of field, filled in and locked | 0.0 MB | 0.0 MB | 1.4 MB | 17 MB | 0.1 s |
| The fields of that form, asked by the page | 0.0 MB | 0.0 MB | 1.3 MB | 4 MB | 0.0 s |
| That form made part of its pages | 0.0 MB | 0.0 MB | 1.4 MB | 17 MB | 0.1 s |
| Edit PDF: text, shapes and a drawing on the file of 64 MB | 67.1 MB | 67.1 MB | 136.6 MB | 168 MB | 0.2 s |
| Add text: a line on each of its 32 pages | 67.1 MB | 67.1 MB | 136.6 MB | 168 MB | 0.2 s |
| The same on the file of 128 MB | 134.3 MB | 134.3 MB | 270.7 MB | 319 MB | 0.4 s |
| Add shapes: an ellipse on each page of the file of 64 MB | 67.1 MB | 67.1 MB | 136.6 MB | 168 MB | 0.2 s |
| Add signatures: a drawn signature on its last page | 67.1 MB | 67.1 MB | 138.3 MB | 168 MB | 0.3 s |
| Draw on PDF: a drawing on each page | 67.1 MB | 67.1 MB | 137.5 MB | 168 MB | 0.2 s |
| Add annotations: a note and a comment on each page | 67.1 MB | 67.1 MB | 136.6 MB | 168 MB | 0.3 s |
| Highlight text: a mark on each page of the album | 64.0 MB | 64.0 MB | 131.9 MB | 161 MB | 0.3 s |
| A phrase on each page of the album | 64.0 MB | 64.0 MB | 131.9 MB | 161 MB | 0.3 s |
| A phrase in the scan of 38 sheets (there is none) | 63.7 MB | 0.0 MB | 129.9 MB | 160 MB | 0.3 s |
| A phrase on each of 5,000 pages of text | 3.2 MB | 3.8 MB | 69.3 MB | 24 MB - **not covered** | 12.7 s |
| Add annotations: text underlined on each page of the album | 64.0 MB | 64.0 MB | 131.9 MB | 161 MB | 0.3 s |
| Fill PDF forms: the 52 fields of the reviewed album | 64.1 MB | 64.1 MB | 131.3 MB | 161 MB | 0.2 s |
| One field of it, and the form locked | 64.1 MB | 64.1 MB | 131.3 MB | 161 MB | 0.2 s |
| Its fields, asked by the page | 64.1 MB | 0.0 MB | 131.2 MB | 165 MB | 0.1 s |
| Flatten PDF: its 130 remarks and 52 fields made part of the pages | 64.1 MB | 64.0 MB | 131.3 MB | 161 MB | 0.2 s |
| Three such files in one task | 192.4 MB | 192.1 MB | 131.3 MB | 161 MB | 0.4 s |

Pictures that a task places, and the two other tools that unpack a picture. The last column is the first build of this step, with the picture decoders as step 2b had them:

| Job | File | Result | Memory taken | Estimate of the page | Time | With the decoders of step 2b |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A photograph of 12 megapixels as JPEG (2.5 MB), placed on a file of 8 MB | 8.0 MB | 10.5 MB | 21.0 MB | 38 MB | 0.1 s | - |
| The same on the file of 64 MB | 67.1 MB | 69.6 MB | 139.1 MB | 171 MB | 0.2 s | - |
| A JPEG of 33.6 MB on the file of 64 MB | 67.1 MB | 100.7 MB | 170.2 MB | 206 MB | 0.4 s | - |
| The photograph as PNG (17.6 MB), on a file of 8 MB | 8.0 MB | 41.1 MB | 123.7 MB | 155 MB | 2.0 s | - |
| The same shown on four pages | 8.0 MB | 41.1 MB | 123.7 MB | 155 MB | 2.0 s | - |
| The same on the file of 64 MB | 67.1 MB | 100.2 MB | 241.8 MB | 288 MB | 2.0 s | - |
| The photograph as PNG on a page of text, its pixels not told to the estimate | 0.0 MB | 33.0 MB | 106.6 MB | 227 MB | 2.1 s | 189.0 MB |
| The photograph fading out to one side (PNG, 20.3 MB) | 0.0 MB | 33.0 MB | 118.8 MB | 137 MB | 2.4 s | 263.8 MB |
| The photograph as WebP (1.1 MB) | 0.0 MB | 30.1 MB | 100.5 MB | 137 MB | 2.1 s | 182.8 MB |
| A drawing of 12 megapixels (PNG, 0.05 MB) | 0.0 MB | 0.2 MB | 52.1 MB | 66 MB | 0.6 s | 159.6 MB |
| The same, its pixels not told to the estimate | 0.0 MB | 0.2 MB | 52.1 MB | 17 MB - **not covered** | 0.6 s | 159.6 MB |
| A screenshot of 8 megapixels (PNG, 0.03 MB) | 0.0 MB | 0.1 MB | 28.2 MB | 50 MB | 0.2 s | 59.3 MB |
| A signature that was drawn (96 by 32 pixels), with a date | 0.0 MB | 0.0 MB | 3.1 MB | 17 MB | 0.1 s | - |
| Add watermark: the photograph as PNG on a file of 8 MB | 8.0 MB | 41.1 MB | 156.8 MB | 246 MB | 1.9 s | - |
| PNG to PDF: the photograph as PNG | 17.6 MB | 33.0 MB | 106.6 MB | 227 MB | 2.1 s | 189.0 MB |
| PNG to PDF: the photograph fading out | 20.3 MB | 33.0 MB | 118.8 MB | 261 MB | 2.3 s | 263.8 MB |

And Flatten PDF with the choice that turns every page into a picture:

| Flatten PDF, pages turned into pictures | File | Result | Memory taken | Estimate of the page | Time |
| --- | ---: | ---: | ---: | ---: | ---: |
| A report of 3 pages, 200 dpi | 0.0 MB | 0.3 MB | 19.1 MB | 88 MB | 0.3 s |
| 4 pages with a photograph each, 200 dpi | 8.0 MB | 1.1 MB | 47.8 MB | 107 MB | 1.5 s |
| 3 scanned sheets, 300 dpi | 11.6 MB | 0.6 MB | 77.0 MB | 141 MB | 0.9 s |
| 600 pages of text, 96 dpi | 0.5 MB | 34.0 MB | 46.0 MB | 210 MB - **not covered** | 9.1 s |
| The reviewed album of 26 pages, 200 dpi | 64.1 MB | 20.1 MB | 176.2 MB | 256 MB | 20.3 s |
| The album, 300 dpi | 64.0 MB | 38.2 MB | 202.8 MB | 310 MB | 29.7 s |
| The scan of 38 sheets, 200 dpi | 63.7 MB | 24.6 MB | 145.4 MB | 266 MB | 10.7 s |
| The same, 600 dpi | 63.7 MB | 234.4 MB | 512.7 MB | 715 MB | 55.1 s |
| 5,000 pages of text, 72 dpi | 3.2 MB | 609.8 MB | 664.9 MB | 721 MB | 122.5 s |
| One sheet of A0, 200 dpi | 0.0 MB | 2.3 MB | 206.2 MB | 86 MB - **not covered** | 1.3 s |

The script's own verdict: `66 jobs, 0 failed, 0 above their estimate.` It ends with an error if a job that the estimate covers takes more than its estimate, and marks those that it does not cover as "guarded by the engine's limit".

Findings:

1. **A tool of this step takes what the tools of phase 2 take: twice its file.** Text, shapes, a drawing, a signature, remarks: 136.6 to 138.3 MB for a file of 67.1 MB, 2.03 to 2.06 times its size, and 2.02 times for the file of 134 MB. What is put on the pages is small beside the file. The estimate keeps the "2.25 times the largest file and 16 MB" of phase 2 for all ten tools.
2. **A mark that follows the text costs no more.** The module that draws opens the file a second time to read its lines, but reading text unpacks no picture, and the file is not held twice while the result is written: a mark on each page of the album of 64 MB took 131.9 MB, 2.06 times the file - whether the marks were dragged, looked for as a phrase, or written as annotations.
3. **A form and its flattening are the same**: 131.3 MB for the reviewed album of 64.1 MB, whether 52 fields were filled, one was filled and the form locked, or 130 remarks and 52 fields were made part of the pages. Three such files in one task took what one takes: a file is let go before the next is read.
4. **A JPEG costs its size.** It goes into the file as it is: a photograph of 12 megapixels of 2.5 MB added 2.5 MB to what the file needs, one of 32 MB added 33.6 MB.
5. **Any other picture is unpacked, four bytes a pixel, and packed again.** The photograph of 12 megapixels takes 107 MB as PNG, 119 MB with see-through pixels, 101 MB as WebP - 8.4 to 9.9 bytes a pixel - and stays in the result as 33 MB of packed pixels, where the JPEG file was 2.5 MB. A drawing of as many pixels takes 52 MB and a screenshot of 8 megapixels 28 MB: the unpacked pixels, and next to nothing for what they pack into. With the decoders of step 2b the same pictures took 189, 264, 183, 160 and 59 MB (section 7). The estimate counts, for a picture whose pixels the page knows, what it measured: the file and four bytes a pixel while the picture is unpacked, then the unpacked pixels and what they pack into - three bytes a pixel at most, and for a PNG at most eight times its file, which says how well its pixels pack.
6. **A picture is stored once, however often it is shown**: the photograph on four pages took what it took on one.
7. **A picture with more pixels than the device can unpack is refused before any of it is unpacked.** A job is given the budget of its device, and no picture of it may have more pixels than an eighth of that in bytes. The decoders read the size of a picture from its first bytes; one that is too large is answered with `LIMIT_EXCEEDED` and a sentence that names the file (`tests/engine/conformance.test.ts`).
8. **Pages that are turned into pictures: one page as pixels, and the whole result.** A page is drawn into the canvas of step 3a, and a photograph on it is unpacked to be drawn: the album at 200 dots per inch took 176 MB. But the result - a PDF of pictures - is held until its last page is drawn, and it grows with every page: the scan at 600 dots per inch took 513 MB for a result of 234 MB, and 5,000 pages of text at 72 dots per inch took 665 MB for a result of 610 MB. The estimate counts it since this step: a quarter of a byte for every pixel of every page, from the number of pages that the page knows because it has opened the file for its preview. A task that cannot fit is refused or asked about before anything is drawn (a run of the walk, section 5.8). The tool itself does not get by with less; that is open (section 11).
9. **What the estimate does not cover**, and what guards it instead. Eight of the 66 jobs are marked so, and three of them took more than the page had estimated. *Files of text and structure*, as in phase 2: six jobs on the files of 600 and 5,000 pages; a phrase on each of 5,000 pages took 69 MB against 24 estimated. For them the engine's own limit is the guard: a job is given the budget of its device and ends with a sentence when it would need more. *A sheet larger than the common one*: one sheet of A0 at 200 dots per inch took 206 MB against 86; the engine looks at the size of a page before it draws it (`docs/13-phase-3a-verification.md`, section 5.5). *A picture whose pixels the page does not know*: the editor reads the pixels of every picture it shows, but the picture of a watermark is chosen in the options and never shown, and is counted by its file - twelve bytes of memory for every byte. That is right for a photograph (107 MB taken, 227 estimated) and far too low for a drawing whose file is tiny (52 MB against 17). The limit of finding 7 is the guard; reading the pixels of that picture too is open (section 11).
10. **The estimate is closer than in step 3a where it knows what a task holds.** A job on a large file takes 81 to 85 % of its estimate, a placed picture whose pixels are known 56 to 87 %, and the largest share of all is 92 %, for the 5,000 pages turned into pictures. For small files it stays generous: the fixed 16 MB are ten times what a form of a few pages takes. `tests/engine/limits.test.ts` holds the measured values of the large jobs and fails if an estimate is below what was taken.

**At the limit.** Memory taken until the browser gives no more ends as in phase 2: a clean "out of memory", a new worker, and a page that works on - a step of the verification in every browser.

### 5.6 Time

On the engine check page, in each browser (the middle one of five runs; the module is already there):

| Job | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Edit PDF: text, four shapes and a drawing on a report of three pages | 2.4 ms | 1.9 ms | 2.0 ms | 2.0 ms | 7.0 ms |
| Add images: a photograph, a PNG, a WebP and a GIF on a file of twelve pages | 30 ms | 29 ms | 29 ms | 30 ms | 54 ms |
| Add annotations: a note, a comment, shapes and a drawing as remarks | 2.3 ms | 2.2 ms | 2.0 ms | 1.0 ms | 6.0 ms |
| Fill PDF forms: a form with every kind of field | 3.6 ms | 3.3 ms | 3.0 ms | 2.0 ms | 6.0 ms |
| Flatten PDF: three files, remarks and a form | 4.4 ms | 4.0 ms | 4.0 ms | 2.0 ms | 15 ms |
| The fields of that form, read for the page | 1.3 ms | 1.3 ms | 1.3 ms | 1.0 ms | 6.0 ms |
| Highlight text: a phrase in 600 pages (0.5 MB) | 478 ms | 422 ms | 438 ms | 461 ms | 435 ms |
| Flatten PDF: three pages turned into pictures at 120 dots per inch | 55 ms | 56 ms | 56 ms | 55 ms | 59 ms |

A job of these tools on a file of a few pages takes a few thousandths of a second; Firefox and WebKit report times in whole milliseconds, and WebKit's include about four more for handing over a result. The two jobs that take longer - a phrase in 600 pages, pages turned into pictures - take the same time in every browser to within 13 %.

**Against the server engine.** The same files through the WebAssembly build, in Node, and through the server engine of this application, which works with MuPDF as a native program (`engine/pdfengine`, called as its tests call it; one run each, on the same computer, both on one processor core):

| Job | Local engine (WebAssembly, in Node) | For each page | Server engine (MuPDF, native) | For each |
| --- | ---: | ---: | ---: | ---: |
| A line of text on each of 600 pages | 0.12 s | 0.2 ms | 0.83 s | 1.4 ms |
| A rectangle on each of 600 pages | 0.12 s | 0.2 ms | 0.81 s | 1.4 ms |
| A phrase highlighted wherever it stands in 600 pages | 0.68 s | 1.1 ms | 1.6 s | 2.7 ms |
| A mark under a dragged box on each of 600 pages | 0.73 s | 1.2 ms | 1.3 s | 2.2 ms |
| A phrase on each of 5,000 pages of text | 12.7 s | 2.5 ms | 33.3 s | 6.7 ms |
| A phrase on each of the 26 pages of the album (64 MB) | 0.28 s | - | 0.33 s | - |
| A photograph of 12 megapixels as PNG placed on a page | 2.0 s | - | 2.5 s | - |
| The same photograph as JPEG | 0.10 s | - | 0.12 s | - |
| The 52 fields of the reviewed album (64 MB) filled in | 0.24 s | - | 0.19 s | - |
| Its 130 remarks and 52 fields made part of the pages | 0.21 s | - | 0.18 s | - |
| 600 pages of text turned into pictures at 96 dpi | 9.1 s | 15.2 ms | 30.3 s | 50.5 ms |
| The 26 pages of the album turned into pictures at 200 dpi | 20.3 s | 0.78 s | 11.3 s | 0.43 s |
| The 38 sheets of the scan turned into pictures at 200 dpi | 10.7 s | 0.28 s | 16.8 s | 0.44 s |
| 5,000 pages of text turned into pictures at 72 dpi | 122.5 s | 24.5 ms | 212.8 s | 42.6 ms |

The local engine is faster where the work is in the structure of a file: seven times for a line of text or a shape on each of 600 pages, and about two and a half times for marks and phrases in 600 and in 5,000 pages. Where the time goes into reading and writing a file of 64 MB, or into unpacking a picture, the two are within a quarter of each other. Pages that are turned into pictures follow what step 3a found for PDF to JPG: 3.3 times as fast for pages of text at 96 dots per inch, 1.6 and 1.7 times for scanned sheets and for 5,000 pages, and 1.8 times slower for pages with a photograph of 12 megapixels each, which MuPDF unpacks at a reduced size and the renderer here unpacks whole (`docs/13-phase-3a-verification.md`, section 5.6).

### 5.7 Size of the results

The same input through the server engine and through the native build of the local engine (`scripts/experiments/result-sizes.py`, `docs/verification/phase-3b/result-sizes.json`; the table there also holds the 45 comparisons of the earlier steps, of which two changed by 35 bytes with the picture decoders):

| Task | File | What is placed, or asked for | Server engine | Local engine | Local / server |
| --- | --- | --- | ---: | ---: | ---: |
| edit-pdf | report.pdf | text in a serif face, a rectangle, an ellipse, an arrow, a drawing | 50,736 | 4,845 | 0.10 |
| add-text | large-600-pages.pdf | a line of text on each of 600 pages | 504,396 | 279,533 | 0.55 |
| add-text | report.pdf | one line in Cyrillic, Japanese and Greek | 1,733,925 | 11,287 | 0.01 |
| add-images | mixed-sizes.pdf | a photograph shown twice, a PNG, a WebP, a GIF | 29,370 | 27,466 | 0.94 |
| add-images | report.pdf | a JPEG | 23,762 | 21,225 | 0.89 |
| add-shapes | large-600-pages.pdf | a rectangle on each of 600 pages | 454,027 | 194,581 | 0.43 |
| draw-on-pdf | scanned.pdf | a drawing on each of 3 sheets | 78,305 | 72,391 | 0.92 |
| highlight-text | large-600-pages.pdf | a phrase, marked wherever it stands | 652,234 | 427,664 | 0.66 |
| add-annotations | report.pdf | a note, a comment, a rectangle, an arrow, a drawing | 8,356 | 10,577 | 1.27 |
| fill-pdf-forms | form.pdf | 3 values | 4,595 | 5,583 | 1.22 |
| fill-pdf-forms | form-kinds.pdf | 13 values, every kind of field | 7,884 | 9,329 | 1.18 |
| flatten-pdf | annotated.pdf | annotations | 2,175 | 2,481 | 1.14 |
| flatten-pdf | form.pdf | form fields | 3,564 | 3,874 | 1.09 |
| flatten-pdf | report.pdf | pages as pictures, 200 dpi | 270,051 | 289,846 | 1.07 |
| flatten-pdf | photos.pdf | pages as pictures, 200 dpi | 1,055,690 | 1,098,558 | 1.04 |
| flatten-pdf | large-600-pages.pdf | pages as pictures, 96 dpi | 30,535,677 | 33,975,788 | 1.11 |

Text in a face that every reader brings costs the text and nothing else. The server engine puts a font of its own into the file, 46 kB for one line. For other alphabets the difference is larger: the server engine puts its whole fallback font into the file - 1.7 MB for one line in three scripts - and the local engine the letters that are used, 11 kB with everything else. Many small additions - a line, a rectangle, a mark on each of 600 pages - come out 34 to 57 % smaller: the local engine writes fewer objects for each page, shares the two small streams that wrap what a page held before between all pages, and leaves a stream of a few bytes as it is instead of packing it. Pictures are within 11 %. Remarks, filled forms and flattened files are 9 to 27 % larger, one to two kilobytes on these samples: every annotation and every field that was filled brings a picture of itself. Pages turned into pictures are 4 to 11 % larger, as pictures of pages were in step 3a - the two renderers do not draw the same edges, and a sharper edge costs bytes.

### 5.8 The tools, used like a visitor does

`tests/ui/local-tools.mjs` holds 45 runs: the 29 of step 3a and 16 of this step. Each opens a tool page, chooses files as a visitor does, and then works on the page the way a visitor's hand does - the mouse is moved, pressed, dragged and let go at points of the page, and text is typed on the keyboard - starts the task, waits for the result and then reads the result itself. For the new runs that means:

- **The result is a sound PDF**: qpdf's check finds nothing, and MuPDF opens it without repair.
- **What was typed is there, where it was put**: MuPDF finds the typed text once, on the page that was clicked, within three hundredths of the page of the point that was clicked. A picture is on the page it was placed on; a note, a comment, a rectangle and an arrow are annotations of their kinds, with the text that was typed; a mark lies over the line that was dragged over; every occurrence of a phrase is marked, and nothing else.
- **The page changed there, and nowhere else**: every page of the result is drawn by MuPDF and compared with the same page of the file it was made from. Inside the regions where something was placed, a share of the pixels that is fixed for each region has to have changed; outside them, at most 0.2 % of a page may have.
- **A form**: the fields are read on the device and shown; what was typed, ticked and chosen is the value of the fields in the result, and the fields are still fields; filled in and locked, the same answers are words of the page and no field is left.
- **Flattening**: the remarks of one file and the fields of another are gone as remarks and fields, and their pages look as they did; with every page turned into a picture, no word is left that could be selected, and the pages look as they did.
- **The limit of the device**: a picture of 9.7 million pixels in a file of 0.7 MB is refused on a device that gives a task 54 MB, with a line that says what makes the task large, and a small picture in its place runs; with 90 MB the same picture is asked about first and then placed; and turning 600 pages into pictures is refused on a device with 360 MB for a task by the number of the pages, before anything is drawn, while the same file without that choice is no trouble.
- **Edit PDF** has no eraser in its toolbar (the static build), which a step of the verification reads from this run.

One run does something no visitor's hand could. **In the moment a picture appears on the page** - the browser has just read it - the page itself presses the action button, from inside. Either the task cannot be started then, because the picture is still being checked, or it starts with both pictures. A task that runs with the first picture alone, as it could a moment before, fails the run. This is the check for a defect of the page that this verification found (section 7); in Chrome, Edge, Brave and Firefox the task could not be started yet, in the WebKit build it started with both pictures.

Seconds from opening the page to the result that was read, per browser, for the runs of this step:

| Run | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Add text: typed where the page was clicked, and today's date on another page | 3.2 | 3.1 | 3.1 | 2.9 | 3.7 |
| Add text: Cyrillic and Greek letters bring a font with them | 2.4 | 2.3 | 2.3 | 2.1 | 2.7 |
| Add images: a PNG on one page and a JPEG on another | 3.0 | 3.0 | 3.0 | 2.7 | 7.1 |
| Add shapes: a rectangle, an ellipse, a line and an arrow, drawn by dragging | 4.1 | 4.1 | 3.9 | 4.0 | 5.1 |
| Add signatures: drawn in the dialog, placed on the page, with the date beside it | 3.9 | 3.8 | 3.8 | 3.4 | 4.2 |
| Highlight text: every occurrence of a phrase, and a line that was dragged over | 2.9 | 2.7 | 2.6 | 2.6 | 3.3 |
| Draw on PDF: two strokes of the pen | 3.7 | 3.8 | 3.7 | 3.6 | 4.2 |
| Add annotations: a sticky note, a typed comment, a rectangle and an arrow, as remarks a reader lists | 4.1 | 4.2 | 4.1 | 4.2 | 4.9 |
| Edit PDF: text, a picture, a shape, a drawing, a highlight and a note in one task | 4.5 | 4.5 | 4.4 | 4.6 | 5.4 |
| Fill PDF forms: the fields are read on the device, filled in, and stay fields | 2.4 | 2.3 | 2.3 | 2.2 | 2.9 |
| Fill PDF forms: filled in and locked, the answers are part of the page | 2.3 | 2.2 | 2.2 | 1.9 | 2.7 |
| Flatten PDF: the remarks of one file and the form of another become part of their pages | 4.6 | 3.7 | 3.9 | 3.2 | 3.5 |
| Flatten PDF: every page becomes a picture of itself | 3.6 | 3.1 | 3.0 | 2.8 | 3.3 |
| The limit of the device counts the pictures that are placed: a large one is refused, a small one in its place runs | 5.5 | 3.2 | 3.2 | 2.5 | 3.2 |
| A picture that is large for the device, but possible: the visitor is asked first, and then the task runs | 5.0 | 3.4 | 3.4 | 2.8 | 3.6 |
| Flatten PDF: turning 600 pages into pictures is judged by the pages, before anything is drawn | 2.6 | 2.3 | 2.4 | 1.7 | 2.1 |
| **The 16 runs of this step** | **58** | **52** | **51** | **47** | **62** |
| **All 45 runs** | **148** | **136** | **131** | **120** | **147** |

Every run passed in every browser; the 45 runs gave 53 result files in each. The same runs are part of the browser test (`npm run test:ui`), there against the build with a server and - for nine of them - also at the size of a tablet and of a phone; section 6 has its result.

### 5.9 Nothing leaves the page

As in the earlier steps the verification serves the static build with the response headers a host would send and keeps three records of everything a browser asks for: (a) the browser's own record of requests, those of workers included; (b) the log of the file server, with headers and the beginning of every body; (c) a listener on another port, for anything addressed to another origin. Allowed is a GET request for a file of the build, without a body. Before a browser is judged the records are shown to see a leak: by four requests the script sends itself, and by the same walk on a tool that still uses the server (Linearize PDF, in the build with a server), where the upload is reported and the markers are found in it.

Then the 29 tools, while every run of section 5.8 is made with marked files:

|  | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Requests the browser recorded while the tools were used | 1,195 | 1,199 | 1,194 | 1,102 | 1,316 |
| Requests that reached the file server in that time | 102 | 102 | 102 | 102 | 1,009 |
| Markers looked for, in how many written forms | 72 in 576 | 72 in 576 | 72 in 576 | 72 in 576 | 72 in 576 |
| Markers found | 0 | 0 | 0 | 0 | 0 |
| Requests to another origin | 0 | 0 | 0 | 0 | 0 |
| Not a GET for a file of the build, or with a body | 0 | 0 | 0 | 0 | 0 |
| Fetched after the files were chosen and not of an allowed kind | 0 | 0 | 0 | 0 | 0 |
| Errors or policy violations in a page | 0 | 0 | 0 | 0 | 0 |
| Requests over the whole run of the browser | 208 | 208 | 208 | 208 | 1,197 |

The two counts of requests differ because a browser answers most requests from its own store and never asks the server; both records are judged. Every marker is looked for in eight written forms - as it is, in small letters, as hexadecimal digits in both cases, as two-byte characters, and as Base64 at each of its three alignments - in every address (also with its escapes undone), header and body of every record. 17 of the 72 markers are new with this step: the names and contents of the files of the new runs, and what is typed in them - onto a page, into a sticky note, into a comment, and into two fields of a form. None of it occurs anywhere.

What a page fetches after files are chosen is, as before, a file of the build that is the same for every visitor: an engine module or a font, a script of the build, a part of the pages' typeface, PDF.js and its data, router data of the site's own pages. The module of this step is one more such file. What such a request can tell the host is that this part of the site was needed - that someone put something on a page, or marked text - and not which file, which name, which text or which picture.

A picture that is placed on a page, and a signature that is drawn, never leave the page either: the picture goes to the engine's worker as the file it is, and the signature inside the description of its element. The closed ways out of a page and of its worker (24 checks), and what is left behind in the browser afterwards - no stored note, cookie, database, cache or service worker, and no trace of a file name - pass in every browser as before.

### 5.10 The existing tests against the Rust engine

`engine/tests` is the test suite of the server's Python engine. With `PAPERLOOM_ENGINE=rust` its runner sends every job of the 29 local tools to the native program of the Rust engine instead (`engine/tests/conftest.py`); what a test asserts is the same for both. Two kinds of job stay with the Python engine: PDF to TXT with the recognition of scanned text, and Edit PDF with the eraser.

| Run | Result | Time |
| --- | --- | --- |
| Python engine (`npm run test:engine`) | 352 passed, 0 failed | 6 min 09 s |
| Rust engine for the 29 tools | 352 passed, 0 failed; 322 jobs in 225 tests went through the Rust engine | 6 min 14 s |

75 jobs are new on the Rust engine: 73 of the ten tools, in 51 tests, and the two questions about the fields of a form, which the runner now puts to the Rust engine as well. They are the tests that defined what the server tools do: every kind of element of the editor in one job; text where a visitor sees it on pages turned by 90, 180 and 270 degrees; the validation of elements; pictures from files; shapes and freehand drawing; a signature with a date; a highlight that follows the lines of the text, and every occurrence of a phrase - also of a phrase set with ligatures; remarks as real annotations; the fields of a form as the interface needs them; every kind of field filled, filled and flattened, and the validation of values; flattening annotations, fields and whole pages, and the answer when there is nothing to flatten; and for each of these tools what all tools share - the password of a protected file is asked for, two kinds of files that are not PDFs are turned away, a scan is handled, a batch gives each file its own result.

**What was changed in the tests**, in one file (`engine/tests/test_edit.py`); the other test files are those of step 3a:

- *One test became two.* The test that puts every kind of element on a page in one job used the eraser. It still does, and still runs against the server engine. The same job without the eraser is a second test, which both engines pass. That is why there are 352 tests where there were 351.
- *One assertion was widened.* That test asked for the name of the font of the typed text and expected "Roman" in it: the server engine puts a font of its own into the file for the faces every reader brings ("NimbusRoman-Bold"). The local engine names the face and leaves it to the reader, as it has done for page numbers since step 2b, and MuPDF then reports "Times-Bold". The assertion accepts either name; that the face is bold, its size and its colour are asserted as before.
- *One assertion counts instead of naming a number*: "10 elements were applied" became "as many as were given", because the job has ten elements with the eraser and nine without.

The runner changed as the plan says: ten tools were added to those that go to the Rust engine, jobs with the eraser are kept back, and the question about a form is put to the Rust engine when Fill PDF forms is.

## 6. Regression: nothing else broke

| Check | Command | Result | Time |
| --- | --- | --- | --- |
| Type check | `npx tsc --noEmit` | no errors |  |
| Lint | `npx eslint .` | no errors, no warnings |  |
| Rust unit tests | `cargo test --workspace --profile quick` in `local-engine/` | 136 passed, 0 failed (the core 48, the tools of this step 41, the renderer 27, the picture decoders 4) |  |
| Nothing is kept between two files | `cargo test -p paperloom-core --features trace-alloc --test keeps_nothing` | passed |  |
| Engine tests, Python engine | `npm run test:engine` | 352 passed, 0 failed | 6 min 09 s |
| Engine tests, Rust engine for the 29 tools | `PAPERLOOM_ENGINE=rust npm run test:engine` | 352 passed, 0 failed | 6 min 14 s |
| Local engine without a browser | `npm run test:local` | 322 of 322 passed | 25 s |
| HTTP tests, all 46 tools through the server | `npm run test:api` | 136 of 136 passed, in 32 groups | 6 min 50 s, with the build |
| Browser test, headless Chrome, three screen sizes | `npm run test:ui` | 87 of 87 checks passed | 10 min 55 s |
| Desktop verification | `node scripts/verify-desktop.mjs` | Chrome 35 of 35; Edge 35 of 35; Brave 35 of 35; Firefox 35 of 35; WebKit (Windows) 34 of 35 | 25 min 09 s for the five browsers |
| Engine files against their manifest | `npm run check:engine` | as recorded |  |
| Reference against the native engine | `npm run check:reference` | unchanged |  |
| Licences | `npm run check:licences` | 113 packages in the modules, all accepted; the licence texts name every one |  |
| Advisories | `npm run check:advisories`, `npm audit` | 148 Rust packages: nothing known; npm: 0 vulnerabilities |  |

The Rust tests were run with the profile for working on the engine (`--profile quick`), which optimises like a release. The HTTP tests still run all 46 tools through the server, the 29 included: the server path of a tool stays in the build with a server until phase 5. The browser test uses the 29 tools the way the pages now do, on the device.

Every row of this table is a run on the tree as it was committed. A first complete round of the desktop verification, on the code as it was before the two changes that section 7 describes first, failed five of 35 steps in four browsers and two in the fifth; those changes were made, and every check of this table was run again after them.

The browser test has 87 checks, 18 more than in step 3a. New are the 16 runs of section 5.8 that belong to this step, each as a check of its own, and two for the eraser: with a mark of it on a page, Edit PDF says that the task uses the server and uploads the file and the picture that was placed only when the task starts; and with the mark taken away again the task is back on the device. Three were adapted: the runs at tablet and at phone size now include a form and flattening; and all 46 tool pages are read to say where they work, 29 on this device and 17 on the server of this build. The other 66 are those listed in `docs/13-phase-3a-verification.md`, section 6, and before.

**The development server** (`npm run dev`) was started and checked from outside and with a browser: 23 checks, all passed at the first start, and its log holds no warning and no error. Its routes answer - the homepage with "29 tools work on your device", five tool pages, a page that was removed in phase 1 with 404 - and it serves the four modules that are new or changed as `application/wasm` with the bytes of their manifest. Eight runs of the walk work on the device through the development bundler, which starts the engine's worker in another way than a build does: they send nothing to the server and fetch the module they are meant to fetch - Merge the core; Add text, Fill PDF forms and Flatten PDF the module of this step, Add images that and the picture decoders; Highlight text, Edit PDF with a mark on a line of text, and Flatten PDF to pictures the module that draws. Four checks of the browser test were run against it: Edit PDF with the eraser says that it uses the server and uploads the file and the picture that was placed only when the task starts, and without the eraser is back on the device; the recognition of scanned text does the same; and a tool that uses the server (Compress PDF) uploads its file and gives its result. **The production server** (`npm start`) is what the HTTP tests and the browser test run against.

**A fresh clone.** The commit of this step (`8c4ca0e`) was cloned into another folder and installed with `npm ci`, with no Rust toolchain on the path and no Python environment of the project: type check and lint clean, `npm run test:local` 322 of 322, the engine files as their manifest records them, and `npm run build:static` gave the build that went through the browsers - 305 of its 523 files byte for byte, 180 more once the name of the build is set aside, its 37 pages equal apart from that name and the checksums of the inline scripts that carry it, and the build report apart from its date. After `npm run build` the server of the clone started and answered: its health, the homepage with "29 tools work on your device", the pages of seven local tools - five of them tools of this step - and of a server tool with their notes, and the core, the module of this step and the module that draws pages as `application/wasm`, each with the size of its file. The suites that need the server's engine, and the browsers, were not repeated there.

## 7. Found on the way

| Finding | What was done |
| --- | --- |
| **A task that was started in the moment a picture appeared on the page ran without that picture.** Found by the first round of the verification, in the WebKit build: Add images gave a result with one of its two pictures, of 8 kB where 27 kB were due, and no message. The editor told the rest of the page what it had placed only after the browser had drawn - and a picture appears when the browser has read it, not in a click or a key, which is when the page library brings such a report forward. For that moment the action button belonged to the task of a moment before | Every view that contributes to a task - the editor, the page list, the crop frame, the form, the HTML source - reports before the browser draws (`useLayoutEffect`), so that what a page shows and what a task would be started with are never a frame apart; and whether the task can be started at all is taken over at once, so that the button is off while a picture is still being checked (`tool-workspace.tsx`). A run of the walk presses the button from inside the page in that very moment (section 5.8). Without the change it fails in Chrome and in the WebKit build, two times of two each; with it, it passed 5 of 5 times in the WebKit build and 3 of 3 in Chrome and in Firefox before the round that is recorded here. No visitor's hand is that fast; a script, or a slow device, could be |
| **The walk through the tools did not use the same window everywhere.** A driver that is given no size takes its own: 800 by 600 in Chrome, Edge, Brave and Firefox, 1280 by 720 in the WebKit build. At 800 pixels the site shows the layout of a small screen, with the action button in a bar at the lower edge - so since step 2b four browsers had walked that layout and one the layout of a computer. Found when a click of the new Edit PDF run, meant for the page beside the text that had just been typed, landed on that bar and started the task | The window of the walk is 1280 by 720 in every browser, and the report says so (`scripts/verify-desktop.mjs`). A point of a page that something else covers is not clicked any more: the run stops and names what covers it (`Ui.pagePoint`). The click of that run stays near the middle of the window, and the run passes at 800 by 600 as well. The layouts of a tablet and of a phone are walked by the browser test |
| **The picture decoders held a picture up to five and a half times.** Measured when the first pictures were placed on pages: a photograph of 12 megapixels stored as PNG took 189 MB, one with see-through pixels 264 MB, a drawing of as many pixels - a file of 55 kB - 160 MB. The decoders of step 2b unpacked a picture, copied its pixels to take colour and see-through apart, packed both, and held all of it until the page had taken the result | The decoders copy no pixels: colour and see-through are taken apart 4,096 pixels at a time and packed as they go; what is packed is gathered in pieces of 1 MB instead of one growing block; the file is let go before the packing starts; and the page takes the result without another copy (`local-engine/crates/images`). 107, 119 and 52 MB. Four tests of the crate hold that the pixels are those of the file, also where a picture is packed in pieces |
| **The compression gives other bytes for the same pixels when they arrive in other pieces.** After the change above, three results of step 3a were 27 to 35 bytes smaller | Accepted, and the reference says so. The pictures in them were read back and are the pixels of the files they were made from (section 5.1) |
| **Flatten PDF to pictures holds its whole result until the last page**: 5,000 pages of text took 665 MB. The estimate knew nothing of it - it had no way to know how many pages a file has | The page tells the estimate what it knows besides the sizes of the files: the pages of the file, which it has opened for its preview, and the pictures a task places, with their pixels (`JobFacts` in `src/engine/limits.ts`). The memory line says what makes such a task large, and a task that cannot fit is refused before anything is drawn. The tool was not changed; writing a result piece by piece is open (section 11) |
| **A picture as a watermark is held twice** while a task has more files to come: by the tool, for the next file, and by the file that is being worked on. Found by measuring: 8 MB more for a JPEG of 8 MB | The estimate counts it. Not changed in the engine: the core module was not to change in this step (section 11) |
| **Text in more than two fonts lost its fifth.** The worker asked the engine at most four times which font it wants next, which was enough for page numbers and watermarks - one face, two font files. Text typed in several faces of other alphabets asks more often | It asks until the engine has what it needs, at most 32 times: twelve faces, two files each, are the most there can be (`src/engine/jobs.ts`). A test of the WebAssembly build writes one line in each style of a face in Cyrillic and one in Chinese - five font files - and fails with the old count (`tests/engine/conformance.test.ts`) |
| **A job with 600 elements did not fit a command line.** The script that measures memory handed a job to its worker process as an argument, and Windows ends a command line at 32,767 characters | The job goes through the standard input (`scripts/measure-engine-memory.mjs`, `tests/engine/measure-job.ts`) |
| **The comparison with the server engine found what the server engine does and the local one should not copy** - a password written readable onto the page, a photograph placed lying, a choice that cannot be emptied, a file "flattened" that was only renamed | Section 5.2 names them. The server engine was left as it is: its tools are the ones a build with a server no longer uses for these tasks, and it goes with phase 5 |
| **The same comparison found a gap of the local engine**: an empty field without a picture of itself leaves no frame on a flattened page | Not closed. Section 5.2 describes it, section 11 lists it |
| **A page said "Upload" where nothing is uploaded**: the tab of the signature dialog for a picture of a signature, and the description of Add signatures | "Picture", and a description that speaks of using a picture (`signature-modal.tsx`, the registry) |
| A run of the walk opened its page a second time to try another limit of the device, after files had been chosen; the verification counts every request after that moment, and counted the page itself | The run became two, each with one page and one limit. No request of it was one that should not be made |
| The record of this verification is written while the browsers run, and a run that is not asked about for half an hour is ended with the window that started it; the last check of the first complete round ended that way | The checks of section 6 were run again, with their progress read while they ran. Nothing in the repository changed for it |

## 8. What each kind of device takes

The page estimates the memory of a task before it starts, shows the largest file the device can take, asks before a task above half of the budget of its device class and refuses one above all of it. For the tasks of this step the estimate is `src/engine/limits.ts`, checked against section 5.5. What follows from it - the largest file that runs without a question, and the largest that runs at all:

| Task | Phone, small (256 MB) | Phone, medium (384 MB) | Phone, large (512 MB) | Computer, small (384 MB) | Computer, medium (1024 MB) | Computer, large (2048 MB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Text, shapes, a drawing, remarks, marks on the text; a form filled in; remarks and fields made part of the pages | 49 / 106 MB | 78 / 163 MB | 106 / 220 MB | 78 / 163 MB | 220 / 448 MB | 448 / 903 MB |
| The same with a photograph of 12 megapixels placed as JPEG (2.5 MB) | 48 / 105 MB | 77 / 162 MB | 105 / 219 MB | 77 / 162 MB | 219 / 446 MB | 446 / 901 MB |
| With that photograph placed as PNG (17.6 MB) | 0 / 55 MB | 27 / 112 MB | 55 / 169 MB | 27 / 112 MB | 169 / 397 MB | 397 / 852 MB |
| With a drawing of 12 megapixels placed as PNG (0.05 MB) | 29 / 85 MB | 57 / 142 MB | 85 / 199 MB | 57 / 142 MB | 199 / 427 MB | 427 / 882 MB |
| With a screenshot of 8 megapixels placed as PNG (0.03 MB) | 35 / 92 MB | 63 / 149 MB | 92 / 206 MB | 63 / 149 MB | 206 / 433 MB | 433 / 888 MB |
| Flatten PDF to pictures at 200 dots per inch: 10 pages | 16 / 73 MB | 44 / 130 MB | 73 / 187 MB | 44 / 130 MB | 187 / 414 MB | 414 / 869 MB |
| The same: 100 pages | 0 / 35 MB | 7 / 92 MB | 35 / 149 MB | 7 / 92 MB | 149 / 376 MB | 376 / 831 MB |
| The same: 500 pages | 0 / 0 MB | 0 / 0 MB | 0 / 0 MB | 0 / 0 MB | 0 / 208 MB | 208 / 663 MB |
| Flatten PDF to pictures at 96 dots per inch: 500 pages | 0 / 34 MB | 6 / 91 MB | 34 / 148 MB | 6 / 91 MB | 148 / 376 MB | 376 / 831 MB |

The classes are those of phase 2 (`docs/09-phase-2-plan.md`, section 6). A computer whose browser reports no memory - Firefox, Safari - is put in the medium class.

- **Without a picture that has to be unpacked, these tools take what the tools of phase 2 take**: on a computer of the medium class a file of up to 220 MB without a question and one of 448 MB after one; on the large class 448 and 903 MB. A photograph placed as JPEG changes that by a megabyte or two.
- **A large picture that is not a JPEG is what makes a task large.** A photograph of 12 megapixels as PNG is reckoned at 114 MB on top of the file. On a computer that leaves 169 and 397 MB for the file in the medium class. On the smallest phone class it is more than half of the 256 MB by itself: every such task asks first, and a file above 55 MB is refused. The memory line says "Use smaller pictures - a JPEG needs the least", which is the advice that helps: the same photograph as JPEG costs 3 MB.
- **A drawing or a screenshot of many pixels** is reckoned by its pixels, not by its tiny file: 47 MB for a drawing of 12 megapixels. That is what it takes (section 5.5), and without the pixels the estimate would have been 1 MB.
- **Pages turned into pictures are reckoned by their number.** Ten pages at 200 dots per inch leave the limits of a drawing task; 100 pages take 160 MB more, and 500 pages 540 MB - refused on every phone class and on a small computer, asked about on a medium one. At 96 dots per inch 500 pages need what 100 need at 200.
- **On a phone the numbers rest on nothing yet.** The budgets of 256, 384 and 512 MB are the provisional values of the plan, and no phone was used.

## 9. Dependencies

**No package from another author was added in this step.** 113 packages are compiled into the modules, the same 113 as in step 3a; the tools of this step are the project's own code on top of the core, and the changed picture decoders use what they used.

| Module | Packages compiled into it | In step 3a |
| --- | ---: | ---: |
| `core` | 53 | 53 |
| `edit` | 54: those of the core, with two crates of the project in the place of one | - |
| `render` | 102 | 101, and the project's own crate of this step |
| `images` | 38 | 32 |
| `fonts` | 7 | 7 |
| `brotli` | 8 | 8 |
| `saslprep` | 10 | 10 |

The pictures module holds six packages more than before, all of which other modules held already: the bridge to the page's own typed arrays (`js-sys`) and what it brings with it. The decoders hand their result to the page through it, without the copy they made before.

Each package is listed with its licence and the modules it is part of in `docs/verification/phase-3b/rust-dependencies.json`; the notices of the build (`public/engine/THIRD-PARTY-LICENSES.txt`, `FONT-LICENSES.txt`) name every one, with 107 distinct licence texts as in step 3a. `npm run check:licences` fails the build when a package has a licence that was not accepted or a text that nobody has looked at. The advisory database (OSV, which includes RustSec) knows nothing about any of the 148 packages of the lock file in the version used (`docs/verification/phase-3b/rust-advisories.json`); `npm audit` reports no vulnerability. No JavaScript package was added.

## 10. The first version: untouched

The tag `v1-server` names commit `2b74c8d`, as before the step. The archive `paperloom-v1-server.zip` in the hand-over folder has 5,699,252 bytes and the SHA-256 `BF507330D7A7341BF30D50B4526151B86441DE8B8BBA1F8736F0737A17A79576`, as before the step.

## 11. Deferred, and open

**Deferred by decision, unchanged since phase 2:**

- **Phones.** No Android phone and no iPhone was used. The limits for phones are provisional, and for the tools of this step they decide two things that nobody has tried on a phone: whether a photograph placed as PNG fits, and how many pages can be turned into pictures.
- **Safari.** The WebKit build for Windows is not Safari.
- **The real host**: HTTPS, the response headers, compression of the modules, the content type of `.wasm`.
- **Dragging with a finger.** The editor is driven with a mouse in every run; taps were sent as touch events at phone size in the browser test (placing text), but drawing, dragging a mark and moving an element with a finger were not.

**Open from this step:**

1. **The eraser of Edit PDF** uses the server in a build that has one and is not offered in a static build. It becomes local with Redact PDF in step 3c (`docs/12-phase-3-plan.md`, sections 6.3 and 7).
2. **Flatten PDF to pictures holds its result until the last page.** The estimate counts it, so a task that cannot fit is turned away - but a long document at a high resolution is turned away that a result written piece by piece would not have to be. Recommended for step 3c, together with Compress PDF, which has the same shape.
3. **An empty field without a picture of itself leaves no frame on a flattened page** (section 5.2). Recommended: give such a field its picture before the form is flattened, as is done for a form that asks its reader to draw the fields. Small; step 3c. *Closed on 4 December 2026, after step 3c: `docs/16-two-faults-closed.md`, section 3.*
4. **The picture of a watermark is counted by its file**, because the option form does not read its pixels as the editor does; a drawing with a tiny file is underestimated (52 MB against 17). The limit on the pixels of a picture guards it. Recommended: read the pixels there too.
5. **A watermark picture is held twice** while a task has several files. The estimate counts it. Giving it away with the last file is a change to the core module.
6. **Pictures that are not JPEG cost up to 10 bytes a pixel** while they are placed. Unpacking and packing row by row would bring that down to what the packed picture needs. A larger change to the decoders; not needed for the sizes people place on pages on a computer, and to be looked at again with real phones.
7. **A wavy underline without a picture of itself is flattened as a straight one**, and a stamp, a note or a typed comment without a picture is left as an annotation and named in the result. Drawing a reader's own stamps and note icons is not planned.
8. **Forms**: fields that a script of the form works out from others are not worked out; the result says when a form has such fields. A form in the XFA language only is refused, as on the server.
9. **Several workers for one file**, **East Asian text in fonts that are not part of a file**, the **decoder that misreads very small JPEG pictures**: as in `docs/13-phase-3a-verification.md`, section 11. Marks that follow the text read it with the reader of step 3a, so text that reader cannot read cannot be marked by a phrase.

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
node scripts/measure-engine-memory.mjs --step 3b --json docs/verification/phase-3b/engine-memory-node.json
# the comparisons with the server engine (development tools: Python with PyMuPDF and Pillow; cargo build --release in local-engine first)
engine/.venv/Scripts/python scripts/experiments/compare-edits.py --json docs/verification/phase-3b/edits-vs-server-engine.json --pictures <folder>
engine/.venv/Scripts/python scripts/experiments/compare-form-fields.py --json docs/verification/phase-3b/form-fields-vs-server-engine.json
```

With arguments, call the scripts with `node` as above: the npm of Windows PowerShell drops the `--` of `npm run ... -- ...`. The reports are written to `docs/verification/phase-3b/`; the folders of the earlier steps are their records and are not written to again.

## 13. Files of this verification

| File | What it holds |
| --- | --- |
| `docs/verification/phase-3b/chrome.json`, `edge.json`, `brave.json`, `firefox.json`, `webkit.json` | For each browser: every step with its result, the report of the engine check page (all checks with their values), every run of the walk with what it fetched and what was found in its requests, the three records in numbers, and the control |
| `docs/verification/phase-3b/*.png` | The top of the engine check page when it had finished, in each browser |
| `docs/verification/phase-3b/summary.json` | The five browsers in short |
| `docs/verification/phase-3b/engine-memory-node.json` | Memory and time of the 66 jobs measured in Node |
| `docs/verification/phase-3b/edits-vs-server-engine.json` | The 39 jobs and 710 pages of the comparison with the server engine |
| `docs/verification/phase-3b/form-fields-vs-server-engine.json` | The fields of the form samples as both engines describe them |
| `docs/verification/phase-3b/result-sizes.json` | The sizes of results, server engine and local engine |
| `docs/verification/phase-3b/rust-dependencies.json`, `rust-advisories.json` | The packages of the modules with their licences; what the advisory database says |
| `tests/engine/reference/manifest.json`, `tests/engine/reference/files/` | The 253 cases with what the engine has to make of them, and the 43 sample files |
