# Phase 4, step 4a - the Office module in the application: what was built, measured and found

Written on 5 December 2026. It follows `docs/17-phase-4-plan.md`, whose section 12 holds the two runs on the document set and the decision that was taken on them. This document is the record of what came after: the three tools wired into the application, what a conversion takes of a device, the documents of Microsoft the converter was then given - which it did not handle as it had handled the set -, the corrections made after them, and what is left for the owner to decide.

**Read section 5 first.** The set of 43 documents passes as before. Of the documents Microsoft itself hands out with Office, most do not.

## 1. What is verified, and what is not

| | State |
| --- | --- |
| The three tools convert in the application, on the device | Verified: 504 tests in Node, and the engine check in five desktop browsers (section 9) |
| The same bytes in every browser and in Node | Verified for the 42 cases of the three tools (section 9) |
| What a conversion takes of memory, and that a task that cannot fit is refused before anything is fetched | Measured in Node on 17 documents made for it (section 3); the limits of phones are the cautious ones of phase 2, not calibrated |
| The set of 43 documents against Microsoft Office 16 | Word 18 of 18, Excel 14 of 15, PowerPoint 9 of 10 - as in the second run (section 4) |
| 58 documents of Microsoft against Microsoft Office 16 | Word 22 of 42 - **one of the twenty that hold text** -, Excel 1 of 8, PowerPoint 2 of 8 (section 5) |
| Phones, Safari, a live host | Deferred, as decided |

Microsoft Office on the development computer was used as the reference: started without a window by `scripts/experiments/office-reference-microsoft.ps1`, each document opened read-only and printed to a PDF, no setting changed. It is no part of the product.

## 2. The module in the application

**Two files** in `public/engine`, fetched by a task of the three tools and by nothing else:

| File | As fetched | Unpacked | Holds |
| --- | --- | --- | --- |
| `office-35660587bd85bcaa.bin` | 12,780,380 bytes | 46,168,646 bytes | the converter, a WebAssembly module, in three parts of 16 MiB that are each compressed with Brotli (window 4 MiB) |
| `office-fonts-ccdf8343394dd679.bin` | 2,956,978 bytes | 7,367,352 bytes | twenty font files, each compressed |

They are served as they are - a host has nothing to compress - and checked against the checksum of the manifest when they arrive. A page says before the first conversion that about 16 MB are fetched, once.

**Unpacking.** The engine's own Brotli decoder was given a way to hand out its data piece by piece (`BrotliReader`, `local-engine/crates/brotli`): a part is unpacked straight into its place in the module. The decoder held 87 MB while it unpacked the module in one piece, and holds 13.6 MB now.

**A limit of its own.** The module counts what it is asked for (`local-engine/office/src/alloc.rs`) and refuses beyond the limit a task was given: the task ends with "too large for this device", and its worker is not used again. Every 8 MB it is asked for it tells its host that it is alive, so that a long conversion is not taken for one that hangs.

**Before the module.** A file is looked into when it is chosen (`src/engine/package.ts`), without the module and without fetching anything: what kind of document it is, its slides, sheets, cells and the pixels of its pictures - and every part of the archive is unpacked once and compared with the length and the checksum the archive records. Turned away with the reason, before anything is fetched: a file in the format before 2007, a document under a password, a file that is no document of the kind, and a document of which a part is damaged or missing.

**A table of text** (`.csv`) is read by the engine itself (`src/engine/csv.ts`: UTF-8, UTF-16 with its mark, the code page 1252 of Windows; comma, semicolon or tab) and handed to the converter as a workbook in which every field is text, on the paper the visitor chooses.

**Chinese, Japanese and Korean** text brings one more font, Droid Sans Fallback, fetched when a document needs it; the result says so.

## 3. What a conversion takes

Measured in Node with the module `office-1b5582e6f1488c38.bin` - the one before the corrections of section 6, which change nothing in what it holds - on documents made for it (`scripts/experiments/make-office-loads.py`, `office-memory.mjs`; `docs/verification/phase-4a/memory-of-conversions.json`). "Held" is the most the module's own count reached; "memory" is what its WebAssembly memory had grown to, which never shrinks.

