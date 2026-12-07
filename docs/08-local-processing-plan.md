# Local processing plan - no accounts, Rust/WebAssembly engine in the browser

Status: the plan was approved on 1 December 2026 with the decisions recorded in section 10, and
**its five phases are carried out** (7 December 2026), on desktop browsers. Sections 1 to 4 are the
analysis and the measurements the plan rests on; they describe the application as it was before
phase 1, with accounts and a server, neither of which exists any more.

The plan was reviewed on 2 December 2026. The seven clarifications of that review are recorded in
section 10 and worked out for phase 2 in `docs/09-phase-2-plan.md`. Step 2a of phase 2 - the
foundation and its verification - was approved the same day with the decisions at the end of
section 10, is built, and has passed its desktop gate: `docs/10-phase-2-verification.md`. Step 2b
is built as well, and the acceptance criteria of phase 2 are met on desktop browsers
(`docs/11-phase-2b-verification.md`). Phase 3 was done in three steps (`docs/12-phase-3-plan.md`),
each built and verified on desktop browsers on 3 and 4 December 2026: 3a - pages as pictures and
as text (`docs/13-phase-3a-verification.md`) -, 3b - the editor, forms and Flatten PDF
(`docs/14-phase-3b-verification.md`) - and 3c - Redact, Compare, Compress, Optimize, PDF to HTML,
TXT to PDF, the recognition of scanned text and the eraser of Edit PDF
(`docs/15-phase-3c-verification.md`). Phase 4 was done in three steps as well
(`docs/17-phase-4-plan.md`), each built and verified on desktop browsers between 4 and 7 December
2026: 4a - Word, Excel and PowerPoint to PDF on the device, by a module of other authors
(`docs/18-phase-4a-verification.md`) -, 4b - Linearize PDF, PDF to PowerPoint, HTML to PDF and
Sign PDF, while PDF to Word, PDF to Excel and PDF to PDF/A left the application
(`docs/19-phase-4b-verification.md`) - and 4c - EPUB to PDF (`docs/20-phase-4c-verification.md`).
What each step left for the owner to decide is at the end of section 10. **All 43 tools process
files in the browser, and since phase 5 (7 December 2026) the repository holds no server**: no
route, no database, no Python engine - the site is the folder of files that `npm run build` writes
(`docs/21-phase-5-verification.md`). Phones, Safari and the real host are deferred by decision and
still open, and the offline mode that section 9 names as optional is not built. The decisions the
owner took after phase 5 - the MIT License, the two notices about a package, a preview on a real
host - are at the end of section 10.

How to read the figures: everything in section 4 was measured with a throw-away **prototype**, in
headless Chrome 139 on one Windows computer and in Node. None of it is a result of the production
engine. The results of the **production** engine - the 16 tools of phase 2, the three of step
3a, the ten of step 3b and the six of step 3c, in five browsers on one computer - are in
`docs/10-phase-2-verification.md`, `docs/11-phase-2b-verification.md`,
`docs/13-phase-3a-verification.md`, `docs/14-phase-3b-verification.md` and
`docs/15-phase-3c-verification.md`, and those of the eight tools of phase 4 in
`docs/18-phase-4a-verification.md` to `docs/20-phase-4c-verification.md`; where they correct a
figure of this page (memory above all), those pages say so. What is still only **planned** is listed at the end of section 4.3 and in
`docs/09-phase-2-plan.md`, section 2.

## 1. What was asked

1. Remove login, sign-up, registration and authentication; every feature is usable without an account.
2. Move the processing engine to Rust wherever that brings a real gain.
3. Process on the visitor's own CPU and memory - Rust compiled to WebAssembly, run in Web Workers.
4. Never upload user files to the server and never store them; results are produced and downloaded by the browser.

Constraints: keep the existing design and functionality wherever possible; prioritise speed,
privacy, security and low resource consumption.

## 2. Recommendation in short

- **Treat the four points as one change.** Points 3 and 4 take the server out of the processing
  path. Once nothing is processed or stored on the server there is nothing left for accounts,
  plans, quotas, the job queue, the database or the REST API to manage, so point 1 follows from
  the same step. Paperloom becomes a static site plus an engine that runs in the visitor's browser.
- **Rust is the right engine language - in the browser, not on the server.** On the server a Rust
  rewrite would save about 0.4 s of Python start-up per task and little else, because the heavy
  work is already native C and C++ (MuPDF, qpdf, LibreOffice, Ghostscript), and files would still be
  uploaded. Compiled to WebAssembly, the same Rust code removes upload, queue and download altogether.
- **This was measured, not assumed.** A prototype of the engine was built and timed against today's
  engine on this project's own sample files (section 4.3). In a Chrome Web Worker it merges two
  600-page documents in 28 ms, extracts 300 pages in 10 ms and protects an 8 MB file with AES-256
  in 0.37 s. Today each of these costs 0.46 - 0.76 s on the server before any upload or download.
  Word, Excel and PowerPoint files were converted to PDF by a WebAssembly build in 15 - 350 ms with
  the same page and word counts as LibreOffice - a first indication, not proof of quality
  (section 6). These are prototype figures from one browser on one computer.
- **Three honest limits.** (a) A browser cannot fetch other websites, so *HTML to PDF from a web
  address* cannot be done locally. (b) Some conversions cannot reach today's fidelity or format
  coverage locally: PDF to Word/Excel, legacy `.doc/.xls/.ppt` and OpenDocument input, PDF/A. They
  are left out of version 1 rather than shipped weak (section 6). (c) Very large files are bounded
  by the device's memory instead of a server plan - generous on a desktop, tighter on a phone.
- **Version 1 ships 43 tools**, each held to the quality bar in section 6, as a free static site
  with no accounts, plans or API.

## 3. The application today

```
Browser (React, PDF.js previews)
   |  upload each file            POST /api/uploads
   |  start a task, poll it       POST /api/jobs, GET /api/jobs/:id
   |  download the result         GET  /api/jobs/:id/files/:n
   v
Next.js server: sessions, accounts, plans, quotas, rate limits      src/server, src/app/api
   |- SQLite database, temporary file storage, job queue
   v
Python engine, one process per task                                 engine/pdfengine
   |- MuPDF, qpdf, pdf2docx, pyHanko
   |- LibreOffice, Ghostscript, headless Chromium, Tesseract data   tools/
```

| Part | Location | Size |
| --- | --- | --- |
| Pages, components, tool registry | `src/app` (without `api`), `src/components`, `src/lib` | about 12,300 lines |
| REST API, 24 routes | `src/app/api` | 860 lines |
| Server: auth, plans, billing, queue, storage, database, engine runner | `src/server` | about 3,000 lines |
| Processing engine | `engine/pdfengine` | about 4,900 lines, plus 2,470 lines of tests |
| External converters | `tools/` | LibreOffice, Ghostscript, Tesseract data; Chromium from the system |

Three facts about the code make the change tractable:

1. **The tool workflow reaches the server through four seams only**: `use-uploads.ts` (upload),
   `use-job.ts` (start and poll), `result-panel.tsx` (download) and `/api/inspect` (page count,
   form fields, text search). The rest of the tool interface, about 4,000 lines, works on local state.
2. **Previews are already local.** PDF.js opens the chosen file from a blob URL; thumbnails, the
   page organiser, the editor canvas, the crop frame and the signature pad never used the server.
3. **The tool registry is plain data.** The 46 tool definitions, their option forms and the option
   validation (`src/lib/tools`) are reused unchanged.

## 4. Is Rust suitable?

### 4.1 On the server: little to gain

Measured on this machine: starting Python and importing the engine costs 0.41 s; a whole task
takes 0.45 - 0.87 s; the processing inside it takes 26 - 457 ms and already runs in C/C++ libraries.
A Rust server engine would remove the start-up cost and nothing else of note, would still need
LibreOffice, Ghostscript and Chromium as separate programs, and would not meet point 4.

### 4.2 In the browser: yes

- One code base builds for the browser (`wasm32`) and natively for fast tests and benchmarks.
- Memory safety matters when the input is an untrusted file, and WebAssembly adds a second sandbox.
- The pure-Rust PDF libraries are now good enough, and they carry permissive licences. Today the
  application must be AGPL because MuPDF and Ghostscript are; without them that obligation ends.

| Job | Library | Licence | Checked in the prototype |
| --- | --- | --- | --- |
| Read, change and write PDF; encryption; repair | `lopdf` 0.47 | MIT | merge, extract, rotate, AES-256 protect, unlock, compact rewrite, recovery of damaged files |
| Draw pages, extract text | `hayro` 0.9 | Apache-2.0 / MIT | pages match MuPDF; extracted text identical on the test files |
| Decode, resize and encode images | `image` 0.25 | MIT / Apache-2.0 | photo recompression |
| Word, Excel, PowerPoint to PDF | `office2pdf` 0.11 (Typst inside) | Apache-2.0 | six documents, same pages and words as LibreOffice |
| Certificates and signatures | RustCrypto (`cms`, `rsa`, `p256`, `pkcs12`) | MIT / Apache-2.0 | not yet - phase 4 |
| ZIP, font subsetting | `zip`, `subsetter` | MIT / Apache-2.0 | not yet - phases 2 and 3 |

### 4.3 The prototype and what it measured

A Rust crate with representative operations (page-tree work, encryption, compaction, image
recompression, rendering, text extraction) was compiled twice from the same source - natively and
to WebAssembly - and run on the project's sample files next to today's engine. Machine: Intel
i5-12500H (16 threads), Windows 11, Chrome 139, Node 22.14, Rust 1.100. All figures are the best
of several runs, in milliseconds.

| Operation | Today: whole server task [1] | Today: processing only [2] | Rust, native | Rust as WebAssembly in a Chrome worker |
| --- | ---: | ---: | ---: | ---: |
| Merge two 600-page files (2 x 0.5 MB) | 760 | 343 | 28 | 28 |
| Merge 5 files, 621 pages, 8.5 MB | 538 | 136 | 25 | 23 |
| Extract 300 of 600 pages | 461 | 47 | 9.2 | 9.7 |
| Rotate 600 pages | 529 | 119 | 11 | 11 |
| Protect with AES-256 (8 MB file) | 591 | 172 | 21 | 373 |
| Unlock an AES-256 file (8 MB) | 672 | 268 | 24 | 154 |
| Rewrite an 11.6 MB scan compactly (lossless) | 519 | 108 | 51 | 82 |
| Compress 4 photos of 4.3 megapixels to 150 dpi, JPEG 70 (8 MB) | 873 | 457 | 633 | 892 |
| Text page to PNG at 150 dpi | 451 | 41 | 11 | 15 |
| Photo page to PNG at 150 dpi | 596 | 186 | 75 | 233 |
| Scanned page to PNG at 150 dpi | 468 | 64 | 29 | 46 |

[1] One engine process per task, as the server runs it: interpreter start, imports, work, exit.
Upload, queue wait, status polling and download come on top and depend on the connection: an 8 MB
file needs 3.2 s to upload at 20 Mbit/s.
[2] The same handler inside an interpreter that is already running. It also does work the
prototype does not do yet (duplicate removal, re-compression of every stream), so this column is
not a like-for-like race - it shows the order of magnitude.

What the numbers say:

- **Structural work is effectively instant** (10 - 30 ms in the browser for a 600-page document),
  and WebAssembly runs it as fast as the native build.
- **Start-up is negligible**: 45 ms to compile and start the engine in a fresh worker the first
  time (served from this machine, so without download time), 28 ms afterwards - against 410 ms
  of interpreter start for every server task.
- **Encryption is the one clear weakness of WebAssembly**: 21 MB/s, because it has no AES
  instructions. The platform's built-in AES (WebCrypto, measured in Node on this machine) reached
  400 MB/s, so the engine will hand bulk encryption to it. Without that, a 384 MB file took 18 s
  to protect; correct, but slow.
- **Image work is CPU-bound and comparable**: 0.9 s for four 4.3-megapixel photos in the browser
  against 0.46 s in MuPDF, with nearly the same result (312 KB against 295 KB from 8 MB). It
  spreads across cores: one worker processed 8 MB/s, four 33 MB/s, eight 56 MB/s.
- **Output is valid**: every file written in these runs opens in qpdf without warnings and in
  MuPDF with the right pages, text and images; the AES-256 file opens in qpdf with either password.
  File sizes are about 29 % above today's for the text-only samples (1 % for the photo-heavy
  merge) because duplicate removal and tighter packing are not written yet.

**Download size** (Brotli-compressed, as a browser receives it):

| Module | Contents | Raw | Compressed |
| --- | --- | ---: | ---: |
| Core | structure, encryption, repair | 0.96 MB | 0.30 MB |
| Core + render | plus renderer, text extraction, JPEG/PNG codecs, fallback fonts | 5.20 MB | 1.63 MB |
| Office | Word, Excel, PowerPoint to PDF | 43.3 MB | 12.0 MB |
| Office fonts | Liberation Sans/Serif/Mono, Carlito, Caladea (20 files) | 7.03 MB | 2.82 MB |

Each module is fetched only when a tool needs it and is cached by the browser afterwards. For
comparison, the PDF.js viewer the tool pages load today is 1.8 MB raw. The Office figure is the
prototype's unoptimised packaging: half of it is embedded data (fonts, hyphenation and
highlighting tables), part of which is not needed. Trimming it is phase 4 work and has not been
measured.

**Memory** (peak WebAssembly memory in a fresh Chrome worker):

| Operation | Input | Peak memory | Time |
| --- | ---: | ---: | ---: |
| Merge two 600-page files | 1 MB | 12 MB | 34 ms |
| Merge 5 files | 8.5 MB | 51 MB | 36 ms |
| Protect with AES-256 | 8 MB | 49 MB | 0.40 s |
| Compress photos | 8 MB | 58 MB | 0.93 s |
| Merge 12 photo documents | 92 MB | 431 MB | 0.25 s |
| Merge 25 photo documents | 192 MB | 877 MB | 0.63 s |
| Merge 50 photo documents | 384 MB | 1,752 MB | 1.6 s |

