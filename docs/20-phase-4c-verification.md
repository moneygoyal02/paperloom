# Phase 4, step 4c - EPUB to PDF on the device: the last tool leaves the server

Written on 7 December 2026. It follows `docs/17-phase-4-plan.md`, section 7, and the word of 6 December 2026 to go on with steps 4b and 4c (`docs/08-local-processing-plan.md`, section 10). After this step **all 43 tools work on the visitor's device**. No page of the application sends a file anywhere, in a static build or in a build with a server. The server, its engine and their packages are still in the repository - phase 5 removes them -, and the HTTP tests still hold what they do.

**Read sections 2, 6 and 7 first.** Section 2 is the route that was chosen, and the one thing the server's result has that this one has not: links inside a book. Section 6 is a fault of the estimates that the measurements of this step found - it concerned Word to PDF of step 4a as well, and is corrected for both. Section 7 is what became of the verification now that no tool uploads.

## 1. What is verified, and what is not

| | State |
| --- | --- |
| The tool works in the application, on the device | Verified: 690 tests in Node, and the tool used like a visitor in five desktop browsers (section 9) |
| Nothing is transmitted: no book, no name, no title, no line of text | Verified in five browsers with 110 markers, three records of every request, and a control that shows the records see an upload (sections 7 and 9) |
| The PDF holds the text of the book, whole and in its order | Verified on nine books against the text of the book itself, read out of the file by a program that had no part in the conversion (section 4): 0.994 to 1.000 of it, all of it in order |
| The headings of the book are the bookmarks of the PDF, and lead to their pages | Verified on the nine books by MuPDF (section 4) |
| Pictures are placed, in the formats the converter reads | Verified: 165 of 165 in the book that has them; in the samples by size and place (sections 4 and 5) |
| A protected book, a damaged one and a file that is no book are turned away with their reason, before anything is fetched | Verified (section 5) |
| The estimate of what a conversion takes is not below what it takes | Verified on 25 books, each measured in a process of its own (section 6) |
| What a PDF of this tool looks like beside the book in a reader | Looked at on pages of five of the books, not measured: a book has no pages to compare with |
| Books of more than 930 pages, and books of more than 25 MB | **Not tried** |
| Phones, Safari, a live host | Deferred, as decided |

## 2. The route that was chosen, and what it does not give

The plan named two routes and asked for both to be tried on the same books before one was built. Both were, with prototypes in Python, on the nine books of section 4:

| | **A: the typesetter of the Office module** | **B: the print engine of the browser** |
| --- | --- | --- |
| How | the book is written as a Word document, and Word to PDF's converter sets its pages | the chapters as one web page in a frame, printed through the dialog, like HTML to PDF |
| The text of the book | whole, in order | whole, in order |
| A file as the result, several books in a task | yes | no: the dialog writes the file, one book at a time, and the page cannot see what was written |
| Bookmarks | the headings of the book | only where the driver of a test asks the engine for them; what the dialog of a browser writes was not seen |
| Links inside the book | **none** | none either, in what Chrome 139 and Firefox 161 printed |
| Time | 2 to 17 seconds a book | 0.3 to 5 seconds; 54 seconds for the Chinese book in Chrome |
| Can be tested | like every other tool | the dialog cannot be pressed by a test |

**Route A was built.** The worker reads the book and writes it as a Word document itself (`src/engine/book.ts`, `src/engine/word.ts`); the Office module is the one published for step 4a, unchanged - not a byte of it, so what was verified of it stands.

**What this route does not give: a link inside the book is text in the PDF, not a link.** The converter makes links to the web and no others. The contents page of a book, the numbers that lead to its notes, the entries of an index: all are there as text, none can be clicked. The server's result has them - MuPDF keeps every one, 957 in *On the Origin of Species*. What a reader has in their place is the list of bookmarks, which leads to every heading. The tool says this on its page, and the result of every book says how many such links it had. It is put to the owner in section 10.

Nothing else departs from the plan. The option "table of contents" that the server's tool had is gone with the server's way of making one: the bookmarks are always written.

## 3. How a book becomes a PDF