| Document | Size | Pages | Time | Held at most | Memory after |
| --- | --- | --- | --- | --- | --- |
| Word, text of 10 pages | 45 kB | 12 | 0.6 s | 20 MB | 45 MB |
| Word, text of 500 pages | 384 kB | 555 | 17 s | 220 MB | 252 MB |
| Word, a table of 1,000 rows | 78 kB | 60 | 8 s | 364 MB | 421 MB |
| Word, 40 photographs (240 megapixels) | 124 MB | 27 | 40 s | 1,954 MB | 2,005 MB |
| Excel, 1,000 rows of 8 cells | 64 kB | 22 | 9 s | 295 MB | 335 MB |
| Excel, 4,000 rows of 8 cells | 242 kB | 87 | 69 s | 1,134 MB | 1,219 MB |
| PowerPoint, 20 slides of text | 50 kB | 20 | 3 s | 135 MB | 165 MB |
| PowerPoint, 300 slides of text | 364 kB | 300 | 95 s | 1,757 MB | 1,858 MB |
| PowerPoint, 60 photographs | 60 MB | 60 | 18 s | 1,146 MB | 1,193 MB |

The size of a file says little: a workbook of a quarter of a megabyte takes more than a gigabyte. So the page judges a task by what its documents hold (`officeBytes`, `src/engine/limits.ts`): 160 MB for the module at work, and for each thing a document holds what it was measured to take - about 40 kB for a cell of a sheet, 80 kB for a cell of a table in a Word document, 6.5 MB for a slide, 10 bytes for a pixel of a picture, and 130 times the bytes of the text. Against the 17 documents this estimate is between 1.10 and 1.60 times what the module grew by; against the documents of Microsoft it was between a third and 2.8 times what was held, so the module's own limit stays the second guard. A task that cannot fit is refused before anything is fetched, and the answer names the document and what it holds.

**Not done:** converting a long presentation in pieces. A document is converted whole.

## 4. The set of 43 documents, with the module as it is published

`docs/verification/phase-4a/final-run-microsoft.json`, by the measures of section 5.3 of the plan:

| | Documents that pass | Pages that pass |
| --- | --- | --- |
| Word | **18 of 18** | 33 of 33 |
| Excel | **14 of 15** | 29 of 29 |
| PowerPoint | **9 of 10** | 18 of 19 |

The two that do not pass are those of the second run: a chart saved without its numbers, and a background that runs from one colour to another. No page count changed against the second run. What did change is section 7: the cells of the workbooks stand where Excel puts them.

## 5. The documents of Microsoft

The set was written for the converter: one document for each thing a document can hold. To see what the converter does with documents nobody wrote for it, it was given the documents Microsoft installs with Office on the development computer - its templates for letters, reports, resumes, a newsletter, workbooks and presentations: 67 files. They are Microsoft's and are in no folder of this project; what is kept is what was measured (`docs/verification/phase-4a/microsoft-documents.json`, and `microsoft-documents-before-the-corrections.json` for the first comparison).

**First, two crashes.** Every slide whose markup offers an alternative stopped the conversion in a browser (a clock a browser does not give a module), and a chart sheet with the settings of a printer stopped it everywhere. Both are corrected (section 6), and all 58 documents that are packages of the kind convert; the other nine are turned away as they should be (seven in the format before 2007, two empty files).

**Then the comparison** with what Word, Excel and PowerPoint print, by the same measures and thresholds as the set:

| | Documents that pass | Pages that pass | Before the corrections of section 6 |
| --- | --- | --- | --- |
| Word | 22 of 42 | 26 of 58 | 22 of 42, 25 of 58 |
| Excel | 1 of 8 | 16 of 16 | 0 of 8 |
| PowerPoint | 2 of 8 | 48 of 62 | 2 of 8, 42 of 62 |

