# Deployment and configuration

Paperloom is deployed by copying a folder of files to a static host. This document says how the
folder is built, what can be set when it is built, what a host has to do right, and how the site
is kept up to date. There is no server to install, no database, no process to watch and no
secret to keep: the site has none of them.

> Until phase 5 of `docs/08-local-processing-plan.md` this document described the installation
> of a server - a Node.js process, a queue, a Python engine, the programs it called. That
> installation is the tag `v1-server`; its instructions are in the history of the repository
> (`git show v1-server:docs/04-deployment.md`).
>
> **On a real host since 18 December 2026.** Sections 3 and 4 were written against the file
> server of this project, which reads the header file the build writes and behaves the way the
> hosts are documented to. That day the owner put the repository on Vercel, with the samples of
> the engine check, under a domain of their own, and the site was looked at from a computer
> (`docs/05-testing.md`, section 22): every header of the build is sent, over HTTPS; `.wasm`
> files come as `application/wasm`, compressed and immutable; an address without `.html` is
> served and one with it is redirected; an address without a file is the not-found page with
> status 404; the language data of the text recognition is compressed on the way (1.93 MB);
> the Office module is compressed on the way too, without gain and without harm. Phones and
> Safari on that host are still to be looked at (section 6).

## 1. What is deployed

`npm run build` writes the site to `out/`: 51 pages - the homepage, the list of tools, the 43
tool pages, privacy, security, terms, the engine check (`/engine-check`), and the not-found page
in two files -, their scripts and style sheet, the PDF.js files for previews, the files of
the engine (`out/engine/`, section 5), and the text of the site's own licence (`out/LICENSE.txt`,
which the terms page links to). Nothing else exists. A visitor's browser asks the host for
files with GET requests and does everything else itself.

## 2. Build

Needs Node.js 22.13 or newer, and nothing else: no Rust (the engine modules are committed, built),
no Python (it is used by tests only).

```bash
npm ci            # what package-lock.json names; no install script of any package is run (.npmrc)
npm run build     # writes out/
npm run serve     # optional: look at it on http://localhost:4173, with the headers a host would send
```

`npm ci` must install the development packages too (it does unless told otherwise): the build
tools are among them.

What the build does (`scripts/build.mjs`):

1. copies the PDF.js files into `public/pdfjs/`;
2. checks the committed engine files against their manifest and their size limits;
3. when `ENGINE_CHECK_SAMPLES=1` is set, copies the samples of the engine check into the build
   (what `npm run check:prepare` does by hand; below);
4. exports the pages with Next.js (`output: "export"`);
5. hardens the export and checks it (`scripts/harden-static.ts`), below.