**Reading** (`book.ts`). The archive is opened by name, part by part (`openArchive`, `src/engine/package.ts`); the container names the list of parts, the list names the chapters in their reading order, for books in the format of 2007 (EPUB 2) and in the current one. Text is decoded as the file says it is written - UTF-8, UTF-16 by its mark, or the encoding its first line names. The chapters are read by a reader of the worker's own (`src/engine/markup.ts`): a worker has no reader of web pages, and a chapter that is not well formed - a sign that is not closed, a name of a character out of HTML - is read as a browser would read it, not refused. The style sheets a chapter names are read for what a typeset page can show (`src/engine/book-styles.ts`): how a paragraph is aligned, indented and spaced, the size, weight, slant and kind of its letters, small capitals, what is hidden, where a new page is asked for, and text whose lines are kept.

**Writing** (`word.ts`). The document says what is meant in the way the converter reads it: a heading is a paragraph in a style with an outline level, from which the converter takes the bookmarks; the sign of a list item - its bullet, its number, its letter - is written as text with a tab, in a paragraph whose first line stands out, so that a number is the number the book gives it; the header row of a table is marked, and repeated where a table goes over a page; a picture is placed at three quarters of a point for a pixel, or as large as the book says, and never wider than the line or higher than the page. Where most paragraphs of a book are set to both edges, words are divided at the ends of lines. The title, the author and the language of the book go into the details of the PDF.

**What a task can choose**: the paper (A5 to begin with, A4, US Letter), its orientation, the size of ordinary text (6 to 30 points, 11 to begin with) and the margin (0 to 50 mm, 15 to begin with). Up to five books in a task, a PDF for each.

**Not kept**, and the page says each: the fonts and colours of the book - the text is set in Liberation Serif, Sans and Mono, and in Droid Sans Fallback for Chinese, Japanese and Korean -, text that flows around a picture, columns, backgrounds, the readings written above Japanese text, and whatever a script would do. A picture in a format the converter does not read (WebP, SVG), a drawing written into the text, film and sound are left out; where the book says what a picture shows, those words stand in its place. A formula is written as its plain text. The result names what a book had of these, with numbers.

**Turned away, each with its reason, before anything is fetched**: a book that is protected against copying - its chapters are encrypted; a book that only hides the fonts it brings is not protected in that sense, and is converted -; a book with a chapter that cannot be unpacked or is missing; a book with nothing to show; a file that is no book, whatever its name says; and settings that are none. The page asks the worker about every book when it is chosen, so a visitor learns this before a task is started.

## 4. Nine books

The sample of the tests, and eight books of Project Gutenberg chosen for what they hold: prose, a book in the older format, French, a book of science with a thousand links, verse, Chinese, and a novel with an illustration in every chapter. They are not part of the repository. Each was converted to A5 at 11 points, as the tool does when nothing is chosen, and so was the server's result (MuPDF, through the engine of the server).

**The measure** is the text of the book itself: a program of some hundred lines reads the chapters out of the archive with Python's own reader of web pages, and MuPDF reads the text of each PDF. Counted is how many of the book's sequences of five words that occur only once are found in the PDF, and how many of those stand in the same order.

| Book | The book holds | Of its text, found in the PDF of this device | In the PDF of the server | Pages: device / server | Bookmarks that lead to their heading: device | Server | Pictures placed | Links inside the book, now text |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A novella of four pages (the sample of the tests) | 764 words | 1.0000 | 1.0000 | 4 / 4 | 2 of 2 | 2 of 2 | 0 | 0 |
| Alice's Adventures in Wonderland | 30,585 words | 0.9976 | 0.9970 | 84 / 101 | 19 of 19 | 16 of 16 | 1 | 12 |
| Frankenstein (EPUB 2) | 78,538 words | 0.9988 | 0.9994 | 186 / 222 | 34 of 34 | 32 of 32 | 1 | 28 |
| Les Misérables, volume 1 (French) | 122,766 words | 0.9960 | 0.9951 | 362 / 386 | 154 of 154 | 153 of 153 | 1 | 148 |
| On the Origin of Species | 160,196 words | 0.9971 | 0.9962 | 384 / 471 | 22 of 22 | 21 of 21 | 1 | 957 |
| Moby Dick | 222,567 words | 0.9954 | 0.9939 | 573 / 624 | 147 of 147 | 144 of 145 | 1 | 138 |
| Leaves of Grass (verse in fixed lines) | 131,326 words | 0.9936 | 0.7832 | 783 / 679 | 382 of 382 | 378 of 378 | 1 | 377 |
| Hongloumeng (Chinese) | 740,190 characters | 1.0000 | 1.0000 | 927 / 977 | 3 of 3 | 1 of 1 | 1 | 0 |
| Pride and Prejudice, with 165 illustrations (24.9 MB) | 131,645 words | 0.9985 | 0.9979 | 428 / 489 | 61 of 64 | 58 of 63 | 165 | 166 |