**Word.** The number 22 flatters: 22 of the 42 documents are empty - they carry styles and no text -, and 21 of those pass. Of the **20 that hold text, one passes**. Nineteen of the twenty place something on their pages instead of setting it in the run of the text - a coloured bar down the side of a letter, a cover with a photograph and the title in a box, a sidebar, a pull quote, a table that stands at the foot of the page: between one and twenty shapes, text boxes or such tables each. That is where eighteen of them fail, and where the one that passes differs to the eye as well:

- a shape whose colour comes from the theme is drawn as an outline, or not at all, and not always where it belongs;
- text in a box can be printed over other text (the cover of a report), or stand elsewhere;
- in the newsletter - three columns, a sidebar, a quote in a box - the text is in disorder: one page nearly empty, the next overfull, a third page Word does not have; its PDF holds 457 words where Word's holds 611, and by the measure of the plan 7 in 100 of them agree;
- the words themselves fare better than the pages: nine of the nineteen have every word of Word's PDF, or all but one in fifty; seven more have nine in ten or more; of the other three, two reports have 0.89 and 0.69 of the words, and the newsletter is the one above.

The twentieth, a resume laid out as a table, has every word in its place and one empty page too many: its lines are a hundredth higher than Word's, and the last paragraph no longer fits.

**What the tool does about it.** It cannot draw these documents as Word does, and it says so - before and after. A Word document is looked into when it is chosen: its shapes, text boxes, drawings of several shapes, frames and tables that stand where they were put are counted (`placed`, `src/engine/package.ts`). For a document that has any, the page says beside the button, and the result says again: "This document places 18 shapes, text boxes or tables freely on its pages. What is placed like that does not always come out as Word shows it - a shape can lose its fill or stand somewhere else, and text can run over it. Please compare the PDF with the document." Of the twenty documents, nineteen are told so: the eighteen that fail by what they place, and the one that passes - a letter whose coloured band down the side is an outline in the PDF and whose date, set on its side in Word, stands upright, which the measures let through and the sentence does not. The twentieth places nothing and is not spoken to. The page of the tool says what it is made for: documents whose text runs from line to line and from page to page. The browser test holds this for a document with a text box and two shapes: the sentence stands beside the button before anything of the converter is fetched, and first among the notes of the result (`docs/screenshots/desktop-word-caution.png`, `docs/screenshots/desktop-word-caution-result.png`).

**Excel.** One of eight passes. Of the seven others:

- three differ in what the reference shows, not in how the sheet is drawn: Excel worked out TODAY() again, and it writes a date in the manner of the computer's country (25-12-2006 on this one, where the converter writes 12/25/2006, as the page of the tool says). In one of them a real fault remains: the sheet does not show cells that are zero (`showZeros="0"`), and the converter prints "0.00" in twelve of them. In another, three labels of a drawing are cut off;
- one has a print area that is calculated (a formula, not cells): Excel prints one page, the converter the whole sheet - eleven pages of cells Excel leaves out. The page of the tool says so now;
- one stands its rows 1.18 times as far down as Excel does;
- one is an empty workbook: Excel prints nothing, the converter one empty page;
- one could not be judged: Excel's own PDF of it holds no text a reader can find.

**PowerPoint.** Two of eight pass, and 48 of 62 pages. The slides are recognisable and their text is in place (the words of five of the six that fail agree to 0.93 and more, of the sixth to 0.90); what differs is decoration: a picture does not get the white frame and the shadow its layout gives it; text that is filled with a gradient or mirrored below itself is one colour; a ground that runs from light to dark runs otherwise; a SmartArt diagram is a list of its text. The page of the tool says so.

**What this means.** The measures of the plan were met on the set, and the decision of section 12.4 was taken on them. These documents were not part of that decision, and they show its limit: the converter is good at documents that run, and at slides and sheets as they are usually made, and it is not good at documents that are laid out like a poster - which is what a word processor's own templates for letters and resumes are. Whether the three tools ship with that limit said plainly, or wait, is for the owner (section 11).

## 6. The corrections made after these documents

Each is carried on top of the crate it belongs to (`local-engine/office/patches`, 25 corrections of `office2pdf` and 6 of `office2pdf-umya-spreadsheet` in all), and each was measured against Office on a document written for it (`scripts/office-check-samples.mjs`: `word-looks.docx`, `excel-currencies.xlsx`, `ppt-master-hidden.pptx` - all three open in Word, Excel and PowerPoint, and the words of every page of the converter's PDF are those of Office's).