| | |
| --- | --- |
| A policy in every page | A `Content-Security-Policy` in a `<meta>` element with the checksum of each inline script of that page: nothing by default, scripts and styles of the site only, no inline script, no code from text, no connection to another origin. One page differs in one point: `/html-to-pdf` shows a visitor's own document in a frame, and allows the styles and the fonts that are written into such a document - which the document's own policy then narrows to nothing from anywhere (`docs/19-phase-4b-verification.md`, section 6) |
| The lock-down | The first script of every page removes the interfaces the site does not use and limits `fetch` to GET requests for the site's own files (`src/engine/lockdown.ts`) |
| `out/_headers` | Response headers for Cloudflare Pages and Netlify: the policy for every file (workers take theirs from here), `Connection-Allowlist`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`, and long cache times for files that carry their content in their name |
| `out/vercel.json` | The same headers for Vercel, with addresses that need no `.html`, for a build that is deployed as it is. `vercel.json` at the top of the repository is the same with the build command and the folder, for Vercel building the repository itself (section 3); the build refuses to be made if it is not the file it expects (`scripts/host-files.ts` gives both) |
| `out/build-report.json` | What the build checked and found |

The build fails if the page of a tool is missing or a removed tool has one; if a built script
names a route of the server of the first version, or a page says a sentence of it ("deleted
automatically after ..."); if a page asks for an engine file before a task needs it; if an
engine file, a font file or a file of a helper is not the one of its manifest, or a module is
above its size limit; if the licence texts are missing - those of the software from other
authors, or the site's own, which has to be the file `LICENSE` of the repository -; or if the
built files contain an address of another origin that is not a known piece of text.

Two things to know when building:

- **Every build starts from the sources.** The cache that Next.js keeps between builds is
  switched off (`next.config.ts`): it once handed back a style sheet from before a correction to
  `.gitignore`. A build takes some seconds longer for it. Next.js keeps its working files in
  `.next`; the site is `out/` and nothing else.
- **The samples of the engine check** (23 MB) are part of a build only while
  `public/check-samples/` exists. `npm run check:prepare` creates that folder from
  `tests/engine/reference/`; a build that is to be verified needs it (`docs/05-testing.md`). A
  build for visitors does not: delete `public/check-samples/` before making one, and
  `/engine-check` then says that it has nothing to work on. A host that builds the repository
  itself cannot run `npm run check:prepare` first: give its build `ENGINE_CHECK_SAMPLES=1` and
  the build copies the samples itself (section 3). Without the variable it is the build for
  visitors.
- **Both builds side by side** - the one for visitors, and one with the samples for looking at a
  host (section 6): make the one with the samples first and give its folder another name. The
  name `out-preview` is kept out of git and out of the linter for this.

  ```bash
  npm run check:prepare             # the samples of the engine check
  npm run build                     # out/ with them
  mv out out-preview                # PowerShell: Rename-Item out out-preview
  rm -r public/check-samples        # PowerShell: Remove-Item -Recurse public\check-samples
  npm run build                     # out/ without them: the build for visitors
  npm run serve:preview             # optional: look at out-preview/ on http://localhost:4174
  ```

  `npm run serve` hands out `out/` and `npm run serve:preview` hands out `out-preview/`, each on
  a port of its own, so that both can be looked at at once. Each says in its first line which
  folder it serves and whether `/engine-check` has its samples there - the two builds look alike
  otherwise. For another folder or port:
  `node scripts/serve-static.mjs --dir <folder> --port <number>`; a folder without a build is
  refused. The tests read `out/`: run them before the folder is renamed when the build with the
  samples is the one to be tested.

### What can be set

Everything is read when the site is built and written into the files; nothing is read when it is
served. Give the values in the environment of the build, or in `.env.local` (`.env.example`
lists them).

| Setting | Meaning | Default |
| --- | --- | --- |
| `APP_URL` | The address the site will have, without a trailing slash: `https://pdf.example.org`. The pages then name their canonical address. An address of this computer is refused | unset: the pages name none |
| `NEXT_PUBLIC_APP_NAME` | The name in the header and in page titles | `Paperloom` |
| `NEXT_PUBLIC_OPERATOR_NAME`, `NEXT_PUBLIC_CONTACT_EMAIL` | Who puts this copy on the web. Shown on the privacy policy and the terms of use; until both are set, those pages say that the details are missing | unset |
| `DEV_ALLOWED_ORIGINS` | `npm run dev` only: further host names whose pages may use hot reload (the domain of a tunnel, for example) | this computer's own addresses and name |
| `ENGINE_CHECK_SAMPLES` | `1`: the build holds the sample files of the engine check, so that `/engine-check` can run on the host - a preview for the checks of section 6, 23 MB larger, not a site for visitors. Any other value stops the build | unset: the samples are in the build only while `public/check-samples/` exists |

There are no limits to configure: how large a file may be depends on the visitor's device
(`docs/02-architecture.md`, section 6).

## 3. Putting it on a host

Give the host the folder `out/` as it is. What every host needs to be told is the same three
things: the command `npm run build`, the folder `out`, and Node.js 22. The commands in the
table are those the hosts document; none of them was run for this project yet.

