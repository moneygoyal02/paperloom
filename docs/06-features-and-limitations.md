# Completed features and known limitations

Everything listed under "Completed" is covered by an automated test that checks the produced file or the visible behaviour, not merely a status code, except for the few interface details named under "Testing gaps". The test evidence is in `docs/05-testing.md`.

This page describes the application after phase 2 and the first two steps of phase 3 of `docs/08-local-processing-plan.md`: it is free, has no accounts, and **29 of its 46 tools process files in the visitor's browser** - the ten tools of "Organize PDF", Remove metadata, JPG to PDF, PNG to PDF, Protect PDF, Unlock PDF and Change permissions; since step 3a PDF to JPG, PDF to PNG and PDF to TXT; and since step 3b the nine tools of "Edit PDF" - the editor, the seven tools that are parts of it, and Fill PDF forms - and Flatten PDF. The other 17 still process files on the server; the rest of phase 3 and phases 4 and 5 of that plan move them as well, and section 6 of the plan lists what version 1 of the local application will and will not contain.

What a tool does is the same wherever it runs: the 29 local tools pass the tests that were written for their server versions (`docs/05-testing.md`). Where a local tool does something else than its server version on purpose, the verification of its step names it (`docs/14-phase-3b-verification.md`, section 5.2, for the tools of the editor, forms and Flatten PDF). What differs for a visitor, and the limits of the local tools, is in two sections of their own below: "Tools that run in the browser" and "The local tools".

## Completed features

### The 46 tools

**Organize PDF**

| Tool | What it does |
| --- | --- |
| Merge PDF | Combines 2 or more files in the chosen order (drag to reorder, sort by name). Optional bookmark per file. Opens protected inputs when their password is given. Page sizes are kept. |
| Split PDF | By page ranges (one file per range, or the ranges merged into one file), every N pages, every page, by maximum file size, or at top-level bookmarks. Several results are downloaded as a ZIP. |
| Remove pages | Page thumbnails; click, Shift-click a range, or type "2-4, 12". |
| Extract pages | Keeps the chosen pages, as one file or one file per page. |
| Organize PDF | Reorder by drag and drop, rotate, delete, insert blank pages, and mix pages of up to 10 files. |
| Rotate PDF | Single pages or all pages, in 90 degree steps; batch of files. |
| Add page numbers | Nine positions, margin, text template (`{n}`, `{p}`), first number, page range, skip the cover, mirrored positions for facing pages, font, size, bold, italic, colour. |
| Add watermark | Text or image; position (or a mosaic across the page), rotation, opacity, above or below the content, page range. |
| Crop PDF | Draw the area on the page, trim fixed margins (mm), or trim white margins automatically; all pages or one page. |
| Repair PDF | Rebuilds damaged structure (broken cross-reference tables, truncated files) with several recovery strategies and reports how many pages were recovered. |

**Optimize PDF**

| Tool | What it does |
| --- | --- |
| Compress PDF | Three levels. Resamples and recompresses images, subsets fonts, removes unused objects. Never returns a file that is not smaller: it says so instead. A difference of a few bytes (less than 0.1 %) does not count as smaller. |
| Optimize PDF | Individual control: image resolution and quality, greyscale, font subsetting, unused objects, stream compression, object streams, web optimisation, and removal of thumbnails, metadata, bookmarks, scripts and attachments. |
| Flatten PDF | Turns form fields and annotations into page content; optionally converts whole pages to images. |
| Remove metadata | Deletes document properties and XMP metadata, optionally thumbnails, attachments and scripts. Shows what the file contains before anything is changed. |
| Linearize PDF | "Fast web view" with qpdf. |

**Convert to PDF**