1. **A slide whose markup offers an alternative** converts in a browser.
2. **A chart sheet that carries the settings of a printer** is read.
3. **A font that is not at hand is replaced by one of its own kind.** The kind is the one Word's font table states, then the one the name is known for. `Arial Black`, `Tw Cen MT` and `Segoe` were set in a serif face; a title in `Arial Black` is bold now.
4. **...and by the one of that kind that is nearest in width**, measured on the fonts themselves (the mean advance of an English sentence, in thousandths of the size): Carlito 415 and Liberation Sans 454 without serifs, Liberation Serif 417 and Caladea 436 with. Gill Sans MT (419), Tw Cen MT (415), Corbel and Candara go to Carlito - they went to Liberation Sans, a twelfth wider, and a date no longer fitted its cell -; Constantia (436), Book Antiqua, Palatino, Georgia, Century Schoolbook and Bookman go to Caladea.
5. **A heading has the size and the weight its style states.** Word sets a heading whose style names no size at the size of the body, and one without "bold" in the regular weight; the converter added 24 to 11 points and bold, and its typesetter added bold of its own. The headings of every document made with Word since 2013 are not bold. Measured on a document with four kinds of heading: each line within 0.3 points of where Word puts it.
6. **Small capitals are drawn**: the small letters as capitals of four fifths of the size - to the half point in Word (11 points give 9, 12 give 9.5), exactly in PowerPoint (54 give 43.2) -, where a run asks for them and where a style does. They were set as plain text.
7. **A layout or a slide that hides the shapes of its master hides them.** Twelve layouts in five of the eight presentations do.
8. **A placeholder nobody wrote into is not drawn, and neither is a shape without fill and without a line.** Both stood on the slide as a black frame.
9. **An amount keeps the sign of its currency** where the format writes it as `[$$-409]` or `[$€-407]` - the formats the dialogue "Format Cells" writes -, at the left of its cell in the accounting format, and the minus sign stands before it ("-£312.50").
10. **A column is as wide as Excel for Windows prints it** (section 7).

Also corrected in the application's own code: three remarks of the converter that are no replacements of fonts were listed among the fonts ("even-page header/footer by the section's default header/footer"); each has a sentence of its own now.

## 7. How wide Excel prints a column

The converter took a column for a whole number of points for each character of its width - 6 for Calibri 11, as Excel for Mac prints it. Against Excel for Windows the cells of every workbook of the set stood 1.05 to 1.11 times as far across, within the measure of the plan; but a sheet that fills the width of its paper lost its last column to a page of its own, and had twice the pages (20 against 9).

Measured on Excel 16 with six fonts and ten widths each - workbooks in which every cell has a thin border, so that the rules of the printed page are its grid (`docs/verification/phase-4a/columns-of-excel.json`): Excel for Windows gives a character of column width the width of a digit at the 600 dots per inch of a printer, where the font is made for a whole number of dots per em and its digit takes a whole number of dots.

| Font of the workbook | Dots for a digit | Points for a character | The converter before |
| --- | --- | --- | --- |
| Calibri 10 | 42 | 5.04 | 5 |
| Calibri 11 | 47 | 5.64 | 6 |
| Calibri 14 | 59 | 7.08 | 7 |
| Arial 10 | 46 | 5.52 | 6 |
| Times New Roman 12 | 50 | 6.00 | 6 |
| Verdana 10 | 53 | 6.36 | 6 |

With this rule every column that was measured - 58 of them - is within 0.33 points of Excel's, and the columns of a page together within 0.7 points in 566 to 746. A column that states no width is 50.12 points for Calibri 11 where Excel's is 50.16. (In a workbook that carries no `sheetFormatPr` at all, which no program of Office writes, such a column is a fifth too wide: a rule of the converter for those files that Excel for Windows does not share. Left as it is.) The cells of the set stand at 0.996 to 1.000 of where Excel puts them, one page of one workbook at 1.054; the workbook of Microsoft that had twenty pages has ten, where Excel prints nine.

