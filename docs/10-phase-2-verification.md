# Phase 2, step 2a - the foundation and its desktop verification

Status: built and verified on 2 December 2026. **The desktop gate of step 2a has passed** in Chrome, Edge, Brave and Firefox on the development computer. Phones, Safari and the real host are **deferred by decision** (`docs/09-phase-2-plan.md`, section 13) and are not verified; nothing on this page says otherwise. No tool processes files locally yet: step 2a builds and checks what the 16 tools of step 2b will stand on.

Everything on this page was measured with **production code** - the engine, the worker, the pool and the pages that ship - unless a line says "prototype" or "planned". The raw reports are in `docs/verification/phase-2a/`; the tables below were made from them by a script when this page was written, not typed in.

## 1. The gate

| Browser | Version | Steps of the run | Checks of the page | Failed |
| --- | ---: | ---: | ---: | ---: |
| Google Chrome | Chrome/139.0.7258.139 | 23 of 23 | 144 passed, 15 recorded | 0 |
| Microsoft Edge | Edg/159.0.4402.36 | 23 of 23 | 144 passed, 15 recorded | 0 |
| Brave | Chrome/158.0.8127.92 | 23 of 23 | 144 passed, 15 recorded | 0 |
| Mozilla Firefox (portable copy for tests) | firefox/161.0 | 23 of 23 | 144 passed, 15 recorded | 0 |
| WebKit for Windows (Playwright build) - NOT Safari | WebKit 27.2 (Playwright build for Windows) | 22 of 22 | 144 passed, 15 recorded | 0 |

- "Steps of the run" are the steps of `scripts/verify-desktop.mjs`, which drives the browser from outside (section 4). "Checks of the page" are the checks the engine check page makes inside the browser (their results are section 5); "recorded" are measurements and observations without a pass or fail.
- The four browsers of the gate pass every step. The WebKit build for Windows passes as well; it is recorded under that name and proves nothing about Safari.
- One step could not be run in the WebKit build: A task that ends with the page is noticed afterwards: not tested here: the test has no way to end this browser's page process from outside

Deferred, and open when step 2b starts:

| Target | State | What it can still change |
| --- | --- | --- |
| Safari on an iPhone | **Deferred - not tested** | The phone memory classes (provisional), the minimum browser version, how a tab that is ended by the system comes back |
| Chrome on an Android phone | **Deferred - not tested** | The phone memory classes (provisional), the worker cap on phones |
| Safari on a Mac, an iPad, Firefox on Android | **Deferred - not tested** | The same, plus anything the WebKit build for Windows does not share with Safari |
| The real static host, over HTTPS | **Deferred - not tested** | Whether the host sends the header files as written, how strongly it compresses the engine (section 5.2), whether it labels `.wasm` files correctly |

## 2. What step 2a built

| Part | Where | What it is |
| --- | --- | --- |
| The engine | `local-engine/crates/core` | Rust, no browser or file-system code: opening and writing PDF files, Merge, Protect (AES-256 and AES-128), images to PDF, a question about a file (pages, protection), a memory allocator that counts and enforces a limit |
| Picture decoders | `local-engine/crates/images` | PNG, WebP, GIF, BMP, TIFF - a module of its own |
| Browser bindings | `local-engine/crates/wasm` | The engine as a worker sees it; files go in piece by piece and come out one at a time |
| Native runner | `local-engine/crates/cli` | The same engine as a command-line program, for the tests |
| Build | `scripts/build-engine.mjs` | Rust to WebAssembly, size limits, checksums; writes `public/engine/` and `src/engine/generated/` (both committed, so that nobody needs a Rust toolchain to run the application) |
| Worker, jobs, pool, client | `src/engine/` | `worker.ts`, `jobs.ts`, `pool.ts`, `client.ts`, `limits.ts`, `assets.ts`, `failures.ts`, `lockdown.ts`, `zip.ts`, `protocol.ts` |
| Where each tool runs | `src/lib/tools/registry.ts` | One list of local tools (empty in step 2a), one list of the three tools that never become local; every tool carries `execution` and `neverLocal` |
| Static build | `npm run build:static`: `scripts/build-static.mjs`, `scripts/harden-static.ts` | Export, then the policy and the lock-down in every page, the header files, and the build checks |
| Local static host | `npm run serve:static`: `scripts/serve-static.mjs` | Serves `out/` with the headers of `out/_headers` |
| Engine check | `/engine-check`: `src/components/engine-check/` | A page that runs in any browser and makes the checks whose results are section 5 |
| Reference | `tests/engine/reference/`; `npm run check:reference`: `scripts/make-engine-reference.mjs`, `scripts/engine-check-cases.mjs` | The sample files and what the native engine makes of the 37 cases. Committed, so that the tests need no Rust toolchain; `npm run check:prepare` copies it to where the check page fetches it |
| Desktop verification | `npm run verify:desktop`: `scripts/verify-desktop.mjs` | Section 4 |
| Tests without a browser | `npm run test:local`: `tests/engine/` | Section 5.1 |

Unchanged: the design, every page, every tool and its workflow. All 46 tools still run through the server in a build with a server, with their tests. The static build of step 2a holds no tool; it says so on every page and exists for this verification.

## 3. What was run

### 3.1 Computer and browsers

| | |
| --- | --- |
| Computer | Intel Core i5-12500H, 16 logical processors, 31.7 GB of memory, Windows 11 Pro (10.0.26340) |
| Site under test | The static build (`out/`), served on `http://localhost:4173` by `scripts/serve-static.mjs` with the response headers of `out/_headers` - the file Cloudflare Pages and Netlify read. `localhost` is a secure context in every browser |
| Engine | version 0.1.0, built with rustc 1.100.1 (20ddd0171 2026-11-25) and wasm-bindgen 0.2.130 for `wasm32-unknown-unknown` |
| Chrome, Edge, Brave | The installed browsers, started headless with a fresh temporary profile each, driven by puppeteer-core over the DevTools protocol. The windows and profiles a person uses were not touched |
| Firefox | A portable copy of Firefox 161.0 in the working folder, outside the repository and every build, driven by puppeteer-core over WebDriver BiDi |
| WebKit for Windows | The WebKit build that Playwright provides, driven by `playwright-core`; both kept in the working folder, neither is a dependency of the project. **Not Safari**: no Apple memory limits, no iOS, another network and graphics stack |
| Node | v22.14.0 (the tests without a browser; same JavaScript engine as Chromium) |

What the browsers say about the same computer:

