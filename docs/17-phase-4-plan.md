# Phase 4 plan - the conversions, signing, and the tools that leave

Status: written on 4 December 2026, on the word to go straight on once the two older faults were closed (`docs/16-two-faults-closed.md`). Phase 4 of the local-processing plan (`docs/08-local-processing-plan.md`, sections 6 and 9) moves the last eight tools into the browser and takes three out of the interface; after it the application has the 43 tools of version 1 and none of them needs a server. This page says how: the scope, the steps and their order, the decisions that could be taken before anything was built, the quality bar for the Office conversions with its thresholds - **fixed here, before the first run** -, the acceptance criteria, and what is open. Section 8 keeps three kinds of statement apart, as the plans of phases 2 and 3 did: what a trial outside the application showed, what the product was measured to do, and what is intended.

Phones, Safari and a real host stay deferred, as decided for phase 2 and confirmed for this phase. The limits for phones stay provisional.

## 1. Scope

| Tool | Today | In version 1 | Step |
| --- | --- | --- | --- |
| Word to PDF | Server: LibreOffice. `.docx`, `.doc`, `.odt`, `.rtf` | Office module. `.docx` only. **Ships only if it passes the bar of section 5** | 4a |
| Excel to PDF | Server: LibreOffice. `.xlsx`, `.xls`, `.ods`, `.csv`; "Fit each sheet on one page" | Office module. `.xlsx` and `.csv`. **Ships only if it passes** | 4a |
| PowerPoint to PDF | Server: LibreOffice. `.pptx`, `.ppt`, `.odp` | Office module. `.pptx`, and `.ppsx` if it converts like `.pptx`. **Ships only if it passes** | 4a |
| Linearize PDF | Server: qpdf | qpdf compiled to WebAssembly - the helper Optimize PDF already brings | 4b |
| PDF to PowerPoint | Server: editable text, or page pictures | Page pictures only: one slide a page, each a picture of the page. The mode with editable text leaves (held back: `docs/08-local-processing-plan.md`, section 6) | 4b |
| HTML to PDF | Server: a headless browser; web addresses, files, pasted code | Files and pasted code only, drawn by the visitor's own browser and saved through its print dialog. No web addresses | 4b |
| Sign PDF | Server: the editor for a visible signature, pyHanko for a digital one | The editor as it is local since step 3b; a digital signature made on the device - the certificate and its password never leave it | 4b |
| EPUB to PDF | Server: MuPDF | Decided in step 4c between two routes, by the quality bar (section 7) | 4c |
| PDF to Word, PDF to Excel, PDF to PDF/A | Server | **Leave the interface**: registry, pages, server path, tests | 4b |

Eight tools arrive and three leave: 35 + 8 = 43 local tools of 43. A tool of step 4a that does not pass its bar is held back like PDF to Word, and the count is then lower; the plan does not lower the bar to keep the count.

## 2. Where the modules stand

The three modules that run tasks are at their targets, and nothing of phase 4 goes into them:

| Module | Compressed (Brotli) | Target | Room |
| --- | ---: | ---: | ---: |
| core | 298,771 bytes | 300,000 | 1,229 |
| edit (holds the core) | 358,383 | 360,000 | 1,617 |
| render (holds core and edit) | 1,590,380 | 1,600,000 | 9,620 |

A target is not raised to make room (`scripts/build-engine.mjs`); it was raised once, for the picture decoders, on a decision. So every tool of this phase is built from what a visitor already fetches for other tools, or brings a module of its own that only it fetches:

| Tool | Built from | New, and fetched by this tool only |
| --- | --- | --- |
| Word, Excel, PowerPoint to PDF | - | **The Office module** (section 4) and font files |
| Linearize PDF | The core's answer to "can this file be opened" (`describe-pdf`), and the qpdf helper | Nothing |
| PDF to PowerPoint | The module that draws pages, as PDF to JPG uses it; the worker's archive writer (`src/engine/zip.ts`) | Nothing in a module: the presentation is an archive of the pictures and a few small texts, put together by the worker |
| HTML to PDF | The browser | Nothing |
| Sign PDF | The module of the tools that put something on pages, for the visible signature | **A signing module** for a task that brings a certificate (section 6.4) |
| EPUB to PDF | Section 7 | Section 7 |

