# Deployment and configuration

This document covers installing Paperloom on a server, every environment variable, the limits, the database and its migrations, and what to watch in operation.

> It describes the server-side installation that exists until phase 5 of `docs/08-local-processing-plan.md`, after which the site is static files only. There are no accounts, plans or payments to configure (removed in phase 1).
>
> The static site of the later phases can already be built (`npm run build:static`, section 8). Today it holds no tool and exists to verify the local engine; it is not a replacement for the installation described here.

## 1. What runs

| Process | Started with | Role |
| --- | --- | --- |
| Web server | `npm start` (`node server.mjs`) | pages, API, uploads, downloads; processes tasks itself when `QUEUE_MODE=inline` |
| Worker (optional) | `npm run worker` | processes tasks when `QUEUE_MODE=external`; start as many as needed |
| Engine | started per task by the web server or a worker | one short-lived Python process per task, with a time limit |

All processes share one data folder (`DATA_DIR`): the SQLite database and the temporary files. They must run on the same machine or on a shared volume that supports file locking.

## 2. Install on a Linux server

```bash
# system packages (Debian 13 / Ubuntu 24.04)
sudo apt install nodejs npm python3 python3-venv \
     libreoffice-writer libreoffice-calc libreoffice-impress ghostscript chromium tesseract-ocr-eng \
     fonts-liberation2 fonts-dejavu-core fonts-noto-core fonts-noto-cjk

# a dedicated, unprivileged user
sudo useradd --system --create-home --shell /usr/sbin/nologin paperloom
sudo -u paperloom -H bash
cd ~ && git clone <your repository> app && cd app

npm ci
npm run setup:engine
cp .env.example .env            # set APP_URL, APP_SECRET, TRUST_PROXY=true, ...
npm run build
npm start                       # or the systemd unit below
```

Node.js must be version 22.13 or newer; use the NodeSource packages or `nvm` when the distribution ships an older one. `npm ci` compiles nothing: install scripts of packages are switched off in `.npmrc`, and the database driver brings ready-made binaries. Fonts matter: Office documents are rendered with the fonts installed on the server, so install the families your users' documents use.

`/etc/systemd/system/paperloom.service`:

```ini
[Unit]
Description=Paperloom PDF toolkit
After=network.target

[Service]
User=paperloom
WorkingDirectory=/home/paperloom/app
EnvironmentFile=/home/paperloom/app/.env
Environment=NODE_ENV=production
ExecStart=/usr/bin/node server.mjs
Restart=on-failure
# Converters handle untrusted documents: confine the service.
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
MemoryMax=4G

[Install]
WantedBy=multi-user.target
```

The service needs to write to `data/`, to the temp folder (private to the service with `PrivateTmp`) and to the user's cache folder (font cache of LibreOffice and Chromium). Everything else can be read-only.

### HTTPS and the reverse proxy

Paperloom speaks plain HTTP and is meant to sit behind a reverse proxy that terminates TLS. Set `APP_URL` to the public `https://` address (session cookies are then marked `Secure`) and `TRUST_PROXY=true`.

```nginx
server {
    listen 443 ssl http2;
    server_name pdf.example.com;
    ssl_certificate     /etc/letsencrypt/live/pdf.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/pdf.example.com/privkey.pem;

    client_max_body_size 1100m;        # at least MAX_FILE_MB
    proxy_request_buffering off;       # stream uploads straight to the application
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

How client addresses are determined (rate limits depend on it):

- `TRUST_PROXY=false` (default): `server.mjs` replaces `X-Forwarded-For` with the address of the connecting socket. Whatever a client sends in that header is ignored.
- `TRUST_PROXY=true`: the socket address (your proxy) is appended to the chain, and the client is the entry written by the outermost of `TRUSTED_PROXY_HOPS` proxies. Entries further left, which a client can forge, are ignored. Behind a CDN plus nginx, set `TRUSTED_PROXY_HOPS=2`.

Always start the server with `npm start`. Plain `next start` works but does not rewrite the header, so clients could evade the limits by forging it.

### On a local network without HTTPS

`npm start` listens on all network interfaces, so other devices on the same network can open `http://<this computer's address>:3000` (the firewall has to allow it). Uploads and every tool work this way; the browser test opens the site through a second, non-local name over plain HTTP to check exactly that. Two things differ from an HTTPS deployment:

- Browsers do not treat such an address as secure. Files, PDF passwords and the visitor cookie cross the network unencrypted, so keep this to a network you trust.
- The browser console notes that the `Cross-Origin-Opener-Policy` header is ignored on such an address. It does not affect the tools.