|  | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `navigator.deviceMemory` | 8 | 32 | 16 | not offered | not offered |
| `navigator.hardwareConcurrency` | 16 | 16 | 6 | 16 | 8 |
| Device class taken | Computer, large | Computer, large | Computer, large | Computer, medium (assumed) | Computer, medium (assumed) |
| Budget for the engine | 2048 MB | 2048 MB | 2048 MB | 1024 MB | 1024 MB |
| Workers at most | 4 | 4 | 3 | 2 | 2 |

Brave changes these values on purpose: 32 GB and 8 processors on the day of planning, 8 GB and 4 processors in one run of this verification, the values above in the last. Firefox and WebKit offer no memory figure at all and get the conservative class. This is the reason the values are treated as hints (`docs/09-phase-2-plan.md`, section 6).

### 3.2 Test files

Generated once by the server engine's test suite (`engine/tests/conftest.py`); none is a real document. They are committed in `tests/engine/reference/files/`, because that suite does not write the same bytes twice (dates, identifiers, the random keys of the protected samples), and results that are compared by checksum need the same input everywhere. `npm run check:prepare` copies them to `public/check-samples/` for the check page; every file is compared with its checksum below before it is used.

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| `report.pdf` | 3,450 | `7589f092de2d7156728712a3d014b3b18c988e351d8b6eec0c80115d9584e7fd` |
| `appendix.pdf` | 2,240 | `efb5b798bbd2f176cfb36ade791ce8285d5956b8904b10af0bf47d22cb4adb0a` |
| `mixed-sizes.pdf` | 9,525 | `85f829a89ceae91f81faf29a2f1949105c689dc82d1fd3073671a938e6cce6f1` |
| `rotated.pdf` | 5,498 | `d0e7e52d797d8b003beb4195c6a914ee38500c89e512da5f955d0d9ced6938fb` |
| `form.pdf` | 6,830 | `a8d568b0cd1722572fc09c3613737c78289b6f83eecec3213bf137c4a264284d` |
| `annotated.pdf` | 3,078 | `64cd616bcb95cd818e95076c5d529000d3f30abb35d66d60324c4e3b6e35d9c2` |
| `large-600-pages.pdf` | 498,933 | `579c30ab322db85450e6101f0ea1bd8de96fdec7652c01b9896d06a5c995fe94` |
| `photos.pdf` | 8,045,671 | `3cf41aea9e673e722dafdc2893b10d027ee7d865da2255d0e9c71f4708563859` |
| `scanned.pdf` | 11,610,718 | `f14e0d5b8746c866a6cd7885670228684279005c7c6564468937900fc5a845ce` |
| `locked.pdf` | 4,993 | `39b07f2d112976fd3bfe54e0233a2e48207e50c351fcf44b87ec3a9066203633` |
| `restricted.pdf` | 4,993 | `4dba4b5e0cf0e52b6e301e76a33d783f22d2d2d45df45de11ee9180c7e57c27d` |
| `truncated.pdf` | 7,810 | `7ec1135a9f68a1e6b4132795df025214dd8b9e68b166e52cf7b29687e99a2556` |
| `broken-xref.pdf` | 3,496 | `a83a8b796c82269044cae29cf2d7cd61f2e23dcaa06044bb930d66d6120a3cc0` |
| `not-really.pdf` | 4,105 | `b688e82eaad1dfedcdf672356c8a88fc172d92b615d35dfc56f5dbb4b5cd9bde` |
| `renamed-text.pdf` | 1,120 | `671fb29ebb05b3c94b31893ddcd750eae7674b228c9ec927a517f685aceffb01` |
| `landscape.jpg` | 18,425 | `1de4fad744025b7849999b0f4ef6c443115061846a20862c447b9f11b8577e31` |
| `phone-photo.jpg` | 10,917 | `6ac3a93f530685f71671d57acf96beb331d20447839f3331b48788153156fda1` |
| `broken.jpg` | 900 | `618345cab10ce42df38d9e1ed75ae21d5b9e640c8c1b0cce7c80cf7d88831f0c` |
| `logo.png` | 3,301 | `da74f155150022fc828adb86a00f6d41b7522d9d3ea67b68e3f79becd383626a` |
| `signature.png` | 1,742 | `446063c45f3110459dca5b0207f6ab2efd3d3d15b4a441af9ea7f742dae80688` |
| `picture.webp` | 626 | `2247f4eb961b2721959b385ba5b87763a7f4e7495bbadacfa3f2d7e1131955a9` |
| `banner.gif` | 340 | `5576c1e94b60803a7c3f6c2648e03cd366e7c9fee7e38e3478f991f87c9a2cfb` |
| `fax.tiff` | 1,440,528 | `8c221a1f4af6685dc206c8fe1e3d8d682b040f207fba9c3e88f9d5569af45948` |

### 3.3 The cases

37 cases (`scripts/engine-check-cases.mjs`), each with a seed so that its random values - file identifiers, encryption keys and salts - are the same wherever it runs. 12 of them must be refused with a given code.

| Operation | Cases that give a result | Cases that must be refused | Codes of the refusals |
| --- | ---: | ---: | --- |
| `merge-pdf` | 9 | 5 | CORRUPT_FILE, INVALID_OPTIONS, PASSWORD_REQUIRED, WRONG_PASSWORD |
| `protect-pdf` | 9 | 3 | INVALID_OPTIONS, PASSWORD_REQUIRED |
| `jpg-to-pdf` | 4 | 1 | CORRUPT_FILE |
| `png-to-pdf` | 1 | 1 | CORRUPT_FILE |
| `describe-pdf` | 2 | 2 | PASSWORD_REQUIRED, WRONG_PASSWORD |

They cover, among others: bookmarks carried through a merge, mixed page sizes and rotations, forms and annotations, a 600-page file, 19.7 MB of photos and of scans stored without compression, a protected input with its password, a file with an owner password only, a file with a destroyed cross-reference table, a file cut short, a wrong and a missing password, random bytes and a text file named `.pdf`, a Unicode password, permissions, four files in one task with two equal names, a camera photo with an orientation tag, a two-page fax TIFF, a damaged JPEG.

## 4. How it was checked

`scripts/verify-desktop.mjs`, for each browser:

1. Opens the ordinary pages of the site and moves between them. Checks that every page carries its policy and runs the lock-down as its first script, that the pages come alive, that no link leads to a page that is not in the build or to another site, that nothing of the engine is fetched and no worker is started, and that nothing is printed as an error.
2. Opens the engine check with every job, including those of several hundred megabytes, and waits for its report.
3. Takes the archive the page built, opens it with Python's `zipfile`, and saves it once more with a click through the browser's own download.
4. Opens the check again to take memory until the browser refuses.
5. Opens it again, starts a task, and leaves the page on purpose; then starts a task and ends the page's process from outside.

Three records of what the browser asked for are kept throughout, and judged by one rule - GET, for a file of the build, without a body, without data in the address:

| Record | What it is | What it can see |
| --- | --- | --- |
| (a) | The browser's own record of requests, through its automation interface | Requests of the page and of its workers, in all five browsers. Attempts the browser stopped itself are listed apart |
| (b) | The log of the file server | Everything that reached the site, whatever sent it |
| (c) | A listener on another port | Everything addressed to another origin. It has to stay empty |

**The records can see a leak.** Before any browser runs, the script itself sends an upload to the site, a request with a file name in its address, a request for a file that does not exist, and an upload to the other origin. The run stops unless (b) flags the first three and (c) shows the fourth. And section 5.6 shows a listener of the same kind receiving five requests from a page that has no protection.

## 5. Results

### 5.1 The same files everywhere

The chain of evidence:

| Step | Result |
| --- | --- |
| The **native** Rust engine against the existing engine tests (pytest, unchanged; MuPDF and pikepdf judge the files) | 331 of 331 tests pass with `PAPERLOOM_ENGINE=rust`. 31 jobs in 22 tests went through the Rust engine (Protect 15, Merge 9, JPG to PDF 5, PNG to PDF 2); the other tests ran the Python engine as before. A wrong path to the Rust program makes those tests fail, so they do run it |
| Rust unit tests | 15 pass (AES and RC4 test vectors, permission bits as qpdf writes them, options, seeded random bytes, names, the compression of streams that are stored without any) |
| The **WebAssembly** build in Node, through the job code of the worker | All 37 cases give the files of the native engine, byte for byte (SHA-256, names, sizes, statistics, notes), or its error code. Protect: the same file with the platform's AES and with the engine's own |
| The WebAssembly build in **five browsers**, through the real worker and pool | The same 37 cases, the same comparison: all agree in Chrome, Edge, Brave, Firefox and the WebKit build |

Tests without a browser (`npm run test:local`, 80 tests, all pass):

| File | Tests | What |
| --- | ---: | --- |
| `tests/engine/conformance.test.ts` | 41 | The 37 cases; progress ends at 1; twenty failed jobs leave no memory behind; a result does not stay in the engine |
| `tests/engine/pool.test.ts` | 17 | The pool with scripted workers: nothing before the first task, the cap, one task at a time, questions first, memory before a further part starts, refusal, cancelling, replacing, the watchdog, idle and grown workers, leaving the page |
| `tests/engine/limits.test.ts` | 9 | The device classes, the three verdicts, the two notes in storage |
| `tests/engine/failure.test.ts` | 4 | In a process each: the engine's limit, a defect, a file that can no longer be read |
| `tests/engine/zip.test.ts` | 4 | The archive, with Node's CRC-32 as second opinion; names that cannot leave the folder |
| `tests/engine/registry.test.ts` | 5 | Where each tool runs; the three tools that never become local; what a static build refuses |

That these tests can fail was tried on the pool: seven deliberate defects (the cap removed, memory ignored, a stopped engine kept, cancelling without ending the worker, questions not first, no watchdog, a grown worker kept) each made at least one test fail.

Times of five runs each in a worker that already holds the engine - reading the files, the engine, and handing back the result (best / median, in milliseconds):

| Job | Input | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `merge-600-pages-x4` | 2 MB | 67.5 / 72.4 | 67.2 / 68.8 | 71.8 / 76.5 | 86 / 90 | 86 / 90 |
| `merge-pictures` | 19.7 MB | 72.4 / 83.9 | 75.3 / 79.2 | 78.4 / 87.6 | 98 / 102 | 97 / 99 |
| `protect-pictures-aes256` | 8 MB | 119.4 / 124 | 104.9 / 115 | 103.6 / 107.3 | 107 / 110 | 151 / 158 |
| `jpg-a4-margin` | 0 MB | 1.8 / 2.4 | 2.1 / 2.7 | 1.5 / 2.2 | 1 / 1 | 16 / 17 |
| `png-webp-gif-tiff` | 1.4 MB | 27.5 / 27.9 | 27.2 / 29 | 26.9 / 29.7 | 30 / 33 | 59 / 64 |

Firefox rounds a worker's clock to whole milliseconds. The prototype's "10 - 30 ms for structural work on a 600-page file" was the engine alone on one file; these are whole jobs.

### 5.2 Loading

Sizes of the engine modules (`public/engine/manifest.json`):

| Module | File | Bytes | Brotli, highest setting | Target | Limit (the build fails above it) |
| --- | --- | ---: | ---: | ---: | ---: |
| Core | `core-db10f99243f887e2.wasm` | 900,130 | **297,086** (0.297 MB) | 0.30 MB | 0.33 MB |
| Picture decoders | `images-d3ea9c4e6176e8ba.wasm` | 853,013 | 235,287 (0.235 MB) | 0.25 MB | 0.27 MB |

- The core is within its target, with 2,914 bytes to spare - and it holds 4 of the 16 tools. Section 8 says what follows from that.
- **What the figure measures.** 0.297 MB is the file at the highest Brotli setting. A host that compresses while it serves uses a lower one: the same file is 0.350 MB at Brotli 9, 0.353 MB at Brotli 5, 0.376 MB at Brotli 4 and 0.391 MB with gzip. The test server of this verification sent 349,805 bytes (Brotli 9, with the response headers). What a visitor downloads is therefore decided by the host; the check page shows the number, and it is one of the things the real host has to be checked for.
- Besides the module, the first task fetches the scripts of the worker: 13.7 kB at the highest setting. Together: 0.311 MB.
- The first build of the core, at full optimisation, was 0.350 MB and above the limit. It is now built for size, with full optimisation kept for encryption, hashing and compression, where a job spends its time.
- The limit of the picture decoders was set from this measurement, as the plan asked.

