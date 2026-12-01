# Phase log

What was done in each phase of the brief, which files it produced, how it was tested, and what was found and fixed. Test numbers are in `docs/05-testing.md`.

## Phase 1 — Reference research and feature inventory

- Studied the reference product: site structure, navigation, tool pages, upload and result flows, pricing, account area, responsive behaviour, and each tool's inputs, options and outputs.
- Result: `docs/01-reference-analysis.md` with the inventory of 46 tools in six categories and the interaction patterns to reproduce (not the code, texts or artwork).
- Open issues after the phase: none; the inventory became the tool registry.

## Phase 2 — Codebase analysis and architecture

- The workspace was empty, so the recommended stack was adopted: Next.js, React, TypeScript, Tailwind CSS, with a Python processing engine.
- Libraries were evaluated per operation instead of assuming one could do everything: PyMuPDF for page work, rendering, redaction and extraction; pikepdf (qpdf) for encryption, permissions, linearization and repair; pdf2docx, python-docx, python-pptx, openpyxl for Office formats; LibreOffice for Office to PDF; Ghostscript for PDF/A; Chromium for HTML; pyHanko for signatures; PDF.js for previews. pdf-lib and Poppler were considered and not adopted (reasons in `docs/02-architecture.md`).
- Files: `docs/02-architecture.md`, `package.json`, `tsconfig.json`, `next.config.ts`, `db/migrations/001_initial.sql`, `engine/requirements.txt`, `scripts/setup-engine.mjs`, `scripts/setup-tools.ps1`.

## Phase 3 — Design system and homepage

- Own brand ("Paperloom"), indigo-violet palette, one accent colour per tool category, Inter typeface, Lucide icons.
- Files: `src/app/globals.css`, `src/app/layout.tsx`, `src/app/page.tsx`, `src/app/tools/page.tsx`, `src/components/{ui,button-class,logo,site-header,site-footer,tool-card,tool-icon,faq}.tsx`, `src/components/home/*`.
- Found later by the browser test and fixed: phone header showed desktop links (conflicting utility classes, now merged with `tailwind-merge` in `src/lib/cn.ts`); the phone menu was confined to the header's height (moved out of the blurred header); tool cards widened their grid on phones.

## Phase 4 — Upload, preview and processing infrastructure

- Server: configuration, streaming uploads with size limits, content sniffing, temporary storage, database-backed queue, engine runner with time limit, job creation with validation, downloads (single file or streamed ZIP), retention janitor.
- Client: upload manager with progress, remove, replace and retry; PDF.js documents and thumbnails; file list and page grid with drag and drop; options form generated from the registry; progress and result panels.
- Files: `src/server/*`, `src/app/api/{uploads,jobs,inspect,health,me,session}/**`, `src/lib/tools/{types,registry,validate}.ts`, `src/components/tool/*`, `src/components/pdf/*`.
- Found and fixed in testing: previews failed in browsers a few versions old (switched to the legacy PDF.js build) and were blocked by the Content-Security-Policy (`blob:` added to `connect-src`); files uploaded in parallel by a new visitor got different owners (new `POST /api/session`, awaited before the first upload); typing a page range by hand was overwritten while typing; very fast typing aborted React with "Maximum update depth exceeded" (the workspace now receives view updates as transitions); dialogs took the focus away from their own input fields.
- Found and fixed when dropping files got its own browser check: files dropped on the upload box were added twice, because the box and the page-wide handler both took them (the box now only shows that it is a target), and the "Drop to add files" overlay was missing before the first file.

## Phase 5 — Core PDF operations

- Merge, split, compress, rotate first; then the rest of Organize and Optimize.
- Files: `engine/pdfengine/{core,qpdfio,organize,optimize}.py`, `engine/tests/{conftest,test_organize,test_optimize}.py`.
- Notable decisions: results of protected inputs are protected again; compression never returns a file that is not smaller; rotated pages are handled in their displayed orientation.
- Found and fixed in testing: compressing an already compressed file was sometimes reported as a success with "0 % smaller". Every save stores a new random file identifier whose written length varies by a byte or two, and any smaller size counted as a saving. A result now counts as smaller only above 64 bytes and 0.1 %; the test feeds the same file back five times.

## Phase 6 — Conversion tools

- To PDF: images, Word, Excel, PowerPoint, HTML, TXT, EPUB. From PDF: JPG, PNG, Word, Excel, PowerPoint, PDF/A, HTML, TXT, with OCR where text is needed.
- Files: `engine/pdfengine/{to_pdf,from_pdf}.py`, `src/server/processors/html-to-pdf.ts`, `src/server/net-guard.ts`, `engine/tests/{test_to_pdf,test_from_pdf}.py`.
- Found and fixed in testing: on Windows, LibreOffice silently failed when its profile sat below a long job path, so every Office conversion fell back to the basic converter (profiles now live on a short temp path, and the reason for a fallback is logged); IPv4-mapped IPv6 addresses written in hexadecimal passed the SSRF check (addresses are now parsed to bytes before classification).
- Improved after measuring batches: every Office file of a task started LibreOffice with a new profile, about 20 seconds each on the development machine. The files of a task now share one profile (still private to the task, still hardened after LibreOffice rewrites it), which brings each further file down to 7 to 9 seconds.