| Host | How | Headers |
| --- | --- | --- |
| Cloudflare Pages | A project that builds from the repository: build command `npm run build`, build output directory `out`, no framework preset (the site is not to be run as a Next.js application: it is files). Or upload the folder: `npx wrangler pages deploy out` | reads `out/_headers` |
| Netlify | Build command `npm run build`, publish directory `out`, no framework plug-in. Or `npx netlify deploy --dir out --prod` | reads `out/_headers` |
| Vercel | A project imported from the repository: the committed `vercel.json` tells it everything - `npm ci`, `npm run build`, the folder `out`, no framework preset (the site is files; Vercel must not build it as a Next.js application and serve its own pages, which would lack the policy and the lock-down the hardening step writes), the headers, addresses without `.html`. Nothing is set in the dashboard but the variables of the build. Or build the folder yourself and deploy it as it is: `npx vercel deploy out --prod` | reads `vercel.json` at the top of the repository; a folder deployed as it is, `out/vercel.json` |
| A web server of your own (nginx, Caddy, Apache) | Serve `out/` as files. Send the headers of `out/_headers` with every response - the file is short and its rules are plain: a path, then `Name: value` lines. Answer `/tools` with `tools.html`, and an address that has no file with `404.html` and status 404 | to be written into the server's configuration |

**Vercel's import wizard** looks through the repository for applications and finds two: the site,
and the Rust crate `local-engine/crates/cli`, which it offers to deploy as a second "service"
with a `vercel.json` of its own making. That crate is the native build of the engine for the
tests (`docs/05-testing.md`, section 19): nothing in it answers a request, nothing in the site
calls it, and it is not deployed. Import the site alone, with the root directory `./`, and do not
use services; the committed `vercel.json` has none, and a test holds that it never gets one.
What a project on Vercel is given beyond that file: a Node.js version of 22 or later, and for a
preview with the engine check the variable `ENGINE_CHECK_SAMPLES=1` (section 2). The production
address of the project is public; the other addresses of a deployment are behind Vercel's
login unless that protection is switched off, and the toolbar Vercel shows its own users on
preview deployments is a script the policy of the pages refuses - look at the site on its
production address.

For nginx, the part that is not obvious:

```nginx
root /srv/paperloom/out;
location / {
    try_files $uri $uri.html $uri/index.html =404;
}
error_page 404 /404.html;
types { application/wasm wasm; }
# plus one add_header line for every header of out/_headers (with "always"),
# and "Cache-Control: public, max-age=31536000, immutable" for /_next/static/, *.wasm and *.ttf under /engine/
```

What a host must not do:

- **Change the pages on the way.** Every page allows its inline scripts by checksum. A host
  that rewrites pages - inserts an analytics script, "optimises" scripts, hides e-mail
  addresses, minifies HTML - breaks those checksums, and the page stops working. Switch such
  features off for the site (on Cloudflare: Rocket Loader, Email Address Obfuscation, the
  automatic Web Analytics script).
- **Answer unknown addresses with the homepage.** The site is not a single-page application: an
  address without a file is "not found".
- **Take requests other than GET and HEAD seriously.** Nothing in the site sends one.

## 4. What a host has to do right

- Send the headers. On a host that cannot (plain file storage), pages still carry their own policy, but the engine's worker is then protected by the lock-down alone. HTML to PDF does not depend on them: the document in its frame carries its own policy.
- Label `.wasm` files as `application/wasm`. Without it the engine still loads, more slowly.
- Serve `.ttf` files. Their label does not matter: the worker reads them as bytes and compares them with their checksum.
- Compress, `.wasm` and `.ttf` included. The core module is 0.299 MB at the highest Brotli setting; the test server, which compresses while it serves as hosts do (Brotli setting 9), sends 0.333 MB. For the module of the tools that put something on pages the two figures are 0.359 and 0.403 MB, for the module that draws pages 1.59 and 1.80 MB - and 5.7 MB from a host that does not compress `.wasm` files, or leaves large files as they are. The font files are 0.46 MB each and 3.56 MB as they are; a host that compresses them sends 0.19 MB and 1.32 MB.
- **Compress the language data of the text recognition, `.traineddata`.** It is 4.11 MB as it is and 1.63 MB compressed, and it is the largest file a visitor can be made to fetch. Hosts decide what they compress by the kind of a file, and this ending has no kind that a host knows: the test server of this project sends it whole, and so may a host that is not told otherwise. Vercel compresses it (as `application/octet-stream`, which its published list does not name): 1.93 MB on the wire, measured on 18 December 2026. Where another host lets a file be given a content type that it compresses, give it one - the worker reads the file as bytes and compares it with its checksum, so its label does not matter. Where it does not, the file can be shipped compressed and unpacked in the worker; that is not built (`docs/15-phase-3c-verification.md`, section 11). The tool tells a visitor that it fetches "a few megabytes" the first time, which is true either way.
- **Serve the two `.bin` files of the Office module as they are.** Each holds its parts compressed already - compressing them again gains nothing, and a host need not know the ending. Their label does not matter: the worker reads them as bytes and compares them with their checksum. The larger one is 12.78 MB: within the 25 MiB a file may have on Cloudflare Pages, the smallest limit of the three hosts that are thought of. Vercel compresses it on the way all the same, to 12.77 MB: no gain, and no harm.
- Serve `/tools` for `tools.html`. Cloudflare Pages and Netlify do; `vercel.json` asks Vercel to.
- `Connection-Allowlist: (response-origin)` makes Chromium 152 and later refuse every connection to another origin, links included. The site has no such link. If one is ever added, it has to be allowed in that header (`scripts/harden-static.ts`).