What is fetched when (all five browsers; checked by the page, by the worker's own account, and in records (a) and (b)):

| Moment | Fetched |
| --- | --- |
| A page loads - any page, the engine check included | Nothing of the engine. No preload or prefetch hint in any page. No worker exists |
| The first task (a JPEG into a PDF) | The worker's scripts and the core - nothing else |
| A second task | Nothing |
| The first PNG, WebP, GIF or TIFF | The picture decoders |
| After that | Nothing. Each engine file was fetched once per worker; the browser's cache serves a later worker |

|  | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | ---: | ---: | ---: | ---: | ---: |
| First task, all in all (ms) | 155 | 35 | 38 | 223 | 217 |
| of that: fetching and compiling the core (ms) | 138 | 18 | 21 | 209 | 182 |
| Core: bytes over the network | 349805 | 349805 | 349805 | 349805 | 349805 |
| Second task (ms) | 4 | 2 | 4 | 1 | 30 |
| Picture decoders: fetching and compiling (ms) | 123 | 16 | 15 | 115 | 139 |
| Picture decoders: bytes over the network | 263230 | 263230 | 263230 | 263230 | 263230 |

Times include starting the worker. They are for files served by the same computer, so they contain no network time.

The browser checks each module against the checksum of the manifest before it is used. Tried with the core changed by one byte (`node scripts/experiments/tampered-engine.mjs`): Chrome 139, Edge 159 and Brave 158 refuse the module, and the task ends with `ENGINE_UNAVAILABLE` instead of a result.

### 5.3 Workers

|  | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Worker busy (ms) | 1989 | 2319 | 2051 | 1998 | 3324 |
| Longest pause of the page meanwhile (ms) | 12 | 14 | 12 | 12 | 53 |
| Cancel: until the page knows (ms) | 0.8 | 0.8 | 1 | 0 | 0 |
| New worker and next task after a cancel (ms) | 43 | 60 | 51 | 65 | 140 |
| A vanished worker noticed after (ms; 3,000 allowed in the check) | 3013 | 3028 | 3015 | 3003 | 3027 |

- **Responsiveness**: while a worker computed for two to three seconds, the page's 10 ms timer was never late by more than the figure in the second row.
- **Cancelling** ends the worker. The page knows within a millisecond; the next task starts a new worker, fetches the engine from the browser's cache and gives the right file within the time of the fourth row.
- **A defect in the engine** (made on purpose) arrives as `ENGINE_FAILURE` with the engine's own message; the worker is ended and the next task gives the right file.
- **A worker that vanishes** - ended by something outside the page - is noticed by its silence; the task ends with `ENGINE_TIMEOUT` and the next one gets a new worker. The check allows 3 seconds of silence; the application allows 45.
- **An answer is not a failure**: a wrong password ends the task with `WRONG_PASSWORD` and the worker stays.
- **Order**: of a running task, a waiting task and a question asked after both, the question is answered second. Three queued tasks needed no further worker.
- **Count**: no client of the check ever had more than one worker alive at a time, on devices that would allow two to four.

### 5.4 Memory

Two numbers are kept apart. "Counted peak" is what the engine's allocator counted at most. "Memory" is the size of the WebAssembly memory after the job - what the device really gave, holes included; it never shrinks, so every measurement ran in a worker of its own. The estimate is what `src/engine/limits.ts` predicts from the sizes of the files before a task starts.

| Job | Input | Counted peak | Estimate | Chrome: memory | Edge: memory | Brave: memory | Firefox: memory | WebKit (Windows): memory | Factor (Chrome) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| merge 2 picture files (16 MB) | 16.1 | 32.3 | 57 | 45.6 | 45.4 | 45.5 | 43.8 | 45 | 2.83 |
| merge 8 picture files (64 MB) | 64.4 | 129 | 177.7 | 140.4 | 142.1 | 141.9 | 140.9 | 142 | 2.18 |
| merge 8 scans (93 MB) | 92.9 | 23.8 | 249 | 38.3 | 38 | 37.6 | 36.6 | 37.7 | 0.41 |
| protect a picture file (8 MB) | 8 | 16.1 | 49 | 29.4 | 29 | 28.8 | 27.7 | 28.8 | 3.65 |
| protect a scan (12 MB) | 11.6 | 23.2 | 63.2 | 26.1 | 26.3 | 26 | 24.9 | 26 | 2.25 |
| protect 8 picture files in one task (64 MB) | 64.4 | 16.1 | 49 | 27.6 | 27.7 | 29.6 | 27.7 | 28.8 | 0.43 |
| merge 8 text files of 600 pages (4 MB) | 4 | 32.3 | 26.8 | 35.5 | 35.5 | 35.5 | 35.5 | 35.5 | 8.9 |
| 20 JPEG pictures into one PDF (0.4 MB) | 0.4 | 0.9 | 9.7 | 2.3 | 2.3 | 2.3 | 2.3 | 2.3 | 6.22 |
| 100 JPEG pictures into one PDF (1.8 MB) | 1.8 | 4.4 | 14.8 | 5.8 | 5.8 | 5.8 | 5.8 | 5.8 | 3.17 |
| 400 JPEG pictures into one PDF (7.4 MB) | 7.4 | 17.3 | 34.2 | 18.9 | 18.9 | 18.9 | 18.9 | 18.9 | 2.57 |
| a fax TIFF of 2 pages into a PDF (1.4 MB) | 1.4 | 0 | 34.1 | 5.3 | 5.3 | 5.3 | 5.3 | 5.3 | 3.69 |
| 8 fax TIFF files into one PDF (11.5 MB) | 11.5 | 0.2 | 155.1 | 5.5 | 5.5 | 5.5 | 5.5 | 5.5 | 0.48 |
| merge 8 picture files again, to get one file of 64 MB | 64.4 | 129 | 177.7 | 142.2 | 142.1 | 140.6 | 140.9 | 142 | 2.21 |
| protect one picture file of 64 MB | 64.4 | 128.9 | 274.2 | 195 | 196.4 | 196.3 | 196.4 | 196.4 | 3.03 |
| merge 24 picture files (193 MB) | 193.1 | 387 | 499.5 | 399.5 | 399.6 | 398.8 | 397.6 | 398.7 | 2.07 |
| merge 48 picture files (386 MB) | 386.2 | 773.9 | 982.3 | 783.7 | 785.6 | 785.3 | 783.7 | 785.1 | 2.03 |
| merge 32 text files of 600 pages (16 MB) | 16 | 129 | 56.7 | 137.8 | 137.8 | 137.8 | 137.8 | 137.8 | 8.63 |

Time of the same jobs, in milliseconds:

| Job | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | ---: | ---: | ---: | ---: | ---: |
| merge 2 picture files (16 MB) | 54 | 72 | 63 | 85 | 125 |
| merge 8 picture files (64 MB) | 192 | 208 | 195 | 270 | 338 |
| merge 8 scans (93 MB) | 515 | 594 | 533 | 627 | 689 |
| protect a picture file (8 MB) | 150 | 159 | 119 | 132 | 200 |
| protect a scan (12 MB) | 149 | 184 | 152 | 173 | 224 |
| protect 8 picture files in one task (64 MB) | 1044 | 896 | 799 | 906 | 1502 |
| merge 8 text files of 600 pages (4 MB) | 196 | 215 | 215 | 235 | 297 |
| 20 JPEG pictures into one PDF (0.4 MB) | 44 | 36 | 36 | 52 | 176 |
| 100 JPEG pictures into one PDF (1.8 MB) | 119 | 100 | 98 | 57 | 903 |
| 400 JPEG pictures into one PDF (7.4 MB) | 426 | 362 | 372 | 130 | 3257 |
| a fax TIFF of 2 pages into a PDF (1.4 MB) | 49 | 43 | 48 | 64 | 75 |
| 8 fax TIFF files into one PDF (11.5 MB) | 108 | 94 | 98 | 145 | 167 |
| merge 8 picture files again, to get one file of 64 MB | 174 | 172 | 179 | 259 | 347 |
| protect one picture file of 64 MB | 569 | 414 | 400 | 354 | 871 |
| merge 24 picture files (193 MB) | 544 | 502 | 546 | 694 | 990 |
| merge 48 picture files (386 MB) | 1204 | 1079 | 1176 | 1446 | 1916 |
| merge 32 text files of 600 pages (16 MB) | 1431 | 1069 | 1045 | 767 | 1052 |

The memory figures are the same in every browser to within 2 MB: they are a property of the engine, not of the browser. Measured in Node as well (`node scripts/measure-engine-memory.mjs`):

| Job | Input | Counted peak | Memory | Memory / input | Time |
| --- | ---: | ---: | ---: | ---: | ---: |
| merge: 600 pages of text x 2 | 1.0 MB | 8.1 MB | 10.0 MB | 9.98 | 92 ms |
| merge: 600 pages of text x 8 | 4.0 MB | 32.3 MB | 35.5 MB | 8.90 | 242 ms |
| merge: 600 pages of text x 32 | 16.0 MB | 129.0 MB | 137.8 MB | 8.63 | 1296 ms |
| merge: photos x 2 | 16.1 MB | 32.3 MB | 45.0 MB | 2.79 | 65 ms |
| merge: photos x 8 | 64.4 MB | 129.0 MB | 142.0 MB | 2.21 | 153 ms |
| merge: photos x 24 | 193.1 MB | 387.0 MB | 398.7 MB | 2.06 | 509 ms |
| merge: photos x 48 | 386.2 MB | 773.9 MB | 785.1 MB | 2.03 | 936 ms |
| merge: scans x 8 | 92.9 MB | 23.8 MB | 37.7 MB | 0.41 | 467 ms |
| protect: 600 pages of text | 0.5 MB | 3.0 MB | 5.2 MB | 10.51 | 136 ms |
| protect: photos, platform AES | 8.0 MB | 16.1 MB | 28.8 MB | 3.58 | 129 ms |
| protect: photos, engine AES | 8.0 MB | 16.1 MB | 28.8 MB | 3.58 | 403 ms |
| protect: scans, platform AES | 11.6 MB | 23.2 MB | 26.0 MB | 2.24 | 182 ms |
| protect: 8 x photos in one task | 64.4 MB | 16.1 MB | 28.8 MB | 0.45 | 670 ms |
| JPEG to PDF: 100 pictures | 1.8 MB | 4.4 MB | 5.8 MB | 3.17 | 45 ms |
| TIFF (fax, 1.4 MB) to PDF | 1.4 MB | 0.0 MB | 5.3 MB | 3.69 | 64 ms |
| TIFF (fax) x 8 to PDF | 11.5 MB | 0.2 MB | 5.5 MB | 0.48 | 104 ms |

Findings:

1. **Files that consist of pictures** - scans, photos, which is what large PDF files are: the counted peak is **2.0 times the input**, the design goal. The first measurement gave 3.0: the output buffer grew by doubling, so its old and its new copy existed at the same time. It now takes its space once.
2. **The memory really taken** is 2.0 to 2.8 times the input for a merge and 3.0 to 3.7 times for Protect. The difference from the counted peak is holes: Protect replaces every stream by its encrypted copy, and the freed blocks do not fit what is asked for next. This is the foundation's known weak spot; encrypting in place, or writing the result while encrypting, removes it and is planned for step 2b.
3. **Pictures stored without compression** - the scans of the sample set - are compressed as soon as a file has been read, so the engine holds 12 MB of such a file only for a moment: eight of them, 93 MB, merge in the memory of one. (Without this the merge took 205 MB and wrote a file 2.4 times the size of today's engine's; section 5.8.)
4. **Files that consist of text and structure** take **8.6 to 10.5 times** their size: the PDF library keeps every object as a tree. 16 MB of such files - 19,200 pages - took 138 MB. The plan's "4.6 times" (prototype) and "twice the input" (goal) do not hold for them. They are small, so the estimate is not built around them; the second guard is.
5. **A task with several files** needs what its largest file needs. The first version kept all results inside the engine until the end (86 MB for eight files of 8 MB); each result now leaves as soon as it is finished (29 MB).
6. **Two guards.** The estimate decides before a task starts: run, warn, refuse. The engine's own limit, set to the device budget, stops a job that needs more than the estimate said:

|  | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Limit 256 MB: largest merge that worked | 16 files, 128.7 MB | 16 files, 128.7 MB | 16 files, 128.7 MB | 16 files, 128.7 MB | 16 files, 128.7 MB |
| first that was refused | 20 files, 160.9 MB: OUT_OF_MEMORY | 20 files, 160.9 MB: OUT_OF_MEMORY | 20 files, 160.9 MB: OUT_OF_MEMORY | 20 files, 160.9 MB: OUT_OF_MEMORY | 20 files, 160.9 MB: OUT_OF_MEMORY |
| No limit: memory held when the browser gave no more | 3840 MB | 3840 MB | 3840 MB | 3840 MB | 3840 MB |
| how it ended | browser | browser | browser | browser | browser |
| page alive, next task right | pass | pass | pass | pass | pass |

   With a limit, a job that needs more ends as `OUT_OF_MEMORY`, refused by the engine, and never holds more than its limit; the worker is replaced and the page works on. Without a limit - taking memory in steps of 256 MB - every browser gave 3,840 MB and then refused: that is the end of what a 32-bit WebAssembly memory can address, not the end of this computer's memory. The refusal arrived as `OUT_OF_MEMORY`, refused by the browser; the page stayed and the next task gave the right file. **A tab that the system ends was not seen here and cannot be provoked on a computer with 32 GB**; it is what phones are deferred for.
7. **The computer classes** of the plan stand: the largest job of the check, a merge of 386 MB, took 785 MB and ran in one to two seconds - inside the 1 GB of a "medium" computer, with the visitor's consent (it is above half the budget), and without asking on a "large" one. The phone classes are **provisional and untested**.
8. **Pictures that are not JPEG** are decoded to raw pixels, whose number has little to do with the size of the file. Their estimate is a guess that happened to be far too high for the fax samples; the decoders should look at the dimensions first (step 2b).
9. **In the WebKit build**, 400 small JPEG files took about 3 seconds where the other browsers took 0.1 to 0.4: reading many small files is slow there. Whether Safari shares this is to be looked at when it is tested.

### 5.5 Encryption

Megabytes per second, in a worker:

|  | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | ---: | ---: | ---: | ---: | ---: |
| engine, AES-256 encrypt | 23 | 18 | 22 | 23 | 20 |
| engine, AES-128 encrypt | 32 | 32 | 31 | 33 | 27 |
| engine, AES-256 decrypt | 77 | 75 | 73 | 77 | 68 |
| browser, AES-256 encrypt | 195 | 400 | 397 | 495 | 144 |
| browser, AES-128 encrypt | 209 | 422 | 452 | 532 | 176 |
| browser, AES-256 decrypt | 249 | 530 | 627 | 736 | 148 |

- The browser's own AES-256 encrypts 7 to 23 times faster than AES inside WebAssembly, so Protect leaves every stream of 64 kB or more to it and encrypts the rest - and everything, where the browser offers no AES - itself.
- Both ways give **the same file**, byte for byte, and it is the file of the native engine: checked for all 9 Protect cases that give a file, in every browser, with AES-256 and AES-128.
- On `localhost` every browser offers its AES, so the fall-back was exercised by forcing it, not by a page that really lacks it (an HTTP address in a local network). That case is part of the deferred phone checks.

### 5.6 Nothing leaves the page

|  | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | ---: | ---: | ---: | ---: | ---: |
| (a) requests in the browser's own record | 219 | 219 | 219 | 217 | 1595 |
| includes the workers' requests | yes | yes | yes | yes | yes |
| (b) requests that reached the site | 32 | 32 | 32 | 32 | 45 |
| problems in (a) and (b) | 0 | 0 | 0 | 0 | 0 |
| (c) arrived at the other origin | 0 | 0 | 0 | 0 | 0 |
| Attempts refused from the page | 12 | 12 | 12 | 12 | 12 |
| Attempts refused from the worker | 6 | 6 | 6 | 6 | 6 |
| Violations the policy reported for them | 7 | 7 | 7 | 7 | 7 |

- **Normal use** - every case, every measurement - caused no violation of the policy, in the page or in the worker, and nothing in records (a), (b) and (c) but GET requests for the site's own files. WebKit's larger count in (a) is the same files asked for again from its cache.
- **Attempts** made on purpose, each of which has to fail: from the page, a fetch to another origin, a fetch and an XMLHttpRequest with a body, an XMLHttpRequest to another origin, a WebSocket, an EventSource, a WebRTC connection, a beacon, a picture and a script from another origin, an inline script, and code made from text; from the worker, a fetch to another origin and one with a body, a WebSocket, an EventSource, an XMLHttpRequest, and a worker of its own. All were refused in all five browsers, and nothing arrived at the other origin.
- **Both layers hold.** Most attempts are stopped by the lock-down before the policy sees them. The policy itself stopped the rest and reported seven violations for them (`img-src`, `script-src`).
- **Policy in every page**: `default-src 'none'`; scripts only from the site, WebAssembly, and the inline scripts of that page by checksum (27 in the 9 pages) - no `'unsafe-inline'`, no `'unsafe-eval'`. The pages load, come alive and change under it in all five browsers.
- **Policy for workers**: the bundler starts the engine worker as a script of the site, and such a worker takes its policy from the response that delivered the script. So the response headers matter: `out/_headers` and `out/vercel.json` carry them. On a host that cannot send headers a worker is protected by the lock-down alone.
- **Storage**: after the whole run the browser's storage held nothing - no key of this application, no cookie, no database, no cache, no service worker.

**The `Connection-Allowlist` header** was to be looked at, not assumed. `node scripts/experiments/connection-allowlist.mjs` serves two pages that differ only in `Connection-Allowlist: (response-origin)` and have no policy and no lock-down, so whatever is stopped is stopped by the header alone:

| Browser | Header not sent | Header sent | WebRTC with the header | A clicked link to another origin with the header |
| --- | --- | --- | --- | --- |
| Chrome Chrome/139.0.7258.139 | 5 of 5 requests arrived | 5 of 5 requests arrived | went through | went through |
| Edge Edg/159.0.4402.36 | 5 of 5 requests arrived | nothing arrived | refused | refused |
| Brave Chrome/158.0.8127.92 | 5 of 5 requests arrived | nothing arrived | refused | refused |
| Firefox firefox/161.0 | 5 of 5 requests arrived | 5 of 5 requests arrived | went through | went through |

In Chromium 158 and 159 the header alone closes everything, including the two doors a Content-Security-Policy cannot shut: WebRTC and leaving the page for another origin. Chrome 139 and Firefox 161 ignore it. It is in the header files of the build. One consequence: a link to another site would be dead in those browsers. The site has none (the verification checks this); one that is ever needed has to be allowed in that header.

Where the plan's policy table was changed, and why: `docs/09-phase-2-plan.md`, section 14.

### 5.7 A task that ends with the page

|  | Chrome | Edge | Brave | Firefox | WebKit (Windows) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Left on purpose: no note | pass | pass | pass | pass | pass |
| Ended from outside: noticed | pass | pass | pass | pass | info |
| how | the 3 processes that run this browser's pages were ended from outside | the 4 processes that run this browser's pages were ended from outside | the 3 processes that run this browser's pages were ended from outside | the 6 processes that run this browser's pages were ended from outside | not tested here: the test has no way to end this browser's page process from outside |
| Archive opens in Python's zipfile | pass | pass | pass | pass | pass |
| Saved with a click, unchanged | pass | pass | pass | pass | pass |

- A visitor who **leaves the page** while a task runs leaves nothing behind: the note of the running task goes with the page.
- A page whose process is **ended from outside** - the way a system ends it when memory is short, with no event reaching the page - leaves its note. When the tab opens the site again, the page reports that its last task ended with the page, and keeps the size of that task and the date - nothing else - so that the device is offered a lower limit: here 630 MB instead of 2 GB (1 GB in Firefox) after a task estimated at 700 MB. This was done for real in the four browsers of the gate. In the WebKit build the test has no way to end the process.
- The archive of four results, two of them with the same name, opens in Python's `zipfile` with exactly the expected files, and arrives on disk unchanged when saved with a click.

### 5.8 Size of the results

Not part of the plan's checks, and looked at because "the same pages and text" does not say "the same size". The same input through today's server engine (PyMuPDF and qpdf) and through the native build of the local engine (`scripts/experiments/result-sizes.py`, `docs/verification/phase-2a/result-sizes.json`):

| Job | Input | Today's server engine | Local engine | Local / server |
| --- | ---: | ---: | ---: | ---: |
| Protect: `report.pdf` | 3,450 | 4,990 | 4,134 | 0.83 |
| Protect: `mixed-sizes.pdf` | 9,525 | 11,580 | 10,040 | 0.87 |
| Protect: `large-600-pages.pdf` | 498,933 | 544,701 | 495,417 | 0.91 |
| Protect: `photos.pdf` | 8,045,671 | 8,046,858 | 8,046,074 | 1.00 |
| Protect: `scanned.pdf` | 11,610,718 | 73,777 | 73,336 | 0.99 |
| Merge: `report.pdf`, `appendix.pdf` | 5,690 | 3,482 | 4,552 | 1.31 |
| Merge: `large-600-pages.pdf`, `mixed-sizes.pdf` | 508,458 | 362,773 | 466,884 | 1.29 |
| Merge: `photos.pdf`, `scanned.pdf` | 19,656,389 | 8,116,244 | 8,117,033 | 1.00 |
| JPG to PDF: `landscape.jpg`, `phone-photo.jpg` | 29,342 | 32,975 | 30,478 | 0.92 |
| PNG to PDF: `logo.png`, `picture.webp`, `banner.gif`, `fax.tiff` | 1,444,795 | 12,822 | 9,704 | 0.76 |

- Where the input holds **pictures without compression**, both engines compress them. The first version of the local engine did not: its results were 2.4 and 157 times the size of today's for the two jobs with the scan. Found by this comparison, and fixed.
- **Protected files and files made from pictures** are the same size or smaller.
- **Merged text files are about 1.3 times the size of today's.** Looked into for the 612-page merge: the page content is the same in both files (261 kB), but the local engine's file has 2,467 objects where today's has 1,846 - today's engine merges objects that occur more than once, such as the same font named by every page - and its compressed object streams hold 102 kB where today's hold 9 kB. To be closed in step 2b; what the pages show is the same.

## 6. Regression: nothing else broke

| Check | Result |
| --- | --- |
| `npm run typecheck`, `npm run lint` | Clean. A lint rule forbids `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `WebTransport` and `RTCPeerConnection` everywhere in `src/engine` except in the one module that fetches the engine's files |
| `npm run test:engine` (Python engine, as shipped today) | 331 of 331 pass |
| `npm run test:local` | 80 of 80 pass |
| `npm run test:api` (the server build, every tool over HTTP) | 136 of 136 pass |
| `npm run test:ui` (the server build in headless Chrome) | 33 of 33 checks pass |
| `npm run dev` | The server routes answer, the background services start, a tool page renders, and the engine check runs in the development build (85 checks pass in the sections that were run; the page's policy and lock-down are skipped there, as they belong to the static build) |
| `npm run build:static` | Builds; its checks pass (no tool that needs a server, no engine file asked for in advance, engine files as in the manifest and within their limits, no unknown address of another origin) |
| Licences of the Rust packages (`npm run check:licences`) | 87 packages in the browser modules, 6 more in the native runner; all MIT, Apache-2.0, BSD, Zlib, Unicode or Unlicense. The list: `docs/verification/phase-2a/rust-dependencies.json` |
| Known vulnerabilities (`npm run check:advisories`) | 100 packages checked against osv.dev, which includes the RustSec advisories: none. `cargo audit` itself could not be built with the toolchain of this computer (it has no GNU binutils) |

Everything on this page - the browser runs of section 5 as well as this table - was run on the final state of the sources, the state of the commit. Four checks tie what was verified to those sources:

- `npm run build:engine`, started with an empty build folder, gives the committed WebAssembly modules again, byte for byte.
- `npm run check:reference` builds the native engine from the same sources, also from nothing, and finds the committed reference unchanged.
- `npm run build:static`, run again after the browsers, gives the build they were shown: of its 317 files, 267 are identical byte for byte - every script, the style sheet, the engine, the sample files. The other 50 are the 9 pages, their 40 data files and `build-report.json`; they differ in the build ID that Next.js draws at random, in the checksums of the inline scripts that carry it, and in the time of the build. A build does not start from the cache of an earlier one (section 7).
- **A fresh clone of the commit**, in another folder, installed with `npm ci` and with no Rust toolchain on its path: the type check and the lint are clean, `npm run test:local` passes 80 of 80, and `npm run check:prepare` with `npm run build:static` give the same build once more - the same 267 files byte for byte, the same 50 apart from the build ID. After `npm run build` its server starts and answers. This is the check that the first version lacked (section 7, first row).

The server routes were renamed from `route.ts` to `route.server.ts` (and `src/instrumentation.ts` likewise), so that the static build can leave them out; a build with a server finds them through `pageExtensions` in `next.config.ts`. One test of the server path pinned the list of page folders and now knows `engine-check`.

## 7. Found on the way

| Finding | What was done |
| --- | --- |
| **The `.gitignore` rule `tools/` also ignored `src/lib/tools/` and `src/app/tools/`.** Four source files - the tool registry, its types, the option validation and the page of all tools - were in no commit. **The tag `v1-server` and the archive `paperloom-v1-server.zip` do not contain them (nor a fifth, `src/lib/tools/api-reference.ts`, which phase 1 removed) and cannot be built as they are.** The hand-over folder was copied from the working files and has always been complete, which is why the fresh-installation runs passed | The rule is now `/tools/`, and the four files are part of the repository from this commit on. **The tag and the archive were not touched**, as instructed. Two of the five missing files are unchanged since before the tag (`registry.ts`, `src/app/tools/page.tsx`); `types.ts` and `validate.ts` were edited by phase 1, and `api-reference.ts` was deleted by it - their state at the tag is not in the working folder any more. A decision is needed: section 8 |
| **The same ignore rule kept classes out of the style sheet.** Tailwind does not read files that `.gitignore` names, so what only `src/app/tools/page.tsx` uses was missing: since the first version, the page of all tools had no space between its groups | Fixed with the rule. `docs/screenshots/desktop-tools.png` and `tablet-tools.png` are replaced; of the other 22 screenshots that the browser test and that folder share, 20 are unchanged pixel for pixel, and two differ in a hand-drawn signature and in a strip two pixels wide. A test now fails if a source file matches an ignore rule (`tests/api/unit.test.ts`); tried with the old rule, it names the four files |
| The style sheet held nine rules that no page uses, made from words in files outside `src/` - the log lines of build scripts, a test, the HTML templates of the server's engine: Tailwind read every text file of the project | It reads `src/` only (`src/app/globals.css`). The nine rules are gone and no other rule changed; the browser test and everything on this page ran with that style sheet |
| A build handed back a style sheet from before the correction of `.gitignore`: the cache that Next.js keeps between builds does not know that a style sheet depends on that file | `next build` starts from the sources every time (`next.config.ts`); `npm run dev` keeps its cache |
| The static build works in `.next`, where the build with a server lives - not apart from it, as its configuration said. After `npm run build:static`, `npm start` would have served a site without its routes | `server.mjs` refuses to start on the working files of a static build and names the remedy, `npm run build`; the build script says so as well. No test result was affected: the HTTP tests build first, and the browser test ran directly after them every time |
| The tests without a browser needed a Rust toolchain, and their sample files came out different on every computer, so `npm test` could not have passed on a fresh copy of the source | The reference - 23 sample files and the native engine's results - is committed (`tests/engine/reference/`, 22 MB), compared with its checksums before use, and marked as binary for git. On a fresh clone with no Rust toolchain in reach, `npm run test:local` passes 80 of 80 |
| `npm run <script> -- <arguments>` loses the arguments in Windows PowerShell: a run meant for Firefox ran the default browsers instead, without a word | The documents and the script headers call scripts that take arguments with `node` |
| Memory was 3.0 times the input, and a task with several files kept all its results | Fixed in the engine (section 5.4, findings 1 and 5) |
| Pictures stored without compression were written as they were: a protected scan came out 157 times the size today's engine makes it | Fixed: such streams are compressed when a file is read, as today's engine does when it writes one (sections 5.4 and 5.8). A document's metadata is left uncompressed, as archival PDF requires |
| Merged text documents are about 1.3 times the size of today's results | **Open, for step 2b**: objects that occur more than once are not merged yet (section 5.8) |
| Protect takes 3.0 to 3.7 times the input as memory where the allocator counts 2.0 | **Open, for step 2b**: holes left by replacing streams (section 5.4, finding 2) |
| The built modules contained the folders of the build computer, user name included, in 42 places | The build replaces them by neutral names and fails if a module contains the home folder |
| The core was 0.350 MB at full optimisation, above its limit | Built for size, with full optimisation where the time goes (section 5.2) |
| The static export refuses a route that has no page; with no local tool, `/[tool]` has none | The route gives one page that says what this build is (`/verification-build`). It disappears with the first local tool |
| `webrtc 'block'` made Chromium print an error on every page | Left out (plan, section 14) |
| The header of the static build linked to three tool pages that are not in the build | The header's links follow the registry; the verification now checks every link of every page |
| The worker is started as a classic script of the site, not as a module and not from the page's own data | Nothing to fix; it decides where the worker's policy comes from (section 5.6) |
| In Chromium 159 a crashed tab cannot be opened again through the test's page object | The test asks the tab itself. A matter of the test, not of the product |
| Brave changes what it reports about the device from run to run | Recorded (section 3.1) |

## 8. Decisions asked for

1. **The first version's tag and archive.** They are incomplete (section 7, first row) and I did not alter them. Options: (a) leave them, with this note; (b) add a second archive next to the first, built from the tag plus the missing files, clearly named - for `types.ts`, `validate.ts` and `api-reference.ts` this needs their state of 1 December, which the version history or the recycle bin of the OneDrive folder may still hold; (c) do nothing more, because the complete source of that state is not needed. Say which.
2. **Room in the core.** With 4 of 16 tools the core is at 99 % of its target. The PDF library always carries a decoder for Brotli-compressed streams, a filter of a recent PDF extension; it is 49 kB of the 297 kB. Proposal for step 2b: make that decoder a module of its own, fetched when a file names the filter - no loss of function, and room for the other 12 tools. The alternative is to accept a core of about 0.35 MB, which the plan rules out.
3. **Step 2b.** On the desktop the gate has passed. Per the decision of 2 December, step 2b may start with phones, Safari and the real host open; it is built so that those checks can still change the thresholds, the pool caps and the minimum browser versions without changing the tools.

## 9. Checking the real host

The deferred check of HTTPS and of the headers as a host sends them needs nothing but the folder `out/` that `npm run check:prepare` and `npm run build:static` make:

1. Put `out/` on the host as it is. It contains `_headers` (Cloudflare Pages, Netlify) and `vercel.json` (Vercel). This build includes the sample files of the check (22 MB); a build for visitors will not. The build that went through the browsers on 2 December is in the hand-over folder as `paperloom-static-step-2a.zip` (317 files, 12.2 MB); what is inside the archive is what goes on the host.
2. Open `https://<the site>/engine-check?auto=1&heavy=1`, wait for "All checks passed", press **Save the report** and add the file to `docs/verification/phase-2a/`.
3. In the report, look at: "Secure context" (must be true), the policy and lock-down checks, and under "Nothing is fetched before it is needed" the **bytes over the network** for the core - that is what a visitor downloads.
4. With any HTTP client, look at the response headers of `/engine-check` and of a script under `/_next/static/chunks/`: `Content-Security-Policy`, `Connection-Allowlist`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`; and that `/engine/*.wasm` is sent as `application/wasm`.

The same address on a phone is the deferred phone check.

## 10. Repeating it

```
npm run test:local                      # tests without a browser; needs nothing but Node
npm run check:prepare                   # copies the reference files to public/check-samples, for the check page
npm run build:static                    # out/
npm run serve:static                    # http://localhost:4173/engine-check
npm run verify:desktop                  # Chrome, Edge and Brave
node scripts/verify-desktop.mjs --browsers firefox --firefox <path to firefox.exe>
node scripts/verify-desktop.mjs --browsers webkit --playwright <folder that holds node_modules/playwright-core>
node scripts/measure-engine-memory.mjs
node scripts/experiments/connection-allowlist.mjs
node scripts/experiments/tampered-engine.mjs
npm run build                           # afterwards: puts the build with a server back into .next
npm run build:engine                    # only after a change in local-engine/ (Rust, wasm-bindgen 0.2.130) ...
npm run check:reference                 # ... and then the reference of the native engine again
```

## 11. Files of this verification

| File | Content |
| --- | --- |
| `docs/verification/phase-2a/chrome.json`, `edge.json`, `brave.json`, `firefox.json`, `webkit.json` | The full report of each browser: version, computer, every step of the run, every check and measurement of the page, the three records, the memory and interruption checks |
| `docs/verification/phase-2a/chrome.png` and the four others | The top of the check page when it had finished |
| `docs/verification/phase-2a/summary.json` | One line per browser |
| `docs/verification/phase-2a/engine-memory-node.json` | The memory measurements in Node |
| `docs/verification/phase-2a/connection-allowlist.json` | The experiment of section 5.6 |
| `docs/verification/phase-2a/result-sizes.json` | The comparison of section 5.8 |
| `docs/verification/phase-2a/rust-dependencies.json`, `rust-advisories.json` | Packages and licences; the vulnerability check |
| `tests/engine/reference/manifest.json`, `tests/engine/reference/files/` | The reference: the sample files of section 3.2 and what the native engine makes of the cases of section 3.3 |