## Phase 7 — Editing, organization and security tools

- Visual editor (text, images, shapes, drawing, markup, notes, eraser, signatures), crop tool, form filling, protect, unlock, sign, redact, compare, permissions.
- Files: `engine/pdfengine/{edit,security,inspection}.py`, `src/components/tool/{editor-view,signature-modal,crop-view,forms-view}.tsx`, `engine/tests/{test_edit,test_security,test_cli_and_robustness}.py`.
- Found and fixed in testing: a drop-down form field accepted values outside its list; form inputs let the previous value shine through.
- Found and fixed when the phone checks were extended to every kind of workspace: the editor and the crop tool measured the available width before the page area existed, so the page was always 720 (crop: 560) pixels wide, twice the width of a phone screen; and the editor's toolbar scrolled sideways, hiding undo, page navigation and zoom on phones and the zoom buttons on desktops. The width is now measured when the page area appears (`src/components/pdf/use-fit-width.ts`) and the toolbar wraps at every size; a browser check asserts that no control lies outside it.
- Found and fixed when the full-size viewer and text restyling got their own browser checks: the font size field clamped every keystroke ("24" became "44") and page number fields could not be emptied and retyped. Both now use `src/components/draft-number-input.tsx`, which keeps the typed text apart from the value.

## Phase 8 — Accounts and dashboard

- Registration, login, logout, password recovery by e-mail, profile, password change, device list, history, account deletion.
- Files: `src/server/{auth,crypto,mail}.ts`, `src/server/db/*`, `src/app/api/{auth,account}/**`, `src/app/{login,register,forgot-password,reset-password,account}/page.tsx`, `src/components/auth/*`, `src/components/account/*`.

## Phase 9 — Plans and usage

- Guest, Free, Pro and Business with configurable limits, daily quotas, queue priority, tool gating, API keys, teams, Stripe checkout, portal and webhook (inactive until configured).
- Files: `src/lib/plans.ts`, `src/server/{plans,billing}.ts`, `src/app/api/billing/**`, `src/app/api/account/{api-keys,team}/**`, `src/app/pricing/page.tsx`, `src/components/pricing-plans.tsx`, `scripts/set-plan.ts`.

## Phase 10 — Testing, hardening, deployment

- Three test suites: engine (pytest), HTTP (every tool and every protection over real servers), browser (headless Chrome at three screen sizes). The suites found the defects listed above; the fixes have tests that fail without them (`docs/05-testing.md`, section 9).
- The hand-over copy was installed from scratch in an empty folder and all suites were run there, without LibreOffice, Ghostscript and OCR data. This found two defects that the development copy could not show: `npm ci` failed because npm compiled the database driver when installing from the lock file (install scripts are now off in `.npmrc`; `npm run dev` and `npm run build` copy the PDF.js files themselves), and words set with ligature glyphs were invisible to search, redaction and text extraction (the engine now expands ligatures wherever it reads text, `SEARCH_FLAGS` and `reading_flags` in `engine/pdfengine/core.py`, and redaction covers the whole glyph, `engine/tests/test_ligatures.py`).
- Reported from use after the hand-over: the development server could not be used from a phone. Opened through the computer's network address, pages loaded but stayed dead, because Next.js only gives its hot-reload connection to pages on localhost. `next.config.ts` now allows the computer's own addresses and name in development, plus the hosts in `DEV_ALLOWED_ORIGINS`; verified against the running development server (hot-reload connection accepted, menu, upload and merge work). A browser check now also opens the production server through a second, non-local name over plain HTTP, where browsers offer no secure context.
- A review of the brief's checklist against the tests showed two gaps, which were closed: only 12 of the 28 tools that accept several files had a test with more than one file (now all 28, in the engine and over HTTP), and only two tool pages and one workspace were opened at phone size (now all 46 pages, every kind of workspace, and two tasks driven by touch).
- Production entry point `server.mjs` (trustworthy client addresses for rate limits), `Dockerfile`, `docker-compose.yml`, `.env.example`, `eslint.config.mjs`.
- Documentation: `README.md`, `docs/03-api.md` (generated), `docs/04-deployment.md`, `docs/05-testing.md`, `docs/06-features-and-limitations.md`.
- Remaining issues: see "Known limitations" in `docs/06-features-and-limitations.md`.

## Local processing, phase 1 — Accounts out

The first phase of `docs/08-local-processing-plan.md`, approved on 1 December 2026: the product is free, and accounts, plans, pricing, Stripe billing, teams, API keys, the public REST API and history are removed completely. The version before this phase is the git tag `v1-server`.