## 3. The order of the steps, and why

1. **4a first: the Office module.** It is the largest unknown of the phase - a converter from another author, forty times the size of the core, with a trial behind it that showed real defects (`docs/09-phase-2-plan.md`, section 11.1) - and three of the eight tools stand or fall with it. As the renderer in phase 3, it is measured before anything is built on it: the module is built in the product, a document set is converted, and the three tools are judged against the bar of section 5. Only what passes is wired into the pages.
2. **4b: the tools around what exists.** Linearize PDF, PDF to PowerPoint, HTML to PDF and Sign PDF each lean on something the application already has. The three tools that never become local leave the interface in this step, and the registry then says "local" for every tool but those of 4a that are not through yet and EPUB.
3. **4c: EPUB to PDF, and closing the phase.** EPUB waits for 4a, because one of its two routes is the typesetter inside the Office module.

Each step ends like the steps before it: the application complete and runnable, the acceptance criteria of section 9 checked and recorded, a commit and a tag.

## 4. Step 4a - the Office module

### 4.1 What it is

The converter is `office2pdf` 0.11.1 (Apache License 2.0), which reads `.docx`, `.xlsx` and `.pptx` and typesets with Typst 0.15 (Apache License 2.0). It is written in Rust, has no C code in it, and runs in WebAssembly. A trial outside the application built it and converted six documents (`local-engine-spike/office`, 2 December): 43.3 MB as a file, 12.0 MB compressed, of which 21 MB are code and 22 MB embedded data - mostly fonts.

In the product it is a workspace of its own, `local-engine/office`, apart from the engine's (`local-engine/Cargo.toml`):

