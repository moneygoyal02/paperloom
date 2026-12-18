/**
 * What the site is made of: plain files and nothing behind them.
 *
 * The first version of the site had a server - routes that took files, a database, a queue, a
 * Python program that did the work (the tag `v1-server` holds it). With phase 5 of the
 * local-processing plan (docs/08-local-processing-plan.md, section 9) all of that left. These
 * tests hold that none of it comes back by accident, and keep what the tests of that server
 * also said about the parts that stayed.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { hostname, networkInterfaces } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { HEADERS, headersFile, vercelProjectFile, vercelProjectFileProblem, vercelRouting } from "../../scripts/host-files";
import { compactPageList, formatBytes, parsePageList } from "../../src/lib/format";
import { ACCEPTED_KINDS, ACCEPTED_KINDS_SHORT, ACCEPTED_KINDS_TEXT, FILE_SAFETY_ANSWER, FOOTER_LINE, PRIVACY_BADGE, SITE_DESCRIPTION, WHAT_IT_DOES } from "../../src/lib/site-texts";
import { summarize } from "../../src/lib/tools/catalog";
import { TOOL_CATALOG, TOOLS } from "../../src/lib/tools/registry";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const directories = (folder: string): string[] =>
  readdirSync(path.join(ROOT, folder), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

test("the site has pages and nothing else: no route, no server, no database, no account", () => {
  // "engine-check" is the page that checks the engine in a visitor's browser (docs/09-phase-2-plan.md).
  assert.deepEqual(directories("src/app"), ["[tool]", "engine-check", "privacy", "security", "terms", "tools"]);
  // No file under src/app answers a request: a route handler would be a server.
  const inApp = readdirSync(path.join(ROOT, "src", "app"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);
  assert.deepEqual(inApp.filter((name) => /^(route|middleware|proxy|instrumentation)\./.test(name)), []);
  for (const gone of ["src/server", "src/app/api", "src/instrumentation.ts", "src/instrumentation.server.ts", "src/middleware.ts", "src/proxy.ts", "server.mjs", "db", "engine", "Dockerfile", "docker-compose.yml", "scripts/worker.ts", "scripts/migrate.ts"]) {
    assert.ok(!existsSync(path.join(ROOT, gone)), `${gone} is back: the site has no server`);
  }

  const manifest = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { dependencies: Record<string, string>; devDependencies: Record<string, string>; scripts: Record<string, string> };
  // What a server, its database, its archives, its accounts and its payments needed.
  for (const name of ["better-sqlite3", "@types/better-sqlite3", "yazl", "@types/yazl", "zod", "stripe", "nodemailer", "@types/nodemailer", "express", "fastify"]) {
    assert.ok(!(name in manifest.dependencies) && !(name in manifest.devDependencies), `${name} is a dependency again`);
  }
  // What the site itself is built from is little; everything else is for building and testing it.
  assert.deepEqual(Object.keys(manifest.dependencies).sort(), ["@dnd-kit/core", "@dnd-kit/sortable", "@dnd-kit/utilities", "@fontsource-variable/inter", "clsx", "lucide-react", "next", "pdfjs-dist", "react", "react-dom", "tailwind-merge"]);
  for (const script of ["start", "worker", "db:migrate", "test:api", "setup:engine", "test:engine"]) {
    assert.ok(!(script in manifest.scripts), `the script "${script}" is back`);
  }
  assert.equal(manifest.scripts.build, "node scripts/build.mjs");
});

test("the instructions name commands that exist, and the file server says which build it hands out", () => {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
  // What somebody follows to run, build and publish the site. The records of the phases name the
  // commands of their time - `npm run serve:static` was one, while there were two builds - and
  // are not read here.
  for (const file of ["README.md", "docs/02-architecture.md", "docs/04-deployment.md", ".env.example"]) {
    const named = new Set(Array.from(readFileSync(path.join(ROOT, file), "utf8").matchAll(/npm run ([a-z][a-z0-9]*(?:[:-][a-z0-9]+)*)/g), (match) => match[1]));
    assert.ok(named.size > 0, `${file} names no command`);
    for (const name of named) {
      assert.ok(name in manifest.scripts, `${file} names "npm run ${name}", which package.json does not have`);
    }
  }

  // One server for the two builds that are kept side by side (docs/04-deployment.md, section 2),
  // each on a port of its own.
  assert.equal(manifest.scripts.serve, "node scripts/serve-static.mjs");
  assert.equal(manifest.scripts["serve:preview"], "node scripts/serve-static.mjs --dir out-preview --port 4174");
  const serve = (...given: string[]) => spawnSync(process.execPath, [path.join(ROOT, "scripts", "serve-static.mjs"), ...given], { cwd: ROOT, encoding: "utf8", timeout: 30_000 });
  // A folder without a build is refused in a sentence that names it - not handed out as an empty site.
  const empty = serve("--dir", "tests", "--port", "0");
  assert.equal(empty.status, 1, empty.stderr);
  assert.match(empty.stderr, /^\[serve\] No built site was found in tests\/ - it has no index\.html\./);
  // And an option without its value is not taken for the default without a word.
  const unnamed = serve("--dir");
  assert.equal(unnamed.status, 1, unnamed.stderr);
  assert.match(unnamed.stderr, /^\[serve\] --dir needs a value\./);
});

test("vercel.json at the top of the repository: one static site, built by npm run build, with the headers of the build", () => {
  // The committed file is the one scripts/host-files.ts gives; the build checks the same.
  assert.equal(vercelProjectFileProblem(ROOT), null);
  const file = JSON.parse(readFileSync(path.join(ROOT, "vercel.json"), "utf8")) as Record<string, unknown>;
  assert.deepEqual(file, vercelProjectFile());
  // Files, not an application of a framework: Vercel runs the build of the project and serves out/.
  assert.equal(file.framework, null);
  assert.equal(file.installCommand, "npm ci");
  assert.equal(file.buildCommand, "npm run build");
  assert.equal(file.outputDirectory, "out");
  assert.equal(file.cleanUrls, true);
  assert.equal(file.trailingSlash, false);
  // One site and nothing that answers a request: no service, no function, no route to one.
  for (const key of ["services", "daemons", "functions", "builds", "routes", "rewrites", "redirects", "crons", "regions"]) {
    assert.ok(!(key in file), `vercel.json has "${key}": the site is files, and the repository holds no service`);
  }
  // The headers of the file are those of every build: the same list, in the same order, for every address.
  const rules = file.headers as Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
  assert.equal(rules[0].source, "/(.*)");
  assert.deepEqual(rules[0].headers.map((header) => [header.key, header.value]), HEADERS);
  assert.deepEqual(rules.slice(1).map((rule) => rule.source), ["/_next/static/(.*)", "/engine/(.*)\\.wasm", "/engine/(.*)\\.ttf"]);
  // What a build writes into out/vercel.json is the same without the three build keys.
  const { $schema, framework, installCommand, buildCommand, outputDirectory, ...routing } = file;
  assert.ok($schema && framework === null && installCommand && buildCommand && outputDirectory);
  assert.deepEqual(routing, vercelRouting());
  // And the _headers file, for the hosts that read one, carries every header the same way.
  for (const [name, value] of HEADERS) {
    assert.ok(headersFile().includes(`\n  ${name}: ${value}\n`), `${name} is in _headers`);
  }
  assert.match(headersFile(), /\n\/engine\/\*\.wasm\n  Cache-Control: public, max-age=31536000, immutable\n/);
  // The variable that makes a host build the preview with the samples of the engine check is documented.
  assert.match(readFileSync(path.join(ROOT, ".env.example"), "utf8"), /^# ENGINE_CHECK_SAMPLES=1$/m);
  assert.match(readFileSync(path.join(ROOT, "scripts", "build.mjs"), "utf8"), /ENGINE_CHECK_SAMPLES/);
});

test("the registry of tools is read when the pages are built, not in the browser", () => {
  // What runs in a visitor's browser is what "use client" files import. None of them may reach
  // the registry - the texts and the options of all 43 tools - or the texts derived from it:
  // the server components hand over a summary instead (src/lib/tools/catalog.ts;
  // docs/22-redesign-plan.md, section 4).
  const sources = readdirSync(path.join(ROOT, "src"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(ts|tsx)$/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
  const clientFiles = sources.filter((file) => /^\s*["']use client["']/.test(readFileSync(file, "utf8")));
  assert.ok(clientFiles.length >= 20, `${clientFiles.length} client files found`);
  for (const file of clientFiles) {
    const text = readFileSync(file, "utf8");
    for (const forbidden of ["@/lib/tools/registry", "lib/tools/registry\"", "@/lib/site-texts", "lib/site-texts\""]) {
      assert.ok(!text.includes(forbidden), `${path.relative(ROOT, file)} imports ${forbidden}: the registry would be fetched by every visitor`);
    }
  }
  // The summary of a tool holds what the menus, the lists and the result screen show, and nothing of the texts.
  const summary = Object.keys(summarize(TOOLS[0])).sort();
  assert.deepEqual(summary, ["accepts", "category", "icon", "maxFiles", "minFiles", "popular", "slug", "tagline", "title", "workspace"]);
  assert.equal(TOOL_CATALOG.length, TOOLS.length);
});

test("the build is an export of plain files, and the development server is only that", () => {
  // The configuration as each of the two reads it, in a process of its own.
  const read = (mode: "production" | "development"): { output: string | null; headers: string[]; origins: string[]; policy: string } => {
    const script = [
      'const loaded = await import("./next.config.ts");',
      // The file is read as a CommonJS module here, whose default export is one level further in.
      "const config = loaded.default?.default ?? loaded.default;",
      "const rules = config.headers ? await config.headers() : [];",
      'const everywhere = rules.find((rule) => rule.source === "/:path*")?.headers ?? [];',
      'console.log(JSON.stringify({ output: config.output ?? null, headers: everywhere.map((header) => header.key), origins: config.allowedDevOrigins ?? [], policy: everywhere.find((header) => header.key === "Content-Security-Policy")?.value ?? "" }));',
    ].join("\n");
    const ran = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
      cwd: ROOT,
      encoding: "utf8",
      env: { ...process.env, NODE_ENV: mode, DEV_ALLOWED_ORIGINS: "https://Demo.Tunnel.example:8443/path, *.preview.example" },
    });
    assert.equal(ran.status, 0, ran.stderr);
    return JSON.parse(ran.stdout.trim().split("\n").pop() ?? "{}");
  };

  const built = read("production");
  assert.equal(built.output, "export");
  // An export has no server that could send headers: the build writes them into the pages and
  // into the header files of static hosts (scripts/harden-static.ts).
  assert.deepEqual(built.headers, []);
  assert.deepEqual(built.origins, []);

  const development = read("development");
  assert.equal(development.output, null);
  // Without this, a page opened from a phone (http://192.168.x.x:3000) loads but stays dead:
  // Next.js refuses the hot-reload connection to other hosts and the page never becomes interactive.
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (!address.internal && address.family === "IPv4") {
        assert.ok(development.origins.includes(address.address), `${address.address} is one of this computer's addresses and must be allowed`);
      }
    }
  }
  assert.ok(development.origins.includes(hostname().toLowerCase()), "the computer's name is allowed");
  assert.ok(development.origins.includes("demo.tunnel.example") && development.origins.includes("*.preview.example"), `hosts from DEV_ALLOWED_ORIGINS are allowed: ${JSON.stringify(development.origins)}`);
  assert.ok(development.origins.every((host) => !/[:/]/.test(host)), "entries are host names, without scheme, port or path");
  assert.ok(development.headers.includes("Content-Security-Policy"));
  assert.ok(!development.headers.includes("Cross-Origin-Opener-Policy"), "not sent in development: browsers reject it on plain HTTP network addresses and log an error for every page");
  // Wider than the built site where hot reload needs it, and no wider: no address of another site.
  assert.match(development.policy, /default-src 'self'/);
  assert.match(development.policy, /form-action 'none'/);
  assert.ok(!/https?:|\*/.test(development.policy), development.policy);
});