The development server (`npm run dev`) additionally needs to know which other hosts may use its hot-reload connection; see `DEV_ALLOWED_ORIGINS` below.

## 3. Docker

```bash
cp .env.example .env            # set APP_URL and APP_SECRET at least
docker compose up -d --build
```

The image (see `Dockerfile`) contains Node.js 22, Python, LibreOffice, Ghostscript, Chromium, English OCR data and common fonts. Data lives in the `paperloom-data` volume mounted at `/data`. Values that are compiled into the pages (`NEXT_PUBLIC_*`, `FILE_RETENTION_MINUTES`) are build arguments; `docker-compose.yml` passes them from `.env`.

Separate workers: `QUEUE_MODE=external docker compose --profile workers up -d --build --scale worker=2`.

Inside the container Chromium runs with `CHROME_NO_SANDBOX=true`, because its own sandbox needs privileges that containers do not grant by default. The container is then the isolation boundary: keep `no-new-privileges` and the dropped capabilities from the compose file, and do not run it privileged.

> The Docker files were written for this release but could not be built on the development machine (no Docker daemon available). Treat the first build as a test: `docker compose build`, then `GET /api/health` should report all four converters.

## 4. Environment variables

Set them in `.env` (production), `.env.local` (development) or the process environment. Variables that are already set in the environment win over the files.

### Site

| Variable | Default | Meaning |
| --- | --- | --- |
| `APP_URL` | `http://localhost:3000` | Public address without a trailing slash. Used by the same-origin check. `https://` marks the visitor cookie `Secure`. |
| `APP_SECRET` | none; **required in production** | At least 32 random characters. Derives the key that encrypts passwords waiting in the queue. Changing it only affects tasks that are queued at that moment. |
| `HOST` | `0.0.0.0` | Address the server listens on. |
| `PORT` | `3000` | Port the server listens on. |
| `NEXT_PUBLIC_APP_NAME` | `Paperloom` | Product name. Build-time. |
| `NEXT_PUBLIC_OPERATOR_NAME`, `NEXT_PUBLIC_CONTACT_EMAIL` | empty | Operator shown on the privacy policy and the terms. Until both are set, those pages say that the notice is incomplete. Build-time. |
| `PAPERLOOM_ROOT` | current directory | Project folder, when the server is started from somewhere else. |
| `DEV_ALLOWED_ORIGINS` | empty | Development only. Further host names whose pages may use the development server's hot reload, comma-separated (for example a tunnel domain). The computer's own network addresses and name are allowed automatically, so that a phone on the same network can open `http://<address>:3000`. Without this, Next.js refuses the hot-reload connection and such a page loads but never becomes interactive. |

### Storage and retention

| Variable | Default | Meaning |
| --- | --- | --- |
| `DATA_DIR` | `data` | Database and temporary files. Relative paths are resolved from the project folder. |
| `DATABASE_PATH` | `<DATA_DIR>/paperloom.db` | SQLite database file. |
| `FILE_RETENTION_MINUTES` | `120` | Uploads and results are deleted this long after they were created. Also build-time, for the texts on static pages: rebuild after changing it. |
| `JANITOR_INTERVAL_SECONDS` | `60` | How often expired files are removed. |

### Processing

| Variable | Default | Meaning |
| --- | --- | --- |
| `QUEUE_MODE` | `inline` | `inline`: the web server processes tasks. `external`: tasks wait for `npm run worker` processes. |
| `WORKER_CONCURRENCY` | `2` | Tasks processed at once per web server (inline) or per worker. Each task uses one CPU core and up to a few hundred MB of memory; Office and HTML conversions more. |
| `JOB_TIMEOUT_SECONDS` | `600` | A task that runs longer is stopped and reported as `TIMEOUT`. |
| `UPLOAD_TIMEOUT_MINUTES` | `60` | Time allowed for one upload request. |
| `PYTHON_PATH` | `engine/.venv` | Python interpreter of the engine. |
| `SOFFICE_PATH`, `GHOSTSCRIPT_PATH`, `CHROME_PATH` | auto-detected | Converters. Detection looks in `tools/`, on the `PATH` and in the usual install locations. |
| `TESSDATA_PREFIX` | auto-detected | Folder with `*.traineddata` files for OCR. Add languages by placing more files there. |
| `CHROME_NO_SANDBOX` | `false` | Start Chromium without its sandbox. Only for containers that provide the isolation themselves. |