| Tool | What it does |
| --- | --- |
| JPG to PDF, PNG to PDF | JPG, PNG, WebP, GIF, BMP and TIFF (every frame). Page size "fit to image" or a paper size, orientation, margin, one PDF or one per image. Honours the orientation recorded by cameras and phones. |
| Word to PDF | DOCX, DOC, ODT, RTF through LibreOffice. |
| Excel to PDF | XLSX, XLS, ODS, CSV through LibreOffice; optional "fit each sheet on one page". |
| PowerPoint to PDF | PPTX, PPT, ODP through LibreOffice; one page per slide. |
| HTML to PDF | A public web address, an uploaded HTML file or pasted code, rendered by headless Chromium. Screen width, paper size or one long page, orientation, margin, backgrounds. |
| TXT to PDF | Paper size, orientation, font, size, line spacing, margin; wraps long lines, keeps non-Latin scripts, detects common encodings. |
| EPUB to PDF | Chapters in reading order with bookmarks; paper size, font size, margin. |

**Convert from PDF**

| Tool | What it does |
| --- | --- |
| PDF to JPG, PDF to PNG | Renders pages at three resolutions (page selection, greyscale, transparent background for PNG), or extracts the embedded images. |
| PDF to Word | Editable DOCX that keeps the layout (pdf2docx), or a simple text flow. OCR for scanned pages. |
| PDF to Excel | Detects tables and writes their cells to XLSX; one sheet per table or one sheet. OCR for scanned pages. |
| PDF to PowerPoint | One slide per page, with editable text over the page background, or as pictures. |
| PDF to PDF/A | PDF/A-1b, 2b or 3b through Ghostscript, with embedded fonts and an output intent. |
| PDF to HTML | A self-contained HTML file, layout-preserving or as flowing text, images embedded. |
| PDF to TXT | Reading order or raw order, page-break markers, page selection, OCR for scanned pages. |

**Edit PDF** (a visual editor: place, move, resize, restyle, undo and redo, zoom, page navigation)

| Tool | What it does |
| --- | --- |
| Edit PDF | Text, images, rectangles, ellipses, lines, arrows, freehand drawing, highlights, sticky notes, and an eraser that really deletes what is under it. (The eraser is the one part of the editor that still uses the server; a build without a server does not have it. See "The local tools".) |
| Add text | Text boxes and today's date; font, size, bold, italic, colour. |
| Add images | Uploaded pictures, placed and scaled on the page. |
| Add shapes | Rectangles, ellipses, lines, arrows with stroke and fill. |
| Add signatures | Draw a signature, type it in a handwriting font or upload a picture; add text and a date. |
| Highlight text | Mark areas, or highlight, underline or strike out every occurrence of a phrase; optionally flatten. |
| Draw on PDF | Freehand strokes with colour and width. |
| Add annotations | Sticky notes, comments, markup, shapes and drawings as real PDF annotations with an author name; optionally flatten. |
| Fill PDF forms | Text, multi-line, check box, radio, drop-down and list fields are shown on the page and filled in the browser; optional flattening. Read-only fields stay locked; values outside a field's choices are refused. |

**PDF Security**

| Tool | What it does |
| --- | --- |
| Protect PDF | AES-256 (or AES-128) encryption with a password to open; optionally a separate permissions password and restrictions. |
| Unlock PDF | Removes the password and restrictions when the correct password is supplied. Never guesses passwords. |
| Sign PDF | A visible signature, and with an uploaded PKCS#12 certificate a cryptographic signature (pyHanko) with signer name, reason and location; can lock the document against changes. |
| Redact PDF | Removes text and images for good: by drawing areas, by search phrase, or by pattern (e-mail, phone, card number with checksum, SSN, date, URL, IBAN). The search also finds words whose letters are stored as ligature glyphs (fi, fl, ff, ffi, ffl). Black or white boxes; metadata removed by default. |
| Compare PDF | Text comparison with a report (summary plus side-by-side pages with marked changes), or a visual overlay that shows where pages differ. |
| Change permissions | Sets printing, copying, editing, annotating, form filling, assembly and accessibility permissions with an owner password; keeps, sets or removes the open password. |

### Interface

