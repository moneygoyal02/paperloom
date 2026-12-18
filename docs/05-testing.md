# Testing

Three automated suites test the product, plus the type checker and the linter: the tools in Node (`npm run test:local`), the engine as a native program (`npm run test:native`), and the pages in a browser (`npm run test:ui`). The desktop verification repeats the tools in five browsers, with marked files and records of every request. **All 43 tools work on the visitor's device, and since phase 5 the site is plain files** (`docs/21-phase-5-verification.md`): the server, its Python engine and the tests of both - the HTTP tests, and the runs of the engine tests with the Python engine - left the repository with them, because nothing of what they tested is left. The table of section 1 holds the latest run of every suite, and section 12 says how to run them. Section 14 describes the tests of the local engine with the figures of phases 2 and 3; sections 15, 17, 18 and 19 hold what was run for steps 4a, 4b and 4c and for phase 5, and section 20 what was run after the licence was changed.

**Sections 3 to 5 and 8 to 11 are history.** They were written on 1 and 2 December 2026 for the application with a server, after phase 1 (accounts, plans and billing removed), and they describe suites, files and commands that are gone or have another form now: `engine/tests` became `tests/native` (section 19), `tests/api` and the server it tested are deleted, `npm run setup:engine`, `test:engine` and `test:api` do not exist, and the browser test asks no server for anything. They stay as the record of what was tested of the first version, with the counts of their time; the tag `v1-server` holds that version, and the results of the version with accounts are in this file at that tag. The full records of the local engine are `docs/11-phase-2b-verification.md` (step 2b, the 16 tools of phase 2), `docs/13-phase-3a-verification.md` (step 3a, pages as pictures and as text), `docs/14-phase-3b-verification.md` (step 3b, the editor, forms and Flatten PDF), `docs/15-phase-3c-verification.md` (step 3c, redaction, comparison, smaller files, web pages, text as pages and the recognition of text), `docs/16-two-faults-closed.md` (hidden layers, fields and remarks without a picture of their own, the languages of the text recognition), `docs/18-phase-4a-verification.md` (step 4a, Word, Excel and PowerPoint to PDF), `docs/19-phase-4b-verification.md` (step 4b, Linearize PDF, PDF to PowerPoint, HTML to PDF and Sign PDF), `docs/20-phase-4c-verification.md` (step 4c, EPUB to PDF) and `docs/21-phase-5-verification.md` (phase 5, the server leaves).

## 1. Results

| Check | Command | Result | Time |
| --- | --- | --- | --- |
| Type check | `npm run typecheck` | no errors | |
| Lint | `npm run lint` | no errors, no warnings | |
| Tests of the tools (node:test) | `npm run test:local` | 700 of 700 passed | about 1 min |
| Tests of the engine as a native program (pytest) | `npm run test:native` | 313 passed, 0 failed, none skipped; 442 jobs in 304 of the tests went through the program | 47 s, without building the program |
| Rust tests of the engine | `cargo test --workspace` in `local-engine/` | 263 passed, 0 failed | 43 s, built already |
| Browser test (headless Chrome) | `npm run test:ui` | 108 of 108 checks passed | 13 min 9 s |
| Desktop verification of the tools | `npm run verify:desktop` | Chrome 38 of 38 steps; Edge 38 of 38; Brave 38 of 38; Firefox 38 of 38; WebKit (Windows) 37 of 38, and one that cannot be run there | 7 to 12 min per browser |

Machine: Windows 11, Node.js 22.14, Python 3.13, Rust 1.100.1, Chrome 139. No test needs LibreOffice or Ghostscript any more. Where a computer has Ghostscript, the tests of the native program make one more sample with it, a file that Ghostscript protected; it was there for this run.

These are the figures of 7 December 2026, after phase 5 (section 19) and after the owner's decisions that followed it (section 20, which added one test to the tests of the tools: the licence), with the computer in use by its owner while they were taken. The tests of the tools were run again the day after, with the one test more of section 21, and on 18 December with the one more of section 22. The first run of the browser test that day passed 107 of 108 checks; the one that failed had read a page before it was drawn, which was a fault of the check (section 19).

After phase 1 the suites of that time were also run on a fresh installation without LibreOffice, Ghostscript and OCR data (section 10), and the running development server was checked from outside (section 11); both sections are history. What is repeated for every step since - a fresh clone of the commit, built with nothing but Node, and a check of the development server - is in the section of each step.

## 2. What "passed" means

A status code is never accepted as proof. Every result is opened again and looked at:

- PDFs are parsed strictly with qpdf (a file that only opens after repair fails the test) and then inspected: page count, page sizes and rotation, text and its position, bookmarks, metadata, form fields, annotations, encryption and permissions.
- Visual effects are checked on pixels: the result is rendered and colours are counted where a watermark, a shape, a highlight, a signature or a black redaction bar has to be.
- "Removed" is checked in the bytes: after redaction and metadata removal every stream of the file is decoded and searched for the removed strings.
- The one Office result there is, the presentation of PDF to PowerPoint, is unzipped and read by python-pptx: a slide for every page, each a picture of its page. (PDF to Word and PDF to Excel, whose results were read as XML, left with step 4b.)
- Digital signatures are validated cryptographically with the certificate.
- Negative cases must fail with the right error code and a readable message, and a failed task must not offer any result.

## 3. Engine tests

*History: the suite as it was while the application had a server. Its tests of the 36 tools the engine holds as a program are `tests/native` now, run with `npm run test:native`; the tests of the Python engine alone left with that engine (section 19).*

`engine/tests`, 352 tests. They call the processing engine directly, so each option of each tool can be tried quickly. The sample documents are generated by the fixtures in `engine/tests/conftest.py`. The engine they call is the Python engine of the server; with `PAPERLOOM_ENGINE=rust` the 35 local tools are run by the native program of the local engine instead, and the tests assert the same (section 14).

| File | Tests | What it verifies |
| --- | --- | --- |
| `engine/tests/test_organize.py` | 41 | Merge (order, bookmarks, passwords, mixed sizes), split (ranges, every N pages, each page, by size, by bookmark), remove, extract, organize across files, rotate, page numbers (positions, templates, facing pages, rotated pages, non-Latin text), watermarks (text, image, mosaic, layer), crop (box, margins, automatic, every rotation), repair (broken index, truncated file, healthy file, hopeless file) |
| `engine/tests/test_optimize.py` | 17 | Compression levels and real downsampling, "nothing to gain" handling, batches, kept passwords; each optimize action; flatten forms, annotations and whole pages; metadata physically gone; linearization |
| `engine/tests/test_to_pdf.py` | 26 | Images (sizes, margins, camera orientation, six formats), Word, Excel and PowerPoint with LibreOffice and with the built-in converters, CSV, damaged Office files, HTML fallback renderer, TXT (wrapping, Unicode, legacy encodings), EPUB |
| `engine/tests/test_from_pdf.py` | 25 | JPG and PNG rendering and image extraction, Word (layout and flow), Excel (cells as numbers), PowerPoint, PDF/A (conformance, fonts, output intent, refusal without Ghostscript), HTML, TXT, and OCR on scans |
| `engine/tests/test_edit.py` | 14 | Every element type of the editor - with the eraser, and since step 3b a second time without it, which is the job both engines run -, positions on rotated pages, images, shapes, drawing, signatures, markup by area and by phrase, real annotations, form description and filling of every field type |
| `engine/tests/test_security.py` | 30 | AES-256 protection, owner password and restrictions, unlock, permissions, protection kept when a protected file is edited by any tool, visible and certificate signatures, redaction by area, phrase and pattern, comparison |
| `engine/tests/test_ligatures.py` | 7 | Words set with ligature glyphs (fi, fl, ff, ffi, ffl) are found by search, removed by redaction (also when a match starts inside the glyph), highlighted, extracted as ordinary letters, and compared as equal |
| `engine/tests/test_batches.py` | 24 | Several files in one task: every batch tool gives each file its own correct result, results keep the order of the files, files with equal names do not overwrite each other, one unusable file fails the task with its name |
| `engine/tests/test_other_writers.py` | 17 | Files that other programs protected (added in step 2b): MuPDF with AES-256, AES-256 and object streams, AES-128 and RC4 - unlocked with either password, refused without one and with a wrong one, still protected after Rotate, merged with files from other programs, given a new password by Protect; and a file protected by Ghostscript |
| `engine/tests/test_forms_carried.py` | 3 | Form fields stay fields when pages of several files become one document (added in step 2b): a merged form can be filled in; two filled copies of a form keep both sets of answers; a file organized from two files lists the fields of the pages that stay and holds nothing of a page that was left out |
| `engine/tests/test_cli_and_robustness.py` | 148 | The command-line protocol, and behaviour shared by all tools: each of the 32 single-PDF tools asks for the password of a protected file, rejects two kinds of fake PDF with a clear message, and handles a scanned document; mixed page sizes survive; a 600-page file is processed within limits |

## 4. HTTP tests

*History: this suite and the server it tested were deleted in phase 5. What it also said of parts that stayed - the registry, the page lists, the hosts of the development server, the ignore rules - is held by `tests/engine/registry.test.ts` and `tests/engine/site.test.ts` (section 19).*

`tests/api`, 136 tests in 32 groups. Each file starts its own production server (`node server.mjs`) on a free port with a private data folder and talks to it over HTTP exactly like the website does: upload, start task, poll, download.

| File | Tests | What it verifies |
| --- | --- | --- |
| `tests/api/tools.test.ts` | 81 | All 46 tools end to end. A final test fails if a tool of the registry was not exercised, and another if a batch tool has no two-file case. Also: a 600-page document, a scanned document, rotated pages, damaged files, mixed page sizes |
| `tests/api/security.test.ts` | 20 | Upload validation by content for every file family, size limit enforced while streaming, generated storage names, option validation, isolation between visitors, download headers, path tricks, deletion on request, SSRF guard (addresses, schemes, sub-resources, local files), cross-site requests, security headers, the one cookie (not readable by scripts, gone after a week) |
| `tests/api/limits.test.ts` | 10 | The limits, the same for every visitor (file size, files per task, batch size), and what the interface is told about them; no daily quota and no reserved tool; waiting tasks start in the order they arrived; the removed pages and endpoints (sign-in, account, billing, API keys, history, pricing, API reference) answer 404 and nothing links to them; a request with an API key is an ordinary visitor; rate limits that a forged `X-Forwarded-For` cannot evade; correct client address behind a proxy |
| `tests/api/lifecycle.test.ts` | 3 | Files really disappear from disk after the retention period, and the task then says that its files were deleted; separate worker processes; a task interrupted by a restart is marked failed |
| `tests/api/unit.test.ts` | 22 | Private address detection, client address selection, secret encryption and identifiers, content sniffing, the tool registry (46 tools, each with an engine handler), option validation with an example request for every tool, the single set of limits, the absence of account code (pages, routes, dependencies), the upgrade of a database that had accounts (anonymous work kept, account-owned files expired, account tables dropped), the hosts allowed to use the development server, and that no source file matches a rule of `.gitignore` (the rule `tools/` once hid four of them from git and from the style sheet; `docs/07-phase-log.md`) |

## 5. Browser test

*History: the browser test as it was on 2 December 2026, with a server behind the pages, and its 97 checks of then. It has 108 checks now, serves the built files itself and asks no server for anything (sections 17 to 19).*

`tests/ui/smoke.mjs` drives the built website in headless Chrome with a real server behind it, at 1440, 820 and 390 pixels width. Any console error, uncaught exception, 404 or 5xx during a check fails it.

The result of a tool that uses the server is sent back to the server's inspector from inside the page. The result of a local tool exists only in the page: the test reads it out of the tab and inspects it in its own process, and it asserts that the page sent nothing while the tool was used. The runs through the 35 local tools are those of `tests/ui/local-tools.mjs`, which the desktop verification uses as well (section 14). A picture that a local tool makes of a page is compared there with the picture a second renderer makes of the same page, and a page that a tool has put something on with the page it was before: it has to differ where something was put, and nowhere else.

