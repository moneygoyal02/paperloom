# Between phase 3 and phase 4 - two older faults closed

Status: built and verified on 4 December 2026, on desktop browsers, before phase 4 began. Step 3c had found two faults that were older than itself and had left them open, because both reach into modules that were finished (`docs/15-phase-3c-verification.md`, section 11, items 13 and 14). They were to be closed first, "while the core module is still clean", and the core was to stay within its 0.30 MB. This page is the record of that: what the faults were, what was changed, what was run, and what is still true afterwards. A third thing was decided at the same time and is recorded here as well: text recognition reads English and nothing else in the first version, and its languages became a list to which a file can be added without building the engine.

Phones, Safari and the real host stay deferred, as before.

## 1. In short

| | Before | Now |
| --- | --- | --- |
| A layer that a file keeps switched off | Showed in what Merge PDF, Split PDF, Extract pages into separate files and Organize PDF across files made of the file | Stays switched off: what a file says about its layers travels with its pages |
| A form field or a remark that brings no picture of itself | Was missing from pages that were drawn or read: PDF to JPG, PDF to PNG, PDF to TXT, PDF to HTML, Flatten PDF to pictures | Is drawn and read with the picture this engine draws for it |
| An empty form field without a picture, flattened | Left nothing on the page - not its ground, its border or the words of a button | Is drawn as its description asks (the gap of step 3b: `docs/14-phase-3b-verification.md`, section 11, item 3) |
| The core module | 297,571 bytes compressed | **298,771 bytes: within its target of 300,000** |
| The module of the tools that put something on pages | 356,099 | 358,383 (target 360,000) |
| The module that draws pages | 1,584,232 | 1,590,380 (target 1,600,000) |
| Languages of text recognition | English, written into the worker as the name of one file | English, as the one entry of a list that the build, the page and the worker follow; a second entry needs no change to the engine and no Rust |

## 2. Layers

**The fault.** A PDF can draw a part of a page on a layer and keep that layer switched off: a draft remark, a second language, the dimensions of a plan. Which layers there are and which of them a reader shows is said once for the whole file, in its catalog (`/OCProperties`) - not on the pages. A tool that makes a document from the pages of another takes the pages and what they use, and builds a catalog of its own. The statement stayed behind, and a reader of the result showed every layer: what the file had hidden was on the page.

**Which tools had it.** Step 3c wrote "Merge, Organize, Split, Extract pages and Remove pages". The new tests, run against the core as step 3c committed it, are more exact: four of six fail there, two pass.

| Tool | How it makes its result | On the code of step 3c |
| --- | --- | --- |
| Merge PDF | Takes the pages of every file into a new document | **Hidden layers showed** |
| Organize PDF with pages of several files, or with an empty page | The same | **Hidden layers showed** |
| Split PDF | Copies the pages of each part into a new document | **Hidden layers showed** |
| Extract pages, each into a file of its own | The same | **Hidden layers showed** |
| Extract pages into one file; Remove pages; Organize PDF within one file | Changes the file itself, which keeps its catalog | Was right, and is |

**What was changed** (`local-engine/crates/core`):

- `pages.rs`: `layers_of` reads what a document says about its layers. `copy_pages` - Split PDF, Extract pages - brings that statement along, with everything it names, **when one of the copied pages uses a layer**; a part whose pages use none says nothing about layers and holds none.
- `merge.rs`: when a file is taken over into another document, what its catalog said is noted before the catalog goes - the fields of its form, as since step 2b, and now its layers (`Stated`). `join_layers` makes one statement of them for the new document: every layer of every file; switched off those their file does not show, whether the file names them or says "all are off but these"; and the order in which a reader lists the layers, the groups of which one can be on, and the locked ones, file after file.
- `select.rs`: Organize PDF uses the same when it puts pages of several files together.
- The report of Compare PDF, which step 3c had given a statement of its own, now uses the core's (`render/src/compare.rs`, 60 lines less). The proof of Redact PDF, which reads a page once with every layer showing and draws it once as the file shows it, takes the statement out and puts it back (`render/src/redact.rs`).

Not carried into a document that is made of several files: a second or third arrangement of layers that a file may offer its reader to choose from (`/Configs`), and the name a file gives its usual one. A part of one file - Split PDF, Extract pages - keeps the statement of its file whole. Two files that are merged keep their layers apart, also where they bear the same name: a reader lists them file after file.

## 3. Fields and remarks without a picture of themselves

