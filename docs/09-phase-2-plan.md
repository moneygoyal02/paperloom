# Phase 2 plan - foundation and the 16 structural tools

Status: revised on 2 December 2026 after the review of `docs/08-local-processing-plan.md` and `docs/07-phase-log.md`. Step 2a was approved on 2 December 2026 with the decisions of section 13: its verification is desktop first, and real phones and Safari are deferred. **Step 2a is built and its desktop gate has passed** (`docs/10-phase-2-verification.md`). **Step 2b is built: the 16 tools run in the browser, and the acceptance criteria of section 10 are met on the desktop** (`docs/11-phase-2b-verification.md`, which goes through them one by one). Open by decision: every check on a phone, in Safari and on the real host, and with them the final memory limits for phones. This page is the plan. Where the two steps showed that the plan had to be corrected, the corrections are listed in sections 14 and 15, and the sections above are left as they were approved.

This page details phase 2 of `docs/08-local-processing-plan.md` and records the seven clarifications of the review (C1 to C7, listed in section 10 of that plan). Section 5 of the main plan has been brought in line with this page.

## 1. What phase 2 delivers and what it leaves alone

Phase 2 has two steps with a stop between them.

| Step | Content | Ends with |
| --- | --- | --- |
| 2a - Foundation and verification | The Rust workspace and its build, the worker pool, the engine client, three representative operations, the loading mechanism, the network restrictions, and a check page that runs on any browser or phone | The evidence of section 9, recorded and reviewed. Step 2b starts only after that |
| 2b - The 16 tools | The remaining operations, the tool pages re-pointed at the engine, the memory safeguards with thresholds taken from real devices, the network tests for every local tool | The acceptance criteria of section 10 |

Left alone:

- The design, the pages, the navigation, the tool registry, the option forms and the workflow of every tool. The visible changes are listed in section 4.4.
- The other 30 tools. They keep the server path in development builds exactly as today (C1, section 3.3).
- The git tag `v1-server` and the archive `paperloom-v1-server.zip`.
- The rule that nothing new talks to anyone: no analytics, no tracking, no cloud processing, no server-side file handling, no third-party script or font.

## 2. What is known and what is not

Three kinds of statement are kept apart on this page and in the main plan:

- **Prototype**: measured with the throw-away prototype in `local-engine-spike/`. It ran in headless Chrome 139 on one Windows 11 computer (Intel i5-12500H, 16 logical processors) and in Node 22. Nothing else.
- **Production**: measured on code that ships. For the local engine there is none yet.
- **Planned**: designed, not built, not measured.

### 2.1 Verified with the prototype

| Finding | Limits of the evidence |
| --- | --- |
| Structural work on a 600-page file takes 10 - 30 ms in a Chrome worker (merge, extract, rotate) | One browser, one computer, this project's sample files |
| The engine starts in 45 ms the first time and 28 ms afterwards | Served from the same computer, so without download time |
| AES-256 inside WebAssembly reaches 21 MB/s (encrypt) and 52 MB/s (decrypt); the platform's own AES reaches about 400 MB/s | The platform figure was measured in Node, not in a browser worker |
| The core module is 0.96 MB, 0.30 MB Brotli-compressed | It held merge, extract, rotate, protect, unlock, rewrite and repair, not the 16 tools |
| Peak memory was 4.6 times the input size; a 384 MB merge needed 1,752 MB and completed | The prototype copies everything. Desktop Chrome only. No run was pushed to failure |
| Results reached the page without being copied (transferred buffers) | One worker at a time; no pool, no queue |
| Every output opened in qpdf without warnings and in MuPDF with the right pages and text | For the files that were run |
| None of 14 damaged, protected and fake sample files crashed the engine; two damaged files were recovered | Small files, run in Node |
| The PDF library returns an empty document for a protected file opened without its password, and it accepts any password for a file that only has an owner password | Both must be handled by the engine itself (section 3.2) |
| Word, Excel and PowerPoint: 6 documents converted with the same page and word counts as LibreOffice | Not evidence of quality: see section 11.1 |

### 2.2 Measured on 2 December 2026 while planning

One page was opened in the three Chromium browsers installed on the development computer (31.7 GB of memory, 16 logical processors).

| Browser | `navigator.deviceMemory` | `navigator.hardwareConcurrency` |
| --- | ---: | ---: |
| Chrome 139 | 8 | 16 |
| Edge 159 | 32 | 16 |
| Brave 158 | 32 | 8 |

The same computer is reported as 8 GB or 32 GB depending on the browser version, and Brave deliberately reports fewer processors than there are. Opened through a plain HTTP network address, as a phone reaches a development server, all three browsers reported no `deviceMemory` at all, and had no `crypto.subtle` and no storage estimate, because the page is then not a secure context. Two consequences: both values are hints, not measurements (sections 5 and 6), and phones have to be tested over HTTPS (section 9.3). The raw values are in `docs/verification/2026-12-02-planning-checks.md`.

### 2.3 Production results

None for the local engine. The results in `docs/05-testing.md` are those of the server-based application after phase 1.

### 2.4 Not verified anywhere yet

Each of these is either checked in step 2a or is an acceptance criterion of step 2b.

- Firefox, Safari and every phone.
- A pool of workers: queueing, cancelling, replacing a worker, behaviour when memory runs out.
- Loading modules on demand inside the Next.js application, and a strict Content-Security-Policy on its static export.
- The browser's own AES inside a worker, and the fall-back when it is missing.
- A writer that streams its output. The target of twice the input size is a design goal, not a result.
- The size of a core that holds all 16 tools.
- Text overlays with embedded fonts, ZIP output, image decoders other than JPEG and PNG, multi-page and fax TIFF, form fields and bookmarks carried through a merge, splitting by bookmarks or size.

## 3. The 16 tools