In every book all of what was found stands in its order. What is not found is no missing text: it is where a word with a hyphen stands at the end of a line, which the comparison then reads as one word - "quarterdeck" where the book has "quarter-deck". In *Moby Dick* 171 such words are every word that differs between the book and its PDF.

**The one loss is the server's**: of *Leaves of Grass*, the server's PDF lacks 4,667 words. The book writes its verse in lines that are kept as they are, and MuPDF cuts a line off where the page ends. On the device such a line goes on in the next one. The tool is in this the better of the two.

**Bookmarks.** Every heading of a book is a bookmark, and MuPDF finds the words of a bookmark on the page it leads to - in *Pride and Prejudice* for 61 of 64: three headings there are a picture with a line of small capitals, which the page shows and the comparison of words does not find.

**Pages.** The device needs fewer pages than the server for seven books of eight: it divides words, and sets Liberation Serif, which runs narrower than the font of MuPDF. Verse takes more, because its lines are not cut.

## 5. The samples, and what the tests hold

Ten books are written for the tests by a script (`scripts/make-book-samples.py`), 102 kB together, each for what it has to show: one with everything a book holds - headings of six ranks, lists inside lists with numbers, letters and Roman numerals, tables with cells that reach over several, pictures in four formats and three that cannot be shown, verse, quotations, notes, a formula, style sheets -; one in the older format; one in Japanese and Chinese; one that marks none of its text as a heading; one that hides its font; one protected against copying; one with a damaged chapter; one that lacks a chapter; one with nothing in it; and an archive that is no book.

**22 cases of the reference** are theirs (503 in all now, 155 of which must fail): the conversions with their settings, several books in a task, every refusal, and the three questions the page asks. A converting case fetches the Office module with its fonts and the decoder; a case that is turned away, and a question, fetch nothing - the test of the reference holds that for every case (`tests/engine/conformance.test.ts`). The results are those of the module that is published, made twice with the same bytes.

**20 tests** hold the rest (`tests/engine/book.test.ts`): the reader of web pages and of style sheets, sign by sign; the first bytes by which the page lets a book through; the document a book is written as - headings, lists, tables, pictures, pages, links; what the result says of a book, in whole sentences; the settings; the refusals with their words; the estimate; and with MuPDF's reader of the engine, the text and the bookmarks of the PDFs.

## 6. Memory and speed - and an estimate that was too low

Measured in Node with the module as it is published, **each book in a process of its own**: the memory of a WebAssembly module never shrinks, so a second book in the same process shows what the first one took. "Grew by" is what the memory of the module had grown by when the PDF was written, above the 46 MB it has before its first document.

| Book | Pages | Time | Memory of the module | Grew by | Estimated to grow by | Estimate / measured |
| --- | --- | --- | --- | --- | --- | --- |
| A novella of four pages (the sample of the tests) | 4 | 1.0 s | 55 MB | 9 MB | 14 MB | 1.59 |
| Alice's Adventures in Wonderland | 84 | 3.1 s | 102 MB | 57 MB | 77 MB | 1.37 |
| Frankenstein (EPUB 2) | 186 | 5.1 s | 140 MB | 94 MB | 135 MB | 1.43 |
| Les Misérables, volume 1 (French) | 362 | 6.4 s | 230 MB | 185 MB | 246 MB | 1.33 |
| On the Origin of Species | 384 | 6.9 s | 226 MB | 180 MB | 231 MB | 1.28 |
| Moby Dick | 573 | 12.4 s | 316 MB | 271 MB | 357 MB | 1.32 |
| Leaves of Grass (verse in fixed lines) | 783 | 13.0 s | 353 MB | 307 MB | 397 MB | 1.29 |
| Hongloumeng (Chinese) | 927 | 10.0 s | 282 MB | 237 MB | 319 MB | 1.35 |
| Pride and Prejudice, with 165 illustrations (24.9 MB) | 428 | 11.9 s | 508 MB | 463 MB | 755 MB | 1.63 |

A novel of 400 pages takes six to seven seconds on this computer and 230 MB; with what the module takes before any document (160 MB as the page counts it), about 350 to 400 MB of the device.

**The text.** What a book of text takes follows its letters, the bytes of the document it is written as, and its paragraphs: 121 bytes, 48 bytes and 11 kB for each say what seven of the eight books took to within a tenth. The estimate uses those numbers rounded up (135, 53, 12,500; `BOOK_MEMORY`, `src/engine/limits.ts`), and is 28 to 43 percent above what the books of text took.