**The fault.** A field of a form, a mark on text, a stamp: each lies on a page as an annotation, and most bring a picture of themselves, which is what a reader shows. Some do not. A form may ask its reader to draw the fields from what they hold; a simple program may write a remark as a few numbers and nothing else. A reader then draws them as it sees fit. The renderer of this engine draws the picture an annotation brings and nothing else - so such fields and remarks were missing from pages as pictures and from their text, since step 3a.

**What was changed.**

- **A reader's pictures, lent for the reading** (`local-engine/crates/edit/src/looks.rs`, `render/src/doc.rs`). When a file is opened for a tool that draws pages or reads their text, the lists of annotations of its pages are looked through. Nearly every file brings its pictures, and nothing more happens. Otherwise every field and remark that a reader would have to draw itself is given the picture this engine draws for it, the document is written out once for the renderer, **and the pictures are taken back**: a tool that looks at pages and then writes the document - Crop PDF, Compress PDF, Redact PDF - writes it as it came. A test holds that (`render/tests/looks.rs`).
- **Fields** (`edit/src/forms.rs`): the value of a text field, a drop-down or a list, in the font, the size and the colour the field names, on the ground and inside the border its description asks for; a check box or a radio button with its ground and border, and its mark where it is on; a button with the words that are written on it. Also where a field holds nothing - and, as since step 3b, for every field that holds text where the form asks its reader to draw the fields, whatever pictures the file brings.
- **Remarks** (`edit/src/annotations.rs`, `looks.rs`): as since step 3b a mark on text, a rectangle, an ellipse, a line with its arrow, a drawing by hand; new, a polygon and a line of several stretches; and, for pages that are drawn or read, the three whose look is a reader's own choice - a note as a small sheet, a stamp as its name in a frame ("NOT APPROVED"), a typed comment as its words in its box.
- **Flatten PDF** makes the same pictures part of the page, with one exception that step 3b decided and that stays: a stamp, a note or a typed comment without a picture is left as an annotation, and the result says how many were. How they look is a reader's choice, and Flatten PDF does not write a choice of its own into a file. (The code for these three is therefore not in the module of the tools that put something on pages, which would have passed its target with it: 361,690 bytes against 360,000.)
- **Redact PDF**: the search reads what a reader shows, so a name that only a field holds is found, and goes with its field. The proof reads and draws a page before and after; it now gives the page as it is afterwards the same pictures, or every page with such a field would have failed it and become a picture of itself. A test holds both, and fails without the change.

**Not drawn**, and said in `docs/06-features-and-limitations.md`: an empty place for a signature (MuPDF draws a flag of its own there); the sign of an attached file; letters outside the Latin alphabet in a value that brings no picture, because the fonts for other alphabets are fetched by the tools that write text and not by those that read it; a wavy underline is drawn straight.

## 4. Text recognition: English only, and a list of languages

**Decided on 4 December 2026**: the first version reads English and nothing else, and the tool says so. The switch of PDF to TXT reads "It reads English only, takes a few seconds a page, and fetches a few megabytes the first time." The browser test looks for that sentence.

**The structure.** The language used to be written into the worker as the name of one file. It is now the one entry of a list, and nothing but the list knows a language:

- `scripts/engine-helpers.mjs` names the files of language data, each with the code and the name of its language. `npm run build:helpers` copies a file to `public/engine/` under a name that carries its checksum and records it in the manifest of the engine (`public/engine/manifest.json`, `OCR_LANGUAGES` in `src/engine/generated/manifest.ts`). **It does not build the engine and needs no Rust**: `scripts/build-engine.mjs --helpers` records the helpers again and leaves the modules as they are committed. Nor does it need the files the other languages were once copied from: a file that is committed, and is the one its checksum names, stays.
- `src/engine/languages.ts` is what everything else follows. The page offers a choice of language as soon as the list has a second entry (`src/lib/tools/registry.ts`). A task is read in the language it names, or in the first of the list. The worker fetches the data of that language, with its checksum, when a page needs it, and starts the reader anew for a task in another language (`src/engine/worker.ts`, `jobs.ts`). A task that asks for a language the build has no data for is refused with a sentence, before anything is fetched.
- The engine does not change, because it never knew a language: it draws a page without text and hands the picture to whatever reader its surroundings give it (`local-engine/crates/render/src/ocr.rs`).
- The checks follow the list as well: the static build counts the helper files of the manifest, the engine check reads the language of its scan from the list, and the desktop verification takes the helper files from the manifest.

**To add a language**: fetch its `.traineddata` file, add one entry to the list, run `npm run build:helpers`. `docs/04-deployment.md`, section 8, has the steps, and what is to be looked at with a new language - its size, the memory of the reader, the licence note, and the two tests that hold the decision of the first version.