1. Pages render without sideways scrolling (desktop)
2. Pages render without sideways scrolling (tablet)
3. Pages render without sideways scrolling (mobile)
4. Homepage has the hero upload, popular tools, six categories, how-it-works and FAQ
5. Homepage tool explorer: category tabs and the search box narrow the list
6. Desktop navigation: the mega menu lists every tool and navigates, and a new page starts at its top
7. Mobile navigation: the drawer opens, expands a category and navigates
8. Unknown addresses show the not-found page
9. All 46 tool pages on a phone: title, upload area, nothing wider than the screen
10. Every kind of workspace fits a phone: files, pages, crop, editor, forms, compare, HTML
11. Remove pages on a phone, by touch: tap two pages, run
12. Add text on a phone, by touch: choose the tool, tap the page, type, run
13. Opened through another address over plain HTTP, as from a phone on the same network: pages are alive, a task runs
14. Merge: homepage upload, tool chooser, reorder by drag, run, download
15. Upload validation: wrong type, too many files, remove and replace
16. Remove pages: thumbnails, click and shift-click selection, range box, run
17. Organize: drag a page, rotate, delete, add a blank page, run
18. Compress on a phone: options, progress, result with savings
19. Password-protected file: prompt, wrong password, right password, unlock
20. A damaged file gives a readable error, not a broken page
21. Preview: the full-size viewer turns pages and zooms, on a desktop and on a phone
22. Drag and drop: files dropped on the upload box are added once, and more can be dropped anywhere
23. Result: pass the file on to another tool, then delete everything from the server
24. Every tool that works on the device has a run from files to result
25. On this device: Merge PDF: two files become one, in the order given
26. On this device: Split PDF: every five pages, three files, downloaded as one ZIP archive
27. On this device: Remove pages: four of twelve, typed as a range
28. On this device: Extract pages: three pages, each as a file of its own
29. On this device: Organize pages: turn one, delete one, add a blank one
30. On this device: Rotate PDF: two files in one task, every page turned
31. On this device: Add page numbers: a text of one's own with the number and the total
32. On this device: Add page numbers in Cyrillic and Chinese: the fonts are fetched when the text needs them
33. On this device: Add watermark: a text across every page
34. On this device: Add watermark: a PNG picture, read by the picture decoders that are fetched for it
35. On this device: Crop PDF: 20 mm off the left and the right, 10 mm off the top and the bottom
36. On this device: Crop PDF: the white margins are found by looking at the pages
37. On this device: Repair PDF: a file whose table of contents is destroyed
38. On this device: Remove metadata: the details are shown first, and are gone afterwards
39. On this device: JPG to PDF: two photos, one page each
40. On this device: PNG to PDF: a PNG and a TIFF of three pages
41. On this device: PDF to JPG: three pages become three pictures, in one ZIP archive
42. On this device: PDF to PNG: one page of a protected file, for the screen, on a transparent ground
43. On this device: PDF to JPG: the four photographs of a file are taken out of it
44. On this device: PDF to TXT: the text of two files, one text file each
45. On this device: PDF to TXT: a scan has no text of its own, and the answer says so
46. On this device: PDF to TXT: the text of a scan is recognised on the device, by a reader that is fetched when a page needs it
47. On this device: TXT to PDF: notes in four alphabets become pages; the fonts for three of them are fetched when the text has been read
48. On this device: PDF to HTML: a report and a file of photographs, each as one web page that needs no other file and leads nowhere
49. On this device: Compress PDF: a file of photographs and one of 600 pages get smaller, and their pages still show what they showed
50. On this device: Optimize PDF: pictures at 96 dpi and in grey, the details removed, and the file arranged for fast web view by qpdf
51. On this device: Compare PDFs: two versions of a report - the changed wording and the added page are listed, and marked on sheets that show both
52. On this device: Compare PDFs by laying the pages over each other: the pages that look different are named, and shown as pictures
53. On this device: Add text: typed where the page was clicked, and today's date on another page
54. On this device: Add text: Cyrillic and Greek letters bring a font with them
55. On this device: Add images: a PNG on one page and a JPEG on another
56. On this device: Add shapes: a rectangle, an ellipse, a line and an arrow, drawn by dragging
57. On this device: Add signatures: drawn in the dialog, placed on the page, with the date beside it
58. On this device: Highlight text: every occurrence of a phrase, and a line that was dragged over
59. On this device: Draw on PDF: two strokes of the pen
60. On this device: Add annotations: a sticky note, a typed comment, a rectangle and an arrow, as remarks a reader lists
61. On this device: Edit PDF: text, a picture, a shape, a drawing, a highlight and a note in one task
62. On this device: Edit PDF with the eraser: a heading is taken out of the page - out of its text too, not only out of sight - and a line is typed in the same task
63. On this device: Redact PDF: a name and what looks like an e-mail address, a phone, a card and a social security number are found, marked and taken out of the file
64. On this device: Redact PDF: a box drawn over a part of a photograph - the picture in the file has no pixels there any more
65. On this device: Fill PDF forms: the fields are read on the device, filled in, and stay fields
66. On this device: Fill PDF forms: filled in and locked, the answers are part of the page
67. On this device: Flatten PDF: the remarks of one file and the form of another become part of their pages
68. On this device: Flatten PDF: every page becomes a picture of itself
69. On this device: Protect PDF: a password, typed twice
70. On this device: Unlock PDF: the file asks for its password; a wrong one is refused, the right one opens it
71. On this device: Change permissions: printing and form filling allowed, copying not, behind a permissions password
72. On this device: A file that is not a PDF is turned away with a readable message
73. On this device: A text file is not accepted by a PDF tool
74. On this device: A running task is cancelled; the next one runs in a new worker
75. On this device: The limit of the device: shown, a file above it refused, a large task asked about first
76. On this device: The limit of the device counts the pictures that are placed: a large one is refused, a small one in its place runs
77. On this device: A picture that is large for the device, but possible: the visitor is asked first, and then the task runs
78. On this device: Flatten PDF: turning 600 pages into pictures is judged by the pages, before anything is drawn
79. On this device: A task that ended with the page is said once, and the device gets a lower limit
80. On this device, tablet size: merge, split, rotate, page numbers, protect, unlock, pages as pictures, a form, flattening, a comparison, a redaction
81. On this device, mobile size: merge, split, rotate, page numbers, protect, unlock, pages as pictures, a form, flattening, a comparison, a redaction
82. All 46 tool pages say where they work: 35 on this device, 11 on the server of this build
83. PDF to TXT, recognising the text of a scan: the choice is offered, and the file stays on this device with it
84. Edit PDF with the eraser: content is taken out of the page on this device, in one task with a picture that is placed
85. Edit PDF: a mark of the eraser that is undone erases nothing
86. PDF to TXT of the same scan without that choice says that a scan has no text, and what to turn on
87. A result is passed on: between local tools without a request, to a server tool by uploading it, and back by downloading it
88. Editor toolbar: every control is visible without scrolling, on desktop, tablet and phone
89. Add text: place, type, restyle, drag, run
90. Edit: shapes by dragging, undo and redo, delete with the keyboard
91. Sign: draw a signature in the dialog, place it, run
92. Redact: search finds the text, areas are marked, the text is gone afterwards
93. Crop: resize the frame by its handle, run
94. Fill a form: type, tick, choose, run, values are in the file
95. HTML to PDF: paste code, run; private addresses are refused with a clear message
96. Protect: the password must be typed twice before the action unlocks
97. No accounts: no sign-in, pricing or history anywhere, and the old addresses are gone

It writes screenshots to `tests/ui/screenshots`; a selection is in `docs/screenshots`.

## 6. The checklist of the brief

The ten points the brief asks to be verified for every operation, and where each is verified now that a file is chosen and not uploaded, and a result is made in the tab and not downloaded from a server.

