# Completed features and known limitations

Everything listed under "Completed" is covered by an automated test that checks the produced file or the visible behaviour, not merely a status code, except for the few interface details named under "Testing gaps". The test evidence is in `docs/05-testing.md`.

This page describes the application after phase 1 of `docs/08-local-processing-plan.md`: it is free, has no accounts, and still processes files on the server. Phases 2 to 5 of that plan move the processing into the browser; section 6 of the plan lists what version 1 of the local application will and will not contain.

Nothing on this page changed with step 2a of phase 2, which built and verified the foundation of the local engine without moving a tool to it: every tool still processes files on the server. What exists of the local engine, and its own limits, is at the end of this page.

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
| Edit PDF | Text, images, rectangles, ellipses, lines, arrows, freehand drawing, highlights, sticky notes, and an eraser that really deletes what is under it. |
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
- A dedicated page per tool: title, description, drag-and-drop upload, file picker, per-file upload progress, previews, options, action button, progress with queue position, result with download, summary and notes, "process another file", "continue with" another tool, delete now. How-to steps, FAQ and related tools below.
- Upload handling: drag and drop anywhere on the page, multiple files, type and size checks in the browser and again on the server, remove, replace, retry, reorder.
- PDF previews with PDF.js: thumbnails, full-size viewer with page navigation and zoom, page selection (click, Shift-click, typed ranges), rotation, reordering, deletion, password prompt for protected files.
- Responsive layout for phones, tablets and desktops; the action button is pinned to the bottom of the screen on small devices. The editor, the crop frame and form pages are fitted to the width of the screen, and the editor's toolbar wraps so that every control stays reachable.
- Clear states for validation errors, failed tasks ("nothing was changed" is shown differently from a real failure), expired files, limits reached.
- Pages: all tools, security, privacy policy, terms, not found.

### Server

- Asynchronous processing: database-backed queue (first come, first served), bounded concurrency, progress reporting, time limit per task, inline or separate worker processes, recovery of interrupted tasks after a restart.
- Batches: 23 tools process several files in one task, each file with its own result (files with equal names get distinct result names), downloadable one by one or as a ZIP. The Office files of one task share a single LibreOffice start-up profile.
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

- Browsers: the interface was driven automatically in headless Chrome 139 on Windows at desktop, tablet and phone sizes. Firefox, Safari and real phones were not tested. On the emulated phone, taps (selecting pages, choosing a tool, placing text) were sent as touch events; dragging with a finger (reordering pages, moving and resizing elements, drawing) is implemented but was exercised with mouse events only.
- Size: the largest files used in tests are a 600-page document and scanned documents of about 12 MB. Files of several hundred megabytes were not tried; the configured limit (1 GB by default) describes what the server accepts, not what was measured.
- Platforms: everything was run on Windows 11. The Linux instructions follow the same code paths but were not executed.
- Accessibility: focus styles, labels, keyboard access to dialogs and to drag-and-drop ordering are implemented; no formal audit or screen-reader test was done.
- Load: no load test with many simultaneous users was run.
- Interface details without a check of their own: retrying a failed upload, the upload progress bar on a slow connection (the samples upload at once), the queue position shown while a task waits, and the message for files that have expired.

### The local engine so far (phase 2, step 2a)

Built and verified, but not yet used by any tool (`docs/10-phase-2-verification.md`):

- A Rust engine with Merge, Protect and images to PDF, compiled to WebAssembly, that gives byte for byte the files of its native build in Chrome, Edge, Brave, Firefox and a WebKit build for Windows; a worker pool; memory limits; a static build with a strict Content-Security-Policy; a page that checks all of this in any browser (`/engine-check`).

Limits of that foundation, as measured:

- **Not verified** on any phone, in Safari, or on a real host over HTTPS. The memory classes for phones are assumptions.
- **Memory**: a file is held in memory whole, twice (once read, once written). Picture files need 2 to 4 times their size as WebAssembly memory, text-dense files up to 10.5 times. On the largest device class (2 GB for the engine) a merge runs without a question up to about 420 MB of input and is refused above about 850 MB; a 32-bit WebAssembly memory ends at 4 GB whatever the device.
- **The estimate** that warns before a task starts is made for picture files. A large text-dense file can pass it and then be stopped by the engine's own limit, with a clear message and without harm.
- **Merged text documents are about 1.3 times the size of today's results**: an object that occurs in several source files (the same font, say) is not merged into one yet. Protected files and files made from pictures are the same size as today's or smaller.
- **Streams compressed with Brotli** (a recent extension of PDF) are decoded today; the decoder is planned to become a module of its own, to keep the core small.
- **Hosts that cannot send response headers** leave the engine's worker without a policy of its own; the lock-down in the worker still applies.

### Removed in phase 1

Accounts (sign-up, log-in, password recovery, profile, signed-in devices), processing history, plans and pricing, daily quotas and reserved tools, queue priority, Stripe billing, teams, API keys and the public REST API with its reference. The website's own routes for uploading, running and downloading remain internal until the server is removed. The version with all of these is the git tag `v1-server`.

### Not part of this product

AI features (summaries, translation, chat), scanning from a phone camera, signature requests sent to other people, imports from cloud drives, desktop and mobile apps, saved multi-step workflows, and translations of the interface.