**The pictures - the finding.** The first estimate counted a picture by its pixels alone, as step 4a had done for Office documents, and was above what the nine books took. The one book with many pictures has drawings in grey, stored as JPEG. So sixteen books were made to see what else pictures can be - photographs and drawings; JPEG, PNG, GIF, BMP; in colour, in grey, with transparency, with a list of colours, with 16 bits, in four inks; of two and of eight megapixels - and measured:

| The pictures of the book | Unpacked | As they lie in the book | Grew by | Estimated to grow by | Estimate / measured |
| --- | --- | --- | --- | --- | --- |
| 30 photographs of 2 megapixels, JPEG, with much grain | 173 MB | 17.1 MB | 352 MB | 500 MB | 1.42 |
| 8 photographs of 8 megapixels, JPEG, with much grain | 192 MB | 18.9 MB | 431 MB | 586 MB | 1.36 |
| 30 grey photographs of 2 megapixels, JPEG, with much grain | 58 MB | 19.8 MB | 217 MB | 365 MB | 1.68 |
| 30 photographs of 2 megapixels, JPEG, smooth | 173 MB | 3.3 MB | 196 MB | 316 MB | 1.61 |
| 12 photographs of 2 megapixels, progressive JPEG | 69 MB | 8.3 MB | 156 MB | 234 MB | 1.49 |
| 6 photographs of 2 megapixels, JPEG in four inks | 46 MB | 2.5 MB | 58 MB | 127 MB | 2.17 |
| 12 photographs of 2 megapixels, PNG, with much grain | 69 MB | 55.3 MB | 650 MB | 861 MB | 1.32 |
| 12 photographs of 2 megapixels, PNG, smooth | 69 MB | 35.0 MB | 527 MB | 591 MB | 1.12 |
| 3 photographs of 8 megapixels, PNG, smooth | 72 MB | 36.4 MB | 571 MB | 647 MB | 1.13 |
| 12 photographs of 2 megapixels, PNG with transparency | 92 MB | 41.5 MB | 591 MB | 713 MB | 1.21 |
| 12 grey photographs of 2 megapixels, PNG, with much grain | 23 MB | 18.4 MB | 206 MB | 296 MB | 1.43 |
| 12 grey pictures of 2 megapixels, PNG with 16 bits | 23 MB | 37.9 MB | 301 MB | 556 MB | 1.84 |
| 12 photographs of 2 megapixels, PNG with a list of 256 colours | 69 MB | 16.6 MB | 250 MB | 345 MB | 1.38 |
| 12 drawings of 2 megapixels, PNG | 69 MB | 1.0 MB | 83 MB | 136 MB | 1.63 |
| 12 drawings of 2 megapixels, GIF | 92 MB | 1.4 MB | 143 MB | 178 MB | 1.25 |
| 6 photographs of 2 megapixels, BMP | 46 MB | 34.6 MB | 306 MB | 555 MB | 1.81 |

**Photographs stored as PNG took two to four times what their pixels alone had said**: the first estimate was 0.47 of what twelve such photographs took. The reason is in what the module does with a picture. It unpacks every picture, and packs every unpacked picture anew - once for the reader of the document, and those that are no JPEG files once more for the PDF. A drawing packs to almost nothing; a photograph does not, and what it packs to is held several times over while the PDF is written. So the estimate of a book now counts a picture three ways: by what it holds unpacked (1.5 times), by what it takes as it lies in the book (11 times), and the largest picture once more (twice) for the moment it is worked on. The table shows the result: the estimate is above every one of the 25 books, by an eighth at the least - for photographs as PNG -, by a third to twice for photographs as JPEG.

**The same fault was in Word to PDF, Excel to PDF and PowerPoint to PDF since step 4a.** The documents of this table are Word documents when the converter gets them, and the estimate of step 4a - ten bytes for every pixel - was 0.60 of what the document with twelve PNG photographs took. That estimate now adds nine bytes for every byte of a picture that is no JPEG file, as it lies in the document (`OFFICE_MEMORY.losslessPictureFactor`, `losslessPictureBytes` in `src/engine/package.ts`): with it the estimate is 1.15 to 2.9 times what eight such documents took, and it is what it was for documents whose pictures are JPEG files or drawings in a small file. A test holds the eight (`tests/engine/office.test.ts`). Of the 481 earlier cases of the reference, five have another answer by this - the questions the page asks about a document, which now say how many such bytes it holds; one estimate is 24,768 bytes higher - and no file a tool makes has changed.