- Homepage with navigation and mega menu, hero upload with a tool chooser, popular tools, searchable tool directory in six categories, features, how it works, FAQ, footer.
- A dedicated page per tool: title, description, drag-and-drop upload, file picker, per-file upload progress, previews, options, action button, progress with queue position, result with download, summary and notes, "process another file", "continue with" another tool, delete now. How-to steps, FAQ and related tools below. (A tool that runs in the browser has nothing to upload, no queue and nothing to delete: see "Tools that run in the browser".)
- Upload handling: drag and drop anywhere on the page, multiple files, type and size checks in the browser and again on the server, remove, replace, retry, reorder.
- PDF previews with PDF.js: thumbnails, full-size viewer with page navigation and zoom, page selection (click, Shift-click, typed ranges), rotation, reordering, deletion, password prompt for protected files.
- Responsive layout for phones, tablets and desktops; the action button is pinned to the bottom of the screen on small devices. The editor, the crop frame and form pages are fitted to the width of the screen, and the editor's toolbar wraps so that every control stays reachable.
- Clear states for validation errors, failed tasks ("nothing was changed" is shown differently from a real failure), expired files, limits reached.
- Pages: all tools, security, privacy policy, terms, not found.

### Tools that run in the browser

The 29 tools named at the top of this page (`docs/09-phase-2-plan.md`, section 3.1, and `docs/12-phase-3-plan.md`, section 1). On their pages:

- A chosen file is ready at once: nothing is uploaded. The page checks the kind of a file from its content, as the server does.
- The work is done by a WebAssembly engine in a background worker of the page. A task fetches one of three modules, with its first run. A tool that rearranges, numbers or protects a PDF fetches the core of the engine (0.30 MB compressed). A tool that puts something on pages - the editor and its tools, Fill PDF forms, Flatten PDF - fetches a module that holds the core and those tools (0.35 MB). A task that has to see the pages - PDF to JPG, PDF to PNG, PDF to TXT, Crop PDF when it finds the margins itself, a mark that follows the lines of the text or a phrase that is looked for, and Flatten PDF when it turns pages into pictures - fetches a larger module instead, which can also draw pages and read their text (1.48 MB). Four further parts and five font files are fetched only by the task that needs them - a picture that is not a JPEG, text outside the Latin alphabet, a file compressed in a new way, a password beyond plain letters, digits and signs.
- **The editor** (Edit PDF, Add text, Add images, Add shapes, Add signatures, Highlight text, Draw on PDF, Add annotations): what is placed on a page is written into the file on the device. Text in three families and four styles; in Greek, Cyrillic, Chinese, Japanese and Korean with fonts that are put into the file, cut down to the characters used. Pictures stay on the device: a JPEG goes into the file as it is, any other picture - PNG, WebP, GIF, BMP - is unpacked there; a photograph that the camera stored sideways stands upright, as the editor shows it. Rectangles, ellipses, lines, arrows and freehand drawing. Marks under a box that was dragged follow the lines of the text; a phrase is marked wherever it occurs. Notes, typed comments, shapes and marks of Add annotations are real annotations that bring a picture of themselves, so every reader shows them alike. A signature that was drawn in the dialog is placed like a picture and never leaves the page.
- **Fill PDF forms**: the fields of a form are read on the device and shown on the page. A value is written with a picture of itself, in the font and size the field asks for, so that a reader which does not fill forms shows it too. A password field shows asterisks; a drop-down keeps the word it stores and shows the one it shows; check boxes and radio buttons keep the pictures their form brings. A form can be locked afterwards: its answers become part of the page.
- **Flatten PDF**: annotations and form fields become part of their pages; or every page becomes a picture of itself, at 72 to 600 dots per inch. In a task with several files, a file that has nothing to flatten is left out and named.
- **Pages as pictures** (PDF to JPG, PDF to PNG): at 96, 150 or 300 dots per inch, all pages or a range, in colour or grey, as PNG also on a transparent ground; or the pictures a PDF holds, taken out at the size they have in the file and written as JPG or PNG - also those that scanners store as fax, JBIG2 or JPEG 2000. Several pictures are packed into a ZIP archive in the browser. The pictures were compared with those of a second renderer, page by page (`docs/13-phase-3a-verification.md`, section 5.2).
- **Text** (PDF to TXT): as the file stores it or as it stands on the page - rows from the top, columns side by side. Text that runs from right to left is given in reading order. A second reader finds the same words in the same order on 775 of 789 test pages as stored and on 768 as they stand on the page; the other pages are explained one by one (section 5.3 of the same page).
- **Crop PDF finds white margins itself**: every page is drawn small, and what it shows is kept with a little room around it.
- The page says that the files stay on the device, shows the largest file this device can take, asks before a task that would use more than half of the memory it allows itself, and refuses one that would use more than all of it. What it reckons with includes the pictures a task places, by their pixels, and the pages a task turns into pictures, by their number; the memory line next to the options says which of these makes a task large. A running task can be cancelled.
- The result exists in the browser tab until it is downloaded or the tab is closed. Several results are packed into a ZIP archive in the browser. "Continue with" hands a result to another tool without leaving the device when that tool is local too.
- Page numbers and text watermarks in Greek, Cyrillic, Chinese, Japanese and Korean are drawn with fonts that are put into the file, cut down to the characters used.
- Protected files written by other programs are opened: tested with files protected by qpdf, MuPDF, Ghostscript and LibreOffice, with RC4, AES-128 and AES-256.
- A merged file, and one arranged from the pages of several files, keeps the form fields of its pages as fields that can be filled in. Fields that have the same name in two files get names of their own, so that each keeps its value; the result says so.