### 3.1 The list

Options are the ones the registry defines today (`src/lib/tools/registry.ts`); none is added, removed or renamed. "Core" is the structural module. "Images" and "fonts" are fetched only when the job needs them (section 8).

| # | Tool | Input | Options kept | Runs with |
| --- | --- | --- | --- | --- |
| 1 | Merge PDF `merge-pdf` | 2 - 100 PDFs, in the order chosen | A bookmark for each file | Core |
| 2 | Split PDF `split-pdf` | 1 PDF | By ranges (optionally merged into one file), every N pages, each page, by size in MB or KB, by bookmarks | Core; several results as a ZIP built locally |
| 3 | Remove pages `remove-pages` | 1 PDF | The pages chosen in the page view | Core |
| 4 | Extract pages `extract-pages` | 1 PDF | The pages chosen; one file or one file per page | Core |
| 5 | Organize pages `organize-pdf` | 1 - 10 PDFs | Reorder, rotate, delete and insert blank pages across files | Core |
| 6 | Rotate PDF `rotate-pdf` | 1 - 20 PDFs | Single pages, or all, portrait or landscape pages by an angle | Core |
| 7 | Add page numbers `add-page-numbers` | 1 - 20 PDFs | Position, margin, text template, first number, page range, cover page, facing pages, font family, size, bold, italic, colour | Core; a font file on demand when the text is not Latin |
| 8 | Add watermark `add-watermark` | 1 - 20 PDFs | Text or image, font options, scale, position or mosaic, rotation, opacity, over or under the page, page range | Core; images for a watermark that is not a JPEG; a font file on demand |
| 9 | Crop PDF `crop-pdf` | 1 PDF | Frame drawn on the page, or margins; all pages or the current one | Core. **The automatic mode moves with phase 3** (below) |
| 10 | Repair PDF `repair-pdf` | 1 PDF | None | Core |
| 11 | Remove metadata `remove-metadata` | 1 - 20 PDFs | Thumbnails, attachments, JavaScript | Core, including the document details shown before the run |
| 12 | JPG to PDF `jpg-to-pdf` | 1 - 100 images | Page size, orientation, margin, one PDF or one per image | Core for JPEG (embedded without re-compression, camera orientation respected); images for the other formats |
| 13 | PNG to PDF `png-to-pdf` | 1 - 100 images (PNG, WebP, GIF, BMP, TIFF) | The same | Core + images |
| 14 | Protect PDF `protect-pdf` | 1 - 20 PDFs | Password to open, owner password and six permissions, AES-256 or AES-128 | Core; bulk encryption by the browser's own AES where it exists |
| 15 | Unlock PDF `unlock-pdf` | 1 - 20 PDFs | The password of each file | Core |
| 16 | Change permissions `change-permissions` | 1 - 20 PDFs | Owner password, seven permissions, keep, set or remove the password to open, AES-256 or AES-128 | Core |

One part of one tool is not in phase 2: **the automatic mode of Crop PDF** needs the bounds of what is drawn on a page, which comes from the render module of phase 3. Until then the frame and margin modes run locally, and the automatic mode keeps the server path in development builds and is absent from the static build. This is the sequence of section 6 of the main plan.

### 3.2 What "works" means for these tools

Behaviour that today's tests check and that the local version has to keep:

- A protected file asks for its password, a wrong password is refused, and a result made from a protected file is protected again with the same password and permissions.
- A file that only has an owner password opens without one, as today. Where a tool needs the owner password itself, the engine checks it; the library's own answer is not trusted (section 2.1).
- A file that is not a PDF, or is damaged beyond recovery, gives the same error code and a readable message. A damaged file that can be read is repaired on the way and the result says so.
- A tool that has nothing to do says so and returns nothing.
- Several files in one task: every file gets its own correct result, the order is kept, equal names do not overwrite each other, and one unusable file fails the task and is named.
- A 600-page file, a scanned document, rotated pages and mixed page sizes go through every tool that accepts them.
- Encrypted input is detected before every operation.

### 3.3 The other 30 tools (C1)

- They keep the server path in development builds, unchanged, with their tests.
- The registry gets one field per tool that says where it runs. The tool page, the result and the texts are derived from it, so a tool that uses the server can never be shown as local: local tools say that the file stays on the device; server tools carry a visible note that this development build sends the file to its server.
- The static build contains the local tools only. A build check fails if a server tool is in it.
- **PDF to Word, PDF to Excel and PDF to PDF/A never become local.** They are marked so in the registry, the build check refuses them in any static build, and they leave the interface in phase 4 as planned. The final local version has 43 tools.

## 4. The foundation

### 4.1 Parts

```
local-engine/            Rust workspace
  crates/core            the engine: no browser or file-system code, tested natively
  crates/wasm            bindings for the browser build of the core
  crates/images          decoders for PNG, WebP, GIF, BMP, TIFF - a separate module
  crates/cli             native command-line runner for tests, same job format as today's engine
public/engine/           built modules under hashed names, with a manifest of sizes and checksums
src/engine/              client, pool, worker, limits, asset loader (TypeScript)
```

- The built modules are committed with their checksums, so `npm install` and `npm run dev` work without a Rust toolchain. `npm run build:engine` rebuilds them.
- The engine client offers what the four seams need: `run(tool, files, options)` with progress and a result of today's shape, `inspect(file, question)`, `cancel()`. `use-uploads.ts`, `use-job.ts`, `result-panel.tsx` and the caller of `/api/inspect` choose between the client and the server path by the tool's field in the registry.
- Files are checked by their content in the browser, with the rules the server uses today.

### 4.2 Two build targets

| Target | Contains | Used for |
| --- | --- | --- |
| Development and server build (`npm run dev`, `npm run build`) | All tools: local ones through the engine, the rest through the server | Daily work until phase 5 |
| Static build (`npm run build:static`) | Local tools only; no server routes | The browser and phone checks, the network tests, and later the product |

