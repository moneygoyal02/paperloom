# Phase 4 plan - the conversions, signing, and the tools that leave

Status: written on 4 December 2026, on the word to go straight on once the two older faults were closed (`docs/16-two-faults-closed.md`). Phase 4 of the local-processing plan (`docs/08-local-processing-plan.md`, sections 6 and 9) moves the last eight tools into the browser and takes three out of the interface; after it the application has the 43 tools of version 1 and none of them needs a server. This page says how: the scope, the steps and their order, the decisions that could be taken before anything was built, the quality bar for the Office conversions with its thresholds - **fixed here, before the first run** -, the acceptance criteria, and what is open. Section 8 keeps three kinds of statement apart, as the plans of phases 2 and 3 did: what a trial outside the application showed, what the product was measured to do, and what is intended. Sections 4.2, 4.4, 5.1, 5.2 and 5.3 were changed after the first run - each change is marked and has its reason beside it -, and section 12 is the second run and the decision for the three Office tools.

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

- **No page fetches it**, not the pages of the three tools either. The first task of one of the three tools does, when its first file is about to be converted, and the page says before the task starts what will be fetched and how large it is. *Added after the second run:* the module is published compressed - 12.7 MB instead of 46 - in parts that the worker decodes with the Brotli decoder the engine already has: no host has to compress it, and no file of the site is larger than the 25 MiB a static host such as Cloudflare Pages takes.
- **No other tool fetches it**: not the core's, not the editor's, not the renderer's. The static build's check ("a page asks for an engine file before a task needs it") and a step of the desktop verification ("a task fetches the right module") are extended to it.
- **Fonts are files of their own**, fetched by the task that needs them, like the fonts for other alphabets since step 2b: metric-compatible stand-ins for the fonts Office documents ask for most - Liberation Sans, Serif and Mono for Arial, Times New Roman and Courier New, Carlito for Calibri, Caladea for Cambria (the SIL Open Font License; Caladea, as its file says, the Apache License 2.0). In the trial they were 20 files, 7.0 MB, 2.8 MB compressed. *Changed after the second run (section 12.6):* the plan was that the worker fetches the styles a document names and no others. The 20 files are fetched together instead, as one file of 3.0 MB, by every task of the three tools. The typesetter takes a character that the named font lacks from any font it was given; with a family left out such a character can become an empty box, and the document set was measured with all 20. Two megabytes are not worth a result that depends on which fonts happened to be fetched.
- **Whether the module can shed the fonts it embeds** - Typst's own, which Office documents do not ask for - is measured in this step. The converter's build for WebAssembly keeps them by its own rule; taking them out means changing how it is built, and is done only if what a visitor fetches gets clearly smaller and no document of the set looks different. *Measured in the second run (section 12.6):* they are 9.7 MB of the file and 5.1 of its 12.7 MB compressed. They stay in version 1: an equation is typeset in one of them, a sign that the stand-ins lack is taken from them, and the converter was measured with them.

### 4.3 Memory, and phones

- The module's memory is its own; the estimate for a task is made from what is measured in this step - the module, its fonts, and what a document of a given size takes while it is typeset - and the page shows the limit of the device and refuses what cannot fit, as for every local tool.
- **On the smallest device classes the page asks first**, for every Office document, before the module is fetched: the download is larger than everything else the site has together, and a phone that is short of memory should not start it by accident. The sentence names the size. The classes and their limits stay provisional until real phones are measured.
- One document at a time in one worker, and the worker is let go after the task: the memory of a WebAssembly module grows and does not shrink.

### 4.4 What the three tools offer

The registry's options stay, with one change of substance per tool:

| Tool | Accepts | Options | Not in version 1 |
| --- | --- | --- | --- |
| Word to PDF | `.docx` | None, as today | `.doc`, `.odt`, `.rtf` |
| Excel to PDF | `.xlsx`, `.csv` | None. *Changed after the second run:* "Fit each sheet on one page" leaves. The converter prints a sheet as its own page setup says - its paper, its orientation, its scaling, its "fit to", its print area and its breaks, all of which the document set holds - and has no setting that overrules a workbook; the page says so | `.xls`, `.ods` |
| PowerPoint to PDF | `.pptx`, `.ppsx` | None, as today | `.ppt`, `.odp` |