**What an estimate that is too low does**: on a computer, nothing - the document is converted. On a device with a small limit the page would not have asked first, the module would have reached the limit it is given, and the task would have ended with the sentence that the document is too large for the device - after the converter was fetched, not before. No page would have crashed. It is corrected because the page promises to say so before.

## 7. The verification, now that no tool uploads

Two parts of the tests were made with a tool that uses a server, and there is none left.

**The control of the desktop verification** (`scripts/verify-desktop.mjs`). A test that looks for a leak has to be shown to see one. Until this step the walk was pointed at the last tool that uploaded, and had to report the upload. Now the upload is made on purpose: in the first browser of a run a page of the site is opened with the records of the walk, and a script in that page sends the site a file as a tool of a server sent it - the bytes as the body of a POST request, the name in a header. Two things stand in its way, and the control has to get past both to have something to show. **The page's own lock** (`src/engine/lockdown.ts`) lets the page's `fetch` send nothing, and says so: "This application does not send data". The control writes that refusal down and then takes the `fetch` of an empty frame it makes for the purpose, which nobody has closed - what a script that meant harm could do too, and why that lock is called the second one. **The policy of the site** lets the request pass, because it goes to the site itself: this is the leak no policy stops and only the records show. The file is the book of the walk, whose name, title, author and one line are markers. The run goes on only if the browser's own record and the log of the file server both report a request that is no GET and has a body, and the search finds the name of the file in both and its title, its author and its line in what the server received. The control needs no build with a server any more.

**The browser test** (`tests/ui/smoke.mjs`) lost what it tested of a server through the interface: a file uploaded once, a result kept on the server for two hours, "Delete files now", a result of the server passed on to a local tool by one download. Nothing in the interface does any of it now. The routes are still there until phase 5, and the HTTP tests hold them (131 tests). What it tests instead: all 43 pages say that they work on this device and none speaks of a server; a book is converted on the device and its PDF is passed on to Compress PDF inside the tab; and a visitor who has used the tools has **no cookie** of the site - the one that tied uploads to a browser is never set.

## 8. What else was found on the way

1. **The reader of e-books had gone into the script of the engine's worker**, which a task of every tool fetches: 55 kB more (20 kB compressed) for somebody who merges two files. It is a script of its own now, imported when a book is converted or asked about (`bookReader`, `src/engine/jobs.ts`), and the static build is checked for it: the script of the worker must not hold it (`scripts/harden-static.ts`).
2. **A line end before an element left a space in Chinese and Japanese text.** Such text has no spaces between its letters, and a file breaks its lines only to be readable as a file; a line end between two such letters was dropped already, but not where the second letter stood inside an element of its own. It is settled now when the paragraph is whole (`settleLineEnds`, `book.ts`).
3. **The size of a picture the book gives in pixels** follows the size of the text, as every length of a style sheet does: twelve pixels are three quarters of the height of the book's letters, and so of the letters of the PDF. A test had it otherwise; the test was wrong.
4. **A margin that leaves no page** cannot be chosen: the widest margin on the smallest paper leaves 48 mm for the text. A check for it could not be reached, and is gone.
5. **The page turned every book away**, the first time the tool was used in a browser. A file that stays on the device is looked at by the page itself before the engine is asked - its first bytes, the check a server made of an upload (`src/lib/sniff-content.ts`) -, and that check had never been asked about an e-book: books went to the server. The tests in Node call the engine and had passed. A book is let through now as an Office document is - by being an archive -, and the engine says what the archive is; a test holds it, and the browser test and the walk use the tool.

## 9. Tests