### 4.3 Tests

- **Engine**: Rust unit tests, plus the existing engine tests as a conformance suite. The tests call a runner (`run.run(tool, files, options)`) and inspect the result with MuPDF and qpdf; the runner gets a second implementation that calls the native build of the Rust engine. By a static count, 126 of the 331 existing tests use only these 16 tools (the automatic crop test is the 127th and belongs to phase 3); the exact list is pinned with a marker when step 2b starts (how they were counted: `docs/verification/2026-12-02-planning-checks.md`). What a test asserts is not changed.
- **Same result everywhere**: for the sample set, the browser build has to produce byte for byte what the native build produces. The check page compares checksums, which makes "works in Safari" a checkable statement instead of an impression.
- **Browser**: the existing browser checks of these tools run against the local path. The server's inspector is replaced by inspection in the test process. MuPDF and qpdf stay development-only checkers and are never shipped.
- **Network and privacy**: section 7.3.

### 4.4 What a visitor sees differently

- A file added to a local tool is ready at once; there is no upload bar.
- A note that the file is processed on the device; on server tools of a development build, the note of section 3.3.
- The size limit of the device next to the file list, and the warnings of section 6.
- A Cancel button while a task runs.
- The result says that it exists in this tab only, instead of "available for 2 hours".

## 5. Worker pool and resource management (C2)

The pool is small on purpose. It is sized for a page that stays responsive and a device that stays cool, not for using every processor.

### 5.1 Rules

| Rule | Detail |
| --- | --- |
| No worker per processor | `hardwareConcurrency` is only an upper hint: browsers clamp it and Brave alters it (section 2.2). The cap is the smaller of half the reported processors and a fixed ceiling per device class: 1 on phones, 4 on computers (provisional) |
| Workers are created when needed | None at page load. The first task creates one. More are added only when the task can use them and the memory budget allows it |
| By task type | Structural tasks (phase 2) use one worker; a batch on a computer may use two. Page and image work (phase 3) may use up to the cap. A heavy module (Office, text recognition; phase 4) runs alone |
| Memory decides before speed | A task is admitted only if its estimated peak fits the device budget beside what is already running. Otherwise it waits, runs with fewer workers, or is refused (section 6) |
| One task per tab at a time | Further requests queue. Short questions from the interface (document details, a password check) go first |
| Idle workers go away | WebAssembly memory grows and never shrinks; ending the worker is the only way to give it back. A worker is ended after a task that made it grow beyond a threshold, and otherwise after a short idle time. On phones no worker is kept warm |
| Nothing heavy on the main thread | Workers read the chosen `File` themselves and hand back `Blob`s; the page only sees small messages. Progress messages are throttled |

### 5.2 Cancelling

Cancelling ends the worker. WebAssembly that is running cannot be interrupted by a message, so nothing weaker really stops the work. Queued parts are dropped, partial results are discarded and their addresses revoked, and a new worker is created when the next task needs one. Leaving the page cancels as well.

### 5.3 Replacing a worker

A worker is never reused after an error inside the engine, a watchdog timeout (no sign of life for a set time; the engine reports progress from inside long loops), a cancellation, or a memory failure. The engine instance of such a worker may be in an undefined state.

### 5.4 Memory budgets

- A budget per device class (section 6) for everything the engine holds at once.
- A limit inside each engine instance: the allocator counts and refuses beyond the task's limit, so a task that needs more than it was granted ends with an "out of memory" result of its own instead of taking what the browser will give. Whether this is done by the allocator or by a capped memory object is decided in step 2a by what works in all three browser engines.
- Hard limits against hostile files: object count, nesting depth, decompressed size of a stream.

### 5.5 Failing

| Situation | Result |
| --- | --- |
| The estimate does not fit the device | Refused before the start, with the reason and the size that would work |
| The engine reaches its limit, or the browser refuses more memory | The task fails with a clear message; the worker is replaced; the page stays usable. This is the designed path |
| The engine module cannot be loaded (old browser, offline, blocked) | A message that names the cause; nothing is attempted |
| The browser or the operating system ends the tab's process | **Cannot be intercepted.** Workers share the process of their page in every current browser, so this takes the page with it |

There is no promise that a memory failure in a worker never affects the tab. What is promised is the designed path above, conservative budgets, and honesty afterwards: before a task starts, the page notes the tool and the input size in session storage and removes the note when the task ends. If the note is still there when the page loads, the last task ended with the page, and the visitor is told so. The size that failed is also kept in local storage, with its date and nothing else, so that the same device is offered a lower limit on its next visits (approved, section 13).

How each browser actually behaves at the limit is measured in step 2a (section 9.2) and written down, including the cases that end badly.

## 6. Memory safeguards on phones (C3)

- `navigator.deviceMemory` is treated as a coarse, clamped hint that exists in Chromium only, in secure contexts only. It never raises a limit by itself beyond the class it puts the device in.
- Where it is missing (Safari, Firefox, any page without HTTPS) the conservative class is used: a phone counts as the smallest phone, a computer as a medium one.
- A phone is recognised from the browser's mobile hint or its user agent; an iPad that presents itself as a Mac is recognised by its touch screen.

Starting values, **provisional and not derived from measurements**:

| Device class | How it is recognised | Budget for the engine | Workers |
| --- | --- | ---: | ---: |
| Phone, small or unknown | mobile, `deviceMemory` missing or up to 2 | 256 MB | 1 |
| Phone, medium | mobile, `deviceMemory` 4 | 384 MB | 1 |
| Phone, large | mobile, `deviceMemory` 8 or more | 512 MB | 1 |
| Computer, small | `deviceMemory` up to 2 | 384 MB | 1 |
| Computer, medium or unknown | `deviceMemory` 4 or missing | 1 GB | 2 |
| Computer, large | `deviceMemory` 8 or more | 2 GB | 4 |