| Point | Where it is verified |
| --- | --- |
| 1. File uploads successfully | No file is uploaded. Every tool is given its files as a visitor gives them - through the file box, by dropping, from the homepage - in the browser test and in the walk of the verification (`tests/ui`), and directly in `tests/engine` and `tests/native` |
| 2. Input validation works | Per tool: wrong file type, fake PDF, missing password, invalid option values - the `*_validation` tests and the shared tests of `tests/native/test_program_and_robustness.py`, and the 155 of the 503 cases of the reference that must be refused with a given code; what the page itself turns away by the first bytes of a file, before the engine is asked, in the browser test |
| 3. Configuration options work | The option tests of each tool in `tests/native`, and the cases of the reference, which give every tool the options that change what it writes |
| 4. Actual processing takes place | Results are compared with the input and inspected (section 2); tools that have nothing to do must say so and return nothing |
| 5. Output file is generated | Asserted for every run by the test harness |
| 6. Output file is valid | Strict parse of every PDF; unzip of every Office file; image headers |
| 7. Download works | Every result is read out of the tab and inspected by the browser test; in the verification a result saved with a click arrives on disk unchanged, and the archive of several results opens in Python's `zipfile` and holds exactly the expected files (also `tests/engine/zip.test.ts`) |
| 8. Invalid files give understandable errors | Fake, truncated, damaged, protected and wrong-type files for every tool family; the browser test checks the message a person sees |
| 9. Multiple files work where supported | All 25 tools that take more than one file are run with at least two that give a result: 23 of them in cases of the reference, which Node and every browser of the verification run; PDF to JPG in `tests/native/test_batches.py`, which holds twelve batch tools to a result of its own for each file; PowerPoint to PDF in `tests/engine/office.test.ts` (added with phase 5: the test that had held it was one of the server's) |
| 10. Mobile interface works | All 43 tool pages and every kind of workspace at phone size; four complete tasks on a phone, two of them driven by touch events and one through a network address over plain HTTP, as a phone on the same Wi-Fi reaches the computer that hands out the files. In Chrome's device emulation: no real phone (section 13) |

## 7. Documents used

| Kind asked for | Sample | Used for |
| --- | --- | --- |
| Small PDFs | `report.pdf` (3 pages), `appendix.pdf` (2 pages) | most tests |
| Large PDF | `large-600-pages.pdf` | merge, split, numbering, watermark, redaction (1,800 hits), reordering 600 pages, text extraction, protection |
| Scanned and image-based PDFs | `scanned.pdf` (image-only pages, 11.6 MB), `photos.pdf` (four 2400 x 1800 photos, 8.0 MB) | every single-PDF tool on the scan; OCR; compression |
| Password-protected PDFs | `locked.pdf` (password to open), `restricted.pdf` (permissions only) | password prompts, wrong password, kept protection, unlock |
| Corrupted PDFs | `broken-xref.pdf`, `truncated.pdf`, `not-really.pdf` (random bytes with a PDF header), a text file renamed to `.pdf` | repair, automatic repair with a notice, clear refusal |
| Multi-page and mixed sizes | `mixed-sizes.pdf` (12 pages: A4, Letter, landscape, A5) | page sizes kept by every page-preserving tool |
| Rotated pages | `rotated.pdf` (pages stored at 90, 180 and 270 degrees) | positions of text, numbers, crop boxes, redactions |
| Forms, annotations, tables, personal data | `form.pdf`, `annotated.pdf`, `invoice-table.pdf`, `customer-letter.pdf` | form filling, flattening, pattern redaction |
| Other formats | JPG (also with camera orientation), PNG, WebP, GIF, BMP, multi-page TIFF, DOCX, XLSX, CSV, PPTX, EPUB, TXT, HTML, a PKCS#12 certificate | conversions and signing |

## 8. Measurements

*History: measured on the application with a server. What the tools take on the device is in the records of the steps (`docs/11-phase-2b-verification.md` to `docs/20-phase-4c-verification.md`, "Memory").*

Taken on the development machine during the test run; they show orders of magnitude, not guarantees.

- Compression of the 8.05 MB photo document: 889 KB at "low", 295 KB at "recommended", 126 KB at "extreme". Compressing a result again is refused.
- A 600-page document: merge, split into three, numbering and text extraction together took about 10 s over HTTP in seven of eight runs (8.4 to 11.5 s) and 30 s in one, including uploads and downloads. The machine was in use during the runs.
- Repair recovered 12 of 12 pages of a file cut off at 82 % of its length.
- Word, Excel and PowerPoint to PDF are dominated by the start of LibreOffice: about 20 s for the first file of a task on this Windows machine, 7 to 9 s for each further file of the same task.

## 9. Defects found by the tests and fixed

*History of the first version. The defects of the interface it lists stay corrected, and the checks that hold them are part of the browser test; those of the server left with it.*

Numbers 1 to 15 and number 19 each have a test that fails without the fix. Number 16 is checked by installing from scratch (section 10), number 17 by opening the running development server through the network address.

1. Files uploaded in parallel by a new visitor belonged to different owners, so the task was refused.
2. On Windows, LibreOffice failed silently below long task paths, and every Office conversion quietly used the basic converter.
3. An IPv4 address written as hexadecimal IPv6 (`::ffff:7f00:1`) passed the SSRF check.
4. The site-wide Content-Security-Policy replaced the stricter policy of downloads.
5. Previews failed in Chrome 139 because the current PDF.js build needs newer language features; its worker was also blocked by the policy.
6. The phone header showed the desktop navigation (conflicting utility classes), the phone menu was cut to the height of the header, and tool cards widened their grid.
7. Typing a page range was overwritten while typing.
8. Fast typing stopped React with "Maximum update depth exceeded".
9. Dialogs took the focus away from their own input fields.
10. A drop-down form field accepted values outside its list; form inputs let the old value shine through.
11. Compressing an already compressed file was sometimes reported as a success with "0 % smaller" (a random file identifier changes the size by a byte or two).
12. On a phone the editor and the crop tool showed the page 720 and 560 pixels wide whatever the screen: the width was measured before the page existed. The editor's toolbar scrolled sideways instead of wrapping, which hid undo, page navigation and zoom on phones, and the zoom buttons on desktops for tools with many or named buttons. Found when the phone checks were extended from one workspace to all of them.
13. The editor's font size field forced every keystroke into its limits, so typing "24" gave "44"; the page number fields of the editor and the viewer could not be emptied to type another number. Found when a check that claimed to restyle text was made to do so.
14. Files dropped on the upload box arrived twice (the box and the page-wide drop handler both added them), and before the first file there was no "drop here" overlay. Found when dropping files got its own check; until then files were only added through the file picker.
15. Words set with ligature glyphs were invisible to search: a redaction of “office” left the word in the file when the page stored “ffi” as one character, as many programs and the built-in converters do. A match that started inside such a glyph left part of the text readable. Text extracted to TXT, Word, Excel and HTML contained the ligature characters. Found by the run without LibreOffice, where the built-in PowerPoint converter produced such a file.
16. The delivered source could not be installed: with a lock file present, npm compiled the database driver although it ships ready-made binaries, and failed on a machine without a C++ toolchain. Found by installing the hand-over copy from scratch. Install scripts are now off (`.npmrc`), and `npm run dev` and `npm run build` copy the PDF.js files themselves.
17. The development server was unusable from a phone: opened through the computer's network address, pages loaded but never became interactive, because Next.js refuses its hot-reload connection to any host but localhost. Reported from real use. The computer's own addresses are now allowed in development (`DEV_ALLOWED_ORIGINS` adds others), and a browser check opens the production server through a second, non-local name over plain HTTP.
18. Smaller ones: the full-size viewer, the editor, the crop tool and the form view drew a page first at a default width and then again at the measured one, a visible jump on phones (they now wait for the measurement); no notice when a damaged input was repaired on the fly; a failed e-mail delivery and a payment provider error were reported as generic errors (both features were removed in phase 1); an unclear message for an impossible crop box.
19. A page opened through a link further down another page appeared scrolled down and glided to its top (441 pixels in the browser check) instead of starting there. The site scrolls smoothly to anchors, and Next.js 16 only suspends that during a page change when the root element declares it; the development server printed a warning about the missing declaration. Found after phase 1 by reading the log of the running development server; the defect was older than that phase. The root element now declares it, and the navigation check of the browser test asserts the declaration and the position of the new page.

Testing also showed that each Office file of a batch started LibreOffice with a new profile. The files of a task now share one, which makes every file after the first two to three times faster.

## 10. Fresh installation without the optional converters

*History: the installation of the application with a server, after phase 1. The fresh clone of every later step is in the section of that step; the one of phase 5 is in section 19.*

The files of the hand-over, as they are after phase 1, were copied to an empty folder and installed from scratch (`npm ci`, `npm run setup:engine`), on the same machine but without the `tools` folder, so without LibreOffice, Ghostscript and OCR data. Chrome was present. This checks that nothing is missing from the hand-over, that the lock file matches the shortened list of packages, and that the fallback paths work. The same check on the version with accounts had found defects 15 and 16 of section 9; this run found nothing.

| Check | Result |
| --- | --- |
| `npm ci` | 503 packages, no compiler needed, the database driver loads |
| `npm run setup:engine` | new Python environment from `engine/requirements.txt` |
| `npm run typecheck`, `npm run lint` | no errors |
| `npm run test:engine` | 312 passed, 14 skipped, 0 failed (2 min 19 s) |
| `npm run test:api` | 134 passed, 1 skipped, 0 failed (6 min 3 s) |
| `npm run test:ui` | 33 of 33 checks passed (5 min 28 s) |

Skipped tests are those that need LibreOffice, Ghostscript or OCR data. In this configuration Word, Excel and PowerPoint files go through the built-in converters, and PDF to PDF/A reports that it is unavailable.

In the same installation the navigation check of the browser test was run on a build without the fix of defect 19. It failed on the missing declaration and, with that assertion taken out, on the position of the new page.

## 11. The running development server after phase 1

*History: the development server of the application with a server. The check of the development server of every later step is in the section of that step.*

`npm run dev` was started in the working installation, whose data folder still held a database of the version with accounts (ten tables, 9 finished tasks, 22 uploads), and was checked from outside while it ran. The checks are one-off scripts built on the client of `tests/api/harness.ts`; they are not part of the suites. The browser test itself can be pointed at a running server with `PAPERLOOM_URL`.

| Check | Result |
| --- | --- |
| Start | ready in about a second; the database was upgraded in place and has three tables left (`uploads`, `jobs`, `schema_migrations`), without the account, priority and client address columns; no client address anywhere in it after the checks |
| 16 checks over HTTP on `localhost` | all passed: health; pages without account, pricing or API links; the removed pages and endpoints answer 404; the limits are reported; one cookie, for seven days; nine tools produce valid results (merge, compress, PDF to JPG, protect, unlock, HTML to PDF, Word to PDF, text recognition on a scan, rotate); twelve tasks in a row are accepted; one visitor cannot see another's task |
| 3 checks in headless Chrome through the computer's network address, at desktop and phone size | all passed: pages are interactive, the menu opens, two files are merged into a valid five-page PDF, the only cookie is `pl_visitor`, the removed pages answer 404; no console warning or error |
| Server log | no error; one warning, which was defect 19 of section 9 |

One observation is not a defect of the application but worth knowing on Windows: when text was selected in the console window of the server, the server stopped answering after a couple of hundred further requests, and stayed that way while the selection was active. A classic console pauses the program that writes to it for as long as a selection is active. With the output of the server sent to a file and the window only displaying that file, 500 requests were answered while a selection was active. `README.md` mentions this next to `npm run dev`.

A second observation could not be explained. After the stalled server had been stopped by force and started again, a browser tab that was still open on the homepage reloaded itself about 1,900 times in 23 minutes. The server logged `Compiled in 1ms` before each reload although no file of the project had changed, and the reloading ended right after a second client requested the same page. Five attempts to reproduce it on a copy of the project showed one reload and nothing more: a restart with the page open, the same after an edit and a production build, and with the page cut off or frozen during the restart, in Chrome 139 and in Brave 158. The pattern fits a development server that tells a browser to reload because it does not recognise the build the browser reports, which points at the development cache restored after the forced stop rather than at the application; this is an assumption, not a finding. What to try if it happens again: stop the development server, delete the folder `.next/dev`, and start it again. The production server has no such mechanism.

**It happened again on 2 December 2026**, at the end of step 2b of phase 2, and this time with pages that were opened fresh. The development server was started for the first time since step 2a - some hundred changed files and several builds later - on the folder `.next/dev` that the server of step 2a had left behind when it was ended by force. For the five minutes of the check no page of a tool came to rest: five times a browser that waited for a page to finish loading gave up after a minute, and twice a file input disappeared between two steps of the test. Both are what a page looks like that reloads again and again. The requests made without a browser were answered correctly throughout. That server was ended by force as well. Five attempts to produce the behaviour again failed - a plain restart, twice; a restart after a build; after an edit to two source files; on an emptied `.next/dev` - and the complete check then passed three times in a row (`docs/11-phase-2b-verification.md`, section 6). So the cause is still not found. What the two cases have in common is a development server that started on what an earlier one, ended by force, had left in `.next/dev`. As a precaution, and not as a proven remedy, `npm run dev` now keeps nothing from one start to the next: Turbopack's cache for development is switched off in `next.config.ts`, as the one for builds has been since step 2a. The first page after a start takes about five seconds longer for it. If pages reload without end all the same, the advice above still holds, and the circumstances are worth writing down.

## 12. Running the tests

```bash
npm install
npm run test:local       # the tools without a browser: needs nothing but Node; its reference files are in tests/engine/reference
npm run setup:checks     # once: the Python environment of the checks (tests/.venv), for the two suites below
npm run test:native      # pytest on the engine as a native program; builds the program first, which needs a Rust toolchain
                         # with arguments: node scripts/run-native-tests.mjs -k compress   (--no-build: the program that was built last)
npm run build            # the site, in out/
npm run test:ui          # the browser test, on that build; ONLY=crop runs the checks whose name contains "crop"
npm test                 # test:local, the build, and test:ui
npm run verify:desktop   # the tools in every desktop browser of this computer, with marked files and records of every request
```

Scripts that take arguments are called with `node` here and elsewhere in these documents, not through `npm run ... -- arguments`: the `npm` of Windows PowerShell drops the `--`, and the script then runs with its defaults without saying so.

The browser test needs Chrome, Chromium or Edge (`CHROME_PATH` to choose one) and the Python environment of the checks, which reads the results. A build that is to be verified needs the samples of the engine page: `npm run check:prepare` before `npm run build` (`docs/04-deployment.md`, section 2). No test needs LibreOffice, Ghostscript or language data from outside the repository: the text of scans is read with the data the site itself brings, and where a computer has Ghostscript (`GHOSTSCRIPT_PATH`, or on the path) the tests of the native program make one more sample with it and skip that one test where it is missing.

The Rust tests of the engine (`cargo test --workspace` in `local-engine/`), `npm run check:reference`, which writes the reference again, and `npm run build:engine` need a Rust toolchain; nothing else does. `README.md` lists every command.

## 13. Not tested

- Safari and real phones, for any part of the application. The phone checks of the browser test run in Chrome's device emulation with touch events.
- A desktop browser other than the five of the verification: all 43 tools were run in Chrome, Edge, Brave, Firefox and a WebKit build for Windows (sections 14, 15 and 17 to 19), and in no other.
- A real host over HTTPS: the files were served on the development computer, with the headers the build writes for a host (`docs/04-deployment.md`, section 6, says what to look at on the first deployment).
- The print dialog of a browser, which HTML to PDF ends in: no test can press it. The print engines of Chromium and Firefox are asked through the driver instead (section 17).
- A digital signature of Sign PDF in Adobe Acrobat: there is none on the development computer. Four other programs judge every signature (section 17).
- Drawing, dragging and moving with a finger in the editor: every run that places something on a page, or marks something to be redacted or erased, uses the mouse.
- Files larger than those that were measured: files up to 128 MB and a merge of 386 MB, made of generated pictures; for the tools that draw pages albums of photographs and a scan of 64 MB, a sheet of A0 and 5,000 pages of text; for the tools that put something on pages the same files and photographs, drawings and screenshots of 8 and 12 megapixels; for the tools of step 3c the same albums and scans, an album of 128 MB and a fax of 400 sheets - all generated; nothing larger, and no large document from real life.
- The recognition of text on anything but printed pages that were turned into pictures by a program: no handwriting, no photograph of a sheet, and no language but English read well (`docs/15-phase-3c-verification.md`, section 5.4).
- The commands of development on Linux and macOS: the scripts are written for them, and were run on Windows only.
- A formal accessibility audit.

## 14. The local engine (phases 2 and 3)

The figures of this section are those of 4 December 2026, when the engine had its thirty-five tools and two older faults had just been closed. Step 4a added three tools that are not the engine's work (section 15), and with them the same suites hold more: 504 tests in Node instead of 425, 389 cases of the reference on 80 sample files instead of 347 on 51, 614 checks of the page instead of 572, and 58 runs of the walk instead of 55.

Thirty-five tools run on it: the 16 of phase 2; since step 3a of phase 3 PDF to JPG, PDF to PNG and PDF to TXT, and Crop PDF finds white margins on it; since step 3b the eight tools of the editor, Fill PDF forms and Flatten PDF; since step 3c Redact PDF, Compare PDF, Compress PDF, Optimize PDF, PDF to HTML and TXT to PDF, and PDF to TXT reads scanned pages on it. It is tested at eight levels; the full record, with every measurement, is `docs/16-two-faults-closed.md` (the two faults closed after step 3c), `docs/15-phase-3c-verification.md` (step 3c), `docs/14-phase-3b-verification.md` (step 3b), `docs/13-phase-3a-verification.md` (step 3a), `docs/11-phase-2b-verification.md` (step 2b) and `docs/10-phase-2-verification.md` (step 2a, the foundation).

| Level | How | Result |
| --- | --- | --- |
| The engine, native | Rust unit tests (`cargo test --workspace` in `local-engine/`) | 224 passed, 0 failed (the core 55, the tools that put something on pages 49, the module that draws with the tools of step 3c 92, the work on pixels 8, fonts 6, picture decoders 4, Brotli 2, password preparation 8) |
| What the engine draws and reads, against a second renderer | `scripts/experiments/compare-rendering.py` and `compare-text.py`: the native build and MuPDF on the same pages of 53 files, and since step 3c of the samples of the engine check as well | 120 of 125 pages drawn within the thresholds; the same words in the same order on 787 of 803 pages as stored and on 780 in reading order; every other page explained by name (`docs/13-phase-3a-verification.md`, sections 5.2 and 5.3; `docs/15-phase-3c-verification.md`, sections 5.1 and 7; `docs/16-two-faults-closed.md`, section 5) |
| What the engine puts on pages, against the server engine | `scripts/experiments/compare-edits.py` and `compare-form-fields.py`: the native build and the server engine on the same 39 jobs of the editor, forms and Flatten PDF, their results drawn and read by MuPDF | Of 710 pages, 667 without a pixel that differs clearly; every page above 0.05 % looked at, and each difference known by name; the same words on 705 pages; the fields of the form samples described alike in 360 of 363 values (`docs/14-phase-3b-verification.md`, section 5.2) |
| What the tools of step 3c write, judged by programs that had no part in it | `scripts/experiments/redaction-third-opinion.py`, `compare-reports.py`, `compare-compressed.py`, `compare-web-pages.py`, `compare-recognition.py`: the native build on 53 files that other programs wrote; MuPDF, qpdf and Python's HTML parser read the results | 145 redacted files without anything left that should be gone, and with everything else in its place; 116 reports of comparisons that show the pages they name; 44 files made smaller three ways whose pages look as before; 88 web pages that parse, hold the letters of the PDF and nothing that runs or leads anywhere; printed English recognised whole from scans of 150 dots per inch or more (`docs/15-phase-3c-verification.md`, sections 5.2 to 5.4). Since the step after 3c also `layers-second-reader.py`: of 10 files that five tools make of a file with a hidden layer, none shows that layer to MuPDF, and each that uses layers keeps it switched off as qpdf reads the file (`docs/16-two-faults-closed.md`, section 5) |
| The engine against the tests of the server engine | The engine suite with `PAPERLOOM_ENGINE=rust`: the 35 tools run through the native program of the Rust engine, everything else through the Python engine. Until step 3a no existing test and no assertion was changed; in step 3b one test of `test_edit.py` became two and one assertion about the name of a font was widened (`docs/14-phase-3b-verification.md`, section 5.10); in step 3c and after it nothing was changed in a test, and no kind of job of a local tool stays with the Python engine any more (`docs/15-phase-3c-verification.md`, section 5.11) | 352 passed, 0 failed; 399 jobs in 275 tests went through the Rust engine |
| The WebAssembly build without a browser | `npm run test:local`: the job code of the browser worker, in Node, with the WebAssembly files that ship - the two helpers included | 425 of 425 passed |
| The WebAssembly build in browsers | The engine check page of the static build (`/engine-check`), driven in each browser by `npm run verify:desktop` | 572 checks pass in each of Chrome 139, Edge 159, Brave 158, Firefox 161 and a WebKit build for Windows |
| The tools as a visitor uses them | 55 runs from choosing files to reading the result (`tests/ui/local-tools.mjs`), with clicking, typing and dragging on a page: in the browser test, and in the verification with marked files and three records of every request | Pass in the browser test and in each of the five browsers |

What `npm run test:local` holds (`tests/engine/`):

- **The same files as the reference** (`conformance.test.ts`, 364 tests): 347 cases - 245 that give a result, 102 that must be refused with a given code - each compared byte for byte (SHA-256) with the reference. Every tool has cases, with the options that change what it writes, with protected, damaged and fake files, and with the modules and helpers a case may fetch: a case fails if it fetches another module than it names, or a helper it does not name. Protected results are made twice, with the platform's AES and with the engine's, and both must give that file. For PDF, text and web-page results the reference is what the native engine made; for the 40 cases whose files hold pictures the engine made - pages as pictures, pages that Flatten PDF turns into pictures, and since step 3c files that are made smaller, redactions that cut into a picture, comparisons by the look and web pages with pictures that are packed again - it is what this build made when the reference was written. Each of the 78 pictures was compared then with the native engine's picture of the same case, pixel by pixel, and a test holds what was recorded to its limits (`docs/13-phase-3a-verification.md`, section 5.1; `docs/15-phase-3c-verification.md`, section 5.1). The text that is recognised on scanned sheets is part of the reference: the native engine is given the WebAssembly file of Tesseract that a browser fetches, run by Node, and the same goes for qpdf. The build of Tesseract for browsers without the SIMD instructions of WebAssembly, which no browser of the verification and no version of Node fetches by itself, is started by a test in a process of its own and has to read the same bytes. A scan that is to be read in a language the build has no data for is refused before a module or a helper is fetched, and the first language of the build, named, gives the text of a job that names none. Also: a job that has to see the pages is refused by the core and done by the module that draws; the tools that put something on pages are refused by the core, and their kinds of job that have to see the pages by their own module, each with a sentence; a picture that travels inside a job - a signature that was drawn - is taken out of it and handed to the engine beside it; text in five fonts gets all five; a picture with more pixels than the device can unpack is refused before it is unpacked; a sheet with more pixels than the engine draws comes out smaller, and the result says so; progress ends at 1; twenty refused jobs leave no memory behind; a result does not stay in the engine, in any module; pictures stored without compression come out compressed.
- **The worker pool** (`pool.test.ts`, 17 tests) with scripted workers and a scripted clock: no worker before the first task, the cap, one task at a time, questions first, memory before a further part starts, refusal of what can never fit, cancelling, replacing after a stopped engine and after a script error, the watchdog, idle and grown workers, progress, leaving the page.
- **Limits** (`limits.test.ts`, 20 tests): the device classes of the plan, what a browser tells about a device, the three verdicts, the estimate of every tool against the memory that was measured for it - for a tool that draws pages with the resolution and the format it is asked for, for a tool that places pictures with their kind and their pixels, for pages that are turned into pictures with their number, and for the tools of step 3c on files of up to 128 MB, where an estimate must not be below what was taken and not far above it -, what the reader of scanned pages and qpdf add to a task, the largest file a device is promised, and the two notes the local path may keep in the browser - with the proof that one of them holds a size and a date and nothing else.
- **Failures** (`failure.test.ts`, 6 tests, each in a process of its own): a job above its memory limit ends as `OUT_OF_MEMORY` without ever holding more than the limit, in the core and in the module that draws; a page that cannot fit is an answer of the engine before it is drawn, after which the engine works on; a defect ends as `ENGINE_FAILURE` with its message; a file that can no longer be read is an answer after which the engine works on.
- **Archive** (`zip.test.ts`, 4 tests) and **registry** (`registry.test.ts`, 14 tests): the ZIP of several results, read back with Node's CRC-32 as second opinion; where each of the 46 tools runs - 35 on the device, 11 on the server -, that no task of a local tool needs the server any more, which of the three modules a job fetches, what a static build refuses, and the languages of the text recognition: English only, as decided, said by the tool, every language a file of the manifest - one of these tests is, with the browser test, where that decision is held.

**The reference is committed.** `tests/engine/reference/` holds the 51 sample files (23 MB; none is a real document) and `manifest.json` with what the engine made of each of the 347 cases. So `npm run test:local` needs nothing but Node - no Rust toolchain and no Python - and compares the WebAssembly modules of the repository with results that were recorded when they were built. Every sample file is compared with its checksum in the manifest before it is used, and `.gitattributes` marks the files as binary, because one changed byte would change every result. After a change to the Rust code or to the cases, `npm run check:reference` builds the native engine and writes the reference again; when the results are the committed ones it says so and changes nothing, which makes it a check as well. The check page fetches the same files from `public/check-samples/`, a copy that `npm run check:prepare` makes.

**The walk through the tools** (`tests/ui/local-tools.mjs`). Each of its 55 runs uses a tool page as a visitor does - in the editor by moving, pressing and dragging the mouse at points of the page and by typing - and then reads the result itself. Every PDF goes through qpdf's check and through MuPDF without repair (`tests/ui/check_pdf.py`), and what the tool was asked for is looked for in it: the words that were typed and where they stand, the annotations by kind and what they say, the fields of a form and what they hold. A PDF that a tool has put something on is drawn page by page and compared with the file it was made from; it has to have changed inside the regions where something was placed, and by at most 0.2 % of a page outside them. Every picture of a page is opened by Pillow and compared with the picture MuPDF draws of the same page at the same resolution (`tests/ui/check_picture.py`), and a text file with the words MuPDF reads from the same pages. The walk works with Puppeteer and with Playwright, so the same runs are made in Chrome by the browser test and in five browsers by the verification. For the verification the files carry markers - unique random strings in their names, text, details and passwords (`tests/ui/make_local_files.py --markers`) - and three records are kept of every request; no marker may occur in any of them. A step of the verification also reads from the records which engine module each run fetched: exactly one of the three that run tasks, and the right one - the module that draws pages only where pages have to be seen, the module of the tools that put something on pages only for those, the core for everything else. Another step reads which runs fetched a helper: qpdf by the run that asks for fast web view, Tesseract and its language data by the run that reads a scan, and no other. The runs of step 3c look at their results the way the step asks for: what was redacted or erased is looked for in every byte of the result with every stream unpacked, after the run has shown that its inspector finds it in the file as it came; a photograph under a redaction box is taken out of the result and its pixels are looked at; a file that was made smaller is drawn page by page before and after; a file arranged for fast web view has to pass qpdf's own check of that arrangement; a web page may hold no script, no link and no address but a picture inside itself; recognised text has to hold what the sheets said before they were scanned. The window of the walk is 1280 by 720 pixels in every browser.

**That the tests can fail.** The pool tests were tried with seven deliberate defects in step 2a; each made at least one test fail. The request records of the verification are shown a leak at the start of every run: four requests the script sends itself, and the same walk on a tool that uses the server, whose upload has to be reported and whose markers have to be found. The memory measurement ends with an error if a job takes more than an estimate that covers it. A test with an allocator that lists what it holds fails if a tool keeps anything between two files except in the one place meant for it (`local-engine/crates/core/tests/keeps_nothing.rs`). The comparison with a second renderer has thresholds that were fixed before the tools were built, and it found what it was there to find: text that the engine cannot draw yet. The run of the walk that presses the action button in the very moment a picture appears on a page fails on a build without the correction it was written for, in Chrome and in the WebKit build (`docs/14-phase-3b-verification.md`, section 7), and the test with text in five fonts fails when the worker asks for fonts as few times as it used to. Two of the three Rust tests that read the report of a comparison back fail on the code as it was before the fault they were written for was closed (`docs/15-phase-3c-verification.md`, section 7) - a fault that every test of the time had passed, and that a second reader found. Four of the six Rust tests about layers fail on the core as step 3c committed it, the test of a redaction beside fields without pictures fails without the change to its proof, and the check of the layers by a second reader is shown the sample without its statement first, where it has to find the hidden layer (`docs/16-two-faults-closed.md`, section 5).

**Other programs' files.** The samples of the engine suite are protected by qpdf. Step 2b found, with files written by MuPDF, that this had hidden a defect (`docs/11-phase-2b-verification.md`, section 7). The reference and the engine suite now hold files protected by MuPDF, Ghostscript and LibreOffice as well. For drawing and reading, step 3a uses files written by PyMuPDF, LibreOffice, Chromium, Ghostscript and qpdf, and one page that was put together by hand because none of these writes the encodings of scanners - fax, JBIG2, JPEG 2000 (`scripts/make-render-samples.py`). For forms and annotations, step 3b adds four files put together by hand to the two that MuPDF wrote, because MuPDF gives every field and every annotation a picture of itself and other programs do not: a form with every kind of field, a form that leaves drawing its fields to the reader, a form in the XFA language, and annotations without pictures (`scripts/make-edit-samples.py`) - and, since the step after 3c, a file with a layer it shows and a layer it keeps switched off. Step 3c judges its tools on the 53 files of step 3a, and measures them on a fax of 400 sheets that is written object by object, because no program at hand packs a picture into a PDF the way fax machines do (`scripts/make-large-render-samples.py`).

**The development server** (`npm run dev`) was checked again after step 3c, and once more after the two faults were closed, with a one-off script: its routes answer, it serves the three modules that run tasks and the files of the two helpers with the bytes of their manifest - the programs as `application/wasm` -, the pages say where a tool works, eleven runs of the walk work on the device through the development bundler without sending anything to the server and fetch the engine module and the helper they are meant to fetch - qpdf for fast web view, Tesseract and its language data for a scan, and no helper otherwise -, and a tool that uses the server uploads and gives its result (32 checks, all passed both times; the log of the server holds no warning and no error). The pages that reloaded without end after step 2b (section 11) were not seen this time either.

**A fresh clone.** The commit that closes the two older faults (`d17a5d0`) was cloned into another folder and installed with `npm ci`, with no Rust toolchain on the path and no Python environment of the project: type check and lint clean, `npm run test:local` 425 of 425, the engine files as their manifest records them, the two helpers as their packages give them, `npm run build:helpers` - which records the helpers without building the engine, here also without the file the English language data was once copied from - leaves no file changed, and `npm run build:static` gave the build that went through the browsers - 321 of its 575 files byte for byte, 210 more once the name of the build is set aside, its 43 pages equal apart from that name and the checksums of the inline scripts that carry it, and the build report apart from its date. After `npm run build` the server of the clone started and answered: its health, the homepage with the number of local tools, the pages of eleven local tools and of a server tool with their notes, the three modules that run tasks as `application/wasm`, and the files of the two helpers. The suites that need the server's engine, and the browsers, were not repeated there. The same check was made for the commits of step 3c (`docs/15-phase-3c-verification.md`, section 6), of step 3b (`docs/14-phase-3b-verification.md`, section 6), of step 3a (`docs/13-phase-3a-verification.md`, section 6) and of step 2b (`docs/11-phase-2b-verification.md`, section 6).

Not tested for the local engine: phones, Safari, a real host over HTTPS, and anything larger than a file of 128 MB or a merge of 386 MB - for the tools that draw pages, than 64 MB of photographs or scans, a sheet of A0 and 5,000 pages of text; for a picture that is placed on a page, than 12 megapixels, or 34 MB as JPEG; for the tools of step 3c, than 128 MB of photographs, a fax of 400 sheets and 5,000 pages of text. In the editor and in Redact PDF, drawing and dragging with a finger. For the recognition of text: handwriting, photographs of sheets, and any language but English.

## 15. Word, Excel and PowerPoint to PDF on the device (step 4a)

The record is `docs/18-phase-4a-verification.md`. These three tools are not the engine's work but a converter's and a typesetter's from other authors, in a module of its own: they are tested for what they give, in three ways.

| Level | How | Result |
| --- | --- | --- |
| What the converter draws, against Microsoft Office | `scripts/experiments/compare-office.py`: the module and Word, Excel and PowerPoint 16 on the 43 documents of the set, by the measures of `docs/17-phase-4-plan.md`, section 5.3 | Word 18 of 18, Excel 14 of 15, PowerPoint 9 of 10 documents within every threshold |
| The same on documents nobody wrote for it | The 58 templates Microsoft installs with Office | Word 22 of 42 - one of the twenty that hold text -, Excel 1 of 8, PowerPoint 2 of 8: `docs/18-phase-4a-verification.md`, section 5 |
| The corrections, each against Office | Documents written for them (`scripts/office-check-samples.mjs`): headings, small capitals and fonts; amounts in three currencies; a layout that hides its master. All three open in Office | The words of every page are those of Office's PDF; the columns of six workbooks within a third of a point of where Excel prints them |
| The number formats, natively | `node scripts/build-office.mjs --test` | 38 passed |
| The tools in Node | `npm run test:local` | 504 of 504 passed |
| The tools in browsers | The engine check and the walk of `npm run verify:desktop` | 614 checks pass in each of Chrome 139, Edge 159, Brave 158, Firefox 161.0.1 and a WebKit build for Windows - every case of the reference among them, so the bytes are those of Node. 37 of 37 steps in each; in the WebKit build 36, and one that cannot be run there |

What `npm run test:local` holds for them:

- **`office.test.ts`, 33 tests**: what an archive is and holds, read without the converter, with every part compared with its checksum; tables of text in the encodings they come in; what a conversion takes, by what a document holds; what is turned away before anything is fetched; the three conversions with the text of their PDFs read back by the engine's own reader; hidden slides; East Asian text and its font; several documents in a task; the signs of life of the module; what is counted as placed on the pages of a Word document, and said of it; and what was corrected after the documents of Microsoft - small capitals as capitals, fonts by their kind, the signs of currencies and the minus sign before them, the first slide without the shapes of the master its layout hides.
- **42 cases of the reference** (`conformance.test.ts`; 389 cases in all, on 80 sample files): 30 that give an answer - PDFs, or what a document holds - and 12 that must be refused. A case of these tools has no native program to agree with. Its expected files are those of the module as it is published, made twice with the same result when the reference is written; a test in Node and every browser then have to give the same bytes, and to fetch for them what the case names and nothing else.
- **`failure.test.ts`**: a conversion above the limit of its task ends as "too large", never having held more; a defect of the converter is told from a damaged document.

**The walk through the tools** has three runs more (58): a Word document with headings, small capitals and fonts that are not at hand; a workbook of amounts in three currencies; a presentation whose first layout hides its master. With marked files, as the others: a line of each document is a random string that has to be on the page of the PDF, and in no request.

**The browser test** has four checks more (101): these three runs, and one that only it makes - a Word document with a text box and two shapes is told what `docs/18-phase-4a-verification.md`, section 5, found of such documents: in a line on its card and in full beside the button, before anything of the converter is fetched, and again as the first note of its result.

**A fresh clone.** The commit of step 4a (`88e4559`) was cloned into another folder and installed with `npm ci`, with no Rust toolchain on the path and no Python environment of the project: type check and lint clean, `npm run test:local` 504 of 504, the engine files, the Office module and the two helpers as they are recorded, `npm run build:helpers` leaves no file changed, and `npm run build:static` gave the build that went through the browsers - 354 of its 626 files byte for byte, 225 more once the name of the build is set aside, its 46 pages equal apart from that name and the checksums of the inline scripts that carry it, and the build report apart from its date. After `npm run build` the server of the clone started and answered, the two files of the Office module at their full length among what it served. The suites that need the server's engine, and the browsers, were not repeated there.

**The development server** (`npm run dev`) was checked after step 4a with a one-off script, as after step 3c: its routes answer, the homepage counts 38 local tools, it serves the two files of the Office module with the bytes of the manifest, the three conversions run on the device through it - each fetching the decoder, the converter and its fonts, and nothing else of the engine -, a Word document with a text box and two shapes is told so when it is chosen, before anything of the converter is fetched, three tools of the engine fetch the modules they should, and a tool that uses the server still uploads and gives its result: 27 checks, and no warning or error in the server's log.

**Not tested**: the three tools on a phone, in Safari, on a live host; documents larger than those of `docs/18-phase-4a-verification.md`, section 3; and the server path of these tools in a build with a server was run by the HTTP tests only.

## 16. A copy of Firefox kept for tests

The desktop verification drives Firefox from a copy that is unpacked into a folder outside the repository (`--firefox <path to firefox.exe>`). Such a copy is not as separate from the computer as its folder suggests. Found on 5 December 2026 on the development computer, with Firefox 161 (the record is `docs/18-phase-4a-verification.md`, section 10):

| What the copy did | Why | What keeps it from that |
| --- | --- | --- |
| Added "Firefox" and "Firefox Private Browsing" to the Start menu of the user, from the profiles of a test | A new profile takes its first run as an installation. A driver sets aside the notices that hold a first run back; Firefox then weighs the messages of its first run, and that writes the entry - five seconds after a start | Three settings every profile of the verification gets (`FIREFOX_LEAVES_WINDOWS_ALONE` in `scripts/verify-desktop.mjs`); and what is added all the same is removed when the browser is closed (`scripts/browser-traces.mjs`) |
| Started with Windows, with a window | Once such a copy is started without a profile of its own - the entry in the Start menu makes that one click - it has a default profile, and Firefox 161 can write the browser of a default profile into the programs that start with Windows | The policy `DisableLaunchOnLogin` in the copy; the copy is never started without `--profile` |
| Replaced itself by a newer version while a verification ran | Started with its default profile, it registered a task that fetches updates, and applied one. The next start by the driver ended at once, because the browser restarted itself to finish the update - and the browser of the run after that was no longer the one earlier records name | The policy `DisableAppUpdate` in the copy |

So a copy of Firefox for tests gets this file as `distribution/policies.json` beside its `firefox.exe`, before it is started for the first time:

```json
{
  "policies": {
    "DisableAppUpdate": true,
    "DisableLaunchOnLogin": true,
    "DontCheckDefaultBrowser": true,
    "DisableDefaultBrowserAgent": true,
    "DisableTelemetry": true,
    "DisableFirefoxStudies": true,
    "Preferences": {
      "browser.privacySegmentation.createdShortcut": { "Value": true, "Status": "locked" }
    }
  }
}
```

None of this changes what a page can do in the browser. After a run, nothing of the copy is in the Start menu, among the programs that start with Windows or in the task scheduler; this was looked at after the runs of 5 December. Firefox also keeps folders of its own in the profile of the user (`%APPDATA%\Mozilla`, `%LOCALAPPDATA%\Mozilla`), a folder for updates under `%ProgramData%` and keys under `HKCU\Software\Mozilla`; deleting the folder of the copy does not remove them.

The other browsers of the verification are installed ones, started with a profile of their own in a temporary folder and with their first run switched off; nothing of the kind was seen from them. The WebKit build keeps to its folder.

## 17. Linearize PDF, PDF to PowerPoint, HTML to PDF and Sign PDF on the device (step 4b)

The record is `docs/19-phase-4b-verification.md`. Four tools moved to the device, three tools left the application, and a fault of Repair PDF that is older than the step was found and corrected. What each of the four writes is judged by programs that had no part in writing it.

| Level | How | Result |
| --- | --- | --- |
| Digital signatures, judged from outside | `scripts/experiments/judge-signatures.py`: 36 kinds of signing job run by the native program of the engine; pyHanko, OpenSSL 4.1.0, qpdf and MuPDF judge each result, then one byte of it is changed, and where the file was signed before, the earlier signature is judged again | No verdict against a result: sound and over the whole file in 36 of 36, broken by the changed byte in 36 of 36, the earlier signature still sound in 4 of 4 (`docs/19-phase-4b-verification.md`, section 7) |
| Presentations, judged from outside | python-pptx, LibreOffice and Microsoft PowerPoint 16 on eight presentations made of the sample files | Each opens without a repair and has a slide for every page; the pages that come back out of LibreOffice and PowerPoint differ from the pages that went in by at most 3.3 of 255 on average (section 5 there) |
| Files arranged for fast web view | qpdf's own check of that arrangement, through pikepdf - not the copy of qpdf the browser runs -, and MuPDF | The arrangement is sound; the text, the details and the protection of each file are what they were (section 4 there) |
| The document HTML to PDF hands to the browser | The print engines of Chromium and Firefox, asked through the driver in every run of the verification | The paper, the margins and the backgrounds the tool was told; nothing a document names is fetched (section 6 there). The print dialog itself cannot be pressed by a test |
| The engine, native | `cargo test --workspace` in `local-engine/` | 263 passed, 37 of them in the module that signs |
| The engine against the tests of the server engine | The engine suite with `PAPERLOOM_ENGINE=rust` | 347 passed; 442 jobs in 304 tests went through the Rust engine, 42 of them signing jobs |
| The tools in Node | `npm run test:local` | 647 of 647 passed |
| The tools in browsers | The engine check and the walk of `npm run verify:desktop` | Chrome 139, Edge 159, Brave 158, Firefox 161.0.1 and a WebKit build for Windows: in each 718 checks of the engine page passed, and 65 runs through the 42 tools with 110 markers, none of which was found in a request; 38 steps in each, one of which cannot be run in the WebKit build |

**What changed in the suites.**

- **Engine tests (pytest): 347, before the step 352.** The tests of PDF to Word, PDF to Excel and PDF to PDF/A left with the tools: 15 of `test_from_pdf.py` (now 10), 11 of `test_cli_and_robustness.py` (137) and 3 of `test_batches.py` (21). `test_security.py` gained 24 (54): signatures made with each of thirteen kinds of certificate file, judged by pyHanko; a signature added to a file that is signed already, after which the earlier one is still sound; and the refusals that protect an earlier signature. These 24 hold for the engine on the device only and are skipped with the server's engine, which writes every file anew before it signs and reads a certificate file with OpenSSL, which no longer opens the oldest ways of protecting one.
- **Every result of the Rust engine is asked of qpdf for every fault in it**, not only whether it opens (`open_checked` in `engine/tests/conftest.py`). The fault of Repair PDF had passed every test until then, because a file with it opens (`docs/19-phase-4b-verification.md`, section 8).
- **HTTP tests: 131 in 32 groups, before 136.** The tests of the three tools left; that their addresses answer "not found" and that an upload or a task for them is turned away as for a tool that never was is tested instead (`tests/api/limits.test.ts`). The suite still runs every tool of the registry through the server of a build that has one.
- **Local engine tests: 647, before 504.** The reference has 481 cases on 105 sample files (389 on 80): 18 of Linearize PDF, 16 of PDF to PowerPoint and 58 of Sign PDF, of which 7, 4 and 18 must be refused. New files: `web-view.test.ts` (9 tests: what counts as arranged, in agreement with qpdf itself; protection kept, also where another program protected the file; the refusals; that what Repair PDF writes of a faulty file is arranged), `slides.test.ts` (13: the parts of a presentation, each well formed and named by another; the size of a slide; PNG or JPEG; the same bytes every time; pages of other sizes; very large pages), `sign.test.ts` (10: which module a task fetches, the file as it came and a signature over all of it, a second signature, a mark alone, certificates that cannot be used - answered in words and never with the password), `html-print.test.ts` (8: the frame and the policy of its document, the rules for paper and margins, what styles lose, what is said of what was left out, the event handlers that are taken out of a document's text, and the name a document's frame is known by) and `names.test.ts` (2: the names of results). `limits.test.ts` holds each measured task of the step within its estimate.
- **The walk through the tools: 65 runs, before 58.** Linearize PDF, PDF to PowerPoint, HTML to PDF and four of Sign PDF - a certificate alone, a drawn signature with a certificate, a second signature on a file pyHanko had signed, and a mark without a certificate. The results are read by qpdf's check of the arrangement, by python-pptx (`tests/ui/check_pptx.py`) and by pyHanko (`tests/ui/check_signatures.py`). The files carry 110 markers now, the file name, the password and the name of a certificate among them.
- **The browser test: 108 checks, before 101.** The seven runs above; and four checks were rewritten for an application of 43 tools with one left on the server: the pages on a phone, where each tool says it works, a result passed on from the tool on the server, and HTML to PDF - pasted code is shown in the frame and the frame's own print is asked for, where it used to be sent to the server.
- **The desktop verification: 38 steps in a browser, before 37.** The new one puts a picture of the site itself and a picture and a style sheet of another origin into the frame of HTML to PDF from outside: none is shown and nothing is asked for. A task has to fetch the right one of four modules now, the one that signs for a certificate and for nothing else. And the control that shows the records see an upload is made with EPUB to PDF, the one tool left that uploads.

**What the runs of the verification found** (`docs/19-phase-4b-verification.md`, section 11): the run of Linearize PDF broke the walk's own rule about what a page may fetch after the files are chosen - it opened its page a second time, and presses "Process another file" now; Brave reports the event handlers of a document while it reads them, so HTML to PDF takes them out of the text first - a test holds that step letter for letter (`html-print.test.ts`, 8 tests now), and all five browsers were run again on the build that has it; and one run in Chrome did not end, because its last step waited two minutes each for a hundred and twenty answers of a tab that was gone - every question of that step has a deadline of its own now. And in the WebKit build the frame of HTML to PDF kept showing the document of the choice before the last, where four choices followed each other quickly: every document has a frame of its own now, and the button waits until that frame shows it.

**A fresh clone.** The commit of step 4b (`1e946b0`) was cloned into another folder and installed with `npm ci`, with no Rust toolchain on the path and no Python environment of the project: type check and lint clean, `npm run test:local` 647 of 647, the engine files, the Office module and the two helpers as they are recorded, `npm run build:helpers` leaves no file changed, and `npm run build:static` gave the build that went through the browsers - 381 of its 677 files byte for byte, 245 more once the name of the build is set aside, its 50 pages equal apart from that name and the checksums of the inline scripts that carry it, and the build report apart from its date. After `npm run build` the server of the clone started and answered: the pages of the four tools of this step, "not found" for the three that left, and the module that signs, the core, qpdf and the two files of the Office module at their full length, each with the checksum its name carries. The suites that need the server's engine, and the browsers, were not repeated there.

**The development server** (`npm run dev`) was checked after step 4b with a one-off script, as after step 4a: its routes answer, the homepage counts 42 local tools, the pages of the four tools say that they work on this device, the three that left answer "not found", it serves the four modules that run tasks, the decoder, qpdf and the two files of the Office module with the bytes of the manifest, and eight runs go through it on the device, each fetching what it should and nothing else of the engine - Linearize PDF qpdf alone, PDF to PowerPoint the module that draws pages, Sign PDF the module that signs with a certificate and the editor's without one, HTML to PDF nothing at all -; a Word document with a text box and two shapes is told so when it is chosen, and EPUB to PDF, the one tool that uses the server, still uploads and gives its result: 33 checks, and no warning or error in the server's log.

**Not tested**: the print dialog of any browser, pressed by a person; a signature in Adobe Acrobat; the four tools on a phone, in Safari, on a live host; a signature on a file larger than 128 MB; a presentation of more than 600 pages.

## 18. EPUB to PDF on the device (step 4c): no tool uses the server any more

The record is `docs/20-phase-4c-verification.md`. What was run for it, on 7 December 2026:

| What | With | Result |
| --- | --- | --- |
| The text of nine books | The text of each book, read out of its file with Python's own reader of web pages, against the text MuPDF reads in the PDF: sequences of five words, and their order | 0.994 to 1.000 found, all in order; the server's result 0.783 to 1.000 (section 4 there) |
| Bookmarks | MuPDF: does the page a bookmark leads to show its words | all in eight books, 61 of 64 in the ninth |
| Memory | 25 books, each converted in a process of its own | the estimate is 1.12 to 2.17 times what a book took; never below (section 6 there) |
| The tool in Node | `npm run test:local` | 690 of 690 passed |
| The tool in browsers | The engine check and the walk of `npm run verify:desktop` | Chrome 139, Edge 159, Brave 158, Firefox 161.0.1 and a WebKit build for Windows: in each 740 checks of the engine page passed, and 66 runs through the 43 tools with 110 markers, none of which was found in a request; 38 steps in each, one of which cannot be run in the WebKit build |

**What changed in the suites.**

- **Tests of the local engine: 690, before the step 647.** 22 cases of the reference more (503): the conversions of ten sample books with their settings, several books in a task, every refusal and the three questions the page asks. `tests/engine/book.test.ts` is new, 20 tests: the reader of web pages and of style sheets, the document a book is written as, the sentences of the result, the refusals, the first bytes by which the page lets a book through, and the estimate held against the 25 books that were measured. The test of the registry holds that all 43 tools are local and that no tool is left for a server; the test of the reference holds that a case of EPUB to PDF fetches the Office module when it converts and nothing when it does not. `tests/engine/office.test.ts` holds eight Word documents with pictures that are no JPEG files against the corrected estimate of step 4a.
- **The browser test: 108 checks, as before the step** - one more run on the device, EPUB to PDF, and one step less. What was tested of a server through the interface left with the last tool that used one: the step that passed a result of the server on and deleted it from the server is gone, and three steps were made anew - all 43 pages say that they work on this device and none speaks of a server; a book is converted on the device and its PDF passed on to Compress PDF inside the tab; a visitor who has used a tool has no cookie of the site. The results of all tools are read out of the tab; the browser test asks the server for nothing but its pages.
- **The desktop verification** has one more run in its walk (66 through 43 tools), and its control is another: no tool uploads, so a page of the site sends the site a marked book on purpose, and the records of the walk have to report the request and find the markers in it (`docs/20-phase-4c-verification.md`, section 7). It needs no build with a server any more.
- **The engine tests and the HTTP tests** are what they were: the server's engine did not change. The HTTP tests were run again, because what a task of EPUB to PDF may ask for is read from the registry, which changed: 131 of 131.

**Two faults that only a browser showed**: the page's own check of the first bytes of a file did not know an e-book - books had gone to the server, which checked them -, so the first book chosen in a browser was turned away; and the reader of e-books had been built into the script every task fetches. Both are corrected, the first with a test in Node, the second with a check of the static build (`docs/20-phase-4c-verification.md`, section 8).

**A fresh clone.** The commit of step 4c (`407ab40`) was cloned into another folder and installed with `npm ci`, with no Rust toolchain on the path and no Python environment of the project: type check and lint clean, `npm run test:local` 690 of 690, the engine files, the Office module and the two helpers as they are recorded, `npm run build:helpers` leaves no file changed, and `npm run build:static` gave the build that went through the browsers - 393 of its 695 files byte for byte, 250 more once the name of the build is set aside, its 51 pages equal apart from that name and the checksums of the inline scripts that carry it, and the build report apart from its date. After `npm run build` the server of the clone started and answered: the homepage says that nothing is uploaded and counts 43 tools, the pages of four tools - EPUB to PDF among them - say that they work on this device, none of the seven pages that were asked speaks of a server, the three tools that left with step 4b are "not found", and the core, the module that signs, qpdf and the two files of the Office module arrive at their full length, each with the checksum its name carries. The suites that need the server's engine, and the browsers, were not repeated there.

**The development server** (`npm run dev`) was checked after step 4c with a one-off script, as after the steps before: its routes answer, the homepage says that nothing is uploaded and counts 43 tools, the pages of seven tools say that they work on this device, the three that left answer "not found", it serves the four modules that run tasks, the decoder, qpdf and the two files of the Office module with the bytes of the manifest, and nine runs go through it on the device, each fetching what it should and nothing else of the engine - EPUB to PDF the decoder, the converter and its fonts, with the reader of e-books as a script the development bundler loads when a book is chosen -; a Word document with a text box and two shapes is told so when it is chosen, and a book that is protected against copying is turned away when it is chosen, with nothing sent: 35 checks, and no warning or error in the server's log.

**Not tested**: books of more than 930 pages or 25 MB; the tool on a phone, in Safari, on a live host; and what a PDF of a book looks like beside the book in a reader was looked at, not measured.

## 19. The server leaves (phase 5): what became of the suites

The record is `docs/21-phase-5-verification.md`. The server, its routes, its database and the Python engine left the repository on 7 December 2026, and with them the two suites that tested them. What was run on the tree of the commit:

| What | With | Result |
| --- | --- | --- |
| The tools in Node | `npm run test:local` | 696 of 696 passed |
| The engine as a native program | `npm run test:native` | 313 passed; 442 jobs of 38 kinds |
| The engine, natively | `cargo test --workspace` in `local-engine/` | 263 passed |
| The build | `npm run build` | 51 pages, 43 tools, 695 files; every check passes, among them that no built file names a route of the first server |
| The pages in Chrome | `npm run test:ui` | 108 of 108 checks, on the second run |
| The tools in browsers | The engine check and the walk of `npm run verify:desktop` | Chrome 139, Edge 159, Brave 158, Firefox 161.0.1 and a WebKit build for Windows: in each 740 checks of the engine page passed, and 66 runs through the 43 tools with 110 markers, none of which was found in a request; 38 steps in each, one of which cannot be run in the WebKit build |

**What changed in the suites.**

- **The HTTP tests are gone** (`tests/api`, 131 tests in 32 groups): every one of them spoke to a route, and there is none. What they also held of parts that stayed is held by tests in Node now: the registry of the 43 tools (`tests/engine/registry.test.ts`, 20 tests, of which six are new and five left: "where a tool runs" has one answer, so the tests ask what a tool is, that it is the engine's work or the browser's printing, and that it does not speak of a server, of uploading, of a queue or of files that are kept); and in `tests/engine/site.test.ts`, which is new (5 tests): that the site has pages and nothing else - no route, no server code, no database, none of the packages a server needed -, that a build is an export of plain files and the development server only a development server, what the site says of itself, how page lists and sizes are read and written, and that no source file matches a rule of `.gitignore`.
- **The engine tests became the tests of the native program**: `engine/tests` is `tests/native`, and the Python engine they also ran is deleted. 347 tests before, 44 that only the Python engine could run left, 10 came: \( 347 - 44 + 10 = 313 \). The 304 tests and 442 jobs that went through the Rust engine before the phase are the 304 tests and 442 jobs of the native program now; `docs/21-phase-5-verification.md`, section 5, names every test that left or came. The seven tools that are not in the native program are tested where they work - in `tests/engine` and in the browsers.
- **The second reader is a file of its own.** The browser test and the walk had asked the Python engine's inspector to read a result with MuPDF; `tests/ui/inspect_pdf.py` does that now, and needs nothing of the project. Before the old one was deleted both were asked the same 675 questions on 67 files, and gave the same answers.
- **The tools in Node: 696 tests, before the phase 690** - the five of `site.test.ts` and one more of the registry. The 503 cases of the reference are unchanged; the engine's four modules that run tasks were built again for three sentences that spoke of uploading, and give the same bytes for every case.
- **The browser test: 108 checks, as before.** It serves the build itself, as a host would (`scripts/serve-static.mjs`), where it used to start a server; what its checks are called follows what the pages say ("files are checked when they are chosen", not "upload validation"); and the run of EPUB to PDF reads the first note of the tool page: the sentence about links inside a book.
- **Two files in a task for PowerPoint to PDF** had been held by a test of the server's converter. `tests/engine/office.test.ts` holds it for the converter of the device now: two presentations, one saved as a show, a PDF for each, and each the file its presentation gives alone. With it every one of the 25 tools that take more than one file is run with at least two (section 6).
- **The desktop verification** is what it was in step 4c: 38 steps in a browser, on a build that has no other kind.

**A check that read a page too early.** The first run of the browser test on the last build passed 107 of 108: the check of the full-size viewer had measured the canvas before the first page was drawn into it. The dialog shows an empty canvas for two or three frames, 300 by 150 pixels, and the check had taken "a canvas wider than 100 pixels" for a page. Measured over twelve openings of the viewer: of 735 frames the old way of waiting accepts all, 27 of them with the empty canvas; the new one - the page is there when the dialog's spinner is gone - accepts 694, none of them empty. The build was the same in both runs (`docs/21-phase-5-verification.md`, section 7.2).

**Known faults.** `npm run check:advisories` found two notices of 6 December 2026 about a package that reads JSON. Both are about a part of it that is not compiled into any module of this project; they are written down as looked at, and the mended version is left for the next build of the Office module (`docs/21-phase-5-verification.md`, section 7.1).

**A fresh clone.** The last commit of phase 5 that changes anything but these pages (`28adc55`) was cloned into another folder and installed with `npm ci`, with no Rust toolchain on the path and no Python environment of the project: `npm ci` finds no known fault among the packages; the type check and the lint are clean; 696 of 696 tests pass; the engine files, the Office module and the two helpers are as they are recorded; `npm run build:helpers` leaves no file changed; and `npm run build` gives the build that went through the browsers - 393 of its 695 files byte for byte, 250 more once the name of the build is set aside, its 51 pages equal apart from that name and the checksums of the inline scripts that carry it, and the build report apart from its date. Then the Python environment of the checks was made in the clone (`npm run setup:checks`), and with it ten checks of the browser test passed on the clone's own build - the pages, the 43 tool pages, and Merge PDF, Redact PDF, Word to PDF, Sign PDF, EPUB to PDF and the recognition of a scan from files to a result that MuPDF reads - and the tests of the native program, given the program of the working copy since the clone has no Rust: 312 passed, and the one that needs Ghostscript was skipped. The first clone, of the commit before (`09a7077`), had passed the same and had shown one thing more: what `npm ci` says at its end (`docs/21-phase-5-verification.md`, section 7.3).

**The development server** (`npm run dev`) was checked after phase 5 with a one-off script, as after the steps before. It has no routes to answer any more: what they answered is "not found", asked six ways. It sends the policy of the development server; the homepage says that nothing is uploaded and counts 43 tools; the pages of seven tools say that the files stay on this device, and the page of EPUB to PDF says first that links inside a book are plain text in the PDF; the three tools that left with step 4b and a page of phase 1 answer "not found"; it serves the four modules that run tasks, the decoder, qpdf and the two files of the Office module with the bytes of the manifest; and nine runs go through it on the device, each fetching what it should and nothing else of the engine - Merge PDF the core, Optimize PDF the module that draws and qpdf, Word to PDF and EPUB to PDF the decoder, the converter and its fonts, Linearize PDF qpdf alone, PDF to PowerPoint the module that draws pages, Sign PDF the module that signs with a certificate and the editor's without one, HTML to PDF nothing at all. A Word document with a text box and two shapes is told so when it is chosen, and a book that is protected against copying is turned away: 40 checks, and no warning or error in the server's log.

**Not tested**: a real host, phones and Safari, as before; the site without a connection, which is not built.

## 20. After phase 5: the MIT License, and the same checks in another folder

On 7 December 2026 the owner chose the MIT License for the project's own code (`docs/08-local-processing-plan.md`, section 10; `README.md`, "Licence"), and the repository was given another folder on the development computer. Neither changes what a tool does. What changed in the sources: the licence in `LICENSE`, `package.json` and the Cargo manifests; one paragraph of the terms page, with a link to the text; that text as a file of every build (`LICENSE.txt`), which the build refuses to be made without; and one test, `tests/engine/site.test.ts`, which holds all of it - the text, that the file of the build is the file of the repository, the link, and the licence every crate of the engine names.

Everything was run again in the new folder, from a fresh installation (`npm ci`, `npm run setup:checks`, and the engine's own build folder empty):

| What | With | Result |
| --- | --- | --- |
| The engine, built from the sources | `npm run build:engine` | the eight modules, the manifest and the texts of the licences are the committed files, byte for byte - after the change to the Cargo manifests, and in a folder the engine had never been built in |
| The engine, natively | `cargo test --workspace` in `local-engine/` | 263 passed |
| The engine as a native program | `npm run test:native` | 313 passed |
| The tools in Node | `npm run test:local` | 697 of 697 passed |
| Type check, lint, the packages from npm, the licences, the known faults | `npm run typecheck`, `npm run lint`, `npm audit`, `npm run check:licences`, `npm run check:advisories` | clean; no finding of `npm audit`; 140 and 349 packages under licences on the list; 11 notices, each looked at |
| The build, with the samples of the engine check | `npm run check:prepare`, `npm run build` | 696 files: the 695 of the build of phase 5 and `LICENSE.txt`. Compared with that build file by file: 393 byte for byte, 247 more once the name of the build is set aside, 50 pages equal apart from that name and the checksums of the inline scripts that carry it; what differs is the terms page, in its four files, and the build report |
| The pages in Chrome | `npm run test:ui` | 108 of 108 checks |
| The tools in Chrome, with marked files and the records of every request | `npm run verify:desktop` | 38 of 38 steps in Chrome 139: the 740 checks of the engine page, and 66 runs through the 43 tools with 110 markers, none of which was found in a request. Its report is not kept in the repository: `docs/verification/phase-5/` holds those of the five browsers of phase 5 |
| The build without the samples | `npm run build`, once `public/check-samples/` is gone | 580 files: the build with the samples without its 116 sample files, and nothing else differs - 278 files byte for byte, the others equal once the name of the build, the checksums of the inline scripts that carry it and one date are set aside. Its engine page, asked to run, says that the sample files are no part of the build; its terms page shows the paragraph about the licence and leads to the text. Ten checks of the browser test passed on it: the pages, the 43 tool pages, and Merge PDF, Redact PDF, Word to PDF, Sign PDF, EPUB to PDF and the recognition of a scan from files to a result |
| The development server | `npm run dev`, with the one-off script of section 19 | 40 checks, as in section 19; no warning or error in its log |
| A fresh clone of the commit (`ffedf6c`), with nothing but Node | `npm ci`, `npm run typecheck`, `npm run lint`, `npm run test:local`, `npm run check:engine`, `npm run check:helpers`, `npm run build` | no known fault among the packages; type check and lint clean; 697 of 697 tests; the engine files and the helpers as they are recorded; and the build is the build without the samples that was made in the repository's folder - 278 of its 580 files byte for byte, the others equal once the name of the build, the checksums of the inline scripts that carry it and one date are set aside. No file of the clone differed from the commit afterwards |

The other four browsers were not run again: no file of the engine and no script of a tool changed, which the comparison of the two builds shows file by file.

## 21. The file server takes the folder of a build

On 8 December 2026 the owner asked for `npm run serve:static` and was told that there is no such command. It was the name of the file server while there were two builds; since phase 5 it is `npm run serve`, as `npm run build:static` is `npm run build`. Looking at it showed what was missing: the server handed out `out/` and nothing else, so the build that is kept beside it with the samples of the engine check (`out-preview/`; `docs/04-deployment.md`, section 2) could be looked at on a host only. `scripts/serve-static.mjs` now takes the folder (`--dir`), `npm run serve:preview` hands out `out-preview/` on port 4174, and the first line the server writes names the folder and says whether `/engine-check` has its samples there. No file of the site changed: the two builds are those of section 20.

| What | Result |
| --- | --- |
| The server as it was started before, with nothing named, and `npm run serve` | `out/`: the homepage and the list of tools with the policy in their headers, the page of the engine check, no sample files, a `POST` refused |
| `--dir out-preview`, with the folder's name and with its full path, and `npm run serve:preview` | that build with the headers of its own header file; the samples of the engine check are there; the header file itself and an address that leads out of the folder are "not found"; of a port given twice the last one counts; `--no-headers` as before |
| Started wrongly: a folder without a build, in the project and outside it; `--dir` without a value; a port that is no number, or none there is; a port that is taken | each ends with one sentence that says what is wrong - a taken port used to end in a stack trace, and an option without its value gave the default without a word |
| The tools in Node (`npm run test:local`) | 698 of 698: one more, in `tests/engine/site.test.ts`. `README.md`, `docs/02-architecture.md`, `docs/04-deployment.md` and `.env.example` name no command that `package.json` does not have; the two commands are what these documents say; a folder without a build is refused |
| Type check and lint | clean |
| The browser test, which starts this server itself (`ONLY=...`, four of its checks, on `out/`) | 4 of 4: the pages on a desktop, the 43 tool pages, Merge PDF from the files to the download, and that there are no accounts |

The first three rows are 25 checks made with requests from a script, not kept in the repository. Nothing else was run again: no source of the site, no file of the engine and no other script changed.

## 22. The repository on Vercel: the file it reads, and a build that copies the samples itself

On 18 December 2026 the owner began to import the repository into Vercel. Its wizard found "multiple applications" - the site, and the Rust crate of the native program for the tests (`local-engine/crates/cli`) - and asked for a `vercel.json` that declares services. The site is one thing, and files; what changed in the sources: `vercel.json` at the top of the repository, which says so (no framework, `npm ci`, `npm run build`, the folder `out`, the headers and the rules of every build, no service); `scripts/host-files.ts`, which gives that file, the `_headers` and `vercel.json` of a build, and the policy and the headers that `scripts/harden-static.ts` held until then - one source for all of them; the build, which refuses to be made when the committed file is not the one it expects; `ENGINE_CHECK_SAMPLES=1`, with which a build copies the samples of the engine check itself (`scripts/build.mjs`; a host that builds the repository cannot be told to run `npm run check:prepare` first); and one test in `tests/engine/site.test.ts`. No file of the site changed. `docs/04-deployment.md`, sections 2, 3 and 6, say how the project on Vercel is set up and what is to be looked at on it.

| What | Result |
| --- | --- |
| The tools in Node (`npm run test:local`) | 699 of 699: one more - the committed `vercel.json` is the file `scripts/host-files.ts` gives, describes one static site built by `npm run build` into `out/`, names no service and no function, and carries every header of a build in the same order; the `_headers` text carries them too; the variable is documented |
| Type check and lint | clean |
| `npm run build` with `ENGINE_CHECK_SAMPLES=1`, in a copy without `public/check-samples/` | the build copies the 115 sample files itself and gives the build of section 20 with the samples: the same 696 files, 393 byte for byte, the rest equal apart from the name of the build and the checksums of the inline scripts that carry it - but for one comment line of `_headers`, which now names its source, and the build report with its date |
| `npm run build` with `ENGINE_CHECK_SAMPLES=yes` | stops before the export, with one sentence: the value is 1 or nothing |
| `npm run build` without the variable | the build for visitors of section 21, 580 files, equal in the same way |
| `npm run build` with a `vercel.json` edited by hand (`trailingSlash` true) | the hardening step refuses: "vercel.json at the top of the repository is not the file scripts/host-files.ts gives ... Run `npx tsx scripts/host-files.ts --write` and commit the file" - and the file put back, the build goes through again |
| The browser test, four of its checks on that build | 4 of 4: the pages on a desktop, the 43 tool pages, Merge PDF from the files to the download, no accounts |

**The first deployment, the same day.** The owner imported the repository into Vercel with `ENGINE_CHECK_SAMPLES=1` and gave the project a domain of their own, `paperloom.moneygoyal.in`, through a CNAME record at the registrar. Vercel built the repository on its own machines (Linux; the build was not watched from here) and the site was looked at from the development computer with requests from a script - the checks of `docs/04-deployment.md`, section 6, as far as they can be made without a browser:

| What | Result |
| --- | --- |
| The domain | a CNAME to the name Vercel gave the project, answered over HTTPS, with `Strict-Transport-Security` from the host |
| The homepage, a tool page, the engine check, the not-found page | each 200 but the last, which is 404 with the not-found page; the homepage carries its policy in a `<meta>` element and the lock-down as its first script, and says that nothing is uploaded and counts 43 tools |
| The headers of the build | every one of them on every response: the policy, `Connection-Allowlist`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy` |
| Addresses | `/tools` is the page, `/tools.html`, `/index.html` and `/merge-pdf.html` are redirected (308) to the address without `.html` |
| The core module | `application/wasm`, Brotli, `Cache-Control: public, max-age=31536000, immutable` |
| A font file | `font/ttf`, Brotli, immutable |
| The language data of the text recognition | Brotli: 1.93 MB on the wire for the file of 4.11 MB (1.63 MB at the highest setting), in half a second - Vercel compresses `application/octet-stream`, which its published list of compressed types does not name |
| The Office module | Brotli as well, 12.77 MB on the wire for 12.78 MB: no gain, no harm |
| The samples of the engine check | there (`/check-samples/manifest.json`); the licence text there |
| A `POST` to the homepage | 405 |

**Not verified**: the site in a browser on that host - the engine check page run there, the tools used there, the records of every request - and phones and Safari, which are the owner's next step on that address. A Node.js version Vercel chose within `engines` built the site; which one was not read from here.

## 23. The interface made over, step R1: the shell of the site

On 18 December 2026 the owner asked for a complete redesign of the interface (`docs/22-redesign-plan.md`). Step R1 redrew what is around the tools: the tokens of the style sheet, the header and its menus, the footer, the homepage, the list of tools, the frame of a tool page and the small pages - and took the registry of tools out of the browser (`src/lib/tools/catalog.ts`). No engine file and no option of a tool changed.

| What | Result |
| --- | --- |
| Type check and lint | clean |
| The tools in Node (`npm run test:local`) | 700 of 700: one more - no file that runs in the browser imports the registry or the texts derived from it, and the summary of a tool holds what the lists show and nothing else |
| The build | passes its checks, with one more: no script of the pages holds the registry (a sentence of the registry alone is looked for in every script) |
| The browser test (`npm run test:ui`) | 108 of 108 checks, in headless Chrome. Three of its checks describe the new pages: the homepage has three sections under its headline - the 43 tools, how it works, the questions - and is under 4,200 pixels tall at 1440 wide (it was 6,567); the menu of all tools finds a tool by a word and opens it with Enter; the header shows a phone the logo and the menu button and nothing else. The 66 runs through the 43 tools and the rest are as before |
| What a page loads | Homepage: 654 kB of script, 202 kB compressed, where there were 740 and 228; 114 kB of HTML, 18 kB compressed, where there were 157 and 23. A tool page (Merge PDF): 864 kB of script, 269 kB compressed, where there were 938 and 290; the HTML 71 kB, 13 compressed. What is gone from every page is the registry (90 kB, 25 compressed); what stays is React, the router and the workspace with all its views, which step R2 loads when a file is chosen |

**Not in this step**: the workspace, the editor and the previews, which keep their classes under the new tokens; the screenshots in `docs/screenshots/`, which still show the pages before the redesign and are made again at step R4; the other four browsers and the phones; the measurements on a throttled profile (`docs/22-redesign-plan.md`, section 4).

## 24. The interface made over, step R2: the workspace

The same day, after R1. The workspace - the list of files, the options panel, the memory line, the notes, the progress panel, the result screen, the HTML source - was drawn with the tokens of R1, with every label and every data-testid as it was; and the views that only some tools need became scripts of their own, fetched when a tool needs one (`src/components/tool/tool-workspace.tsx`, `VIEW_LOADERS`).

| What | Result |
| --- | --- |
| Type check and lint | clean |
| The tools in Node (`npm run test:local`) | 700 of 700 |
| The browser test (`npm run test:ui`) | 108 of 108 checks, in headless Chrome - with every kind of view run through: the page grid (Remove, Organize), the crop frame (both ways), the form filler (both ways), the editor (Edit, the eraser, Redact by search and by a box), the HTML source (a file, and code typed), the list of files (Merge from the homepage, Compare, Sign, PDF to TXT with recognition) |
| What a tool page loads | 791 kB of script, 247 kB compressed, where there were 864 and 269 after R1 and 938 and 290 before the redesign - the polyfill script for old browsers (113 kB, 39 compressed) counted in each, though a current browser skips it. The views that are fetched when needed: the editor 41 kB, the page grid 13, the HTML source 15, the form filler 6, the crop frame 5 (as the build minifies them). What every tool page still loads: React and the router of Next.js (118 kB compressed), the icons of the 43 tools (19), the workspace with the list of files and the options (19), the thumbnails and their reader (16), the manifest of the engine files and the engine's limits (16) |
| The homepage | as after R1: 654 kB of script, 202 compressed; 114 kB of HTML, 18 compressed |

**Not in this step**: the editor, the page grid, the crop frame, the form filler and the viewer keep their own classes under the tokens of R1 (step R3); the screenshots of the documents (R4); the other browsers, the phones, the throttled profile.

## 25. The interface made over, step R3: the views

The same day, after R2: the editor, the page grid, the crop frame, the form filler, the signature dialog and the viewer, drawn with the tokens of R1 - toolbars and panels with a border and no shadow, the page area a quiet grey, small bordered buttons on a page card, the active tool in the violet - with every control, label and data-testid as it was.

| What | Result |
| --- | --- |
| Type check and lint | clean |
| The browser test (`npm run test:ui`) | 108 of 108 checks: among them every kind of workspace on a phone, pages removed and text added by touch, the viewer on a desktop and on a phone, the editor's toolbar without scrolling on three widths, and the runs through the editor, the page grid, the crop frame and the form filler |

**Not in this step**: the screenshots of the documents and the measurements (R4); the other four browsers and the phones.

## 26. The interface made over, step R4: the measurements, the verification, the documents

The same day, after R3. What the brief asked for in speed, measured before and after; the desktop verification in Chrome on the build with the samples; the screenshots of the documents made again.

**On a slow device and a slow connection** (`scripts/experiments/throttled-pages.mjs`: headless Chrome 139, the connection of a slow 4G network - 1.6 Mbit/s down, 750 kbit/s up, 150 ms of latency - and a processor four times slower than this computer's, each page three times from an empty cache, the median; "alive" is the moment the page's scripts have run and the box for files names the limit of the device). Before is the build of the commit before the redesign (`7b96ab4`), made in a folder of its own; after is the build of this step. Both were served by the file server of the project on this computer, one after the other.

| Page | First paint | Alive | Transferred |
| --- | --- | --- | --- |
| The homepage | 1.6 s → 1.3 s | 2.8 s → 2.5 s | 273 kB → 243 kB |
| Merge PDF (a tool that lists files) | 1.2 s → 1.1 s | 2.8 s → 2.6 s | 324 kB → 287 kB |
| Edit PDF (the editor) | 1.3 s → 1.1 s | 2.8 s → 2.6 s | 325 kB → 287 kB |

The floor under these figures is React and the router of Next.js, 118 kB compressed on every page, which the redesign did not touch. The targets of `docs/22-redesign-plan.md`, section 4, were written before that floor was measured: a tool page is at 247 kB of compressed script against a target of 150, the homepage at 202 against 120, the HTML of the homepage at 18 kB compressed against a target of 60 (met). What would take the scripts further down is named in the plan's section 6 for a later round: the icons of the 43 tools (19 kB) fetched with the menu instead of with every page, and the thumbnails' reader fetched with the first file.

| What else | Result |
| --- | --- |
| The desktop verification (`npm run verify:desktop`, Chrome) | 38 of 38 steps in Chrome 139 on the build with the samples of the engine check: the 740 checks of the engine page, 66 runs through the 43 tools with marked files, no marker in any request, nothing to another origin, nothing kept by the browser |
| The screenshots of the documents | the 43 pictures in `docs/screenshots/` that the browser test also takes were replaced by those of step R3's run; two overviews of the old interface that nothing referred to were removed |
| The documents | `README.md`, `docs/06-features-and-limitations.md` ("Interface"), `docs/07-phase-log.md`, this section |

**Not verified**: the other four browsers on the new pages (no file of the engine and no script of a tool's work changed; the pages did), the phones, Safari.