test("what the site says about itself: every tool on the visitor's device, nothing uploaded", () => {
  assert.equal(WHAT_IT_DOES, "Merge, split, compress, convert, edit, sign and protect");
  assert.deepEqual(ACCEPTED_KINDS, ["pdf", "image", "word", "excel", "powerpoint", "html", "text", "epub"]);
  assert.equal(ACCEPTED_KINDS_SHORT, "PDF, images, Word, Excel, PowerPoint, HTML, TXT and EPUB");
  // The formats of Office documents are named as they are read - not the older ones a server once took.
  assert.match(ACCEPTED_KINDS_TEXT, /Word \(DOCX\), Excel \(XLSX, CSV\), PowerPoint \(PPTX, PPSX\)/);
  assert.match(SITE_DESCRIPTION, /^Merge, split, .* PDF files\. 43 free PDF tools that work in your browser: .* never uploaded\.$/);
  for (const text of [SITE_DESCRIPTION, FOOTER_LINE, PRIVACY_BADGE]) {
    assert.match(text, /never uploaded/);
  }
  assert.match(FILE_SAFETY_ANSWER, /Nothing is uploaded/);
  // No page says what was true of the version that had a server.
  const pages = ["src/app/page.tsx", "src/app/privacy/page.tsx", "src/app/security/page.tsx", "src/app/terms/page.tsx", "src/app/tools/page.tsx", "src/app/[tool]/page.tsx", "src/components/tool/tool-workspace.tsx", "src/components/tool/result-panel.tsx"];
  for (const page of pages) {
    const source = readFileSync(path.join(ROOT, page), "utf8");
    for (const phrase of [/deleted automatically/i, /retention period ends/i, /Delete files now/i, /still uploading/i, /sends? (your )?files to (the|this) server/i, /pl_visitor/, /rate limit/i]) {
      assert.ok(!phrase.test(source), `${page} says ${phrase}`);
    }
  }
});