For every task the engine estimates its peak from the tool and the input sizes, with factors measured in step 2a. Up to half of the budget the task runs; between half and the whole budget the visitor is warned and decides; above it the task is refused. The limit is shown next to the file list and a file that is too large is flagged when it is added.

**These numbers are not final until they have been tried on real devices**: at least one Android phone in Chrome and one iPhone in Safari, more if available. On iPhones practically every browser uses Safari's engine, so the Safari result stands for the others there. The measured values, the devices and the failures replace this table, and the table says which devices it rests on.

That test is deferred (section 13). Until it has been made, the phone classes above stay in force as they are, conservative and marked as provisional wherever they are shown, and the computer classes are checked against what the desktop verification of step 2a measures.

## 7. Privacy and network security (C4)

### 7.1 The rule

The static application does not transmit document contents, file names, passwords, certificates or anything derived from a visitor's file. The only requests it makes are GET requests for its own static files.

### 7.2 How it is enforced

No single measure is relied on.

1. **The code has no path that sends data.** One module is allowed to fetch, and it fetches engine and font files of this site by name. A lint rule forbids `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`, `WebTransport` and `RTCPeerConnection` everywhere else, and a build check fails when the built files contain an address of another origin.
2. **A restrictive Content-Security-Policy**, delivered in every page (so that it holds on any host) and as a response header where the host can set one:

   | Directive | Value | Closes |
   | --- | --- | --- |
   | `default-src` | `'none'` | everything not named below |
   | `script-src` | `'self' 'wasm-unsafe-eval'` and the hash of each inline script of the page; no `'unsafe-inline'`, no `'unsafe-eval'` | injected script, which is the precondition of every other leak |
   | `script-src-attr` | `'none'` | inline event handlers |
   | `connect-src` | `'self' blob:` | fetch, XHR, WebSocket, EventSource, beacons to other origins |
   | `img-src`, `font-src`, `media-src` | `'self' blob: data:` for images, `'self'` for fonts, `'none'` for media | requests that carry data in an address |
   | `style-src` | `'self'`; style attributes allowed | external style sheets |
   | `worker-src` | `'self' blob:` | foreign workers |
   | `frame-src`, `child-src`, `object-src` | `'none'` | frames and plug-ins |
   | `form-action`, `base-uri` | `'none'` | posting a form, redirecting relative addresses |
   | `frame-ancestors` | `'none'` (header only) | embedding the site |
   | `webrtc` | `'block'` | nothing today - see below |

   Next.js writes inline scripts into exported pages and cannot give them nonces without a server; its documentation offers `'unsafe-inline'` for that case. This plan does not take that route: a step after the export computes the hash of every inline script and writes the policy for each page. That this works in Chrome, Firefox and Safari is a check of step 2a. If it does not, it is reported; the policy is not quietly weakened.
3. **What a policy cannot close is closed in the page.** According to current documentation no browser implements the `webrtc` directive, so a WebRTC connection is not stopped by `connect-src`; a navigation to another address carrying data cannot be forbidden either. The static build therefore removes the interfaces it does not use (`RTCPeerConnection`, `WebSocket`, `EventSource`, `sendBeacon`, `WebTransport`, `XMLHttpRequest`) before any other script runs, in the page and in every worker, and limits `fetch` to GET requests for this site's files. This guards against a dependency that misbehaves, not against a changed copy of the site. Newer Chromium versions are reported to accept a `Connection-Allowlist` response header that can also block WebRTC; whether it helps, and on which hosts, is looked at in step 2a and not assumed here.
4. **Supply chain**: locked dependency versions, `cargo audit` and a licence check in the build, no third-party origin at all, checksums for the engine files, and Next.js build telemetry switched off in the scripts.
5. **Other headers** where the host allows: `Referrer-Policy: no-referrer`, `X-Content-Type-Options`, a `Permissions-Policy` that denies every device capability the site does not use, `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy`.

### 7.3 Tests that inspect every request

They run against the static build, for every local tool, while the tool is used from adding files to downloading the result.

| Test | What it does |
| --- | --- |
| All requests, three records | (a) The browser's own network log for the page, its workers and any service worker; (b) the log of the test's file server; (c) a sink that receives anything addressed to another host. Allowed: GET, same origin, no body, a path from the build's manifest. Everything else fails the test |
| Markers | Every test file carries unique random strings in its text, its metadata, its name, its password and its certificate. None of them may appear in any address, header or body, plain or encoded |
| After the files are chosen | No request at all, except an engine module or font that the tool is allowed to load on first use, identified by its hashed name |
| The test can fail | The same test run on a server tool of the development build has to report the upload. A test that cannot see a leak proves nothing |
| Closed interfaces | Opening a WebRTC connection, a WebSocket, a beacon, a POST or a form submission from the page fails, and normal use produces no policy violation |
| Storage | After a task and after closing the page, no browser storage holds a file name or content; only the keys documented in section 5.5 exist |

Chrome gives the most complete record, through its debugging protocol; Firefox gives its record through WebDriver BiDi. For Safari and for phones the record is what the serving host sees plus the policy violations the page counts; that limit is stated with the results. The statement "no tool sends a file" is complete when the last tool is local, in phase 5; in phase 2 it is made for the 16 tools.

## 8. Loading rules