## 5. What is in `out/engine/`

What the folder holds, and when a browser fetches it:

| File | Size, compressed at the highest Brotli setting | Fetched |
| --- | ---: | --- |
| `core-<checksum>.wasm` | 0.299 MB | by the first task of a tool that neither puts something on pages nor has to see them: the 16 tools of phase 2, and Crop PDF by frame or fixed margins |
| `edit-<checksum>.wasm` | 0.359 MB (1.1 MB as it is) | instead of the core, by the first task of a tool that puts something on pages: the editor and its seven tools, Fill PDF forms, Flatten PDF, TXT to PDF. It holds the core |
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
| `office-<checksum>.bin` | 12.78 MB as it is - it is compressed inside (46.2 MB unpacked) | by the first document that Word to PDF, Excel to PDF or PowerPoint to PDF converts, and by the first book of EPUB to PDF. The converter and the typesetter of other authors |
| `office-fonts-<checksum>.bin` | 2.96 MB as it is (7.4 MB unpacked) | together with it: the twenty fonts the converter sets text in |
| `manifest.json`, `FONT-LICENSES.txt`, `THIRD-PARTY-LICENSES.txt`, `HELPER-LICENSES.txt`, `OFFICE-LICENSES.txt` | | never by a page; the terms page links to the licence files |

## 6. After the first deployment

Do once, on the real address, what the tests do on this project's file server
(`docs/05-testing.md`):

1. Open `/engine-check` (from a build that holds the samples) in each browser that matters, and
   run it: it compares the results of the engine with the reference, and tries the doors that
   have to be shut. Its section "Network" only passes where the host sends the headers.
2. Look at the response headers of a page, of a script under `/_next/static/`, and of a
   `.wasm` file: the policy, the content type `application/wasm`, the compression. Then of the
   language data of the text recognition (`/engine/tesseract-eng-….traineddata`, 4.11 MB): a
   host that compresses it sends 1.63 MB, one that does not sends it whole (section 4).
3. Use one tool of each kind on a phone and on a computer: Merge PDF, Edit PDF, PDF to JPG,
   Word to PDF, PDF to TXT with text recognition.
4. In the browser's developer tools, watch the network while a tool works: requests for files
   of the site, and nothing else.
5. Open `/tools` (the page without `.html`), `/tools.html` (on Vercel a redirect to the former),
   and an address that has no file: the not-found page, with status 404 and not 200.

`node scripts/verify-desktop.mjs` does all of this for a build on this computer, in five
browsers; pointing it at a live address is not built.

## 7. Keeping it up to date

- **A new version** is a new folder: build, and replace what the host serves. Files under
  `/_next/static/` and the engine files carry their content in their names, so a browser that
  holds an old page keeps working with the old files it has, and a new page fetches new ones.
  Hosts that deploy "atomically" (the three named above) switch all files at once.
- **Nothing to back up.** The site stores nothing. The repository is the only thing to keep.
- **Nothing to monitor but the host.** There is no process that could stop and no disk that
  could fill. What can go wrong is what goes wrong with any static site: the domain, the
  certificate, the host.