test("the site's own licence is the MIT License, said in one text that travels with every build", () => {
  // Decided on 7 December 2026 (docs/08-local-processing-plan.md, section 10): the first version
  // was under the AGPL because its server ran MuPDF and could call Ghostscript; nothing a visitor
  // fetches holds either any more.
  const text = (file: string): string => readFileSync(path.join(ROOT, file), "utf8");
  const licence = text("LICENSE");
  assert.match(licence, /^MIT License\n\nCopyright \(c\) \d{4} .+\n\nPermission is hereby granted, free of charge/);
  assert.match(licence, /The above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software\./);
  assert.ok(!/Affero|General Public License/.test(licence));
  // The licence asks that its text is part of every copy. A build is a copy: the text is a file of
  // the site, the same file, and the terms page leads to it.
  assert.equal(text("public/LICENSE.txt"), licence);
  const terms = text("src/app/terms/page.tsx");
  assert.match(terms, /under the MIT License/);
  assert.match(terms, /href="\/LICENSE\.txt"/);

  // What the package files say of it.
  assert.equal(JSON.parse(text("package.json")).license, "MIT");
  assert.equal(JSON.parse(text("package-lock.json")).packages[""].license, "MIT");
  assert.match(text("local-engine/Cargo.toml"), /\[workspace\.package\][^[]*\nlicense = "MIT"\n/);
  assert.match(text("local-engine/office/Cargo.toml"), /\[package\][^[]*\nlicense = "MIT"\n/);
  // Every crate of the engine names a licence: the project's, or - the two that hold parts from
  // elsewhere - the project's with the other, or the other alone.
  const named = Object.fromEntries(
    directories("local-engine/crates").map((crate) => {
      const manifest = text(`local-engine/crates/${crate}/Cargo.toml`);
      return [crate, /^license\.workspace = true$/m.test(manifest) ? "MIT" : (/^license = "([^"]+)"$/m.exec(manifest)?.[1] ?? null)];
    }),
  );
  const { pixels, "stringprep-shim": stringprep, ...others } = named;
  assert.equal(pixels, "MIT AND IJG");
  assert.equal(stringprep, "MIT OR Apache-2.0");
  assert.deepEqual([...new Set(Object.values(others))], ["MIT"], JSON.stringify(others));
});

test("page lists and sizes are read and written the way a visitor types and reads them", () => {
  assert.deepEqual(parsePageList("1-3, 7, 10-", 12), [1, 2, 3, 7, 10, 11, 12]);
  assert.deepEqual(parsePageList("3-1", 5), [3, 2, 1]);
  assert.deepEqual(parsePageList("-2", 5), [1, 2]);
  assert.equal(parsePageList("0", 5), null);
  assert.equal(parsePageList("6", 5), null);
  assert.equal(parsePageList("1,a", 5), null);
  assert.equal(compactPageList([7, 1, 2, 3, 3, 10]), "1-3, 7, 10");
  assert.equal(formatBytes(1536), "1.50 KB");
  assert.equal(formatBytes(5 * 1024 * 1024), "5.00 MB");
});

test("no source file is hidden behind an ignore rule", (context) => {
  // The rule "tools/" once matched src/lib/tools and src/app/tools as well. Four source files were
  // in no commit, and Tailwind, which skips what git ignores, left the classes of one page out of
  // the style sheet. So git is asked about every file of the folders that hold sources - by its
  // rules alone (--no-index), because a file that was added by force is still skipped by Tailwind.
  const folders = ["src", "scripts", "docs", "tests/engine", "tests/native", "tests/ui", "local-engine/crates"];
  const files: string[] = [];
  const collect = (folder: string): void => {
    for (const entry of readdirSync(path.join(ROOT, folder), { withFileTypes: true })) {
      if (entry.isDirectory()) {
        // What a run leaves behind, not sources: the caches of Python, and the pictures the browser test takes.
        if (entry.name !== "__pycache__" && `${folder}/${entry.name}` !== "tests/ui/screenshots") {
          collect(`${folder}/${entry.name}`);
        }
      } else {
        files.push(`${folder}/${entry.name}`);
      }
    }
  };
  folders.forEach(collect);
  assert.ok(files.length > 200, "the folders of the sources were found");

  const asked = spawnSync("git", ["check-ignore", "--no-index", "--stdin"], { cwd: ROOT, input: files.join("\n"), encoding: "utf8" });
  // 0: some are ignored, 1: none is, anything else: git is missing or this is not a checkout.
  if (asked.error || (asked.status !== 0 && asked.status !== 1)) {
    context.skip("not a git checkout, so there are no ignore rules to ask about");
    return;
  }
  assert.deepEqual(asked.stdout.split(/\r?\n/).filter(Boolean), [], "these source files match a rule of .gitignore");
});
