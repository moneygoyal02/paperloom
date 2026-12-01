# Deployment and configuration

This document covers installing Paperloom on a server, every environment variable, the database and its migrations, plans and payments, and what to watch in operation.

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

    client_max_body_size 2100m;        # at least the largest plan's file size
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

How client addresses are determined (rate limits and guest quotas depend on it):

- `TRUST_PROXY=false` (default): `server.mjs` replaces `X-Forwarded-For` with the address of the connecting socket. Whatever a client sends in that header is ignored.
- `TRUST_PROXY=true`: the socket address (your proxy) is appended to the chain, and the client is the entry written by the outermost of `TRUSTED_PROXY_HOPS` proxies. Entries further left, which a client can forge, are ignored. Behind a CDN plus nginx, set `TRUSTED_PROXY_HOPS=2`.

Always start the server with `npm start`. Plain `next start` works but does not rewrite the header, so clients could evade the limits by forging it.

### On a local network without HTTPS

`npm start` listens on all network interfaces, so other devices on the same network can open `http://<this computer's address>:3000` (the firewall has to allow it). Uploads, every tool and accounts work this way; the browser test opens the site through a second, non-local name over plain HTTP to check exactly that. Three things differ from an HTTPS deployment:

- Set `APP_URL` to the address people really use, otherwise links in e-mails and the examples of the API reference point to `localhost`.
- Browsers do not treat such an address as secure. Passwords and session cookies cross the network unencrypted, so keep this to a network you trust.
- A few browser features exist only on secure addresses: the "copy" button for a new API key asks to copy by hand, and the browser console notes that the `Cross-Origin-Opener-Policy` header is ignored. Neither affects the tools.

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
| `APP_URL` | `http://localhost:3000` | Public address without a trailing slash. Used in e-mails, payment redirects, the API reference and the same-origin check. `https://` switches on `Secure` cookies. |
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
| `HISTORY_RETENTION_DAYS` | `90` | How long an account's task history is kept. Guest task records are removed two days after their files. |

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
| `RATE_LIMIT_AUTH_PER_15_MINUTES` | `20` | Sign-in, sign-up, password and account changes per client address. In addition, one account accepts 10 login attempts per 15 minutes and 3 reset e-mails per hour. |
| `RATE_LIMIT_API_PER_MINUTE` | `600` | All API requests per client address. |

Rate limits are counted in the memory of each web server process. With several web servers, also limit at the proxy.

### Accounts, plans, e-mail, payments

| Variable | Default | Meaning |
| --- | --- | --- |
| `ALLOW_REGISTRATION` | `true` | `false` stops new sign-ups. |
| `PRO_ONLY_TOOLS` | empty | Comma-separated tool slugs reserved for Pro and Business. |
| `PLAN_OVERRIDES` | empty | JSON that changes plan names, prices and limits (see below). |
| `SMTP_URL` | empty | For password recovery, for example `smtps://user:password@smtp.example.com:465`. Without it, recovery is switched off in production and printed to the console in development. |
| `MAIL_FROM` | `Paperloom <no-reply@localhost>` | Sender of e-mails. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | empty | Stripe credentials. |
| `STRIPE_PRICE_PRO_MONTHLY`, `STRIPE_PRICE_PRO_YEARLY`, `STRIPE_PRICE_BUSINESS_MONTHLY`, `STRIPE_PRICE_BUSINESS_YEARLY` | empty | Ids of recurring prices created in Stripe. |
| `BILLING_CURRENCY` | `USD` | Currency used to display prices. |

## 5. Plans, quotas and tool gating

Defaults (file `src/lib/plans.ts`):