The prototype is naive about memory - it copies every input into the module, parses it into owned
objects and builds the output in one buffer, which costs about 4.6 times the input size. The real
engine will stream its output and release inputs as it goes; the target is twice the input size.
WebAssembly memory is capped at 4 GB per worker.

**Rendering** - three engines on the same pages:

| Page | MuPDF, native (today's server) | Rust renderer, native | Rust renderer, WebAssembly | PDF.js in Chrome |
| --- | ---: | ---: | ---: | ---: |
| Text page to pixels, 150 dpi | 4.7 | 6.6 | 7.3 | 6.3 |
| Photo page to pixels, 150 dpi | 42 | 64 | 190 | 74 |
| 24 thumbnails from a 600-page file | 14 | 60 | 78 | 188 |

The Rust renderer's pages match MuPDF's (mean difference below 1 level out of 255; see
`local-engine/renderer.png`). In the browser it is as fast as PDF.js on text, faster on
thumbnails, and slower on photo pages, where PDF.js uses the browser's own JPEG decoder. Both
stay available: PDF.js keeps drawing the interactive previews, and the Rust renderer does the
processing work inside workers.

**Text extraction** through the same Rust interpreter returned exactly the words MuPDF returns, in
the same order, on six of seven sample files (58,200 words for the 600-page file, in 135 ms). On
the seventh, which has rotated pages, the letters are identical but the prototype's word-spacing
rule only understands horizontal text; that rule is ours to write, not a library limit.

**Damaged and protected files**: none of the 14 small sample files, which include damaged,
protected and fake PDFs, crashed the engine. The file with a broken cross-reference table and
the truncated file were both recovered with all pages and the same text MuPDF reads (the
rewritten truncated file keeps one qpdf warning for an object the truncation destroyed); a wrong
password is rejected; files that are not PDFs give a clean error. One trap was found: the PDF
library does not refuse an encrypted file opened without its password, it returns an empty
document. The engine must check for encryption itself before every operation.

**Word, Excel and PowerPoint to PDF**: six documents were converted by the Rust converter, compiled
to WebAssembly, and by LibreOffice through today's engine.

| | LibreOffice (today) | Rust converter as WebAssembly |
| --- | --- | --- |
| Pages and words | reference | identical for all six documents |
| Time per document | 21 - 23 s on this machine (a fresh, isolated LibreOffice per task) | 15 - 350 ms, after 0.12 s to load the module (run in Node) |
| Appearance | reference | very close when the open metric-compatible fonts are supplied (`local-engine/office-word.png`, `local-engine/office-slide.png`); broken layout without them |
| Input formats | docx, doc, odt, rtf, xlsx, xls, ods, csv, pptx, ppt, odp, ppsx | docx, xlsx, pptx (csv can be added by us; ppsx to be verified) |

Differences and defects seen in the Rust converter: it breaks lines slightly differently (it fits
more words on a line), so page breaks can move in long documents; a date with an upper-case
custom format (`DD MMM YYYY`) was printed as the format text instead of the date; scientific
number formats are not applied; the shading of a table row that wraps is drawn in bands;
spreadsheets without a paper size come out as Letter rather than A4 unless the size is set. The
test documents were typical business files; charts, SmartArt, tracked changes and other complex
content were not tested. The library is young (0.11), so it will be pinned to a tested version
and covered by a regression set of real documents.

**Not covered by the prototype**: phones, Safari and Firefox (only Chrome 139 on Windows and Node
were measured); a large corpus of real-world PDFs (the samples are this project's test files);
forms, annotations, redaction, signing, OCR and linearization, which are designed below but not
yet proven in code. Nor did it have a pool of workers, cancelling, the replacement of a worker,
any run pushed to the memory limit, modules loaded on demand inside the application, a strict
Content-Security-Policy on a static export, or the browser's own AES inside a worker (that figure
comes from Node). The visual quality of the Office conversions was judged by eye on a few pages.
All of this is planned work, and the first part of it is the verification step of phase 2.

### 4.4 Alternatives that were considered

| Option | Why it is not the recommendation |
| --- | --- |
| Rewrite the server engine in Rust | Saves 0.4 s per task; files are still uploaded and stored |
| MuPDF compiled to WebAssembly (today's C engine in the browser) | The quickest way to identical results, but it is not Rust and it is AGPL, so the licence obligation would stay. Kept as plan B for rendering if the Rust renderer falls short |
| PDFium compiled to WebAssembly | Mature and permissively licensed, but C++; a second fallback for rendering and forms |
| Today's Python engine in the browser (Pyodide) | A runtime of tens of megabytes, slow start, AGPL, and several dependencies are not available there |
| LibreOffice compiled to WebAssembly | Reported at roughly 240 MB to download and several GB of memory - not usable on phones |
| A JavaScript PDF library | No rendering, redaction or encryption in one maintained package; not Rust |

## 5. Target architecture

```
Static site (HTML, JS, CSS, .wasm, fonts) on any web host or CDN - no application server
   |
Browser tab
   |- React interface: tool registry, option forms, previews (PDF.js)        unchanged
   |- Local engine client                                                     replaces uploads, jobs, inspect
   |     run(tool, files, options, onProgress) -> { outputs, stats, notes }   same shapes as today's job result
   |- Worker pool, one engine instance per worker
   |     core.wasm      structure, encryption, repair
   |     render.wasm    drawing, text, images                                 loaded on demand
   |     office.wasm    Word, Excel, PowerPoint, e-books to PDF               loaded on demand
   |- Results as Blobs: direct download, ZIP built locally for several files
```

How it works:

- **Files stay in the tab.** A chosen file is a browser `File`; workers read it directly. No file,
  file name, password or content is written to a database, IndexedDB or local storage, and closing
  the tab discards everything.
- **Workers, not threads.** Work is split per file, per page range or per image. This needs no
  `SharedArrayBuffer`, so no special cross-origin headers, and it works on any host and on phones.
- **A small, adaptive pool.** There is not one worker per processor. Workers are created when a
  task needs them, up to a cap that depends on the device, the kind of task and the memory the
  task is estimated to need: provisionally one worker on phones and at most four on computers,
  and a heavy module runs alone. `navigator.hardwareConcurrency` is only an upper hint. A
  responsive page and low resource use come before using every processor.
- **Cancelling and replacing.** "Cancel" ends the worker and really stops the work, which the
  server version could not promise. A worker is never reused after an engine error, a time-out, a
  cancellation or a memory failure; a new one is created when the next task needs it.
- **Memory rules.** Streamed output, inputs released as soon as they are consumed, idle workers shut
  down (WebAssembly memory never shrinks, so ending a worker is the only way to give it back), a
  budget per device, a limit inside each engine instance, and a size estimate before a job starts
  so that an oversized job is refused with an explanation instead of failing halfway.
- **Failing.** An engine that reaches its limit ends its task with a clear message, and the page
  stays usable: that is the designed path. It is not a guarantee. Workers share the process of
  their page, and when the browser or the operating system ends that process the page goes with
  it. The page then says so after it has loaded again. How each browser behaves under memory
  pressure is measured, on computers and on phones, and recorded.
- **Bulk AES through the browser's own implementation**, with the WebAssembly implementation as the
  fall-back where a browser does not offer it; everything else in WebAssembly.
- **Nothing of a file is transmitted, and several things enforce it**: the code has one audited
  place that fetches the site's own files; a restrictive Content-Security-Policy starts from
  `default-src 'none'` and covers scripts, connections, images, fonts, frames, workers and forms,
  not `connect-src` alone; the interfaces a policy cannot close (WebRTC among them) are removed in
  the page and in workers; and the host has no endpoint that accepts data. Browser tests record
  every request made while each tool is used and fail on anything but a GET for the site's own
  files (`docs/09-phase-2-plan.md`, section 7).
- **Hosting**: `next build` as a static export. No Node server, Python, LibreOffice, database,
  secrets or backups; the engine files are pre-compressed and cached under hashed names. The site
  can also work offline after the first visit if a service worker is added (optional).

Loading rules (binding for every phase):

- **A tool page fetches only what its tool needs.** For the structural tools that is the core
  module alone, about 0.3 MB compressed. An image that is not a JPEG, or text that is not Latin in
  a page number or watermark, fetches a decoder module or a font file at that moment.
- **Heavy parts are separate files, fetched on first use and never earlier**: the render module
  (1.6 MB), the Office module (about 12 MB), its fonts (by family, as a document asks for them),
  Tesseract with its language data, and qpdf. None of them is preloaded, prefetched, or pulled into
  a shared chunk, and each shows a download progress bar the first time.
- **A build check enforces it**: the build fails when a tool's first-use download exceeds its budget
  or when a heavy module appears in the dependency graph of a tool that does not need it.

Large files on memory-constrained devices (binding for every phase):

- **Estimate first.** Before a job starts the engine estimates the memory it needs from the input
  sizes and the tool, and compares it with a budget for the class of device.
  `navigator.deviceMemory` is treated as a coarse estimate, never as the memory that is free: only
  Chromium reports it, only on secure pages, and the same computer was reported as 8 GB by one
  browser version and as 32 GB by another. Where it is missing (Safari, Firefox) the conservative
  class is used.
- **Three outcomes**: run; warn and let the visitor decide ("This may not fit in this device's
  memory. Close other tabs, or use a computer for files this large."); or refuse, with the reason and
  the size that would work.
- **The limit is visible before it bites**: the tool page shows it next to the file list, and a file
  that is too large is flagged when it is added, not when the job fails.
- **A worker that still runs out of memory** is meant to end its job with a clear message while the
  page stays usable. A browser can instead end the whole tab; that cannot be excluded, only made
  unlikely by conservative budgets and reported honestly afterwards.
- **The thresholds are provisional** until they have been tried on real Android phones and iPhones,
  Safari included, in phase 2. The measured values and the devices they come from are recorded.

What happens to the existing code:

| Kept as it is | Re-pointed at the local engine | Removed |
| --- | --- | --- |
| Home, tool pages, navigation, design system | `use-uploads.ts` - local files instead of uploads | `src/server` (auth, plans, billing, queue, storage, database, mail) |
| Tool registry, option forms, validation | `use-job.ts` - a worker job instead of polling | `src/app/api` (all 24 routes) |
| PDF.js viewer, page organiser, editor, crop, forms and signature interfaces | `result-panel.tsx` - Blob downloads | Login, register, password reset, account, pricing and API pages with their components |
| `/security`, `/privacy`, `/terms` pages (text rewritten) | `/api/inspect` callers - local inspection | `engine/` (Python), `db/`, `server.mjs`, Docker image with converters, `tools/` |

Security and privacy after the change:

- Documents, passwords and signing certificates never leave the device.
- The server-side attack surface disappears: no file parsing on a server, no LibreOffice,
  Ghostscript or Chromium to exploit, no outbound fetches, no stored data to leak, no accounts to
  take over. A hostile PDF can only attack the sandboxed worker in its own user's tab.
- What remains to protect is the integrity of the site itself: pinned dependency versions,
  `cargo audit` in the build, hashed engine files, a strict Content-Security-Policy and no
  third-party scripts.

## 6. Version 1 scope

Quality bar: **a tool ships in version 1 only if its output is clean and reliable.** On the
regression set it must open without warnings in independent readers, keep everything it should
keep, and have limits narrow enough to state in one sentence on the tool page. A tool that does not
reach the bar is held back, not shipped with a warning.

For the Office conversions, equal page and word counts are a first filter and not the bar. Each of
Word, Excel and PowerPoint to PDF is checked on a document set built by feature - tables, charts,
images, fonts, headers and footers, page breaks, spreadsheet layouts - by comparing every page
image with today's LibreOffice result against thresholds fixed beforehand, and by a person looking
at the pages side by side (`docs/09-phase-2-plan.md`, section 11.1).

Version 1 has 43 tools. "Same" means the same result as today within normal rewriting differences.

| Tool | How it runs locally | Compared with today | Phase |
| --- | --- | --- | --- |
| Merge PDF | Core: join page trees, carry bookmarks and form fields | Same | 2 |
| Split PDF | Core: ranges, every N pages, size limit; ZIP locally | Same | 2 |
| Remove pages | Core | Same | 2 |
| Extract pages | Core | Same | 2 |
| Organize PDF | Core: reorder, rotate, delete, insert across files | Same | 2 |
| Rotate PDF | Core | Same | 2 |
| Add page numbers | Core: text overlay | Same | 2 |
| Add watermark | Core: text or image overlay with opacity, rotation, tiling | Same | 2 |
| Crop PDF | Core: page boxes. Automatic margins need the content bounds from the Render module | Same | 2 (automatic mode: 3) |
| Repair PDF | Core: cross-reference and page-tree recovery, second reader as a fallback | Same for common damage; unusual damage may differ | 2 |
| Remove metadata | Core | Same | 2 |
| JPG to PDF | Core: JPEG embedded without re-compression | Same | 2 |
| PNG to PDF (also WebP, GIF, BMP, TIFF) | Core + image codecs | Same; multi-page and fax TIFF to be verified | 2 |
| Protect PDF | Core: AES-256 / AES-128, open and owner passwords, permissions | Same; the password stays on the device | 2 |
| Unlock PDF | Core | Same | 2 |
| Change permissions | Core | Same | 2 |
| Compress PDF | Render: image downsampling and re-encoding over several workers, stream packing, font subsetting | Comparable sizes | 3 |
| Optimize PDF | Same building blocks, individually selectable; the "fast web view" switch uses qpdf | Same | 3 |
| Flatten PDF | Core: merge form and annotation appearances into the page; Render: page-image mode | Same | 3 |
| PDF to JPG | Render; ZIP locally; embedded-image extraction in Core | Same on typical pages; rare drawing differences possible, PDF.js as fallback | 3 |
| PDF to PNG | As PDF to JPG | As PDF to JPG | 3 |
| PDF to TXT | Render: text extraction with reading order; Tesseract (WebAssembly) for scanned pages | Same for digital PDFs; OCR quality as today | 3 |
| PDF to HTML | Render: text, positions and images to HTML | To be judged against the quality bar when built | 3 |
| TXT to PDF | Own text layout with embedded fonts; fonts for other scripts loaded on demand | Same | 3 |
| Compare PDF | Render: text differences and page overlay | Same | 3 |
| Redact PDF | Core + Render: remove the content under each mark, re-extract to prove it is gone, page-image fallback | Same guarantee, verified per file; the most delicate tool to port | 3 |
| Edit PDF, Add text, Add images, Add shapes, Add signatures, Highlight text, Draw on PDF, Add annotations (8 tools) | The editor interface is unchanged; Core writes the elements, Render supplies text search | Same | 3 |
| Fill PDF forms | Core: read fields, set values, rebuild appearances, optional flatten | Same for text, check, radio and choice fields | 3 |
| Word to PDF | Office module + fonts | Built (step 4a): passes the set; documents laid out with shapes and text boxes come out differently, and are told so (section 10, O1) | 4 |
| Excel to PDF | Office module + fonts | Built (step 4a): passes the set, number formats corrected against Excel, `.csv` read by the engine | 4 |
| PowerPoint to PDF | Office module + fonts | Built (step 4a): passes the set, `.ppsx` read; decoration is drawn in part | 4 |
| EPUB to PDF | Unpack, convert the chapters, typeset in the Office module | To be judged against the quality bar when built | 4 |
| HTML to PDF | Files and pasted HTML only, drawn by the browser's own print engine: the visitor chooses "Save as PDF" in the print dialog | Built (step 4b): the document is shown in a frame without rights, nothing it names is fetched and none of its scripts runs; one more click, no result file, no web addresses, and neither "screen width" nor "one long page" | 4 |
| PDF to PowerPoint | One slide per page, each a picture of the page | Built (step 4b): pictures at 200 dots per inch - PNG, or JPEG where a page is a photograph -, read by python-pptx, LibreOffice and PowerPoint | 4 |
| Sign PDF | RustCrypto: read the PKCS#12 file locally, write a detached CMS signature | Built (step 4b): RSA from 2048 bits, P-256 and P-384; with a certificate alone the signature is added to the file as it came, so that an earlier signature stays valid - which the server never did; judged by pyHanko, OpenSSL, qpdf and MuPDF; no time stamp | 4 |
| Linearize PDF | qpdf compiled to WebAssembly, loaded only for this tool | Built (step 4b): the same program as on the server, on the file as it came; a damaged file is sent to Repair PDF first, because qpdf as it is built for a browser does not read around a fault | 4 |

Phase 2 holds 16 tools, phase 3 holds 19 and phase 4 holds 8.

What phase 3 built differs from this table in three rows, and its records say so: Compress PDF works on a file with one worker and does not cut fonts down (`docs/15-phase-3c-verification.md`, section 11); PDF to TXT reads scanned pages in English only - a decision for version 1 since 4 December 2026, with the languages kept as a list to which a file can be added without building the engine (`docs/16-two-faults-closed.md`, section 4); and the fast web view of Optimize PDF already brings qpdf, compiled to WebAssembly, which Linearize PDF will use in phase 4.

Not in version 1:

| Left out | Why | Status |
| --- | --- | --- |
| PDF to Word | A reconstruction from extracted text would be clearly weaker than today's result | Held back until it can meet the quality bar |
| PDF to Excel | Table detection is unreliable beyond simple tables | Held back until it can meet the quality bar |
| PDF to PowerPoint with editable text | Text boxes over the page are only approximately placed | Held back; the page-pictures mode ships |
| PDF to PDF/A | No validated converter exists in Rust, and Ghostscript stays out because it is AGPL | Dropped |
| HTML to PDF from a web address | A browser cannot fetch other websites | Dropped |
| `.doc`, `.xls`, `.ppt`, `.odt`, `.ods`, `.odp`, `.rtf` as input | The local converter reads `.docx`, `.xlsx`, `.pptx` and `.csv` | Dropped |

These kept working on the server path in development builds until phase 4. **With step 4b
(6 December 2026) they left the application**: PDF to Word, PDF to Excel and PDF to PDF/A have no
page, no route and no handler any more, and their addresses answer "not found"; a web address
cannot be given to HTML to PDF, PDF to PowerPoint has one mode, and the formats before 2007 are
turned away with a sentence. A build check keeps the three tools out of every static build. The
final local version has the 43 tools of the table above.

## 7. What changes for users and for the business

Users gain: no upload and no waiting in a queue; results in milliseconds to seconds; real
privacy; no file-size plan and no daily limit; no sign-in anywhere.

Users lose: processing history; converting a web address to PDF; PDF to Word, Excel and PDF/A;
legacy and OpenDocument Office input; and on a phone, very large files.

For the business:

- **The product is free.** Accounts, plans, pricing, Stripe billing, teams, API keys, the REST API
  and history are removed completely (phase 1). A browser cannot enforce a limit that the visitor's
  own device carries out, so there is nothing to sell tiers on.
- **Running cost drops to static hosting**, and there is no personal data or document to protect,
  back up or delete on request.
- **The licence becomes your choice** once the server engine is gone (phase 5). Without MuPDF and
  Ghostscript the AGPL obligation described in the README ends; Tesseract and qpdf are Apache-2.0.

## 8. Risks and how they are handled

| Risk | Handling |
| --- | --- |
| Memory on phones and with very large files | The safeguards in section 5: estimate, warn or refuse before the job starts, and a limit inside the engine so that it fails by itself before the browser does. That a browser ends the tab anyway cannot be excluded; the page says so afterwards. Thresholds stay provisional until they are measured on real Android phones and iPhones in phase 2 |
| First visit downloads more | The loading rules in section 5: 0.3 MB for the core tools, everything heavier on first use only, enforced by a build check |
| Young libraries (`hayro` 0.9, `office2pdf` 0.11) | Versions pinned; a regression set of real documents, with visual comparison for the Office conversions; every output re-opened and checked; PDF.js as a second renderer; honest "could not convert" messages instead of wrong output |
| A tool does not reach the quality bar | It is held back from version 1 instead of being shipped weak |
| Redaction must never leak | Content is removed, then the area is re-read to prove it is empty; otherwise the page is replaced by an image. Tested with extraction tools |
| Browser differences | Chrome 139 was measured. Chrome, Firefox and Safari, on a computer and on real phones, are checked in the first step of phase 2, before the tools are ported; browser versions, devices, test files and results are recorded |
| A strict Content-Security-Policy on a static export | Next.js writes inline scripts into exported pages. The policy lists their hashes instead of allowing every inline script; that this works in the three browser engines is checked in the first step of phase 2 |
| Connections that a policy cannot stop (WebRTC, a navigation that carries data) | The interfaces the site does not use are removed in the page and in workers, no third-party code is loaded, and tests inspect every request |
| Borrowed engines (Tesseract, qpdf) and the browser print route are untested so far | Each is verified at the start of its phase; a tool that does not hold up is removed rather than faked |
| Rebuilding the engine needs a Rust toolchain | The built `.wasm` files are committed with a checksum, so `npm install && npm run dev` keeps working without Rust; `npm run build:engine` rebuilds them |
| No server fallback for weak devices | Accepted consequence of the request |

## 9. Delivery in phases

The application stays complete and runnable after every phase. Until phase 5 the unported tools
keep using the server path in development builds, so nothing is ever half-broken.

| Phase | Content | Done when | Status |
| --- | --- | --- | --- |
| 1 - Accounts out | Remove login, registration, password reset, account, pricing and API pages, their routes and tables, plans, quotas, billing, teams, API keys and history. Today's version is tagged in git first | No sign-in anywhere; every tool open to everyone; tests green | Done |
| 2 - Foundation and 16 structural tools | Step 2a: Rust workspace, build script, adaptive worker pool, local engine client behind the four seams, loading rules, network restrictions, three operations, and their verification in Chrome, Firefox and Safari on a computer and on real phones. Step 2b: the 16 tools, the phone safeguards with measured thresholds, tests that inspect every request. Detailed in `docs/09-phase-2-plan.md` | The acceptance criteria of that page. Among them: these tools transmit nothing; results match today's engine on the sample set; the core download stays at about 0.3 MB; the checks are recorded for every browser and device | **Done on desktop browsers on 2 December 2026.** Step 2a: built, and verified in Chrome, Edge, Brave and Firefox on the development computer (`docs/10-phase-2-verification.md`). Step 2b: the 16 tools run locally, the static build holds exactly these, and the acceptance criteria are met in the same browsers (`docs/11-phase-2b-verification.md`). **Open by decision**: every check on a phone, in Safari and on the real host; the memory limits for phones stay provisional until then |
| 3 - 19 rendering and text tools | Render module, text extraction with reading order, OCR through Tesseract, image pipeline, overlay writer, form appearances, redaction with proof. In three steps, detailed in `docs/12-phase-3-plan.md` | Same checks, plus redaction and extraction tests, and what the renderer draws and reads compared with a second renderer | **Done on desktop browsers on 3 and 4 December 2026.** 3a: PDF to JPG, PDF to PNG, PDF to TXT and the automatic margins of Crop PDF run locally; the renderer was compared with MuPDF page by page (`docs/13-phase-3a-verification.md`). 3b: the eight tools of the editor, Fill PDF forms and Flatten PDF run locally, in a module of their own; what they write was compared with the server engine page by page (`docs/14-phase-3b-verification.md`). 3c: Redact PDF, Compare PDF, Compress PDF, Optimize PDF, PDF to HTML and TXT to PDF run locally, and so do the recognition of scanned text - by Tesseract, compiled to WebAssembly - and the eraser of Edit PDF; a redaction is proven by reading its result again, and what the new tools write was judged by programs that had no part in it (`docs/15-phase-3c-verification.md`). The static build holds 35 tools. **Not built, though planned for this phase**: East Asian text in fonts that are not part of a file, other languages than English for the recognition of text, results that are written piece by piece, several workers for one file (`docs/12-phase-3-plan.md`, section 8). **Open by decision**, as for phase 2: phones, Safari, the real host. **Before phase 4**, on 4 December 2026, two faults that step 3c had found and left open were closed - hidden layers that showed after Merge, Split, Extract pages and Organize, and form fields and remarks without a picture of their own that pages as pictures and as text left out - with the core at 298,771 bytes of its 300,000 (`docs/16-two-faults-closed.md`) |
| 4 - 8 conversion and signing tools | Office module and fonts, HTML through the print dialog, PDF to PowerPoint as pictures, signing, Linearize through qpdf; the tools of section 6 that are not in version 1 leave the interface | Same checks, plus the visual regression set for the Office conversions; a conversion that does not pass is held back | **Done on desktop browsers (5 to 7 December 2026).** The plan, with the steps, the acceptance criteria and the thresholds for the Office conversions fixed before the first run: `docs/17-phase-4-plan.md`. Step 4a: Word to PDF, Excel to PDF and PowerPoint to PDF convert on the device, with the Office module (`local-engine/office`, 12.8 MB as it is fetched, and its fonts) fetched by a task of these three tools; they pass the set they were measured with - Word 18 of 18, Excel 14 of 15, PowerPoint 9 of 10 against Microsoft Office -, and say for each document what they do not draw as Office does (`docs/18-phase-4a-verification.md`). Step 4b: Linearize PDF (qpdf), PDF to PowerPoint (slides as pictures of the pages), HTML to PDF (a file or pasted code, printed by the browser itself) and Sign PDF (the visible signature, and a digital signature made on the device in a module of its own) run locally; PDF to Word, PDF to Excel and PDF to PDF/A have left the application; and what the new tools write was judged by programs that had no part in it (`docs/19-phase-4b-verification.md`). Step 4c: EPUB to PDF - the page writes a book as a document, and the Office module sets its pages; the text whole and in order, headings as bookmarks, links inside a book as text. **All 43 tools are local, and the static build holds every one of them** (`docs/20-phase-4c-verification.md`). **Open by decision**, as before: phones, Safari, the real host |
| 5 - Server removal | Delete the server, database, internal upload and task routes and the Python engine; static export; Content-Security-Policy; rewritten privacy, security and help texts; new deployment guide; optional offline mode | The site runs from static files only; the tests that inspect every request pass for all 43 tools on the chosen host | **Done on desktop browsers on 7 December 2026.** The server, its nine routes, the database, the queue, the Python engine, the container files and the HTTP tests are deleted; the one build there is exports plain files and refuses to hold a trace of a route; the policy is written into every page and into the header files of static hosts, as since phase 2; the privacy, security and help texts describe a site without a server, and the security page says exactly what the policy holds and what the code holds; the deployment guide is written anew (`docs/04-deployment.md`). The tests that inspect every request pass for all 43 tools in five desktop browsers, on the files served on the development computer with the headers the build writes for a host. Python stays as a tool of the checks, and the tests that were written against the Python engine are the tests of the engine as a native program (`docs/21-phase-5-verification.md`). **Not built**: the offline mode, which was optional. **Open by decision**: the chosen host - none was chosen or used -, phones, Safari |

Testing replaces the current suites tool by tool: Rust unit tests for the engine, validation of
every produced file with qpdf and MuPDF as development-only checkers, comparison with today's
engine while it still exists, and the browser test adapted to run every tool end to end.

What each phase changed is recorded in `docs/07-phase-log.md`. Until step 4c of phase 4 one thing remained
from the old design for the tools that were not local yet: their files were uploaded to the server
for processing, owned by an anonymous browser cookie and deleted after the retention period. Since
that step no tool is left that does: every tool page says that files stay on the device. Phase 5
removed the routes, which only their tests still called, and everything behind them.

## 10. Decisions (confirmed on 1 December 2026)

| | Question | Decision |
| --- | --- | --- |
| D1 | Tools that cannot match today's result locally | Only tools with clean, reliable output ship in version 1. **Kept**: Word, Excel and PowerPoint to PDF (`.docx`, `.xlsx`, `.pptx`); HTML to PDF for local files and pasted HTML through the browser's print dialog. **Left out**: PDF/A, PDF to Word, PDF to Excel. PDF to PowerPoint ships in its reliable page-pictures mode only |
| D2 | Non-Rust engines where Rust has no mature one | **Allowed**: PDF.js for previews, Tesseract compiled to WebAssembly for OCR, qpdf compiled to WebAssembly for Linearize - each loaded only by the tool that needs it. **Not allowed**: Ghostscript (AGPL) |
| D3 | Accounts and monetisation | **Removed completely**: accounts, pricing, plans, Stripe billing, teams, API keys, the REST API and history. The product is free |
| D4 | Hosting | **Static files only** |

Clarifications of the review on 2 December 2026:

| | Subject | Clarification |
| --- | --- | --- |
| C1 | Order of migration | PDF to Word, PDF to Excel and PDF/A stay on the server path in development builds until phase 4 and leave the interface then. They are never presented as local tools and are not part of the 43 |
| C2 | Worker pool | Capped and adaptive, by device, kind of task and estimated memory; not one worker per processor. Responsiveness and low resource use first. Cancelling, replacing workers, memory budgets and graceful failure are part of it. No guarantee that a memory failure in a worker never affects the tab; the real behaviour is tested |
| C3 | Memory on phones | `navigator.deviceMemory` is an estimate. Conservative fall-backs where it is missing. Thresholds are final only after tests on real Android phones and iPhones, Safari included |
| C4 | Privacy and network | No content, password, certificate or other file data is transmitted. A restrictive Content-Security-Policy over all relevant resource and communication types, not `connect-src` alone. Browser tests inspect every request while every tool is used |
| C5 | Conversion quality | Page and word counts are not sufficient for Office conversions. Visual regression checks for tables, charts, images, fonts, headers, footers, page breaks and spreadsheet layouts. Only tools that pass the bar ship |
| C6 | Verification first | Before the tools are built: the engine foundation, worker communication, cancelling, lazy loading and memory behaviour verified in Chrome, Firefox and Safari, on a computer and on a real phone, with versions, devices, test files and results recorded |
| C7 | Scope and hygiene | Design and workflows kept. No unnecessary dependency, no analytics, tracking, cloud processing or server-side file handling in the new architecture. The tag `v1-server` and its archive stay untouched |

Decisions for step 2a of phase 2 (2 December 2026):

| | Subject | Decision |
| --- | --- | --- |
| S1 | Devices | Desktop first: Chrome, Edge, Brave and a portable Firefox on the development computer. Real iPhone, Android phone, Mac and iPad checks are held back for this cycle and recorded as deferred; the conservative phone memory classes stay in force as provisional; step 2b may start once the desktop verification has passed |
| S2 | HTTPS and headers | Checked on the site's actual static host (Cloudflare Pages, Vercel or Netlify), not through a tunnel and not with local certificates |
| S3 | Firefox | A portable copy in the working folder for the automated tests, outside the repository and every build |
| S4 | Remembering a failure | The size of the last task that ended with the tab, and its date, may be kept in local storage so that the device gets a lower limit next time. No file name is stored |
| S5 | WebKit for Windows | Used as an early sanity check, always recorded as WebKit for Windows and never as Safari |

Decisions before phase 4 (4 December 2026):

| | Subject | Decision |
| --- | --- | --- |
| P1 | The two faults step 3c left open | Closed before phase 4, while the core module is unchanged otherwise: hidden layers are kept across Merge, Organize, Split, Extract pages and Remove pages; form fields and annotations without an appearance of their own are drawn and read. The core stays within 0.30 MB (`docs/16-two-faults-closed.md`) |
| P2 | Languages of the text recognition | English only in version 1, with a clear notice in the tool. The loader stays structured so that further `.traineddata` files can be added as static files after version 1 without a change to the engine (`docs/04-deployment.md`, section 8) |
| P3 | Phase 4 | Starts once P1 and P2 are verified and committed. PDF to Word, PDF to Excel and PDF to PDF/A stay out of version 1. Phones, Safari and the real host stay deferred |

Decisions on the first run of the Office module (4 December 2026):

| | Subject | Decision |
| --- | --- | --- |
| Q1 | Excel to PDF, and charts | The numbers in scientific notation and with leading zeros are fixed first. If they come out right and the other thresholds for workbooks hold, Excel to PDF ships in version 1, with one sentence on its page saying that charts in a workbook are not rendered; if the numbers cannot be fixed cleanly, it is held back |
| Q2 | Word to PDF and PowerPoint to PDF | The document set is completed, the corrected measures are applied, and the long table that took a page too many in a Word document is put right |
| Q3 | Scope and devices | PDF to Word, PDF to Excel and PDF to PDF/A stay out. Phones, Safari and the real host stay deferred |

What the second run made of them (`docs/17-phase-4-plan.md`, section 12): the numbers are right, with a table of eighty formats printed by Excel itself behind them, and **all three tools ship**. **Q1 was carried out with one change, which is the owner's to confirm**: the charts of a workbook turned out to be drawn - the first run had looked at a workbook whose charts were saved without their numbers. A notice that charts are not rendered would be untrue, so the page says what is the case: a chart is drawn from the numbers saved with it, and one that was saved without them is shown as a frame with its title.

**Open, after the three tools were built into the application** (5 December 2026, `docs/18-phase-4a-verification.md`):

| | Subject | What is asked |
| --- | --- | --- |
| O1 | Word to PDF, and documents that are laid out with shapes | The set passes (18 of 18). Of the twenty templates Microsoft hands out with Word that hold text, one comes out within the measures - and to the eye not even that one, whose coloured band is an outline in the PDF: nineteen place shapes, text boxes or tables on their pages, which the converter does not draw as Word does. The tool says so for each such document, before it is converted and with its PDF, and its page says what it is made for. **Does Word to PDF ship in version 1 with that limit said, or wait until such documents are drawn?** The recommendation is to ship it with the limit said; holding it back is the other choice, and drawing them is work of weeks on the converter. |
| O2 | The sentence about charts | Still the changed one of Q1; to be confirmed. |
| O3 | Known faults of packages in the Office module | Nine findings of the database of known faults, none that a document can reach (two in an older reader of XML that only citation styles go through, seven packages that are no longer maintained). Marked as looked at in `local-engine/office/advisories.json`; any of them can be set to "open", and the check then fails until it is settled. |
| O4 | Excel to PDF | Ships as decided: 14 of 15 of the set, and its cells now stand where Excel puts them. Of eight workbooks of Microsoft one passes; the others differ mostly in what Excel works out anew when it opens a file (today's date, the date format of the country) - and in two things the page now names: a print area that is a formula, and a conditional format that depends on one. Zeros a sheet hides are printed: a fault that is left for after step 4a. |
| O5 | What the copy of Firefox for tests left on the development computer | Not a question of the product. The copy had written itself into the Start menu and into the start of Windows, and replaced itself by a newer version (`docs/18-phase-4a-verification.md`, section 10). That is removed and kept from happening again. Its folders in the profile of the user are still there, because they may hold something of the owner's; they are deleted on a word. |

**Answered on 6 December 2026**, with the word to go on to steps 4b and 4c:

| | Subject | Decision |
| --- | --- | --- |
| O1 | Word to PDF | **Ships in version 1**, beside Excel and PowerPoint: documents of text, headings and tables pass 18 of 18, and the sentence a document of shapes and text boxes is given before it is converted meets the bar for version 1 |
| O2 | The sentence about charts | **Accepted** as it stands: a chart is drawn from the numbers saved with it |
| O3 | Known faults of packages in the Office module | **Accepted as recorded**: two paths no document reaches, and seven packages that are no longer maintained, inside a module that is fetched by three tools only |
| O4 | Excel to PDF | Ships; **its known limits are to be said clearly on its page**. They are, each in a sentence of the tool page (`src/lib/tools/registry.ts`): what is read and what is not; that a sheet prints as its workbook sets it up; that a row can stand a few hundredths higher or lower than Excel prints it; that what a formula would work out when a sheet prints is not worked out - a conditional format that depends on a formula, a print area that is calculated; that zeros a sheet hides are printed, and text in a shape drawn on a sheet can be cut off (both added with step 4b); that saved values are printed, written as Excel writes them with English (United States) settings; and how a chart is drawn |
| O5 | The copy of Firefox for tests | Its folders in the profile of the user (`AppData\Roaming\Mozilla`, `AppData\Local\Mozilla`), its folder for updates under `C:\ProgramData` and its keys under `HKCU\Software\Mozilla` **were deleted on 6 December 2026**. A run of the copy makes the folders again; they are deleted after every run of the verification (`docs/19-phase-4b-verification.md`, section 11) |
| | Devices | Phones, Safari and the real host **stay deferred** |

**Open, after step 4c** (7 December 2026, `docs/20-phase-4c-verification.md`, section 10):

| | Subject | What is asked |
| --- | --- | --- |
| E1 | EPUB to PDF, and links inside a book | The tool passes the bar of the plan with the bookmarks of the PDF as its contents: the text of nine books whole and in order, every heading a bookmark that leads to its page, the pictures in their places. **A link inside a book - a contents page, the number of a note, an index - is text in the PDF, not a link**; the server's result had them. The tool says so on its page and with every result. **Does EPUB to PDF ship in version 1 with that limit said, or wait until such links are made?** The recommendation is to ship it; holding it back is one line of the registry, and making the links is work on the converter of the Office module and a new run of step 4a's verification. |
| E2 | What a conversion takes where photographs are stored as PNG | Found with step 4c, also for Word, Excel and PowerPoint to PDF of step 4a: the estimate was down to half of what such a document took. Corrected for all four tools and held by tests; nothing to decide, only to know: on a device with a small limit such a document was converted or refused without the question the page promises. |

**Answered on 7 December 2026**, with the word to go on to phase 5:

| | Subject | Decision |
| --- | --- | --- |
| E1 | EPUB to PDF, and links inside a book | **Ships in version 1**, with one clear sentence on the tool page that links inside a book - those of a table of contents, those to footnotes - are plain text in the PDF. The sentence is the first note of the page (`docs/21-phase-5-verification.md`, section 4) |
| | Phase 5 | **Follows at once**: the backend server, the Python engine and the routes of the first version are removed, and the application is a static one |
| | Devices | Phones, Safari and the real host **stay deferred** |

**Open, after phase 5** (7 December 2026, `docs/21-phase-5-verification.md`, section 9):

| | Subject | What is asked |
| --- | --- | --- |
| L1 | The licence of the repository | It is marked AGPL-3.0-or-later. That followed from the first version, whose server ran MuPDF and could call Ghostscript; the site as it is contains neither - MuPDF is used by the checks alone. Nothing was changed. **Whether the project keeps the AGPL for its own code is a choice again**, and the owner's. |
| A1 | Two notices of 6 December 2026 about the package that reads JSON (`serde_json` 1.0.154) | Both are about a part of the package that is not compiled into any module of this project; they are written down as looked at in `local-engine/office/advisories.json`. The mended version came out on 7 December and was not taken on the day: it would make the Office module another file than the one that was measured and verified. **Taken with the next build of that module, unless the owner wants it now** - which is that build, the reference, and the five browsers again. |
| H1 | The host | Phase 5 is done by its own measure once the tests that inspect every request pass on the chosen host. No host was chosen or used. What to look at on the first deployment is in `docs/04-deployment.md`, section 6. |
| F1 | The site without a connection | The plan named an offline mode as optional. It is not built: it needs a service worker, which the policy and the verification - "the browser keeps nothing" - would have to learn about. |
| | Devices | Phones and Safari, as before; the limits for phones are still the cautious ones nobody has confirmed on a phone. |

**Answered on 7 December 2026**, after phase 5:

| | Subject | Decision |
| --- | --- | --- |
| L1 | The licence of the repository | **The MIT License**, in place of AGPL-3.0-or-later: in `LICENSE`, in `package.json`, in the Cargo manifests, and on the terms page, which links to the text that travels with every build. MuPDF and Ghostscript are no part of what the site ships. What goes with the choice - the licences of the software from other authors, one font of the Office module that is under the GPL with an exception that the MIT License meets, and MuPDF in the checks - is in `README.md`, "Licence" |
| A1 | The two notices about `serde_json` 1.0.154 | **They stay recorded as assessed**, and the mended version is taken with the next build of the Office module: the part of the package they are about is not compiled into any module that ships (`local-engine/office/advisories.json`) |
| H1 | The host | The owner puts a build with the samples of the engine check on Cloudflare Pages, over HTTPS, for the checks that were deferred: the real host, an Android phone, an iPhone with Safari. `docs/04-deployment.md`, section 2, says how that build and the one for visitors are made side by side, and section 6 what to look at |

Still open: F1, the site without a connection; and the results of H1, which decide the limits for phones.

## 11. The prototype

The prototype's source, scripts and raw results are kept outside the repository, with the
working files of the sessions in which this plan was made and carried out: `core/` (the Rust crate and its benchmark),
`office/` (the Office converter build), `web/` (the Chrome and Web Worker run), the Node and Python
scripts for the baselines and the comparison with LibreOffice, and `results/`. It is evidence, not
product code: the engine is written properly, with tests, from phase 2 on.