In a build without a server (`npm run build:static`) these 29 tools are the whole application: a site of plain files that any host can serve - the 29 tool pages, the homepage, the list of tools, privacy, security, terms and the engine check - with a Content-Security-Policy in every page. In the build with a server every tool page says where its files are processed.

### Server

- Asynchronous processing: database-backed queue (first come, first served), bounded concurrency, progress reporting, time limit per task, inline or separate worker processes, recovery of interrupted tasks after a restart.
- Batches: 23 tools process several files in one task, each file with its own result (files with equal names get distinct result names), downloadable one by one or as a ZIP - on the server, or in the browser for those of them that are local. The Office files of one task share a single LibreOffice start-up profile.
- Temporary storage outside the web root under generated names; automatic deletion after a configurable period; immediate deletion on request.
- File validation by content for every supported family; size limit enforced while the upload is streaming.
- Ownership on every request: files and tasks are reachable only by the browser that created them.
- Protections: rate limits per client and action, same-origin check for state-changing requests, strict Content-Security-Policy and security headers, downloads served as sandboxed attachments, SSRF guard for HTML to PDF (page and sub-resources, IPv4 and IPv6 forms), hardened LibreOffice profile (no macros, no external links), passwords encrypted while queued and never stored in clear text.
- No accounts: every tool is free and open to every visitor, with one configurable set of limits (file size, files per task, batch size) and no daily quota. The server stores no personal data: the owner of a file is a random identifier in the browser's only cookie, client addresses are not written to the database, and the record of a task is deleted a day after its files.

## Known limitations

### Licensing

- PyMuPDF (MuPDF) and Ghostscript are licensed under the AGPL. A service that offers them to users over a network must make its complete source code available to those users, or buy commercial licences from Artifex. The project is therefore marked AGPL-3.0-or-later (`LICENSE`, `package.json`). This is a default that follows from the dependencies, not legal advice: decide it before operating a closed-source commercial service.

### Conversions and editing