**Rows were left as they are.** A row that states no height is 14.52 points in Excel's PDF for Calibri 11 and 14 or 15 in the converter's; other fonts differ by up to a point. And Excel on this computer, whose screen is scaled to 125 %, printed rows that state a height at four fifths of it (20 points as 16.08), which no reader of the sheet would expect: the reference is not to be trusted for them. The page of the tool says that a row can be a few hundredths higher or lower.

## 8. Known faults of packages, and licences

**Known faults** (`npm run check:advisories`, which now asks about the packages of the module as well: 343 beside the engine's 148; `docs/verification/phase-4a/rust-advisories.json`). Nine findings, all in packages of the module, each looked at and written down with what it means here (`local-engine/office/advisories.json`):

- **Two faults of `quick-xml` 0.38.4** (RUSTSEC-2026-0194 and -0195: a start tag made for it takes very long, or much memory; mended in 0.41.0). That version is in the module through one package only - `citationberg`, with which the typesetter reads citation styles for a bibliography. The converter writes no bibliography, so this reader is given nothing, and never a document of a visitor. What reads documents uses `quick-xml` 0.41.0.
- **Seven notices that a package is no longer maintained**: `bincode`, `chrono`, `paste` (only while the module is built), `rustybuzz`, `ttf-parser`, `unsafe-libyaml`, `yaml-rust`. No fault is known in any of them; all come with the typesetter.

The check passes with these nine marked as looked at; one that is not listed, or one the owner sets to "open", fails it.

**Licences** (`npm run check:licences`, `docs/verification/phase-4a/rust-dependencies.json`): 349 packages of other authors are compiled into the module and 43 more run while it is built; all are on the list of licences the engine accepts, with two that only this module brings - MIT-0, and the Mozilla Public License 2.0 for one package, `option-ext`, whose files are compiled in unchanged. Their texts travel with the module (`public/engine/OFFICE-LICENSES.txt`). The twenty fonts - Liberation 2.1.5 and Carlito under the Open Font License, Caladea under the Apache License - are named in `public/engine/FONT-LICENSES.txt`.

## 9. Tests

- **The corrections of the number formats, natively**: 38 tests (`node scripts/build-office.mjs --test`).
- **In Node** (`npm run test:local`): 504 tests pass - 33 of them for the three tools (`tests/engine/office.test.ts`), and the check of every case against its reference.
- **The reference** (`tests/engine/reference`): 389 cases, 42 of them of the three tools, on 80 sample files. A case of these tools has no native program to agree with: its files are those of the module as it is published, made twice with the same result, and every browser has to give the same bytes.
- **The static build**: its checks pass with the module in it (`npm run build:static`).
- **The build with a server**: the HTTP tests, 136 of 136 (`npm run test:api`) - the three tools keep their server versions there for the formats the module does not read -, and the browser test in headless Chrome, 101 of 101 checks (`npm run test:ui`): the walk through the 38 local tools in 58 runs, and a Word document with a text box and two shapes that is told so before it is converted and with its PDF.
- **The engine**: its 225 Rust tests (`cargo test --workspace` in `local-engine/`), one more than before, for the decoder that unpacks the module piece by piece. The tests of the server's engine were not repeated: nothing of that engine changed.
- **Type check and lint**: clean. **Engine files, helpers, licences, known faults** (`npm run check:engine`, `check:helpers`, `check:licences`, `check:advisories`): as recorded.
- **A fresh clone of the commit** (`88e4559`), in another folder, installed with `npm ci`, with no Rust toolchain on the path and no Python environment of the project: type check and lint clean; `npm run test:local` 504 of 504, the three conversions among them, with the module as it is committed; the engine files, the Office module and the two helpers as they are recorded (`npm run check:engine`, `npm run check:helpers`); `npm run build:helpers` leaves no file changed; and `npm run build:static` gave the build that went through the browsers - 354 of its 626 files byte for byte, 225 more once the name of the build is set aside, its 46 pages equal apart from that name and the checksums of the inline scripts that carry it, and the build report apart from its date. After `npm run build` the server of the clone started and answered: its health, the homepage with the number of local tools, the pages of fourteen local tools - the three conversions among them - and of a server tool with their notes, the three modules that run tasks as `application/wasm`, the files of the two helpers, and the two files of the Office module at their full length. The suites that need the server's engine, and the browsers, were not repeated there.
- **The development server** (`npm run dev`), with a one-off script: it serves the two files of the module with the bytes of the manifest, the three conversions run on the device through it, a Word document that places a text box and two shapes is told so before anything of the converter is fetched, and a tool that uses the server still uploads - 27 checks, no warning or error in its log.
- **Five desktop browsers** (`scripts/verify-desktop.mjs`): Chrome 139.0.7258.139, Edge 159.0.4402.36, Brave (Chromium 158.0.8127.92), Firefox 161.0.1 and the WebKit build for Windows 27.2 (the one Playwright provides; not Safari). 37 steps in each, all passed - in the WebKit build 36, and one that cannot be run there, because the test has no way to end its page process from outside. In each browser the engine check ends with 614 checks passed, 20 recorded and none failed; every case of the reference is among them, so each browser gives, for the 42 cases of the three tools, the bytes that Node gives. The walk goes through the 38 tools in 58 runs with marked files: none of its 87 markers is in an address, a header or a body of a request, nothing reaches another origin, and the Office module and its fonts are fetched by the three conversions and by no other task. The reports are `docs/verification/phase-4a/chrome.json`, `edge.json`, `brave.json`, `firefox.json`, `webkit.json` and `summary.json`. All five ran on the same build, on 5 December: Edge and Brave between 03:22 and 03:39 local time, the WebKit build at 08:44, and Firefox and Chrome between 09:41 and 10:00 with the script as it is committed - Chrome for the second time, Firefox after what section 10 tells.

## 10. The copy of Firefox for tests, and what it had written into Windows

A fault of the verification, not of the application - and one that reached the owner's computer, so it is told in full.

**What was seen.** On 5 December at 08:44 the verification could not start Firefox: the browser ended at once, with code 0. The copy in the working folder had become another version. Its files were replaced at 06:57 that morning: 161.0, which every earlier record names, was now 161.0.1.

**What had happened**, as far as the dates of files and of Windows tell it:

| When | What |
| --- | --- |
| 2 December, 11:01 - 11:02 (the first runs of step 2a) | "Firefox Private Browsing" and "Firefox" appear in the Start menu of the user, both leading to the copy in the working folder |
| 2 December, 11:45 | The copy is started once without a profile of its own - by whom is not recorded; with the entry in the Start menu it takes one click. Firefox makes its default profile |
| Afterwards, on a day that cannot be told | A value in `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` starts the copy, with a window, whenever the user signs in to Windows: `Mozilla-Firefox-3CFAF0E39F2E04A7` |
| 5 December, 03:50 | The computer restarts. (This is also what ended the walk through Firefox that ran at 03:47.) |
| 5 December, 06:56 | Firefox starts with Windows, with its default profile. It registers a task with the task scheduler that looks for updates every seven hours, and applies the update to 161.0.1 at 06:57. It is closed at 08:31 |
| 5 December, 08:44 | The driver starts the copy; the browser restarts itself to finish the update, which the driver takes for a failed start |

**How the entries of the Start menu came about** was found by trying the copy with one setting at a time, each time with a new profile, watching for the entry:

| Started how | Entry in the Start menu |
| --- | --- |
| By hand, without a window, nothing else | none in 75 seconds |
| The same with the port for a driver (`--remote-debugging-port`) | after 4 to 5 seconds |
| With the port, and `remote.prefs.recommended` set to false | none |
| By hand, with one of the three settings a driver uses to set aside the notices of a first run (`termsofuse.bypassNotification`, `browser.preonboarding.enabled`, `datareporting.policy.dataSubmissionPolicyBypassNotification`) - each alone | after 5 seconds |
| The same, with the provider of the messages of a first run switched off (`browser.newtabpage.activity-stream.asrouter.providers.onboarding`) | none |
| Through the driver, as the verification does, with the three settings of `scripts/verify-desktop.mjs` | none in 45 seconds; and none after the whole walk |

The entries of 2 December were written by the first run through Firefox and stayed; a run that finds none writes them again, as the first run of 5 December did after they had been removed. The start with Windows is the work of a default profile: Firefox 161 holds code that writes it on the first run of one (`DefaultLaunchOnLogin`), and a screen of its first run offers it; which of the two it was here is not known.

**What was removed** on 5 December, each thing only after it was seen to lead into the folder of the copy: the value that started it with Windows, the task `\Mozilla\Firefox Background Update ...3CFAF0E39F2E04A7`, and the two entries of the Start menu. After the last walk through Firefox none of them is back.

**What keeps it from happening again**: the file `distribution/policies.json` in the copy (no updates, no start with Windows); three settings in every profile the verification makes; and `scripts/browser-traces.mjs`, by which the verification removes, when it closes Firefox, an entry of the Start menu or a start with Windows that was not there when it started it. How to set up such a copy is in `docs/05-testing.md`, section 16.

**What it means for the records.** The Firefox of the records up to `docs/16-two-faults-closed.md` is 161.0; the Firefox of this step is 161.0.1. Nothing else changed: the other browsers are installed ones, started with a profile in a temporary folder, and the WebKit build keeps to its folder.

**What is still on the computer**, outside the folder of the copy, and was left alone because the default profile may hold what was typed into the window that opened with Windows: the folders Firefox made for itself in the profile of the user (`%APPDATA%\Mozilla`, `%LOCALAPPDATA%\Mozilla`), its folder for updates (`%ProgramData%\Mozilla-1de4eec8-1241-4177-a864-e594e8d1fb38`) and its keys under `HKCU\Software\Mozilla`. They do nothing by themselves. Whether they go is for the owner (section 11).

## 11. For the owner

1. **Do the three tools ship in version 1?** They pass the bar that was set (section 4). They do not draw the designed templates of Office as Office does (section 5), and they say so, for each document, before it is converted. The recommendation: ship Excel and PowerPoint to PDF; ship Word to PDF only if the sentence about what it is made for is acceptable on its page - a visitor who brings a resume from a template of Word gets a page that is not the one Word prints, and is told so. Holding Word back until shapes and text boxes are drawn where Word puts them is the other choice; that is work on the converter of weeks, not days.
2. **The sentence about charts** is still the one of section 12.4 of the plan, not the one that was agreed.
3. **The nine findings of section 8** are marked as looked at. Any of them can be set to "open".
4. **Left undone in step 4a**: zeros a sheet hides are printed; a print area that is calculated is taken as the whole sheet; a Word document without a paper size is set on A4 where Word takes Letter; the heights of rows (section 7); long presentations in pieces (section 3); the limits of phones.
5. **What the copy of Firefox left on the development computer** (section 10): its start with Windows, its task and its entries in the Start menu are removed. Its folders in the profile of the user, its folder for updates and its keys in the registry are still there, because the default profile may hold something of the owner's. They can be deleted on a word; so can the copy itself, at the price of the Firefox column of the verification.

**Answered on 6 December 2026** (`docs/08-local-processing-plan.md`, section 10):

1. **All three tools ship in version 1**, Word to PDF among them: documents of text, headings and tables pass 18 of 18, and the sentence a document of shapes and text boxes is given before it is converted meets the bar.
2. **The sentence about charts is accepted** as it stands.
3. **The nine findings are accepted as recorded.**
4. Of what was left undone, the limits of Excel to PDF **are to be said clearly on its page**: the two that were not said there - zeros a sheet hides, and text in a shape drawn on a sheet - have a sentence since step 4b. The others stay as listed.
5. **The folders and the registry keys of the copy of Firefox were deleted** on 6 December 2026; the copy itself stays for the verification, and what a run of it writes anew is deleted after every run (`docs/19-phase-4b-verification.md`, section 11).

Phones, Safari and the real host stay deferred. Steps 4b and 4c follow.