### Network and limits

| Variable | Default | Meaning |
| --- | --- | --- |
| `TRUST_PROXY` | `false` | Take client addresses from `X-Forwarded-For` as written by your reverse proxy. |
| `TRUSTED_PROXY_HOPS` | `1` | Number of reverse proxies in front of the server. |
| `RATE_LIMIT_UPLOADS_PER_MINUTE` | `120` | Uploads per client address. |
| `RATE_LIMIT_JOBS_PER_MINUTE` | `30` | Task starts and inspections per client address. |
| `RATE_LIMIT_API_PER_MINUTE` | `600` | All requests to the site's `/api` routes per client address. |
| `MAX_FILE_MB` | `1000` | Largest single upload, in megabytes. |
| `MAX_OFFICE_FILE_MB` | `200` | Largest upload for Office and HTML conversions, which cost more to process. |
| `MAX_FILES_PER_TASK` | `200` | Files accepted by tools that combine their inputs (merge, images to PDF, organize). |
| `MAX_BATCH_FILES` | `50` | Files accepted by tools that process each file on its own. |

Rate limits are counted in the memory of each web server process; client addresses are not written to the database. With several web servers, also limit at the proxy.

## 5. Limits

The same limits apply to every visitor (file `src/lib/limits.ts`, changed with the `MAX_*` variables above):

| | Default |
| --- | --- |
| Largest file | 1 GB |
| Office and HTML conversions | 200 MB |
| Files per task (merge, images to PDF, organize) | 200 |
| Batch (files processed at once by tools that handle each file on its own) | 50 |

There is no daily quota and no tool is reserved. The limits are enforced on the server while a file is streamed in; the tool pages and the error messages are written from the configured values. Abuse is held back by the rate limits, by `WORKER_CONCURRENCY` and by `JOB_TIMEOUT_SECONDS`.

## 6. Database

SQLite in WAL mode, accessed through `better-sqlite3`. The schema is the result of the files in `db/migrations`:

| Table | Content |
| --- | --- |
| `uploads` | uploaded files: the browser that owns them, original name, detected kind, size, expiry |
| `jobs` | tasks: the browser that owns them, tool, options, status, progress, result, expiry; this is also the queue |
| `schema_migrations` | applied migrations |

Nothing in it identifies a person: the owner is a random visitor identifier, and client addresses are not stored. The record of a task is deleted one day after its files. Indexes cover the queue (`status, created_at`) and the expiry sweeps.

`002_remove_accounts.sql` upgrades a database from the version that had accounts: it drops the account, session, API-key, team and billing tables, keeps the uploads and tasks of anonymous visitors, and marks what belonged to accounts as expired so that the janitor deletes those files on its next round.

**Migrations.** Files in `db/migrations` named `NNN_description.sql` are applied in order, each in a transaction, when the server or a worker starts. `npm run db:migrate` applies pending ones and lists what is applied. To change the schema, add the next numbered file; never edit one that has been released.

**Backups.** None are needed: the database holds only the queue and short-lived task records, and `data/storage` holds only temporary files.

## 7. Operations

- **Health**: `GET /api/health` returns `status`, the queue length and the converters found. Use it for monitoring and load-balancer checks.
- **Logs**: standard output. `[queue]` lines record every task with its duration, `[engine]` lines carry converter warnings (for example why LibreOffice failed on a file), `[janitor]` lines report deletion problems.
- **Disk**: at most roughly (uploads + results) of `FILE_RETENTION_MINUTES` worth of traffic. LibreOffice and Chromium profiles are created as `paperloom-*` folders in the system temp folder and removed when the task that needed them ends; leftovers of killed tasks are swept automatically.
- **Restart**: tasks that were running when the server stopped are marked `INTERRUPTED` on the next start; queued tasks are kept and processed.
- **Updates**: `git pull && npm ci && npm run setup:engine && npm run build`, then restart. Keep LibreOffice, Ghostscript and Chromium patched: they parse untrusted files.

### Security checklist

- [ ] HTTPS at the proxy, `APP_URL` starting with `https://`
- [ ] A long random `APP_SECRET`
- [ ] `TRUST_PROXY` and `TRUSTED_PROXY_HOPS` matching the real proxy chain
- [ ] The service runs as an unprivileged user and can write only to `DATA_DIR` and the temp folder
- [ ] Outbound traffic from the server to private address ranges is blocked at the network level. HTML to PDF refuses private and local addresses itself, but a hostile DNS server can answer the check and the browser differently (DNS rebinding); a firewall rule closes that gap.
- [ ] Memory and CPU limits for the service (systemd `MemoryMax`, container limits)
- [ ] `DATA_DIR` on an encrypted volume if stored files must be protected at rest
- [ ] Operator name and contact address set (`NEXT_PUBLIC_OPERATOR_NAME`, `NEXT_PUBLIC_CONTACT_EMAIL`), privacy policy and terms reviewed for your jurisdiction