A `.csv` file is not a workbook: the tool reads it - comma, semicolon or tab, quoted fields, UTF-8 or UTF-16 with or without a mark - and hands the converter a workbook made of it.

## 5. The quality bar for the Office conversions

This is criterion C5 of the review of 2 December and section 11.1 of `docs/09-phase-2-plan.md`, made exact. **The thresholds below are fixed before the product's module has converted a single document of the set**; if one of them turns out to be wrong - too strict for differences nobody would call a defect, or blind to one - it is changed in this page with the reason, not silently.

### 5.1 The document set

Written by programs, so that each document is there for one feature and says so (`scripts/make-office-samples.py`, with python-docx, openpyxl and python-pptx, which are development tools); a few documents written by LibreOffice and by hand complete it where those libraries cannot write a feature. None is a real document. *After the second run:* the set has 43 documents - 18 for Word, 15 for Excel, 10 for PowerPoint. One of them holds text boxes written the way Word writes them, by hand: the first such document came from LibreOffice, which writes a text box otherwise, and the difference turned out to matter (section 12.2, item 13). The `.csv` files join it with the tool's own reader of such files, which belongs to the product part of step 4a; the converter never sees a `.csv` file, only the workbook made of it.

| | Feature classes |
| --- | --- |
| Word | Plain paragraphs and headings; character formatting (bold, italic, underline, colour, size, sub- and superscript); alignment, indents, spacing, tabs; lists, numbered and nested; tables - borders, shading, merged cells, a table across a page break, a nested table; pictures - inline, wrapped, cropped; headers and footers with page numbers, a different first page; page breaks, section breaks, landscape and portrait in one document, columns; footnotes; a table of contents; fonts - the five families with stand-ins, a font nobody has; a chart; text boxes and shapes |
| Excel | Column widths and row heights; number formats - integers, decimals, thousands, percent, currency, scientific, fractions; date and time formats; fonts, fills, borders, alignment, wrapped text, merged cells; several sheets, a hidden sheet; print area, repeated title rows, page breaks; orientation, scaling, fit to a page; a wide sheet that spills over pages; formulas with cached values; a chart; conditional formatting; `.csv` in three dialects |
| PowerPoint | Title and content layouts; text with bullets and levels; text that shrinks to fit; shapes with fills and outlines, lines and arrows, a group; pictures, cropped and not; a table; backgrounds - a colour, a gradient, a picture; a master with a logo and a footer; slide numbers; a chart; a hidden slide; 4:3 and 16:9; `.ppsx` |

### 5.2 The reference

Each document is converted by LibreOffice 26.8 on the development computer - today's server engine - and both PDFs are drawn by MuPDF at 100 dots per inch and read by it. LibreOffice is not Word: where the two results differ and the converter is the one that is right by the file, a person decides, and the decision is written down with the document.

*Changed after the first run.* The development computer turned out to have Microsoft Office itself (16.0, build 17932; not activated, which does not keep it from opening and printing). So there are two references, and **where they differ, Office decides**: a Word document is right when it looks as Word prints it.

- **Microsoft Office** (`scripts/experiments/office-reference-microsoft.ps1`): Word, Excel or PowerPoint is started without a window for one document, opens a copy of it read-only, writes the PDF its "Save as PDF" writes, and is closed; one start a document, each with a limit of time. A program that is already running is left alone and its documents are skipped; no setting of Office is changed. A development tool for a computer that has Office - nothing of it is needed to build or to run the application.
- **LibreOffice 26.8** (`scripts/experiments/office-reference.py`), with a profile of its own set to the formats of the United States. It stays the reference wherever Office is not installed, and its results are recorded beside Office's.
- **What Office's PDF says about this computer and not about the document** is not held against the converter, and is written down with the document that shows it (`accepted` in the set's `manifest.json`): Excel here writes numbers and dates the way India does ("12,34,568", "09-03-2026"), where the converter writes them the way the United States does, as LibreOffice does with that profile; and Excel prints a sheet for A4 on the Letter paper of this computer's printer, made smaller - so the workbooks of the set are for Letter, and the one that is for A4 is judged by its words and its numbers.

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

**Corrected after the first run, and once more during the second.** Each correction is here because a measure called two pages different that a person looking at them calls the same, or because it could not see a difference that is one. No threshold was moved to let a document through; `scripts/experiments/compare-office.py` applies what stands here.