- **Conversions are approximations.** PDF to Word, Excel and PowerPoint reconstruct structure from a format that does not store it; complex layouts, multi-column text, merged table cells and unusual fonts may come out differently. Office to PDF depends on the fonts installed on the server.
- **Office to PDF needs LibreOffice for full fidelity.** Without it a built-in converter handles DOCX, XLSX, CSV and PPTX with simpler layout (and says so in the result); DOC, XLS, PPT, RTF and OpenDocument files are refused with an explanation.
- **Office to PDF is as slow as LibreOffice starts.** LibreOffice is started once for every file, with a throw-away profile that only the files of the same task share. On the Windows development machine that took about 20 seconds for the first file of a task and 7 to 9 seconds for each further file. A LibreOffice process kept running between tasks would be faster and is not implemented, because tasks would then share one process.
- **PDF/A** needs Ghostscript and has no fallback. The output declares conformance and embeds fonts and a colour profile, but it was not checked with an independent validator such as veraPDF, and only the "b" levels are offered.
- **HTML to PDF** needs Chromium for faithful results; the fallback renderer supports simple HTML and CSS only and runs no JavaScript. Only public pages can be converted: pages behind a login, on private networks or blocked for automated browsers cannot.
- **Ligatures in built-in conversions.** PDFs laid out by MuPDF store fi, fl, ff, ffi and ffl as single ligature characters: EPUB to PDF always, PowerPoint to PDF without LibreOffice, and Word, Excel and HTML to PDF when neither LibreOffice nor Chromium is installed. Paperloom's own search, redaction and text extraction expand them; text copied from such a file in another program contains the ligature characters, and a program that does not normalise them will not find those words. PDF to Word in layout mode passes ligature characters of the source file through unchanged.
- **OCR** is available only for languages whose data files are installed (English by default) and only inside PDF to TXT, Word and Excel. There is no stand-alone "make this scan searchable" tool. Accuracy depends on scan quality.
- **Editing existing text** is done by erasing an area and typing new text over it. Text is not reflowed and the original font is not reused.
- **Fonts for added text** are the three built-in families (sans, serif, mono) with wide Unicode coverage through fallback fonts; custom fonts cannot be uploaded.
- **Crop** changes the visible area of the pages; content outside it stays in the file (use Redact to delete content).
- **Redaction** removes the text and images under the marked areas, and document metadata by default. It does not look into bookmarks, attachments, form values or hidden layers. Review sensitive documents before sharing.
- **Forms**: XFA (Adobe LiveCycle) forms are not supported and are reported as such. Field calculations and scripts are not run.
- **Digital signatures** are basic CMS signatures made with the uploaded certificate. There is no timestamp authority, no long-term validation data and no signature-request workflow for other people. A self-signed certificate is shown as untrusted by PDF readers.
- **Protected files**: when a tool changes a protected PDF, the result is protected again with the same open password and permissions using AES-256, and a new random owner password when the original one is not known. Merged files are not protected.
- **Compare** works page by page in order; it does not detect inserted or moved pages as such.

### Platform

- **One machine.** SQLite and the local file store require the web server and the workers to share a disk. Rate limits are counted in memory per web process. PostgreSQL, a shared limiter and object storage are not implemented.
- **Client addresses** are only reliable when the server is started with `npm start` (not plain `next start`) and `TRUST_PROXY` matches the real proxy chain.
- **DNS rebinding.** The SSRF guard checks every address before the browser connects, but cannot pin the browser's own DNS answer. Block outbound traffic to private ranges at the network level as well.
- **Files at rest** are protected by access control and file-system permissions, not by additional encryption.
- **Docker**: `Dockerfile` and `docker-compose.yml` are provided but were not built on the development machine (no Docker daemon was available).
- **Static texts** that mention the retention period or the file size limits are fixed at build time; rebuild after changing `FILE_RETENTION_MINUTES`, `MAX_FILE_MB`, `MAX_OFFICE_FILE_MB` or `NEXT_PUBLIC_*`.
- **Language**: the interface is English only.

### Testing gaps

- Browsers: the interface as a whole was driven automatically in headless Chrome 139 on Windows at desktop, tablet and phone sizes. The 29 local tools were also run in Edge, Brave, Firefox and a WebKit build for Windows (`docs/11-phase-2b-verification.md`, `docs/13-phase-3a-verification.md`, `docs/14-phase-3b-verification.md`). Safari and real phones were not tested, and the 17 server tools not in Firefox. On the emulated phone, taps (selecting pages, choosing a tool, placing text) were sent as touch events; dragging with a finger (reordering pages, moving and resizing elements, drawing) is implemented but was exercised with mouse events only.
- Size: the largest files used in tests are a 600-page document and scanned documents of about 12 MB. Files of several hundred megabytes were not tried; the configured limit (1 GB by default) describes what the server accepts, not what was measured.
- Platforms: everything was run on Windows 11. The Linux instructions follow the same code paths but were not executed.
- Accessibility: focus styles, labels, keyboard access to dialogs and to drag-and-drop ordering are implemented; no formal audit or screen-reader test was done.
- Load: no load test with many simultaneous users was run.
- Interface details without a check of their own: retrying a failed upload, the upload progress bar on a slow connection (the samples upload at once), the queue position shown while a task waits, and the message for files that have expired.