**Tried once, with German**, in a copy of the working files that was deleted afterwards (`docs/verification/two-faults-closed/second-language-check.json`):

| | |
| --- | --- |
| The copy | Every file git tracks or would track; no Rust on the path; no `tools/` folder, so not the file the English data was copied from |
| The steps | `npm ci`; `scripts/setup-tools.ps1 -Tools tessdata -OcrLanguages deu` (1,525,436 bytes from tessdata_fast); one entry in `scripts/engine-helpers.mjs`; `npm run build:helpers` |
| What differed from the working files afterwards | Three files - the entry, `public/engine/manifest.json`, `src/engine/generated/manifest.ts` - and the new file of language data. **The seven modules were the same files, byte for byte** |
| The checks of the project in the copy | `npm run check:engine`, `npm run check:helpers`, the type check and `npm run build:static` with all its checks passed, the last with five helper files |
| The page | The switch said "It reads the language you choose"; with the switch on, a choice "Language of the scanned pages" offered English and German |
| A scanned page of five German lines with umlauts, in Node and in Chrome 139 | Read as German: 5 of 5 lines exactly. Read as English, or with no language named: none of the five ("Größe" came back as "GréBe") |
| What a task fetched | For German: the module that draws pages, Tesseract and the German data - not the English. For English: the English data - not the German |
| A language the build lacks ("zzz") | Refused: "Text recognition reads English or German in this application." Nothing was fetched |

Not tried: a language whose letters are not Latin; Firefox and the WebKit build with a second language; two languages on one page, which the tool does not offer.

## 5. What was run

One computer, as in step 3c: Windows 11 Pro (10.0.26340), 12th Gen Intel(R) Core(TM) i5-12500H, 16 logical processors, 31.7 GB of memory, Node v22.14.0. All browsers ran without a window (headless), each with a profile of its own in a temporary folder.

| Check | Result |
| --- | --- |
| Rust tests (`cargo test --workspace --profile quick`) | 224 passed, 0 failed, none left out: the core 55 (6 new, about layers), the tools that put something on pages 49, the module that draws 92 (5 new, about fields and remarks without pictures), the work on pixels 8, fonts 6, picture decoders 4, Brotli 2, password preparation 8 |
| The new tests against the core of step 3c | 4 of the 6 tests about layers fail there, 2 pass (section 2); the test of a redaction beside fields without pictures fails without the change to the proof |
| Nothing is kept between two files (`--features trace-alloc --test keeps_nothing`) | Passes: a job holds the same after every file, also now that a merge notes what each file says about its layers |
| Reference (`npm run check:reference`) | Unchanged on the final build: the native engine gives what `tests/engine/reference` records - 51 sample files and 347 cases, 102 of which must be refused; 40 cases with 78 pictures take their files from the WebAssembly engine |
| The WebAssembly build in Node (`npm run test:local`) | 425 of 425 (413 in step 3c: nine cases, one test of the refusal of a language, two of the list of languages) |
| Engine tests of the server against the Rust engine | 352 passed, 0 failed, in 7 min 24 s; 399 jobs in 275 tests went through the Rust engine. No test and no assertion was changed |
| Engine tests of the server, Python engine | 352 passed, 0 failed, in 9 min 44 s |
| Type check, lint | No errors, no warnings |
| Engine files, helpers, licences, advisories | `check:engine`, `check:helpers`, `check:licences` (113 packages, as before: no dependency was added) and `check:advisories` (148 packages of the lock file and the 2 npm packages of the helpers: no known vulnerability, no notice) pass |
| Desktop verification, five browsers | Chrome 139, Edge 159, Brave 158 and Firefox 161 pass all 36 steps; the WebKit build for Windows passes the 35 that can be run in it. In each of the five: 572 checks of the engine check page pass and none fails (563 in step 3c, and the nine new cases), all 347 cases give the bytes of the reference, the 55 runs through the tools give their 65 results, and none of 81 markers is found in any request. The reports are in `docs/verification/two-faults-closed/` |
| HTTP tests | 136 of 136, in 32 groups; none skipped - the public web page that one test needs answered this time |
| Browser test | 97 of 97 checks, among them the switch of PDF to TXT with the sentence that it reads English only |
| A fresh clone of the commit (`d17a5d0`), installed with nothing but Node - no Rust on the path, no Python environment | Type check and lint clean; `npm run test:local` 425 of 425; `check:engine` and `check:helpers` pass; `npm run build:helpers` leaves no file changed, without Rust and without the file the English data was copied from; `npm run build:static` gives the build that went through the browsers - 321 of its 575 files byte for byte, 210 once the name of the build is set aside, the 43 pages apart from that name and the checksums of their inline scripts, the build report apart from its date; after `npm run build` the server of the clone answers - its health, the homepage, the pages of eleven local tools and of one server tool, the three modules as `application/wasm`, the four helper files |
| The development server (`npm run dev`), with the one-off script of step 3c | 32 checks, all passed: its routes, the engine files with the bytes of their manifest, eleven runs of the tools on the device with the module and the helper each is meant to fetch, a server tool; no warning and no error in the log of the server |
| What the renderer draws, against MuPDF (`compare-rendering.py`, 53 files and the samples of the engine check) | The same 5 of 125 pages beyond the thresholds as in steps 3a and 3c, and no figure of any page moved (`docs/verification/two-faults-closed/rendering-vs-mupdf.json`) |
| What the renderer reads, against MuPDF (`compare-text.py`) | The same words in the same order on 787 of 803 pages as they stand and on 780 in reading order (783 and 776 of 800 in step 3c): the page of remarks now reads the stamp, and the three pages of the new sample with layers read what MuPDF reads - the hidden layer is not part of the text of either (`text-vs-mupdf.json`) |
| What MuPDF and qpdf make of the results with a hidden layer (`scripts/experiments/layers-second-reader.py`, new) | Seven jobs - a merge, a split, an extraction into separate files and into one, a removal, an arrangement across two files and within one - give 10 files with 23 pages. On none does MuPDF draw a red pixel or read the hidden remark; every file whose pages use a layer keeps the hidden one switched off in its catalog, as qpdf's object model reads it, and MuPDF would offer it to a reader switched off; the two parts without a layer say nothing about layers; qpdf finds no fault in any file. The control - the sample with its statement taken out, which is what four of these tools used to make - shows 339 and 343 red pixels and the remark on its two pages (`layers-second-reader.json`) |