- **Removed pages and components**: `/login`, `/register`, `/forgot-password`, `/reset-password`, `/account`, `/pricing`, `/api-docs`; `src/components/auth`, `src/components/account`, `src/components/pricing-plans.tsx`. The header no longer shows Pricing, Log in and Sign up; the footer lost its account links; the homepage's closing section and FAQ no longer talk about accounts, plans or an API.
- **Removed routes**: `/api/auth/*`, `/api/account/*`, `/api/billing/*`, `/api/me`, and the task list of `GET /api/jobs`. What is left is what the site's own pages need until the server goes: `/api/session`, `/api/uploads`, `/api/jobs` (start, status, download, delete), `/api/inspect`, `/api/health`.
- **Removed server code**: `src/server/{auth,plans,billing,mail}.ts`, password hashing and token digests in `src/server/crypto.ts`, `src/lib/{plans,safe-next}.ts`, `src/lib/tools/api-reference.ts`, `scripts/{set-plan,generate-api-docs}.ts`, `docs/03-api.md`, and the dependencies `stripe` and `nodemailer`.
- **New, smaller pieces**: `src/server/visitor.ts` (the anonymous visitor cookie, the only identity left), `src/lib/limits.ts` and `src/server/limits.ts` (one set of limits for everyone, configured with `MAX_FILE_MB`, `MAX_OFFICE_FILE_MB`, `MAX_FILES_PER_TASK`, `MAX_BATCH_FILES`), `GET /api/session` (the limits for the interface).
- **Database**: `db/migrations/002_remove_accounts.sql` drops the account, session, password-reset, API-key, team and billing tables, and rebuilds `uploads` and `jobs` without the account column, the queue priority and the client address. An existing database is upgraded in place: anonymous uploads and tasks are kept, and what belonged to accounts is marked as expired so that the janitor deletes the files.
- **Less data kept**: client addresses are no longer written to the database (they were only stored to count a guest's tasks per day); the record of a task is deleted one day after its files instead of two days or, for accounts, ninety; the visitor cookie lasts seven days instead of a year.
- **Behaviour that changed on purpose**: no daily quota, no reserved tools, the queue is first come, first served, the limits are the same for everyone (1 GB per file, 200 MB for Office conversions, 200 files per task, 50 per batch by default), and an `Authorization` header no longer exempts a request from the cross-site check.
- **Removed environment variables**: `ALLOW_REGISTRATION`, `PRO_ONLY_TOOLS`, `PLAN_OVERRIDES`, `HISTORY_RETENTION_DAYS`, `RATE_LIMIT_AUTH_PER_15_MINUTES`, `SMTP_URL`, `MAIL_FROM`, `STRIPE_*`, `BILLING_CURRENCY`.
- **Tests**: the account and billing test files are gone. New tests check that nothing of them is left (pages, routes, links, dependencies, tables), that a database with accounts upgrades correctly, that the limits hold and say nothing about plans, that there is no quota, that the queue keeps arrival order, that a request with an API key is an ordinary visitor, and that the only cookie is `pl_visitor` with a lifetime of seven days. The browser test gained a walk through the interface that asserts the same from the visitor's side.
- **Checked on the running development server**: `npm run dev` upgraded the existing database of the version with accounts in place; 16 checks over HTTP and 3 in a browser through the computer's network address passed (`docs/05-testing.md`, section 11).
- **Found on the way and fixed**: a page opened through a link further down another page appeared scrolled down and glided to its top, a defect older than this phase that the development server's log pointed to; `src/app/layout.tsx` now declares the smooth scrolling to Next.js, and the navigation check of the browser test fails without it. Not a defect of the application, but it stopped the server once during the check: a classic Windows console pauses the program that writes to it while text is selected in its window; `README.md` now says so next to `npm run dev`. After that server was stopped by force and restarted, an open browser tab reloaded itself for 23 minutes; this could not be reproduced or explained and is described in `docs/05-testing.md`, section 11.
- **Fresh installation**: the hand-over files were installed from scratch without the optional converters; type check, lint and all three suites passed there (`docs/05-testing.md`, section 10).
- **Still true until phase 5**: files are uploaded to the server and processed there, and the site's texts say so. PDF to Word, PDF to Excel and PDF to PDF/A, which are not part of version 1 of the local application, stay available on the server path until phase 4.

## Local processing, phase 2 — planned, not started

The plan was reviewed on 2 December 2026. No product code was changed for it.

- **Documents**: `docs/09-phase-2-plan.md` is new and holds the revised plan of phase 2: the exact 16 tools, the capped and adaptive worker pool, the memory safeguards, the network restrictions with their tests, a verification step before the tools are built, and the acceptance criteria. `docs/08-local-processing-plan.md` records the seven clarifications of the review in its section 10 and no longer promises that a memory failure in a worker cannot affect the tab.
- **Checked while planning**: what three Chromium browsers on the development computer report about the device (the same computer is 8 GB in one and 32 GB in the other two, and one reports half the processors; on a plain HTTP network address none reports memory and none offers its own AES), and a static count of the existing engine tests that use only the 16 tools (126 of 331).
- **Kept apart in both documents**: what the prototype measured, what the production engine has shown (nothing yet), and what is only planned.
- **Open**: which phones are available for the checks, how they reach the check page over HTTPS, and a portable Firefox for the tests on the computer.