| Suite | Result |
| --- | --- |
| Type check, lint | clean |
| Tests of the local engine in Node (`npm run test:local`) | 690 of 690: 503 cases of the reference - 22 of EPUB to PDF, 12 of which must fail -, each compared with what the module makes of it, and the tests of section 5 |
| Rust tests, and the tests of the engines with the Rust engine and with the server's | not repeated: nothing of the engine's modules, of the Office module or of the server's engine changed in this step (step 4b: 263, 347, and 323 passed with 24 skipped) |
| HTTP tests of the server (`npm run test:api`) | 131 of 131, in 32 groups |
| Browser test in Chrome at three screen sizes (`npm run test:ui`) | 108 of 108 checks |
| Licences, known faults, the committed modules and helpers | as in step 4b: no package was added, and no module was built anew |
| A fresh clone of the commit (`407ab40`), installed and built with nothing but Node - no Rust toolchain, no Python environment | type check and lint clean; 690 of 690 tests; the engine files, the Office module and the helpers as they are recorded; the static build is the one that went through the browsers - 393 of its 695 files byte for byte, the others equal once the name of the build, the checksums of the inline scripts and one date are set aside; its server starts, its pages say that nothing is uploaded, and it serves the Office module at its full length |
| The development server (`npm run dev`), with a one-off script | 35 checks: the pages, the engine files with the bytes of the manifest, nine runs on the device - EPUB to PDF among them, each fetching what it should -, and a protected book turned away when it is chosen; no warning or error in its log |

**Five browsers on one computer** (Windows 11 Pro 10.0.26300, Intel Core i5-12500H with 16 logical processors, 31.7 GB of memory, Node.js 22.14.0), each with a profile of its own, on the static build with the headers a host would send. `docs/verification/phase-4c/` holds the report of each.

| Browser | Steps | Checks of the engine page | Tools walked |
| --- | --- | --- | --- |
| Google Chrome 139.0.7258.139 | 38 of 38 | 740 passed, none failed; 21 more are for information | 66 runs through all 43 tools, every one as expected; no marker in any request, nothing to another origin |
| Microsoft Edge 159.0.4402.43 | 38 of 38 | 740 passed, none failed; 21 more are for information | 66 runs through all 43 tools, every one as expected; no marker in any request, nothing to another origin |
| Brave (Chromium 158.0.8127.108) | 38 of 38 | 740 passed, none failed; 21 more are for information | 66 runs through all 43 tools, every one as expected; no marker in any request, nothing to another origin |
| Mozilla Firefox 161.0.1, the portable copy for tests | 38 of 38 | 740 passed, none failed; 21 more are for information | 66 runs through all 43 tools, every one as expected; no marker in any request, nothing to another origin |
| WebKit 27.2, the Playwright build for Windows - **not Safari** | 37 of 38, and one that cannot be run in it: the test has no way to end the process of this browser's page from outside | 740 passed, none failed; 21 more are for information | 66 runs through all 43 tools, every one as expected; no marker in any request, nothing to another origin |

These are the runs of 7 December on the last build of the step; a run took ten to twelve minutes. In each the control came first: the page's own `fetch` refused to send the book, the `fetch` of an empty frame sent it and was answered with "method not allowed", and the records showed the request and the markers in it - in the log of the server all four, in the browser's own record the name and, where the browser keeps what a request carried, the other three.

What a run does, beyond the earlier steps: the walk has 66 runs through all 43 tools, the new one a book whose name, title, author and one line are markers - converted to A4, with MuPDF and qpdf reading the PDF: its text in order, its two bookmarks, the title and the author in its details -; the Office module and its fonts have to be fetched by the tasks that convert a Word, an Excel and a PowerPoint document and a book, and by no other; and the control is the one of section 7.

## 10. For the owner, and what is left

1. **EPUB to PDF ships with one limit said plainly: links inside a book are text.** By the bar of the plan - the text of every chapter in order, pictures in their place, headings as headings, the contents leading to the right pages - the tool passes with the bookmarks of the PDF as its contents, and is more complete than the server's in one book of nine. If the links of a contents page and of notes are wanted as links, the tool can be held back with one line of the registry until the converter makes them; that is work on the Office module, and a new run of step 4a's verification.
2. **The estimates of pictures** are corrected for books and for the three Office tools (section 6). They were measured on files made for it and on one real book; a phone was not asked.
3. **Phase 5**: the server, its engine, their packages, the texts of the interface for a build that still has tools of a server, and the routes. Nothing in the interface reaches any of it now. With the texts, one sentence of the security page is to be made exact: it is headed "A page that cannot send your files anywhere". What the policy holds for every script is that nothing can be sent to **another** site; what the page's own lock holds is that the page's interfaces send nothing at all. Between the two is what the control of section 7 uses: a script that makes itself an empty frame can send to this site itself - which serves files and takes nothing. No script but the site's own runs in a page, so this is no way in for anybody; it is a sentence that says a little more than is closed.
4. As before: the print dialog of each browser used by a person; Adobe Acrobat's verdict on a signature; a warning in the other tools when a file they write anew carried a signature; Safari, phones and a real host.