- **It is built for WebAssembly only.** The engine's other modules exist as a native program too, which the tests compare them with; the converter does not, and `cargo test --workspace` must not build 400 packages for it. So the Office conversions have no native reference: their results are judged against LibreOffice (section 5) and held by tests of the WebAssembly build in Node.
- **Its interface is Paperloom's own** (`local-engine/office/src/lib.rs`), not the converter's: fonts are handed in as files, the options a tool page offers are set - the paper, the orientation, the sheets of a workbook, hidden slides -, a workbook is laid out as an Excel with a Latin interface prints it (the converter's own default is a Korean one), and a document comes back as a PDF with what the converter had to remark.
- **It never shares a memory with a visitor's other tasks.** It is a module of its own, in the worker of its task.

### 4.2 Loading

The module is the largest file a visitor can be made to fetch, by a factor of seven. The rules that hold for every engine file hold for it, and are checked for it by name:

- **No page fetches it**, not the pages of the three tools either. The first task of one of the three tools does, when its first file is about to be converted, and the page says before the task starts what will be fetched and how large it is.
- **No other tool fetches it**: not the core's, not the editor's, not the renderer's. The static build's check ("a page asks for an engine file before a task needs it") and a step of the desktop verification ("a task fetches the right module") are extended to it.
- **Fonts are files of their own**, fetched by the task that needs them, like the fonts for other alphabets since step 2b: metric-compatible stand-ins for the fonts Office documents ask for most - Liberation Sans, Serif and Mono for Arial, Times New Roman and Courier New, Carlito for Calibri, Caladea for Cambria (all under the SIL Open Font License). In the trial they were 20 files, 7.0 MB, 2.8 MB compressed. Which of them a document needs is known once its fonts are read: the worker fetches those styles and no others.
- **Whether the module can shed the fonts it embeds** - Typst's own, which Office documents do not ask for - is measured in this step. The converter's build for WebAssembly keeps them by its own rule; taking them out means changing how it is built, and is done only if what a visitor fetches gets clearly smaller and no document of the set looks different.

### 4.3 Memory, and phones

- The module's memory is its own; the estimate for a task is made from what is measured in this step - the module, its fonts, and what a document of a given size takes while it is typeset - and the page shows the limit of the device and refuses what cannot fit, as for every local tool.
- **On the smallest device classes the page asks first**, for every Office document, before the module is fetched: the download is larger than everything else the site has together, and a phone that is short of memory should not start it by accident. The sentence names the size. The classes and their limits stay provisional until real phones are measured.
- One document at a time in one worker, and the worker is let go after the task: the memory of a WebAssembly module grows and does not shrink.

### 4.4 What the three tools offer

The registry's options stay, with one change of substance per tool:

| Tool | Accepts | Options | Not in version 1 |
| --- | --- | --- | --- |
| Word to PDF | `.docx` | None, as today | `.doc`, `.odt`, `.rtf` |
| Excel to PDF | `.xlsx`, `.csv` | "Fit each sheet on one page", as today, if the converter can be made to do it; otherwise the option leaves and the page says that a sheet is printed as its own page setup says | `.xls`, `.ods` |
| PowerPoint to PDF | `.pptx`, `.ppsx` | None, as today | `.ppt`, `.odp` |

A `.csv` file is not a workbook: the tool reads it - comma, semicolon or tab, quoted fields, UTF-8 or UTF-16 with or without a mark - and hands the converter a workbook made of it.

## 5. The quality bar for the Office conversions

This is criterion C5 of the review of 2 December and section 11.1 of `docs/09-phase-2-plan.md`, made exact. **The thresholds below are fixed before the product's module has converted a single document of the set**; if one of them turns out to be wrong - too strict for differences nobody would call a defect, or blind to one - it is changed in this page with the reason, not silently.

### 5.1 The document set

Written by programs, so that each document is there for one feature and says so (`scripts/make-office-samples.py`, with python-docx, openpyxl and python-pptx, which are development tools); a few documents written by LibreOffice and by hand complete it where those libraries cannot write a feature. None is a real document.

| | Feature classes |
| --- | --- |
| Word | Plain paragraphs and headings; character formatting (bold, italic, underline, colour, size, sub- and superscript); alignment, indents, spacing, tabs; lists, numbered and nested; tables - borders, shading, merged cells, a table across a page break, a nested table; pictures - inline, wrapped, cropped; headers and footers with page numbers, a different first page; page breaks, section breaks, landscape and portrait in one document, columns; footnotes; a table of contents; fonts - the five families with stand-ins, a font nobody has; a chart; text boxes and shapes |
| Excel | Column widths and row heights; number formats - integers, decimals, thousands, percent, currency, scientific, fractions; date and time formats; fonts, fills, borders, alignment, wrapped text, merged cells; several sheets, a hidden sheet; print area, repeated title rows, page breaks; orientation, scaling, fit to a page; a wide sheet that spills over pages; formulas with cached values; a chart; conditional formatting; `.csv` in three dialects |
| PowerPoint | Title and content layouts; text with bullets and levels; text that shrinks to fit; shapes with fills and outlines, lines and arrows, a group; pictures, cropped and not; a table; backgrounds - a colour, a gradient, a picture; a master with a logo and a footer; slide numbers; a chart; a hidden slide; 4:3 and 16:9; `.ppsx` |

### 5.2 The reference

Each document is converted by LibreOffice 26.8 on the development computer - today's server engine - and both PDFs are drawn by MuPDF at 100 dots per inch and read by it. LibreOffice is not Word: where the two results differ and the converter is the one that is right by the file, a person decides, and the decision is written down with the document.

### 5.3 What is compared, and the thresholds

For every document:

| | Measure | Threshold |
| --- | --- | --- |
| A | Number of pages | Equal |
| B | Size of every page | Within 1 point |
| C | The words of the document, in reading order, against the reference (`difflib` on the two lists of words) | A ratio of 0.98 or more; and every number and date of a spreadsheet as the same text, exactly |
| D | The words of every page against the words of the same page of the reference | 0.90 or more: a few words may move to the next page where lines break differently, a paragraph may not |
| E | The share of a page that is not white, against the reference | Within 3 points of a hundred |
| F | Where the ink of a page lies: the page as a grid of 24 by 34 cells with the share of ink in each, correlated with the reference's | 0.80 or more for a page of text; 0.70 where a picture, a chart or a filled shape takes more than a quarter of the page |
| G | The check of the feature the document is there for, written with the document: the header on every page and its page number; the columns of a table within 5 points of where the reference has them; a picture or a chart with its area within 10 % of the reference's; the fills and borders that should be there, by the colour of sample points; bold and italic where the reference has them; a hidden sheet or slide absent | Passes |

A page passes when D, E and F hold; a document passes when A, B, C and G hold and every page passes.

### 5.4 The decision

- **A tool ships** when every feature class of its row has a document that passes, and at least nine documents in ten pass.
- **A feature class that fails** is fixed where the fault is ours (the interface, the fonts, the options); is **stated as a limit in one sentence on the tool page** where the converter does not draw something that the rest of a document does not depend on - a chart, say - and the result says so for every document that has it; or, where pages come out wrong in ways a visitor cannot foresee, **the tool is held back**.
- **A look by a person** at side-by-side sheets of every feature class comes before the decision, and the sheets are kept with the record.
- The decision, with every number, is `docs/18-phase-4a-verification.md`.

## 6. Step 4b - the tools around what exists

### 6.1 Linearize PDF

Up to 20 files. For each, the core answers whether it can be opened - with the answers a visitor knows: a password is needed, the password is wrong, not a PDF, damaged - and how many pages it has; then **the file as it came** goes through qpdf, which arranges it and keeps its protection exactly as it was. That is what the server does today with the same program. The result says when a file was arranged already. A task fetches the core and the qpdf helper, 0.30 and 0.36 MB, and nothing else. Memory as measured for the fast web view of Optimize PDF: three and a half times the file.

### 6.2 PDF to PowerPoint

One slide a page, each a picture of the page: the module that draws pages makes the pictures as it does for PDF to JPG, and the worker puts them into a presentation - an archive of the pictures, one small description a slide, and the fixed parts every presentation has. The slides have the size of the first page, as today; a page of another size is fitted and centred. The tool page loses its choice between two modes and says what a slide is. The result is judged by programs that had no part in it: python-pptx reads it, LibreOffice converts it back to a PDF whose pages are compared with the pages that went in, and PowerPoint's own schema is not available here - which is said in the record.

### 6.3 HTML to PDF

- **What is converted**: an `.html` file, or code that is pasted. Not a web address: a page cannot fetch another site, and this application fetches nothing.
- **How**: the document is shown in a frame without rights - no scripts, no forms, no access to the site - under the policy of the site, so that **nothing it names is fetched from anywhere**: pictures and styles inside the file are shown, those behind an address are not, and the page says so before the dialog opens. The paper, the orientation, the margins and the backgrounds are set as print rules, and the browser's print dialog is opened for the frame; the visitor chooses "Save as PDF".
- **What changes for a visitor**: one more click, and the PDF is written by the browser - so there is no result panel and no file the page could offer again. "Screen width" and "one long page" leave where the print engine cannot do them; that is measured per browser in this step.
- **What can be tested**: that the frame holds the document with the rules it should have; that no request is made for anything the document names; that a script in the document does not run; that the dialog is asked for. In Chromium the print engine can be driven without the dialog, and its PDF is compared with the document. What the dialog of each browser then writes is looked at by a person once per browser.

### 6.4 Sign PDF

- **The visible signature** is what Add signatures does since step 3b, with the same module.
- **The digital signature** is made by a module of its own, fetched instead of that one by a task that brings a certificate; it holds the core, the tools that put something on pages, and the signing: reading the PKCS#12 file with its password (the old and the current ways of protecting one), building the signature in the form PDF readers expect (a detached CMS signature over the byte range, SHA-256, with the signer's certificate and the chain the file brings), written as an addition to the file so that what was there stays byte for byte. RSA keys, and elliptic-curve keys on P-256 and P-384. Reason, location and signer name as today; "Certify: forbid any further changes" as today.
- **No time stamp from a time-stamping service**: that is a request to another site with a digest of the document, and this application makes none. The signature carries the time of the device, as today's does, and the page says so.
- **The certificate, its password and the private key stay in the worker's memory for the task** and are dropped with it; no marker of them may occur in any request, which the verification checks with a certificate made for it.
- **Judged by verifiers that had no part in it**: pyHanko's validator and MuPDF read every signed file - the signature is intact, covers the whole file, names the certificate; a file changed by one byte afterwards fails; a certified file says that no changes are allowed. The cryptography is the RustCrypto project's (MIT or Apache 2.0); its packages, sizes and known faults are recorded when they are added.

### 6.5 The tools that leave

PDF to Word, PDF to Excel and PDF to PDF/A are removed from the registry, the pages, the routes, the server path, the tests and the texts. Their addresses answer "not found", like the pages that left in phase 1. The Python packages only they needed are named for removal in phase 5, with the server.

## 7. Step 4c - EPUB to PDF

An e-book is an archive of chapters written as web pages, with styles, pictures and a table of contents. Two routes, tried on the same set of books before one is built:

| Route | For it | Against it |
| --- | --- | --- |
| **The typesetter of the Office module**: the chapters are read into the converter's document model and typeset | A PDF as a file, like every other tool; page size, margins, font size and a table of contents as today's options | The module's download; only the formatting the reader of chapters understands - not a style sheet as a browser understands it |
| **The browser's print engine**, as for HTML to PDF: the chapters in a frame, printed through the dialog | A browser draws web pages best, and nothing is fetched | One more click; no result file; page numbers and a table of contents with page numbers are the print engine's to give |

The bar is that of section 5 in spirit - the text of every chapter in order, pictures in their place, headings as headings, the table of contents leading to the right pages - against today's server result. If neither route passes, the tool is held back.

## 8. What is measured, what is tried, what is planned

| Statement | Kind |
| --- | --- |
| The converter builds for WebAssembly: 43.3 MB, 12.0 MB compressed; fonts 7.0 MB, 2.8 MB compressed; six documents converted with the page and word counts of LibreOffice; defects seen: date and scientific number formats, banded shading in wrapped table rows, a default paper size, line breaks | **Trial outside the application** (2 December) |
| qpdf arranges a file for fast web view in the browser, three and a half times the file in memory | **Product**, measured in step 3c |
| The module that draws pages makes the pictures of pages; the worker writes archives | **Product**, steps 3a and 2b |
| The visible signature of the editor | **Product**, step 3b |
| Everything else on this page | **Planned**; each step's record says what became of it |

## 9. Acceptance criteria

A step is done when all of these hold for its tools, on the desktop browsers of the earlier steps (Chrome, Edge, Brave, Firefox, the WebKit build for Windows):

1. **Nothing is transmitted.** With marked files - and a marked certificate with a marked password - no marker occurs in any request, the site receives nothing but GET requests for its files, and nothing reaches another origin.
2. **The Office module and its fonts are fetched by the tasks that need them and by nothing else**; no page fetches an engine file; the core stays within 300,000 bytes, and the two other modules within their targets.
3. **Every earlier result is the file it was**: the 347 cases of the reference, byte for byte.
4. **The Office tools pass the bar of section 5, each for itself**, or are held back; what a tool does not do is said on its page in one sentence.
5. **Results are judged by programs that had no part in them**: MuPDF and qpdf for every PDF; LibreOffice and python-pptx for a presentation; pyHanko and MuPDF for a signature.
6. **Memory**: an estimate for each tool from what was measured, the limit of the device shown, a task that cannot fit refused before anything is fetched; on the smallest classes an Office document asks first.
7. **Failures are answers**: a protected or damaged Office document, a file that is not what its name says, a wrong certificate password, a certificate that has expired - each a sentence, none a crash, and the page works on.
8. **The interface keeps its design and its workflows**; where a tool changes for a visitor - HTML to PDF through the print dialog, PDF to PowerPoint without editable text, the formats that are not read any more - the page says so before the task.
9. **No dependency without its record**: licence, size, and what is known against it; the licence texts travel with the modules.
10. **The suites pass**: the Rust tests, the tests of the WebAssembly build in Node, the browser test, the desktop verification in five browsers, and - until phase 5 - the engine tests and the HTTP tests of the server for what the server still does.
11. **A fresh clone** installs and builds with nothing but Node.

## 10. Decided here, and open

Taken as recommended, since the word was to go straight on; each can be turned around without lost work if said before its step:

1. **Office first** (section 3).
2. **`.csv`** is read by the tool itself and handed on as a workbook; **`.ppsx`** ships if it converts like `.pptx`.
3. **The fonts**: the five stand-in families as files of their own. Documents that ask for other fonts get the nearest of them, and the result names every font that stood in.
4. **No time stamp** in a digital signature (section 6.4).
5. **HTML to PDF shows nothing that is behind an address** (section 6.3).
6. **PDF to PowerPoint draws its pictures at 200 dots per inch**, as today's server does in that mode - there as JPEG where a page holds photographs and as PNG where it does not. Which of the two the local tool writes is measured in step 4b against the size of the result and the look of text.

Open, and for the steps to answer: whether the Office module can shed the fonts it embeds (4a); whether "Fit each sheet on one page" can be kept (4a); which of the two routes carries EPUB (4c); and, as before, everything on a phone, in Safari and on the real host.

## 11. The first run (4 December 2026) - not yet the decision

The module was built in the product and the measures of section 5.3 were applied as they stand, to a first set of 22 documents (`scripts/make-office-samples.py`: 8 for Word, 7 for Excel, 7 for PowerPoint - not yet every class of section 5.1). The numbers are in `docs/verification/phase-4a/first-run.json` and `first-run-converted.json`. This section is the state of the work, so that what is known is written down; the decision of section 5.4 needs the whole set, the corrections below and a person's look at every class.

**The module.** `local-engine/office` builds for WebAssembly in 11 minutes without the network: 46.1 MB as a file, **12.7 MB compressed** (the trial: 43.3 and 12.0). It starts in Node in under a second, converts each of the 22 documents in 23 to 924 thousandths of a second, and its memory stood at 152 MB after the 22 with the 20 font files (7.4 MB) handed in. Every document came back as a PDF; none failed. The converter names every font that stood in: Carlito for Calibri, Caladea for Cambria, the Liberation families for Arial, Times New Roman and Courier New.

**The measures, as fixed:**

| | Documents that pass | Pages that pass |
| --- | --- | --- |
| Word | 5 of 8 | 10 of 14 |
| Excel | 2 of 7 | 4 of 16 |
| PowerPoint | 6 of 7 | 12 of 12 |

**What is wrong in the results** - looked at, page beside page:

- **Excel writes three kinds of numbers wrongly.** A number in scientific notation comes out as "0.00" where it is small and as a row of "#" where it is large; a number with leading zeros ("00042") loses them. Dates, times, percent, currency, thousands, fractions and negative numbers in brackets are right; "2:05 PM" is written "2:05 pm". Wrong numbers are not a limit that a sentence on a page can cover: this is fixed in the converter, or the tool is held back.
- **A chart in a workbook is not drawn**: a frame with its title and its kind stands where it should be. A chart on a slide is drawn, and agrees with the reference.
- **A long table in a Word document takes five pages where the reference takes four**: its rows are taller.
- **A sheet fitted to the width of a page with its title row repeated** takes three pages against four.
- Still to be looked at: the landscape page after two portrait ones (the ink lies elsewhere), and where text that overflows a narrow cell is cut.

**What is wrong in the measures**, and is changed before the next run, with these reasons:

- **C counts a bullet as a wrong word.** LibreOffice writes the bullet of a list as a sign of the Symbol font that has no meaning outside it; the converter writes "•". The words are compared after such signs are read as bullets. That is the whole difference in the document of lists.
- **The check of pictures (G) compares the boxes of the pictures in the two files.** A cropped picture is stored whole and clipped by one program, and cut by the other: the page looks the same - it was looked at - and the boxes differ by a fifth. The check will compare where a page is covered by pictures as it is drawn.
- **F is blind on a page that is a table of numbers from edge to edge.** Ink lies everywhere alike; rows that are a fiftieth of a page taller move all of it against a grid of 34 rows, and the measure falls to nothing for two pages that look the same. For such pages the positions of the columns and the number of rows on the page say more, and are measured instead.
- **The reference had the computer's own way of writing numbers** ("12,34,568"). LibreOffice now runs with a profile of its own, set to the formats of the United States (`scripts/experiments/office-reference.py`); the table above is from that reference.

**Where the reference is not the judge.** How many rows fit a page differs between LibreOffice and the converter by three in fifty, and neither is Excel. Which is nearer to Excel cannot be said on this computer, which has no Excel; it is said in the record, and a difference of this kind is not held against a tool.

**Next in step 4a**: the rest of the document set; the three corrections of the measures; the number formats in the converter (`office2pdf` is under the Apache License 2.0 and can be carried with a correction); whether the module can shed the fonts it embeds; then the decision for each of the three tools, and only for those that pass the pages, the worker and the loading rules of section 4.2.