### The local tools

Measured on computers only (`docs/11-phase-2b-verification.md`, `docs/13-phase-3a-verification.md`, `docs/14-phase-3b-verification.md`). Nothing here was tried on a phone, in Safari, or on a real host over HTTPS; those checks are deferred.

- **The size of a file is limited by the device, not by a server.** A file is held in memory whole while it is worked on. A tool that changes one file at a time takes twice the size of its largest file (measured: 2.03 times), however many files the task has; Merge and Organize take the sum of their files and the largest of them once more; JPEG pictures take their own size once. For pictures that are not JPEG and that become pages or a watermark, the page reckons with twelve times the size of the files, because a picture is much larger decoded than stored; for pictures that are placed on a page it reckons with their pixels (below). The page allows itself 2 GB on a large computer, 1 GB where the browser does not say how large the computer is (Firefox, Safari), and 256 to 512 MB on a phone. With 2 GB a file of up to 440 MB runs without a question and one above 900 MB is refused; with 1 GB the two figures are 220 and 440 MB, on the smallest phone class 45 and 100 MB. A 32-bit WebAssembly memory ends at 4 GB whatever the device.
- **The limits for phones are assumptions.** They are conservative on purpose, and the page says so: "a cautious limit for phones" in the memory line of a task, and on the security page. They become final when they have been tried on real phones.
- **Files that consist of text and structure, not of pictures, need more memory than the estimate says**: 5 to 9 times their size, because every object of the file is held as a tree. Such files are small - 19,200 pages of text are 16 MB and took 81 MB - so the estimate is not built around them. A large one can pass the estimate and is then stopped by the engine's own limit, with a clear message and without harm to the page.
- **Drawing pages needs memory for the pages, on top of the file.** A sheet of A4 at 300 dots per inch is 35 MB of pixels, and a photograph on a page is unpacked whole to be drawn - 48 MB for one of 12 megapixels. The page reckons with both before a task starts: on the smallest phone class a file of up to 24 MB becomes JPEG pictures at 150 dots per inch without a question and one of 80 MB at all, at 300 dots per inch 10 and 67 MB; on a large computer about 420 and 880 MB. On that smallest class, PNG pictures at 300 dots per inch and taking the pictures out of a file ask first for nearly every file, because a page as pixels and a photograph are half of its 256 MB before the file is counted (`docs/13-phase-3a-verification.md`, section 8). A sheet larger than the common ones, or a larger photograph, is not part of that reckoning: the engine looks at the size of every page before it draws it and answers with a message instead of trying when the page cannot fit.
- **A picture of a page has at most 40 million pixels** - a sheet of A2 at 300 dots per inch. A larger sheet is drawn at a lower resolution, and the result says at which.
- **The eraser of Edit PDF is not local yet.** Everything else in the editor puts something on a page; the eraser takes content out of it for good, which is the work of Redact PDF and comes with that tool in step 3c. In the build with a server the eraser is there: as soon as one of its marks is on a page, the page says that this task uses the server, and the file is uploaded when the task starts. A build without a server has no eraser; its page says that text which is already in a PDF cannot be taken out yet, and that a shape put over text hides nothing.
- **A picture that is not a JPEG needs up to ten bytes of memory for each of its pixels while it is placed**: it is unpacked, and packed again for the PDF. A photograph of 12 megapixels took 107 MB as PNG and 3 MB as JPEG, and it stays in the result as 33 MB where the JPEG stays 2.5 MB. The page counts this before a task starts - on the smallest phone class such a photograph as PNG asks first for every file - and says in the memory line that smaller pictures, or JPEG, help. A picture with more pixels than the device can unpack is refused before it is unpacked.
- **Flatten PDF to pictures holds its result until the last page is drawn**, and the result grows with every page: 5,000 pages of text at 72 dots per inch took 665 MB. The page counts the pages of the file and refuses, or asks about, a task that cannot fit before anything is drawn; a long document at a high resolution is therefore turned away on a small device. Writing such a result piece by piece is planned with Compress PDF in step 3c.
- **What a flattened page shows of a field or an annotation that brings no picture of itself is limited.** A mark on text, a rectangle, an ellipse, a line and a drawing are drawn from what they say about themselves (a wavy underline as a straight one). A stamp, a note or a typed comment without a picture is left as an annotation, and the result says how many were. A form field that is empty and has no picture leaves nothing - not the frame that a reader draws around it; fields that hold something, and forms that ask their reader to draw the fields, are drawn. An attached file stays attached.
- **Forms**: fields that a script of the form works out from others are not worked out; the result says when a form has such fields, so that it can be opened in a reader that does. A form in the XFA language only is refused.
- **A phrase can only be marked where the text of a page can be read**: not in a scan, and not in East Asian text in a font that is not part of the file (below).
- **Chinese, Japanese and Korean text in a font that is not stored in the PDF itself is not drawn and not read yet.** Such PDFs come from older East Asian software; text in fonts that are part of the file is not affected. The result of PDF to JPG, PDF to PNG and PDF to TXT says when a file has such text, and Crop PDF refuses to find the margins of such a file, because it could not see what it would cut. Planned for step 3c (`docs/12-phase-3-plan.md`, section 7).
- **Lines thinner than a pixel are drawn one pixel wide**, as Acrobat and PDF.js draw them. A drawing of very fine lines looks darker at a low resolution than in a reader that lets such lines fade.
- **Recognising the text of scanned pages (PDF to TXT)** is not local yet. That choice uses the server in the build that has one and says so; the static build does not offer it, and a scan gives the answer that it has no text of its own. Planned for step 3c.
- **Pictures taken out of a PDF** are written as JPEG or PNG again, whatever they were stored as; a picture and its mask of another size come out without the mask, as in the server version.
- **Not every way of storing a picture was tried.** Pictures stored as JPEG, as packed pixels, as fax (group 3 and 4), as JBIG2 regions and as JPEG 2000 were compared with a second renderer. JBIG2 pictures that are stored as a dictionary of symbols - some scanners store pages of text that way - and fax pictures that mix the two ways of coding a row were not: no program at hand writes them. A very small colour JPEG (up to 17 pixels wide) that stores its colours one after the other can come out with wrong rows, a defect of a decoder from another author (`docs/13-phase-3a-verification.md`, section 7).
- **Text files end their lines with one character (LF)** on every system, where the server version on Windows ends them with two.
- **Characters no font here has** - Arabic, Hebrew, the scripts of India, emoji - are left out of page numbers and text watermarks, and the result names them. The fonts are Noto Sans (Latin, Greek, Cyrillic) and Droid Sans Fallback (Chinese, Japanese, Korean).
- **A result is gone when the tab is closed.** There is nothing to delete and nothing to come back to.
- **A task that takes the whole tab down cannot be caught.** If the browser or the system ends the page for lack of memory, the page notices on its next visit, says so once, and allows itself less from then on (it keeps the size and the date, nothing else). On computers this was only produced on purpose.
- **Hosts that cannot send response headers** leave the engine's worker without a policy of its own; the lock-down in the worker still applies.
- **The other 17 tools** still upload files to the server of a build that has one, and their pages say so.

### Removed in phase 1

Accounts (sign-up, log-in, password recovery, profile, signed-in devices), processing history, plans and pricing, daily quotas and reserved tools, queue priority, Stripe billing, teams, API keys and the public REST API with its reference. The website's own routes for uploading, running and downloading remain internal until the server is removed. The version with all of these is the git tag `v1-server`.

### Not part of this product

AI features (summaries, translation, chat), scanning from a phone camera, signature requests sent to other people, imports from cloud drives, desktop and mobile apps, saved multi-step workflows, and translations of the interface.