- **C: a bullet is a bullet**, whatever sign a program writes for it. LibreOffice writes the bullet of a list as a sign of the Symbol font that means nothing outside it; Word and the converter write "•".
- **C: three more ways of writing the same thing.** The dots that lead the eye across a tab to a page number are passed over, however many of them a program writes. A word with a hyphen counts as its two halves: it is one word in the middle of a line and two where the line breaks. A cell too narrow for its number is filled with number signs, as many as fit: every such row of signs counts as the same word.
- **G: pictures are compared by what a page shows**, not by the boxes of the pictures in the file: the letters of a page are painted over, and what is left is within a tenth of the reference's, or within a hundredth of the page. A cropped picture is stored whole and clipped by one program, and cut by the other; the page is the same and the boxes differ by a fifth. A chart is drawn when a page shows at least half of what the reference shows; a fill is there when its colour covers at least half of what it covers in the reference.
- **G: a header of the first page and the header of the later pages** are each looked for where they belong.
- **A workbook is judged by its cells, not by where the ink of its pages lies.** Excel on the development computer prints a row 14.5 points high and a column of the usual width 48.5 points wide; the converter, which follows Excel on a Mac, 14.0 and 53; LibreOffice 15.0 and 47.4. The three do not agree on how many rows and columns fit a page, and none of them is wrong - Excel itself does not agree with Excel on another computer. So, for a workbook:
  - **A**: its pages within a tenth of the reference's, and within one page at the least.
  - **C**: its words whatever page they are on - 0.98 or more of them in both - and, as before, every number and date as exactly the same text.
  - **S, in the place of F**: its cells in proportion. How far a cell stands from the first cell of its page, across and down, is between 0.85 and 1.15 of the reference's for the middle one of the cells and for nine cells in ten; measured on the first page of the workbook and on every later page that holds the same cells in both results. A sheet with a chart is left out: the lettering of a chart stands where each program's own drawing of it puts it.
  - **D and E** for the pages that hold the same cells in both results; a page that holds other cells because the pages broke after another row is judged with the workbook, by C and S.