- **The engine modules** change only when the Rust sources change: `npm run build:engine`
  (needs the Rust toolchain; `docs/05-testing.md` says what has to be run after it).
  `npm run check:licences` and `npm run check:advisories` look at the packages inside them.
- **The packages from npm**: `npm audit` asks npm's database of known faults about the versions
  `package-lock.json` names. Of its 506 packages, 28 are what the pages are built from - Next.js,
  React, PDF.js and what they need -, and a finding in one of them is a reason to take the mended
  version and build again. The others are tools of development - the linter, the type checker,
  the driver of the browser tests -, and nothing of them is in a build
  (`docs/21-phase-5-verification.md`, section 7.3, is such a finding and what was done about it).

## 8. A language for the text recognition

The first version reads English and nothing else, and the switch of PDF to TXT says so (decided on 4 December 2026: `docs/16-two-faults-closed.md`, section 4). The languages are a list of the build. A language is added to that list with a file and one entry; the engine is not built for it, and its modules stay the files they are.

1. **Fetch the language data** into `local-engine/tessdata/` (a folder that is not committed): `curl -L -o local-engine/tessdata/deu.traineddata https://github.com/tesseract-ocr/tessdata_fast/raw/main/deu.traineddata`. It is the file of [tessdata_fast](https://github.com/tesseract-ocr/tessdata_fast), the kind the English data is, under the Apache License 2.0. The codes are Tesseract's - `deu`, `fra`, `spa`, `ita`, `hin`.
2. **Add one entry** to `HELPER_FILES` in `scripts/engine-helpers.mjs`, after the entry of English. The first entry with a `language` is the language of a task that names none.

   ```js
   {
     name: "tesseract-deu",
     extension: "traineddata",
     source: "local-engine/tessdata/deu.traineddata",
     // node -e "console.log(require('crypto').createHash('sha256').update(require('fs').readFileSync('local-engine/tessdata/deu.traineddata')).digest('hex'))"
     sha256: "19d219bbb6672c869d20a9636c6816a81eb9a71796cb93ebe0cb1530e2cdb22d",
     what: "what Tesseract has learned about German text (tessdata_fast)",
     language: { code: "deu", name: "German" },
   },
   ```

3. **`npm run build:helpers`.** It copies the file to `public/engine/` under a name that carries its checksum and records it in `public/engine/manifest.json` and `src/engine/generated/manifest.ts`. It needs Node and nothing else: no Rust, and not the files the other languages were once copied from.
4. **Name the file** in `public/engine/HELPER-LICENSES.txt`, where the English data is named, and tell the two tests that hold the decision of the first version: `tests/engine/registry.test.ts` ("text recognition reads the languages of the build") and the sentence the browser test looks for in `tests/ui/smoke.mjs` ("reads English only").
5. `npm run test:local`, `npm run build`, and commit: the new file in `public/engine/`, the two manifest files, the entry.

What follows by itself: the switch says "It reads the language you choose", and a choice "Language of the scanned pages" stands below it once it is on; a task fetches the data of the language it reads in, and of no other; a task that asks for a language the build has no data for is refused before anything is fetched; the checks of the build, the engine check and the desktop verification take the files from the manifest.

What is to be looked at with a new language:

- **Size.** A visitor fetches the data of a language once: German is 1.53 MB as it is and 0.75 MB compressed, English 4.11 and 1.63 MB - where the host compresses `.traineddata` (above).
- **Memory.** The estimate for a scanned page (`src/engine/limits.ts`) was measured with the English data. Languages with far larger data - Chinese, Japanese - are to be measured before they are shipped (`node scripts/measure-engine-memory.mjs`).
- **One language for a task.** Tesseract can read a page in two languages at once; the tool does not offer that.

Done once with German, in a copy of the project that was deleted afterwards - without Rust on the computer and without the English file the data was copied from: five lines of German with umlauts were read exactly, in Node and in Chrome, where the same page read as English gave none of them; the English data was not fetched for the German task; and the seven modules were the same files before and after. The record is `docs/verification/two-faults-closed/second-language-check.json`.