- **Budgets.** Core: 0.30 MB Brotli-compressed as the target, and the build fails above 0.33 MB. The prototype's 0.30 MB did not contain all 16 tools (section 2.1). If the complete core cannot stay within the limit, the overlay writer for page numbers and watermarks becomes a module of its own, loaded by those two tools; the budget is not raised.
- **Modules of phase 2**: core; images (PNG, WebP, GIF, BMP, TIFF decoders), fetched when such a file is added or used as a watermark; font files for text that is not Latin, fetched when such text is typed. Their sizes are measured in step 2a and then given budgets.
- **Never earlier than needed**: no engine file is requested when a page loads, none is preloaded or prefetched, and none is part of a shared chunk. A tool page fetches the core when its first task starts.
- **Checked three ways**: the build check on sizes and on which module a tool can reach; a scan of the exported pages for preload and prefetch hints; and a browser test that lists what each tool fetched on first use and that a second use fetches nothing.
- Later phases add the render module, the Office module with its fonts, Tesseract and qpdf under the same rules, each with a progress bar for its first download.

## 9. Step 2a - verification before the tools are built (C6)

### 9.1 What is built for it

The foundation of section 4, the pool of section 5, the restrictions of section 7, and three operations chosen to exercise different parts: **Merge** (several files, structure), **Protect** (passwords, the browser's AES and its fall-back), **Images to PDF** (JPEG in the core, another format through the on-demand module). Plus a check page, part of a static build, that runs by itself on any device and produces a report.

### 9.2 What is checked

| Area | Check | Recorded |
| --- | --- | --- |
| Engine | The three operations on the sample files; the checksum of each result equals the native build's | Pass or fail per file, time (best and median of several runs), result size |
| Worker communication | Files handed over as `File`, results as `Blob`; the page stays responsive while a task runs | Longest main-thread stall during a task |
| Cancelling | Cancel in the middle of a long task | Time until the interface is usable again; that the worker is gone; that the next task works |
| Replacing a worker | A forced engine error and a worker ended from outside | That the page survives and the next task works |
| Loading | Which engine files are fetched when a page loads, at the first task, with a non-JPEG image, and at a second task | The list with transferred sizes |
| The browser's AES | Encrypting and decrypting in a worker; the fall-back without it | Throughput of both |
| Memory in use | The three operations at three input sizes | Engine memory after each, hence the factor for the estimates |
| Memory at the limit | Input grown step by step until something gives way, once with the engine's own limit and once without | The last size that worked and what happened then: a clean error, a lost worker with the page alive, or a reloaded tab. The page writes each step down first, so the answer survives a crash |
| Policy | The pages load, become interactive and change under the policy of section 7.2 | Violations (expected: none) |
| Download | Saving a result and a ZIP | Works or not, and how; confirmed by hand on phones |

### 9.3 Where it is checked

Step 2a is verified on computers first. Phones and Safari are deferred by decision (section 13); they are not skipped, and no result table may show them as passed.

| Target | Part of the gate of step 2a | Note |
| --- | --- | --- |
| Chrome on Windows | Yes | Installed on the development computer |
| Edge on Windows | Yes | Installed |
| Brave on Windows | Yes | Installed |
| Firefox on Windows | Yes | A portable copy in the working folder, outside the repository and the builds |
| WebKit build for Windows | No - an early warning only | Recorded as "WebKit for Windows". It is not Safari: no Apple memory limits, no iOS, another graphics and network stack |
| Safari on an iPhone | **Deferred** | Needs a real iPhone |
| Chrome on an Android phone | **Deferred** | Needs a real Android phone |
| Safari on a Mac, an iPad, Firefox on Android | **Deferred** | When such a device is available |

The automated runs use the static build on `http://localhost`, which browsers treat as a secure context, served with the same response headers that the build writes for the host. HTTPS itself and the headers as a real host sends them are checked on the site's actual static host (section 13); the build writes the header files for Cloudflare Pages and Netlify (`_headers`) and for Vercel (`vercel.json`). The deferred phone checks will use that host too, because without HTTPS a browser hides `deviceMemory` and `crypto.subtle` (section 2.2). The check page contains only generated sample files, and a report leaves a device only when its user copies or saves it.

### 9.4 What a report contains

Date; build checksum; browser and version; operating system and version; device model and memory (typed in by the tester, because browsers do not reveal them); what the browser reports (`deviceMemory`, `hardwareConcurrency`, secure context, screen); every test file with its name, size and SHA-256; every measurement of section 9.2. The reports are kept in `docs/verification/` and summarised in `docs/10-phase-2-verification.md`.

### 9.5 When step 2b may start

- The engine, communication, cancelling, replacement, loading, AES and policy checks pass in Chrome, Edge, Brave and Firefox on the development computer.
- The memory checks have been made in those browsers and their results are written down, whatever they are. They set the factors for the estimates and the memory number of criterion 8 below, and they confirm or correct the computer classes of section 6.
- The run in the WebKit build for Windows is recorded under that name. A failure there is examined and reported, because it may announce a problem in Safari; a pass there proves nothing about Safari.
- Anything that fails is reported with its options before work continues. The plan is corrected first, the tools are built afterwards.

Deferred, and therefore open when step 2b starts: every check on a phone, every check in Safari, and the check on the real host. Step 2b is built so that these can still change the thresholds, the pool caps and the minimum browser versions without changing the tools.

## 10. Acceptance criteria for phase 2

1. **Scope**: the 16 tools of section 3.1 run locally; the other 30 are unchanged on the server path; the static build holds exactly the local tools; the build check refuses PDF to Word, PDF to Excel and PDF/A.
2. **Function**: the conformance tests of section 4.3 pass against the Rust engine; the browser build equals the native build byte for byte on the sample set; every result passes a strict qpdf check and opens in MuPDF.
3. **Workflows**: the existing browser checks of these tools pass on the local path at the three screen sizes; each of the 16 tools is run end to end in a browser at least once, including a password prompt, a damaged file, a batch and a ZIP download.
4. **No transmission**: the tests of section 7.3 pass for all 16 tools, and the control test detects an upload.
5. **Policy**: the policy of section 7.2 is in the static build; normal use causes no violation; the closed interfaces stay closed.
6. **Loading**: the budgets of section 8 hold and are enforced by the build; nothing is preloaded.
7. **Pool**: the rules of section 5 are implemented, with unit tests for queueing, caps, admission and retirement and browser tests for cancelling and replacement.
8. **Memory**: estimate, warning and refusal work in the interface; the limit is visible; peak engine memory on the sample set stays within the number fixed after step 2a (design goal: twice the input size plus a fixed overhead for tools that work on one document).
9. **Devices**: the desktop part of section 9.3 is completed with the 16 tools and recorded, and the computer classes of section 6 rest on those measurements. The phone and Safari rows are recorded as deferred, the phone classes stay provisional, and nothing in the product or its documents says otherwise. Finalising the phone thresholds needs the deferred checks; it is not part of accepting phase 2 on computers.
10. **Nothing else broke**: type check and lint are clean; the HTTP and browser tests of the server path pass for the 30 remaining tools; the development and production servers run.
11. **Dependencies**: every new one is listed with its purpose, licence and size; audit and licence checks are clean; nothing reports anywhere.
12. **Texts**: local tools say that files stay on the device; server tools of a development build are marked; the privacy and security pages describe what is true for each.
13. **Documentation**: architecture, testing, features and the phase log are updated, with production results marked as such.
14. **Untouched**: the tag `v1-server` and the archive are unchanged, checked by commit and checksum.

## 11. Later phases that this review changes

### 11.1 Office conversions, phase 4 (C5)

Equal page and word counts are a first filter and nothing more; that is all the prototype showed, on 6 documents, and it also showed real defects (date and scientific number formats, banded shading in wrapped table rows, a wrong default paper size, different line breaks).

- **A document set by feature**, for each of Word, Excel and PowerPoint: tables (merged cells, borders, shading, nesting), charts, images (inline, wrapped, cropped), fonts (styles, substitution, missing fonts), headers and footers, page and section breaks, lists and footnotes; for spreadsheets also column widths, number and date formats, print areas, scaling to a page, orientation, several sheets; for presentations layouts, text that shrinks to fit, shapes, backgrounds.
- **A reference for each document**: today's LibreOffice result, drawn as page images.
- **Automatic comparison** of each page with its reference: page count and size, a similarity measure of the two images with thresholds fixed before the first run, the same text in the same order, and checks for the feature the document is there for (a header on every page, a chart that is drawn, column positions).
- **A look by a person** at side-by-side sheets of every feature class before a tool is released.
- A tool ships only if it passes. A feature class that fails is fixed, or stated as a limit in one sentence on the tool page if the rest is clean, or the tool is held back like PDF to Word.

### 11.2 The three tools that leave (C1)

PDF to Word, PDF to Excel and PDF to PDF/A are removed from the registry, the interface and the server path in phase 4, as planned.

### 11.3 Phases 3 to 5

The pool rules, memory safeguards, loading rules and the tests of section 7.3 apply to every tool that becomes local. Phase 5 repeats the request inspection for all 43 tools on the chosen host.

## 12. Dependencies (C7)

Nothing is added that does not do one of the jobs below, and every addition is recorded with licence and size when it is made.

| For | Planned | Licence |
| --- | --- | --- |
| PDF structure, encryption, repair | `lopdf` (used in the prototype) | MIT |
| Browser bindings | `wasm-bindgen`, `js-sys` (used in the prototype) | MIT / Apache-2.0 |
| Image decoding in the images module | `image` with only the needed formats | MIT / Apache-2.0 |
| Fonts for text that is not Latin: reading and subsetting | `ttf-parser`, `subsetter` | MIT / Apache-2.0 |
| ZIP output | written in the core, or the `zip` crate | MIT |
| Fonts themselves | Noto Sans; a CJK font on demand | SIL Open Font License |
| Tests only | the existing puppeteer-core, pytest, MuPDF and qpdf; a portable Firefox; a WebKit build for Windows driven by `playwright-core` - both browsers and that driver are kept in the working folder, outside the repository, and are not dependencies of the project | not shipped |

Not added: analytics, error reporting services, tag managers, web fonts from other hosts, a service for uploads or conversion, a database in the browser for files.

## 13. Decisions for step 2a (2 December 2026)

| | Question | Decision |
| --- | --- | --- |
| 1 | Devices | Desktop first: Chrome, Edge, Brave and a portable Firefox on the development computer. Real iPhone, Android phone, Mac and iPad tests are deferred for this cycle. The conservative phone classes of section 6 stay as they are, and step 2b may start once the desktop verification passes |
| 2 | HTTPS and headers | Tested on the site's actual static host (Cloudflare Pages, Vercel or Netlify), not through a tunnel and not with local certificates |
| 3 | Firefox | A portable copy in the working folder for the automated tests, outside the repository and every build |
| 4 | Remembering a failure | Approved: the size of the last task that ended with the tab, and its date, are kept in local storage so that the device gets a lower limit next time. No file name is stored |
| 5 | WebKit build for Windows | Approved as an early sanity check, always recorded as WebKit for Windows and never as Safari |

Still open after step 2a: the deferred device checks, and the choice of the host.

## 14. Corrections after step 2a

Step 2a was built to find out where this plan was wrong before the tools are built on it (section 9.5: "the plan is corrected first"). These are the corrections. The evidence for each is in `docs/10-phase-2-verification.md`.

| Section | What the plan said | What step 2a showed, and what holds from now on |
| --- | --- | --- |
| 2.1, 5.4 | The prototype needed 4.6 times the input in memory; the target is twice the input | The production engine takes **2.0 times** the input for files that consist of pictures, counted by its allocator, and 2.0 to 2.8 times as WebAssembly memory for a merge, 3.0 to 3.7 times for Protect (holes left in the memory by the way streams are replaced). Files that consist of text and structure take **8.6 to 10.5 times** their size: the library keeps every object as a tree. Such files are small, so this is a limit on unusual input, not on ordinary use - but the target of "twice the input" does not hold for them, and criterion 8 of section 10 is to be read with that exception |
| 4.2 | Two build targets | Both exist. They share one working folder, `.next`: Next.js keeps the working files of an export there and writes only the finished site to `out/`. The build made last owns `.next`; `npm start` checks that it was the one with a server. Builds no longer reuse the cache of earlier builds, so that a build compared file by file with the verified one depends on the sources alone |
| 4.3 | "For the sample set, the browser build has to produce byte for byte what the native build produces" | Holds in all five browsers. What was not said is where the sample set and the native results come from. They are committed (`tests/engine/reference/`, 22 MB): the sample files cannot be generated twice with the same bytes - they carry dates, identifiers and, where protected, random keys - so results recorded on one computer would mean nothing on another, and the tests would need a Rust toolchain. `npm run check:reference` makes the reference again after a change to the engine |
| 5.3 | "A worker is never reused after an error inside the engine" | Made precise: an **answer** of the engine (wrong password, damaged file, invalid options, a file that could no longer be read) leaves the engine in a defined state and the worker stays. A **stopped** engine (a trap, memory that ran out, silence, a cancellation) is never used again |
| 5.4 | The limit inside the engine is done "by the allocator or by a capped memory object, decided in step 2a" | By the allocator. It works in all five browsers tested, and unlike a capped memory object it tells the page how much was asked for and how much was in use |
| 6 | "For every task the engine estimates its peak from the tool and the input sizes, with factors measured in step 2a" | The estimate is made for picture files, which is what large files are. It does not cover text-dense files (above), and for pictures that are not JPEG it is a guess until the decoders check the dimensions first. So **two guards** apply to every job: the estimate decides whether to run, warn or refuse; and the engine's own limit, set to the device budget, stops a job that needs more than the estimate said. A tool that makes one result per file hands each result on as soon as it is finished and is judged by its largest file, not by the sum |
| 7.2, table | `child-src 'none'` | `child-src 'self' blob:`. Older Safari versions take the rule for workers from `child-src`; frames stay closed by `frame-src 'none'` |
| 7.2, table | `webrtc 'block'` in the policy | Left out. No browser implements the directive, and Chromium prints an error for it on every page. WebRTC is closed by the lock-down, and in Chromium 152 and later by the header of the next row |
| 7.2, item 3 | A `Connection-Allowlist` header is "looked at in step 2a and not assumed" | Measured: with `Connection-Allowlist: (response-origin)` and no other protection, Edge 159 and Brave 158 let nothing reach another origin - not a fetch, a picture, a socket, a beacon, a worker's fetch, a WebRTC connection or a clicked link. Chrome 139 and Firefox 161 ignore the header. It is part of the header files the build writes. Consequence: a link to another site would be dead in those browsers, so the site has none, and one that is ever needed has to be allowed in that header |
| 7.2, item 2 | The policy is "delivered in every page and as a response header where the host can set one" | Both, with a division of work: the page's policy lists the checksums of its inline scripts and allows no other; the header's policy cannot list them for every page (hosts limit the length of a header rule), so for inline scripts it defers to the page's policy - both apply, and a script has to pass both. The header is what protects **workers**: the bundler starts the engine worker from a script address of the site, and such a worker takes its policy from the response that delivered its script, not from the page. On a host that cannot send headers, a worker is protected by the lock-down alone |
| 7.2, item 1 | "A build check fails when the built files contain an address of another origin" | The scripts of React, Next.js, PDF.js and core-js contain such addresses as text that nothing fetches (names of XML vocabularies, links in error messages, licence notices, placeholders). The check therefore knows these 13 by name, with the reason for each, and fails on any other |
| 8 | "Core: 0.30 MB Brotli-compressed" | Holds, with what it measures made explicit: 297,086 bytes at the **highest** Brotli setting. A host that compresses while it serves uses a lower setting: the same file is about 0.35 MB at Brotli 5 to 9 and 0.39 MB with gzip. What a visitor really downloads is therefore decided by the host and is recorded when the real host is checked; the check page shows the figure. Besides the module, the first task fetches 13.7 kB of scripts for the worker |
| 8 | "If the complete core cannot stay within the limit, the overlay writer becomes a module of its own" | A second candidate was found, and it is the larger one: the PDF library always includes a decoder for Brotli-compressed streams, a filter from a recent extension of PDF that few files use yet. It costs 49 kB of the 297 kB. With 4 of the 16 tools in it the core is at 99 % of its target, so step 2b will need this room: the decoder becomes a module of its own, fetched when a file names that filter, before the overlay writer is touched. Decision asked for in `docs/10-phase-2-verification.md`, section 8 |
| 9.2 | "Download: saving a result and a ZIP ... confirmed by hand on phones" | Automated on the desktop: the archive is opened by Python's `zipfile`, and a file saved with a click arrives on disk unchanged, in all five browsers. By hand on phones: deferred with the phones |
| 9.3 | The automated runs use `http://localhost` | As planned. One thing follows from it that was not said: on `localhost` every browser treats the page as a secure context, so the fall-back for pages without `crypto.subtle` was exercised by forcing it, not by a page that really lacks it |

## 15. Step 2b: decisions and corrections

### 15.1 Decisions (2 December 2026)

| | Question (`docs/10-phase-2-verification.md`, section 8) | Decision |
| --- | --- | --- |
| 1 | The tag and the archive of the first version lack five source files | Option (a): `v1-server` and `paperloom-v1-server.zip` stay exactly as they are, with that note. No second archive is made |
| 2 | Room in the core | The Brotli decoder becomes a module of its own, fetched when a file needs it, so that the core stays under its target of 0.30 MB with all 16 tools |
| 3 | Scope and devices of step 2b | All 16 tools are built now, desktop first. Android, iPhone, Safari and the real host stay deferred. The provisional memory limits for phones stay as designed, to be set on real phones later without changing the tools |
| 4 | The two open items of step 2a | To be closed in step 2b: objects that occur more than once in merged text documents, and the memory Protect takes beyond what it uses |

### 15.2 Corrections after step 2b

The evidence for each row is in `docs/11-phase-2b-verification.md`.

| Section | What the plan said | What step 2b showed, and what holds from now on |
| --- | --- | --- |
| 8, 14 | The Brotli decoder becomes a module of its own, "before the overlay writer is touched" | Done, and a second part of the same kind was found and moved: preparing a password for AES-256 brings Unicode tables - 58 kB compressed - that only a password beyond plain ASCII needs. It is the module `saslprep`, fetched with the first such password. With both out, the core holds all 16 tools in 0.278 MB; the writer of page numbers and watermarks stayed in the core |
| 8 | "Modules of phase 2: core; images; font files" | Five modules and five font files. A font file has thousands of glyphs and a page number needs a dozen, so the file is cut down to the glyphs that are used before it goes into a PDF; the code for that is the module `fonts`, fetched together with the first font file. Budgets, enforced by the build like the core's: images 0.25 MB target and 0.27 limit, fonts 0.06 and 0.08, brotli and saslprep 0.09 and 0.11 each. All five are within their targets |
| 12 | Fonts are read and cut down with `ttf-parser` and `subsetter` | With `subsetter` alone. `ttf-parser` was used first and taken out again when the advisory database listed it as no longer maintained (RUSTSEC-2026-0192; a notice, not a vulnerability). The few tables that have to be read are read by the fonts module itself (`local-engine/crates/fonts/src/sfnt.rs`); before the crate went, both were compared on every character of the five font files |
| 12 | "ZIP output: written in the core, or the `zip` crate" | Written in the page's worker (`src/engine/zip.ts`, since step 2a). No crate |
| 12 | Fonts: "Noto Sans; a CJK font on demand" | Noto Sans in four styles (SIL Open Font License) and Droid Sans Fallback (Apache License 2.0) for Chinese, Japanese and Korean - the files the server engine uses, unchanged, so that both engines draw the same glyphs. Their licences travel with them (`public/engine/FONT-LICENSES.txt`), and so do the licences of the packages compiled into the modules (`public/engine/THIRD-PARTY-LICENSES.txt`), which the plan had not asked for and their licences do |
| 5.4, 6, 10 (criterion 8) | "Peak engine memory ... twice the input size plus a fixed overhead for tools that work on one document" | Holds, measured in five browsers: such a tool takes 2.02 to 2.04 times its largest file - 137 MB for a file of 64 MB, 271 MB for one of 128 MB - and a task with several files takes what its largest file takes. The plan gave no number for tools that join files. Measured: Merge and Organize take the sum of the files and the largest file once more (the result is handed out while it is written, so it is never held: 399 MB for 386 MB of input, where step 2a took 784 MB); JPG to PDF takes 1.02 times the sum. The estimate that decides before a task starts therefore has two factors per tool, one for the sum of the files and one for the largest (`src/engine/limits.ts`). Text-dense files stay the exception of section 14: 5 to 9 times their size now, guarded by the engine's own limit |
| 14 (2.1, 5.4) | Protect takes 3.0 to 3.7 times the input as memory, "planned for step 2b" | Closed: 2.03 times. A protected file is written while it is encrypted, and what a task keeps from one file to the next lives in one place instead of between the files (`kept.rs`) |
| 7.3 | "After the files are chosen: no request at all, except an engine module or font that the tool is allowed to load on first use" | Too narrow for an application that loads its own scripts when they are needed. After files are chosen a page may also fetch: scripts of the build (the engine's worker, the loaders of the modules, PDF.js for the previews with its data files), a part of the typeface the pages are set in (the browser fetches the letters of an alphabet when text in it first appears on screen), and the router's data for a page a link leads to. All of them are files of the build, the same for every visitor, fetched with GET and without a body, and nothing of a file is in such a request. What it can tell the host is that this part of the site was needed, which the privacy page says. The test knows these kinds by the form of their addresses and fails on any other request |
| 7.3 | Markers "in its text, its metadata, its name, its password and its certificate" | 55 markers: in the names of the files, their text, their details, their passwords, and in what is typed into a tool (the text of a watermark, of a page number). No certificate: none of the 16 tools takes one |
| 7.3 | "Chrome gives the most complete record ... For Safari and for phones the record is what the serving host sees" | As planned; in addition the WebKit build for Windows gives a record of its own through its driver. The control - the same walk on a tool that uses the server - is made in the first browser of every run, and reported the upload in Chrome, in Firefox and in the WebKit build |
| 3.2 | "A protected file asks for its password, a wrong password is refused" | Holds, and is now tested with files that other programs protected. That found a defect before any tool was released: a file protected by MuPDF could not be opened at all, because MuPDF writes the description of the protection into the trailer of the file and the PDF library reads it only as an object of its own. Such a file is brought into that form before it is read (`trailer.rs`) |
| 2.4 | "Form fields and bookmarks carried through a merge" - not verified anywhere | Verified. Bookmarks were carried from the start. Form fields were drawn but no longer listed as fields, so they could not be filled in; they are listed again for the pages of the new document, in Merge and in Organize with several files (`forms.rs`) |
| 9.2 | The check page runs "a fax TIFF of 2 pages" | The file has 3 pages and always gave 3; the label was wrong |