| | Guest | Free | Pro | Business |
| --- | --- | --- | --- | --- |
| Largest file | 50 MB | 100 MB | 1 GB | 2 GB |
| Office and HTML conversions | 15 MB | 25 MB | 200 MB | 500 MB |
| Files per task (merge, images to PDF) | 10 | 25 | 200 | 500 |
| Batch (files processed at once) | 2 | 3 | 50 | 200 |
| Tasks per day | 15 | 40 | 1,000 | 10,000 |
| Queue priority | 0 | 0 | 5 | 10 |
| API access | no | no | no | yes |
| Team seats | 0 | 0 | 0 | 10 |
| Displayed price per month / year | - | 0 | 7 / 60 | 24 / 228 |

Change anything without touching code:

```
PLAN_OVERRIDES={"guest":{"limits":{"dailyTasks":5}},"pro":{"priceMonthly":9,"priceYearly":84,"limits":{"maxFileMb":2000}},"business":{"limits":{"teamSeats":25}}}
```

The pricing page, the account page and the error messages are written from these values. Displayed prices are informational; the amount charged is the one of the Stripe price.

- `PRO_ONLY_TOOLS=pdf-to-pdfa,compare-pdf` reserves tools for paid plans. Guests and free accounts see the tool page with a note and get `402 PLAN_REQUIRED` from the API.
- Guests are counted per browser and per network address, so clearing cookies does not reset the quota. Accounts are counted per account. The day ends at midnight UTC.
- Assign a plan by hand (comped accounts, installations without online billing): `npm run user:set-plan -- person@example.com business`.

## 6. Payments (Stripe)

Billing is off until the secret key, the webhook secret and at least one price are configured. While it is off, the pricing page says so and no purchase can be started; nothing is simulated.

1. In Stripe, create two products (Pro, Business) with recurring prices, monthly and/or yearly. Put the price ids into the `STRIPE_PRICE_*` variables. Only configured combinations can be bought.
2. Add a webhook endpoint `<APP_URL>/api/billing/webhook` for the events `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated` and `customer.subscription.deleted`. Put its signing secret into `STRIPE_WEBHOOK_SECRET`.
3. Enable the customer portal in Stripe (used for invoices, payment methods and cancellation).
4. Set `STRIPE_SECRET_KEY` and restart.

Flow: the pricing page calls `POST /api/billing/checkout` and redirects to Stripe's hosted page. Card data never touches Paperloom. The webhook is the only thing that changes a plan: it verifies Stripe's signature, ignores repeated deliveries, and maps the subscription's price to a plan. `active`, `trialing` and `past_due` subscriptions keep the plan; anything else returns the account to Free.

The webhook logic is covered by tests with correctly signed events (`tests/api/billing.test.ts`). A purchase with a real card needs real credentials and was therefore not exercised; run one test-mode purchase after configuring Stripe.

## 7. Database

SQLite in WAL mode, accessed through `better-sqlite3`. The schema is in `db/migrations/001_initial.sql`:

| Table | Content |
| --- | --- |
| `users` | accounts, plan, subscription references |
| `sessions` | login sessions (only the SHA-256 digest of the token) |
| `password_resets` | single-use reset tokens (digest only) |
| `uploads` | uploaded files: owner, original name, detected kind, size, expiry |
| `jobs` | tasks: owner, tool, options, status, progress, result, expiry; this is also the queue and the history |
| `api_keys` | API keys (digest and a short prefix for recognition) |
| `teams`, `team_members` | Business teams |
| `billing_events` | processed webhook events, so that retries are harmless |
| `schema_migrations` | applied migrations |

Indexes cover the queue (`status, priority DESC, created_at`), history and quota look-ups (`user_id, created_at`, `visitor_id, created_at`, `ip, created_at`) and the expiry sweeps.

**Migrations.** Files in `db/migrations` named `NNN_description.sql` are applied in order, each in a transaction, when the server or a worker starts. `npm run db:migrate` applies pending ones and lists what is applied. To change the schema, add the next numbered file; never edit one that has been released.

**Backups.** Back up the database with `sqlite3 data/paperloom.db ".backup backup.db"` (safe while the server runs). `data/storage` holds only temporary files and needs no backup.

## 8. Operations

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