**The reference** grew from 338 to 347 cases and from 50 to 51 sample files. The new sample, `layers.pdf`, has two pages that draw a line on a layer the file shows and a red line on a layer it keeps switched off, and a page without layers (`scripts/make-edit-samples.py`, written with pikepdf). Nine cases are new: a merge, a split, an extraction into separate files, a removal and an arrangement across two files, all of files with a hidden layer; the text of that file; and the text, the pictures and a web page of the three samples whose fields and remarks bring no pictures. **Four cases of the earlier steps give other files than they did, and no other**: two results of Flatten PDF and of a form that is filled and locked, which now have the grounds, borders and words of fields that bring no picture (`form-kinds.pdf`: 2,757 to 4,951 bytes); a form drawn by its reader whose box is ticked, with its border; and a web page of remarks, which now holds the word of the stamp. All other cases - the 106 results that step 3c had made smaller among them - are the files they were, byte for byte.

**Looked at**: the three samples drawn by the engine beside MuPDF's pictures of them, and their flattened results drawn by MuPDF beside the forms as they came. What differs is what was known: MuPDF shows the word a drop-down stores ("g", "pro") where the engine shows the one it shows ("Green", "Professional"); MuPDF puts a flag "SIGN" on an empty place for a signature; a stamp and a note look as each of the two chooses.

**In which order.** The Rust tests, the reference and the engine tests of the server ran on the final Rust code, and no Rust file, no case and no sample was changed after them. One file of the pages was changed afterwards - the engine check reads the language of its scan from the list instead of naming English - with the scripts and the tests of section 4. Everything that depends on a build ran after that: the type check, the lint, `npm run test:local`, both builds, the verification in five browsers, the HTTP tests and the browser test.

**The port.** The verification serves the static build on port 4173. Another program on the computer was listening there on this day, so it was run on port 4373 (`--port 4373 --sink-port 4374`); the reports name that address. Nothing else differs from the runs of the earlier steps.

## 6. What is still true

- Phones, Safari and the real host: deferred, by decision.
- The open items of step 3c stand (`docs/15-phase-3c-verification.md`, section 11), but for its items 13 and 14, which this page closes, the gap of step 3b it names, and its item 3, which is now a decision: English only.
- A file with fields or remarks that bring no picture is written out once more for the renderer, like a protected or a repaired file: for such a file a tool that looks at pages holds the file once more than for others. Files of this kind are forms and reviewed documents, not albums; no estimate was changed, and none was measured for it.
- The pictures the engine draws for a note, a stamp and a typed comment are its own choice. Another reader shows them otherwise. Flatten PDF still leaves these three as annotations where they bring no picture.
- A second arrangement of layers (`/Configs`) is not carried into a document made of several files.
- The licence note of the helpers names the English language data; a language that is added has to be named there by hand.