- **What a person decided for a document** is written with it (`accepted` in the set's `manifest.json`, each with its reason) and read as the reference's own: the hour of "9:30 AM", which Excel writes without a zero in front and LibreOffice with one, and the numbers Excel wrote the way this computer's region writes them (section 5.2).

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

Open, and for the steps to answer: which of the two routes carries EPUB (4c); and, as before, everything on a phone, in Safari and on the real host. Answered by the second run (section 12): the fonts the Office module embeds stay in it for version 1, and "Fit each sheet on one page" leaves.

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
- **A chart in a workbook is not drawn**: a frame with its title and its kind stands where it should be. A chart on a slide is drawn, and agrees with the reference. *Corrected in the second run:* this was the document, not the converter. The library that wrote the workbook saves a chart without the numbers it draws; Excel and LibreOffice save them with it, and such a chart is drawn (section 12.3).
- **A long table in a Word document takes five pages where the reference takes four**: its rows are taller.
- **A sheet fitted to the width of a page with its title row repeated** takes three pages against four.
- Still to be looked at: the landscape page after two portrait ones (the ink lies elsewhere), and where text that overflows a narrow cell is cut.

**What is wrong in the measures**, and is changed before the next run, with these reasons:

- **C counts a bullet as a wrong word.** LibreOffice writes the bullet of a list as a sign of the Symbol font that has no meaning outside it; the converter writes "•". The words are compared after such signs are read as bullets. That is the whole difference in the document of lists.
- **The check of pictures (G) compares the boxes of the pictures in the two files.** A cropped picture is stored whole and clipped by one program, and cut by the other: the page looks the same - it was looked at - and the boxes differ by a fifth. The check will compare where a page is covered by pictures as it is drawn.
- **F is blind on a page that is a table of numbers from edge to edge.** Ink lies everywhere alike; rows that are a fiftieth of a page taller move all of it against a grid of 34 rows, and the measure falls to nothing for two pages that look the same. For such pages the positions of the columns and the number of rows on the page say more, and are measured instead.
- **The reference had the computer's own way of writing numbers** ("12,34,568"). LibreOffice now runs with a profile of its own, set to the formats of the United States (`scripts/experiments/office-reference.py`); the table above is from that reference.

**Where the reference is not the judge.** How many rows fit a page differs between LibreOffice and the converter by three in fifty, and neither is Excel. Which is nearer to Excel cannot be said on this computer, which has no Excel; it is said in the record, and a difference of this kind is not held against a tool.

*Corrected in the second run:* the last sentence was wrong. This computer has Microsoft Office, Excel included; it was not looked for before that sentence was written. Section 12 is measured against it.

**Next in step 4a**: the rest of the document set; the three corrections of the measures; the number formats in the converter (`office2pdf` is under the Apache License 2.0 and can be carried with a correction); whether the module can shed the fonts it embeds; then the decision for each of the three tools, and only for those that pass the pages, the worker and the loading rules of section 4.2.

## 12. The second run (4 December 2026), and the decision

Decided before it, on the first run: Excel to PDF ships only if scientific notation and leading zeros come out right and the rest of its thresholds hold, and then with a sentence on its page about charts; the document set is completed and the corrected measures are applied for Word and PowerPoint, and the long table in a Word document is put right; PDF to Word, PDF to Excel and PDF to PDF/A stay out; phones, Safari and the real host stay deferred (`docs/08-local-processing-plan.md`, section 10, Q1 to Q3).

The numbers are in `docs/verification/phase-4a/`: `second-run-microsoft.json` (against Microsoft Office), `second-run.json` (against LibreOffice), `second-run-converted.json` (the module: times, memory, sizes, every remark) and `second-run-microsoft-office.json` (which Office printed what). The sheets a person looked at - every page of every document, the converter's on the left and the reference's on the right - are kept beside the project, not in it.

### 12.1 What changed between the runs

- **The reference.** Microsoft Office was found on the development computer, and decides where it and LibreOffice differ (section 5.2).
- **The set**: 43 documents instead of 22, one or more for every class of section 5.1 but the `.csv` files.
- **The measures**: corrected as section 5.3 says.
- **The converter**: nineteen corrections, carried on top of the two crates they belong to (section 12.2).

### 12.2 The corrections the converter is built with

`office2pdf` 0.11.1 (Apache License 2.0) and the reader of workbooks it uses, `office2pdf-umya-spreadsheet` 0.2.0 (MIT), are not copied into the repository. `scripts/build-office.mjs` takes each as it was published - its archive has to hash to the recorded checksum -, unpacks it and applies what `local-engine/office/patches/` holds: exact pieces of text, each replaced by another, and two whole files of ours. Every corrected file is checked before and after by its checksum, so a new version of a crate does not get an old correction; `patches.json` lists them with their reasons. The files that write a number are plain code and have tests of their own, which run natively (`node scripts/build-office.mjs --test`: 32 tests).

In workbooks:

1. **Scientific notation** - "0.00E+00", an exponent in steps of three, decimals that are left out when they are zero - and **leading zeros** ("00042"). These were the two faults the decision hung on.
2. Text between the digits of a number ("000-00-0000", a telephone number), places that stay empty, decimals left out when they are zero, fractions with the denominator Excel chooses or a fixed one, and time that runs past a day ("36:15").
3. "PM" in capitals, and no minus in front of a number that is written as nothing but zeros.
4. **A number without a format** is written the way Excel's "General" writes it in a cell of that width - rounded to the room there is, or in scientific notation - instead of with every digit and cut off at the left.
5. TRUE, FALSE and the errors of formulas stand in the middle of their cells.

Items 1 to 3 were written against a table of eighty formats that Excel itself printed (`excel-number-table.xlsx`: 52 of its rows came out differently before, none does now), item 4 against 43 cells.

In Word documents:

6. The line spacing a table style asks for reaches the paragraphs of its cells: **the long table has the four pages Word gives it**, not five.
7. **A row that may go on on the next page is broken after any line**, as Word breaks it - its rule against a single line at the foot of a page does not hold inside a table. Every page of the long table now ends with the line Word ends it with.
8. The vertical borders of a row of three lines or more have no gap.
9. A paragraph that says "not right to left" runs from left to right. Every paragraph of a document saved by LibreOffice says so, and every one of them came out mirrored.
10. A document that switches automatic hyphenation off is not hyphenated.
11. The gap above the first paragraph of a page is the one Word leaves: after a section break, before a paragraph that asks for a page break, and in a document that begins in columns.
12. **A picture that text flows around** stands beside its paragraph, at the side it is aligned to, and the text keeps clear of it. It was moved to the top of its page, and text was printed over it.
13. **A text box.** Its words stand inside its frame, by the insets the box states: they stood in its corner, across the frame. A box with text above and below it stands as far below its paragraph's top as the document says. A box that text flows around stands beside its paragraph, wrapped as a picture is: it, too, was moved to the top of its page. Found with text boxes written the way Word writes them; the box LibreOffice had written hid all three.
14. A space between the number of a footnote and its text.
15. A chart in a Word document is drawn into the frame the document gives it.

Everywhere:

16. A series without a name is called "Series1", as Office calls it.
17. A chart that was saved without its numbers is a frame with its title, and the result says so.
18. Text that flows around a picture or a text box is narrowed by the paragraph, and the result says so.
19. A chart is no longer said to be "written as a table of its numbers" when it is drawn.

One setting of the converter belongs here, though it changes none of its code: **a font no rule knows a stand-in for is set in Liberation Serif, and the result names it**. Left to itself the converter set such text in the typesetter's own serif and said nothing.

For looking into a conversion, a second module can be built that hands out what the converter gives the typesetter (`node scripts/build-office.mjs --inspect`, `scripts/experiments/office-source.mjs`). The module that ships holds none of that.

### 12.3 The results

Documents that pass every measure, and pages that pass:

| | Against Microsoft Office | | Against LibreOffice | |
| --- | --- | --- | --- | --- |
| Word | **18 of 18** | 33 of 33 | 17 of 18 | 32 of 33 |
| Excel | **14 of 15** | 29 of 29 | 7 of 15 | 31 of 31 |
| PowerPoint | **9 of 10** | 18 of 19 | 10 of 10 | 19 of 19 |

Against Office, two documents do not pass:

- **`excel-chart-bare.xlsx`**, a chart saved without the numbers it draws. Excel reads the numbers from the cells and draws it; the converter draws a frame with the chart's title, and says so in the result. The workbook with three charts that Excel or LibreOffice saved - columns, lines, a pie, each with its title, its axes and its legend - passes: **the converter does draw the charts of a workbook**, from the numbers saved with them. What the first run saw was a workbook written by a library that saves none.
- **`ppt-backgrounds.pptx`, its second slide**, a background that runs from blue to white. PowerPoint's PDF weights the two colours along a curve of its own, in linear light; the converter and LibreOffice mix them evenly. The colours and the direction are right; the converter's slide stays blue further up (0.98 of the page is ink against 0.89).

Against LibreOffice, nine do not pass, and in each Office is on the converter's side or the difference is one of section 5.3: `word-columns.docx` (LibreOffice fills two columns otherwise than Word does; the converter's page is Word's); four workbooks of numbers (LibreOffice writes a number without a format and a fraction otherwise than Excel); two workbooks that are scaled to fit (LibreOffice scales otherwise); the workbook of charts (LibreOffice names a series otherwise in the legend); and the chart without numbers.

By section 5.4 - every feature class with a document that passes, nine documents in ten passing, and a class that fails either fixed, or a limit that one sentence can state:

### 12.4 The decision

| Tool | Decision | What its page says |
| --- | --- | --- |
| **Word to PDF** | **Ships.** | Fonts that may not be passed on are replaced by ones of the same widths; text that flows around a picture or a text box is narrowed by the paragraph, not by the line. |
| **Excel to PDF** | **Ships.** Scientific notation and leading zeros are right, with the table of eighty formats behind them, and every other class passes. | A sheet is printed as its own page setup says. Numbers and dates are written the way the United States writes them, whatever the computer is set to. A chart is drawn from the numbers saved with it; one that was saved without them is shown as a frame with its title. |
| **PowerPoint to PDF** | **Ships**, with nine documents in ten - no room to spare. | A background that runs from one colour to another may be shaded a little differently than PowerPoint shades it. |

**The sentence about charts is not the one that was agreed.** The agreement was a notice that charts in a workbook are not rendered. They are: saying so would be untrue, and would send people away who have nothing to fear. The page says what is true instead - the third sentence in the table.

### 12.5 Seen, and left

Looked at page beside page; none of these is held against a tool, and each is on its page or in the result where a visitor meets it.

- **Rows and columns of a sheet are printed a little larger or smaller** than Excel prints them on this computer (section 5.3), so a long or wide sheet can break a row or a column earlier or later. The cells, their order and their formats are the same.
- **A paragraph that begins beside a picture or a text box stays narrow to its end**, also where it runs on below it, and so takes more lines than in Word; what follows stands lower by those lines. Word narrows line by line.
- **The text below a box that has text above and below it** begins a twentieth of an inch higher than in Word, which keeps that distance from the box.
- **The number in front of a footnote** is small and raised. Word sets it so as well in a document of its own; in the document of the set, which LibreOffice wrote, the note's own style asks for a number of full size, and Word and LibreOffice follow that.
- **The stand-in fonts** have the widths of the fonts they stand in for, so lines and pages break where they did; the letters themselves are drawn a little differently. The result names every font that stood in.
- **A font nobody has** is set in Liberation Serif, where Word takes the font the document uses for its text. The result names it.

### 12.6 The module

- **Size**: 46.0 MB as a file (45,991,005 bytes), 12.6 MB as it is fetched - compressed with Brotli; gzip would give 18.8 MB. The trial had 43.3 and 12.0 MB.
- **Time**: started in Node in a tenth of a second; each of the 43 documents in 24 to 947 thousandths of a second, all of them in 7.4 seconds, on a computer that was in use.
- **Memory**: 34 MB with the 20 font files handed in, 189 MB after the 43 documents - it grows and does not shrink, which is why a worker is let go after its task (section 4.3).
- **The fonts it embeds** are the typesetter's own (Libertinus Serif, New Computer Modern with its mathematics, DejaVu Sans Mono: 17 files, 9.7 MB, 5.1 MB compressed) and five of the converter's (Noto Serif, Noto Sans, Selawik: 1.5 MB, 0.6 MB compressed). Taking the typesetter's out would make the download two fifths smaller. **They stay in version 1**: an equation of a Word document is typeset in the mathematics font, a sign the stand-ins lack is taken from them, and the converter's own choices of a fallback were made with them present - none of which the document set would notice. It is the first thing to look at after version 1, with documents that have equations and symbols.
- **The stand-in fonts**: 20 files, 7,367,352 bytes, 2,956,978 compressed; all fetched together (section 4.2).

### 12.7 What follows in step 4a

The three tools are wired into the application: the module and its fonts published and fetched under the rules of section 4.2; a worker that converts one document at a time and is let go after its task; the reader of `.csv` files, with its documents in the set; the pages with their sentences, and the remarks of the converter in the result; the estimate of memory; the tests in Node and the verification in the five desktop browsers. `docs/18-phase-4a-verification.md` is the record of that, and of this decision.

## 13. After the decision: the documents of Microsoft (5 December 2026)

The decision of section 12.4 was taken on the set, as this plan asked. With the three tools in the application the converter was given documents nobody had written for it - the 58 templates Microsoft installs with Office - and compared with Office by the same measures. The record is `docs/18-phase-4a-verification.md`; in short:

- **The set still passes** with the module as it is published: Word 18 of 18, Excel 14 of 15, PowerPoint 9 of 10.
- **The templates mostly do not**: Word 22 of 42, of which 21 are empty documents - one of the twenty that hold text passes -, Excel 1 of 8, PowerPoint 2 of 8 (48 of 62 pages). A Word document that places shapes, text boxes or tables on its pages - nineteen of the twenty do - does not come out as Word prints it.
- **Ten more corrections** came of them (section 12.2 now stands at 25 for `office2pdf` and 6 for `office2pdf-umya-spreadsheet`): fonts replaced by their kind and width, headings as their styles state them, small capitals, hidden masters, empty placeholders, the signs of currencies, and columns as wide as Excel for Windows prints them. With the last one section 12.5 changes: the cells of a workbook stand where Excel puts them across (0.996 to 1.000 of it); rows still differ by a few hundredths.
- **The pages of the tools say more** than section 12.4 lists: Word to PDF says what it is made for, and tells a visitor before the conversion when a document places things on its pages; Excel to PDF names the print area that is calculated; PowerPoint to PDF names the decoration that is drawn in part.

Section 5.4 let a tool ship with "a limit that one sentence can state". Whether "documents that are laid out with shapes and text boxes come out differently" is such a sentence for Word to PDF is put to the owner (`docs/18-phase-4a-verification.md`, section 10).

## 14. Step 4b: what became of section 6 (6 and 7 December 2026)

The record is `docs/19-phase-4b-verification.md`. The four tools work on the device, the three others have left, and 42 of the 43 tools are local. Where the step departs from section 6, and from the criteria of section 9:

- **6.1, Linearize PDF**: a task fetches qpdf and no module of the engine - the page has asked for a password when the file was chosen, and qpdf's own answers are put into the words of the other tools. And **a damaged file is not linearized**: qpdf as it is built for a browser does not read around a fault in the structure of a file, nor objects packed with Brotli. The answer names Repair PDF, whose copy it arranges.
- **6.2, PDF to PowerPoint**: as planned. A page is a PNG file up to 0.2 bytes for every pixel and a JPEG file above, which only photographs reach. PowerPoint itself was at hand after all, and opened every presentation.
- **6.3, HTML to PDF**: "under the policy of the site" did not do - a frame is held to the policy of its page, which forbade the styles written into a document. The response header now allows them and every page but this one forbids them again for itself; the document in the frame begins with a policy of its own that lets nothing in. And **no person looked at the print dialog of each browser**: a test cannot press it, and no window was opened on the owner's computer. The print engines of Chromium and Firefox are asked through the driver instead, in every run.
- **6.4, Sign PDF**: two ways of signing where the plan had one. With a certificate alone the signature is added to the file as it came, so that a signature it already carries stays valid; with something placed on the pages the file is written anew first. Three refusals follow from that, each to keep an earlier signature whole. OpenSSL joined pyHanko and MuPDF as a judge, and qpdf reads every signed file.
- **6.5**: as planned. `pdf2docx` is the package nothing uses any more; it leaves with the server in phase 5.
- **Criterion 3 of section 9** - every earlier result is the file it was - holds for all but two cases: what Repair PDF and Merge PDF make of a file that is cut short is five bytes shorter, after a fault that the judges of the signatures found in what those tools wrote (`docs/19-phase-4b-verification.md`, section 8).
- **Criterion 5**: the judges are named there one by one. What was not to be had: Adobe Acrobat.

Open after this step: 4c, EPUB to PDF - and, as before, phones, Safari and a real host.

## 15. Step 4c: what became of section 7 (7 December 2026)

The record is `docs/20-phase-4c-verification.md`. EPUB to PDF works on the device, and with it all 43 tools are local: phase 4 is done on desktop browsers.

- **Both routes were tried on nine books before one was built**, as section 7 asked, with prototypes in Python. Both hold the text of every book whole and in order. The print engine of a browser was the faster one and draws a book as a browser draws it; it gives no file a page could offer, takes one book at a time, has bookmarks only where a test asks its engine for them, and its dialog cannot be pressed by a test.
- **Route A was built**: the worker reads the book and writes it as a Word document, and the Office module of step 4a - unchanged - sets its pages. Paper, orientation, font size and margin are the choices; the choice of a table of contents left with the server's way of making one.
- **Against the bar of section 7**: the text of every chapter in its order - 0.994 to 1.000 of the text of nine books, measured against the books themselves; pictures in their place - 165 of 165; headings as headings - each a bookmark that leads to its page. **"The table of contents leading to the right pages" is met by the bookmarks of the PDF and not by the contents page of the book**: the converter makes no link to a place inside a document, so the links of a contents page, of notes and of an index are text. The server's result had them. The tool says so, and it is put to the owner (`docs/08-local-processing-plan.md`, section 10, E1).
- **Criterion 3 of section 9** - every earlier result is the file it was - holds for every file. Five answers to the question the page asks about a document have one number more, and one of them a higher estimate: the estimate of what pictures take was found to be too low for photographs stored as PNG, in this tool and in the three of step 4a, and is corrected for all four (`docs/20-phase-4c-verification.md`, section 6).
- **Criterion 2**: the Office module and its fonts are fetched by the tasks of four tools now, and by nothing else; the modules of the engine are the bytes of step 4b.
- **The control of the verification** could no longer be a tool that uploads. A page of the site now sends the site a marked file on purpose, and the records have to show it.

Open after this phase: what section 10 of `docs/08-local-processing-plan.md` puts to the owner, phase 5, and - as before - phones, Safari and a real host.