### Scaling

One machine with `QUEUE_MODE=external` and several workers handles a substantial load: the web server only streams files and answers status requests. The limits of this design are the single SQLite file and the local file store; both must be on one machine or a shared volume. Moving to PostgreSQL, a shared rate limiter and object storage is the path beyond that and is not implemented (see `docs/06-features-and-limitations.md`).

## 8. The static build

`npm run build:static` writes a site of plain files to `out/`. It needs no server, no database and no Python: any static host can serve it. It contains only the tools that process files in the browser - 42 of the 43 since step 4b of phase 4 (`docs/06-features-and-limitations.md`) - in 50 page files: the homepage, the list of tools, the 42 tool pages, privacy, security, terms, the engine check (`/engine-check`), and the not-found page in two files. No page of this build offers a tool that needs a server or speaks of one, and since step 3c no part of a local tool needs one: recognising the text of scanned pages in PDF to TXT and the eraser of Edit PDF work on the device like the rest.

`APP_URL` is not needed for this build. Set it to the address the site will have - `APP_URL=https://pdf.example.org npm run build:static` - if the pages are to name their canonical address; without it they name none. An address of the build computer is refused.

What the build does besides exporting the pages (`scripts/harden-static.ts`):

| | |
| --- | --- |
| A policy in every page | A `Content-Security-Policy` in a `<meta>` element with the checksum of each inline script of that page: nothing by default, scripts and styles of the site only, no inline script, no code from text, no connection to another origin. One page differs in one point: `/html-to-pdf` shows a visitor's own document in a frame, and allows the styles and the fonts that are written into such a document - which the document's own policy then narrows to nothing from anywhere (`docs/19-phase-4b-verification.md`, section 6) |
| The lock-down | The first script of every page removes the interfaces the site does not use and limits `fetch` to GET requests for the site's own files (`src/engine/lockdown.ts`) |
| `out/_headers` | Response headers for Cloudflare Pages and Netlify: the policy for every file (workers take theirs from here; since step 4b it allows styles written into a document and fonts written into one as `data:`, which every page but the one above forbids again for itself - one header goes with every file, and what holds on a page is what both allow), `Connection-Allowlist`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`, and long cache times for files that carry their content in their name |
| `out/vercel.json` | The same headers for Vercel, with addresses that need no `.html` |
| `out/build-report.json` | What the build checked and found |

The build fails if a tool that needs a server would be in it, if a page offers something only a server could do, if a page asks for an engine file before a task needs it, if an engine file, a font file or a file of one of the two helpers is not the one of its manifest or a module is above its size limit, if the licences of the fonts, of the packages in the engine modules or of the helpers are missing, or if the built files contain an address of another origin that is not a known piece of text.

What `out/engine/` holds, and when a browser fetches it:

| File | Size, compressed at the highest Brotli setting | Fetched |
| --- | ---: | --- |
| `core-<checksum>.wasm` | 0.299 MB | by the first task of a tool that neither puts something on pages nor has to see them: the 16 tools of phase 2, and Crop PDF by frame or fixed margins |
| `edit-<checksum>.wasm` | 0.358 MB (1.1 MB as it is) | instead of the core, by the first task of a tool that puts something on pages: the editor and its seven tools, Fill PDF forms, Flatten PDF, TXT to PDF. It holds the core |
| `render-<checksum>.wasm` | 1.59 MB (5.7 MB as it is) | instead of either, by the first task that has to see the pages: PDF to JPG, PDF to PNG, PDF to TXT, PDF to HTML, PDF to PowerPoint, Crop PDF with automatic margins, a mark that follows the lines of the text or a phrase that is looked for, Flatten PDF when it turns pages into pictures, Compress PDF, Optimize PDF, Compare PDF, Redact PDF and the eraser of an editor. It holds the core and the tools of the module above |
| `sign-<checksum>.wasm` | 0.457 MB (1.5 MB as it is) | instead of the others, by a task of Sign PDF that brings a certificate. It holds the core, the tools that put something on pages, and what a digital signature takes |
| `images-<checksum>.wasm` | 0.252 MB | by the first picture that is not a JPEG |
| `fonts-<checksum>.wasm` | 0.060 MB | by the first text outside the Latin alphabet, with one of the font files |
| `brotli-<checksum>.wasm` | 0.059 MB | by the first file whose streams are compressed with Brotli |
| `saslprep-<checksum>.wasm` | 0.064 MB | by the first password beyond plain letters, digits and signs |
| `NotoSans-*-<checksum>.ttf` (four styles) | 0.19 MB each | by text in Greek or Cyrillic, in the style that is asked for |
| `DroidSansFallback-<checksum>.ttf` | 1.32 MB | by text in Chinese, Japanese or Korean |
| `qpdf-<checksum>.wasm` | 0.355 MB (1.3 MB as it is) | by the first file of Linearize PDF - a task of that tool fetches nothing else -, and by the first file that Optimize PDF is to arrange for fast web view. qpdf, a program from other authors |
| `tesseract-<checksum>.wasm`, `tesseract-plain-<checksum>.wasm` | 0.569 and 0.564 MB (1.8 MB each as they are) | one of the two, by the first page without text of its own when PDF to TXT is asked to recognise text: the first in a browser that has the SIMD instructions of WebAssembly, the second in one that has not. Tesseract, a program from other authors |
| `tesseract-eng-<checksum>.traineddata` | 1.63 MB (4.11 MB as it is) | together with it: what Tesseract has learned about English, the one language of this build ("A language for the text recognition", below) |
| `office-<checksum>.bin` | 12.78 MB as it is - it is compressed inside (46.2 MB unpacked) | by the first document that Word to PDF, Excel to PDF or PowerPoint to PDF converts. The converter and the typesetter of other authors |
| `office-fonts-<checksum>.bin` | 2.96 MB as it is (7.4 MB unpacked) | together with it: the twenty fonts the converter sets text in |
| `manifest.json`, `FONT-LICENSES.txt`, `THIRD-PARTY-LICENSES.txt`, `HELPER-LICENSES.txt`, `OFFICE-LICENSES.txt` | | never by a page; the terms page links to the licence files |

Things a host has to do right, none of which has been checked on a real host yet (`docs/11-phase-2b-verification.md`, section 10; `docs/13-phase-3a-verification.md`, section 11; `docs/14-phase-3b-verification.md`, section 11; `docs/15-phase-3c-verification.md`, section 11; `docs/19-phase-4b-verification.md`, section 12):

- Send the headers. On a host that cannot (plain file storage), pages still carry their own policy, but the engine's worker is then protected by the lock-down alone. HTML to PDF does not depend on them: the document in its frame carries its own policy.
- Label `.wasm` files as `application/wasm`. Without it the engine still loads, more slowly.
- Serve `.ttf` files. Their label does not matter: the worker reads them as bytes and compares them with their checksum.
- Compress, `.wasm` and `.ttf` included. The core module is 0.299 MB at the highest Brotli setting; the test server, which compresses while it serves as hosts do (Brotli setting 9), sends 0.333 MB. For the module of the tools that put something on pages the two figures are 0.358 and 0.403 MB, for the module that draws pages 1.59 and 1.80 MB - and 5.7 MB from a host that does not compress `.wasm` files, or leaves large files as they are. The font files are 0.46 MB each and 3.56 MB as they are; a host that compresses them sends 0.19 MB and 1.32 MB.
- **Compress the language data of the text recognition, `.traineddata`.** It is 4.11 MB as it is and 1.63 MB compressed, and it is the largest file a visitor can be made to fetch. Hosts decide what they compress by the kind of a file, and this ending has no kind that a host knows: the test server of this project sends it whole, and so will a host that is not told otherwise. Where the host lets a file be given a content type that it compresses, give it one - the worker reads the file as bytes and compares it with its checksum, so its label does not matter. Where it does not, the file can be shipped compressed and unpacked in the worker; that is not built (`docs/15-phase-3c-verification.md`, section 11). The tool tells a visitor that it fetches "a few megabytes" the first time, which is true either way.
- **Serve the two `.bin` files of the Office module as they are.** Each holds its parts compressed already - compressing them again gains nothing, and a host need not know the ending. Their label does not matter: the worker reads them as bytes and compares them with their checksum. The larger one is 12.78 MB: within the 25 MiB a file may have on Cloudflare Pages, the smallest limit of the three hosts that are thought of.
- Serve `/tools` for `tools.html`. Cloudflare Pages and Netlify do; `vercel.json` asks Vercel to.
- `Connection-Allowlist: (response-origin)` makes Chromium 152 and later refuse every connection to another origin, links included. The site has no such link. If one is ever added, it has to be allowed in that header (`scripts/harden-static.ts`).

Two things to know when building:

- **Both builds work in `.next`.** Next.js keeps the working files of an export there and only writes the finished site to `out/`. After `npm run build:static`, `.next` holds no server any more: run `npm run build` again before `npm start`. `server.mjs` refuses to start on the working files of a static build and says so.
- **Every build starts from the sources.** The cache that Next.js keeps between builds is switched off for `next build` (`next.config.ts`): it once handed back a style sheet from before a correction to `.gitignore`. A build takes some seconds longer for it; `npm run dev` keeps its cache.

To look at the build locally with the same headers: `npm run serve:static`, then http://localhost:4173.

The sample files of the engine check (23 MB) are part of a build only while `public/check-samples/` exists. `npm run check:prepare` creates that folder from `tests/engine/reference/`; it is needed for a build that is to be verified, as in steps 2a, 2b, 3a, 3b and 3c and in the step after them. A build for visitors does not need the samples: delete `public/check-samples/` before making one.

### A language for the text recognition

The first version reads English and nothing else, and the switch of PDF to TXT says so (decided on 4 December 2026: `docs/16-two-faults-closed.md`, section 4). The languages are a list of the build. A language is added to that list with a file and one entry; the engine is not built for it, and its modules stay the files they are.

1. **Fetch the language data.** `pwsh scripts/setup-tools.ps1 -Tools tessdata -OcrLanguages deu` writes `tools/tessdata/deu.traineddata`: the file of [tessdata_fast](https://github.com/tesseract-ocr/tessdata_fast), the kind the English data is, under the Apache License 2.0. The codes are Tesseract's - `deu`, `fra`, `spa`, `ita`, `hin`.
2. **Add one entry** to `HELPER_FILES` in `scripts/engine-helpers.mjs`, after the entry of English. The first entry with a `language` is the language of a task that names none.

   ```js
   {
     name: "tesseract-deu",
     extension: "traineddata",
     source: "tools/tessdata/deu.traineddata",
     // PowerShell: (Get-FileHash tools\tessdata\deu.traineddata -Algorithm SHA256).Hash.ToLower()
     sha256: "19d219bbb6672c869d20a9636c6816a81eb9a71796cb93ebe0cb1530e2cdb22d",
     what: "what Tesseract has learned about German text (tessdata_fast)",
     language: { code: "deu", name: "German" },
   },
   ```

3. **`npm run build:helpers`.** It copies the file to `public/engine/` under a name that carries its checksum and records it in `public/engine/manifest.json` and `src/engine/generated/manifest.ts`. It needs Node and nothing else: no Rust, and not the files the other languages were once copied from.
4. **Name the file** in `public/engine/HELPER-LICENSES.txt`, where the English data is named, and tell the two tests that hold the decision of the first version: `tests/engine/registry.test.ts` ("text recognition reads the languages of the build") and the sentence the browser test looks for in `tests/ui/smoke.mjs` ("reads English only").
5. `npm run test:local`, `npm run build:static`, and commit: the new file in `public/engine/`, the two manifest files, the entry.

What follows by itself: the switch says "It reads the language you choose", and a choice "Language of the scanned pages" stands below it once it is on; a task fetches the data of the language it reads in, and of no other; a task that asks for a language the build has no data for is refused before anything is fetched; the checks of the static build, the engine check and the desktop verification take the files from the manifest.

What is to be looked at with a new language:

- **Size.** A visitor fetches the data of a language once: German is 1.53 MB as it is and 0.75 MB compressed, English 4.11 and 1.63 MB - where the host compresses `.traineddata` (above).
- **Memory.** The estimate for a scanned page (`src/engine/limits.ts`) was measured with the English data. Languages with far larger data - Chinese, Japanese - are to be measured before they are shipped (`node scripts/measure-engine-memory.mjs`).
- **One language for a task.** Tesseract can read a page in two languages at once; the tool does not offer that.

Done once with German, in a copy of the project that was deleted afterwards - without Rust on the computer and without the English file the data was copied from: five lines of German with umlauts were read exactly, in Node and in Chrome, where the same page read as English gave none of them; the English data was not fetched for the German task; and the seven modules were the same files before and after. The record is `docs/verification/two-faults-closed/second-language-check.json`.
