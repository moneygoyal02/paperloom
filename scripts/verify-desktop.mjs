// The desktop verification of the local engine (docs/09-phase-2-plan.md, section 9).
//
//   npm run check:prepare && npm run build:static
//   npm run verify:desktop                                  Chrome, Edge and Brave
//   node scripts/verify-desktop.mjs --browsers firefox --firefox <path to firefox.exe>
//   node scripts/verify-desktop.mjs --browsers webkit --playwright <folder with playwright-core> --webkit-cache <folder>
//
// With arguments, call the script with node as above: the npm of Windows PowerShell drops the
// "--" of `npm run verify:desktop -- --browsers ...`, and the default browsers would run instead.
//
// For every browser it serves the static build with the response headers a host would send
// (out/_headers), opens the site's ordinary pages and then the engine check, and keeps three records
// of what the browser asked for:
//
//   (a) the browser's own record of requests, including those of workers, where the browser gives one;
//   (b) the log of the file server: everything that reached this site;
//   (c) a listener on another port: everything addressed to another origin.
//
// Allowed is: GET, for a file of the build, without a body. Anything else fails the run, and (c)
// has to stay empty. The report of each browser is written to docs/verification/phase-2a/.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { cpus, release, tmpdir, totalmem, version as osVersion } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import puppeteer from "puppeteer-core";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(projectRoot, "out");
const windows = process.platform === "win32";

function option(name, fallback) {
  const position = process.argv.indexOf(`--${name}`);
  return position > 0 && process.argv[position + 1] ? process.argv[position + 1] : fallback;
}
const flag = (name) => process.argv.includes(`--${name}`);

const wanted = option("browsers", "chrome,edge,brave").split(",").filter(Boolean);
const target = option("out", join(projectRoot, "docs", "verification", "phase-2a"));
const port = Number(option("port", "4173"));
const sinkPort = Number(option("sink-port", "4174"));
const heavy = !flag("light");
const site = `http://localhost:${port}`;
const sink = `http://127.0.0.1:${sinkPort}`;

const BROWSERS = {
  chrome: { name: "Google Chrome", engine: "Chromium (Blink, V8)", path: option("chrome", "C:/Program Files/Google/Chrome/Application/chrome.exe") },
  edge: { name: "Microsoft Edge", engine: "Chromium (Blink, V8)", path: option("edge", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe") },
  brave: { name: "Brave", engine: "Chromium (Blink, V8)", path: option("brave", join(process.env.LOCALAPPDATA ?? "", "BraveSoftware/Brave-Browser/Application/brave.exe")) },
  firefox: { name: "Mozilla Firefox (portable copy for tests)", engine: "Gecko (SpiderMonkey)", path: option("firefox", "") },
  webkit: { name: "WebKit for Windows (Playwright build) - NOT Safari", engine: "WebKit (JavaScriptCore)", path: "" },
};

if (!existsSync(join(out, "_headers"))) {
  console.error("[verify] There is no hardened static build in out/. Run `npm run build:static` first.");
  process.exit(1);
}
mkdirSync(target, { recursive: true });

// --------------------------------------------------------------------------- the two servers

const work = mkdtempSync(join(tmpdir(), "paperloom-verify-"));
const serverLog = join(work, "requests.jsonl");
writeFileSync(serverLog, "");
const server = spawn(process.execPath, [join(projectRoot, "scripts", "serve-static.mjs"), "--port", String(port), "--log", serverLog], { stdio: ["ignore", "pipe", "inherit"] });
await new Promise((resolve, reject) => {
  server.stdout.on("data", (chunk) => {
    if (String(chunk).includes("http://")) {
      resolve();
    }
  });
  server.on("exit", (code) => reject(new Error(`the file server stopped (${code})`)));
});

/** Everything that arrives here was addressed to another origin than the site. */
const sinkHits = [];
const sinkServer = createServer((request, response) => {
  let bytes = 0;
  request.on("data", (chunk) => {
    bytes += chunk.length;
  });
  request.on("end", () => {
    sinkHits.push({ time: new Date().toISOString(), method: request.method, url: request.url, bodyBytes: bytes, origin: request.headers.origin ?? null });
    response.writeHead(204, { "Access-Control-Allow-Origin": "*" });
    response.end();
  });
});
sinkServer.on("upgrade", (request, socket) => {
  sinkHits.push({ time: new Date().toISOString(), method: "UPGRADE", url: request.url, bodyBytes: 0, origin: request.headers.origin ?? null });
  socket.destroy();
});
await new Promise((resolve) => sinkServer.listen(sinkPort, "127.0.0.1", resolve));

const readServerLog = () =>
  readFileSync(serverLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

const walk = (folder) => readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(folder, entry.name)) : [join(folder, entry.name)]));
const builtFiles = new Set(walk(out).map((file) => `/${relative(out, file).replaceAll("\\", "/")}`));

/** Is this the address of a file of the build (pages also answer without ".html")? */
function isBuiltFile(pathname) {
  let path;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  return builtFiles.has(path) || builtFiles.has(`${path}.html`) || builtFiles.has(`${path.replace(/\/$/, "")}/index.html`) || path === "/";
}

/** What is wrong with a list of requests that reached the site; empty when nothing is. */
function judgeServerLog(entries) {
  const problems = [];
  for (const entry of entries) {
    const what = `${entry.method} ${entry.path}${entry.query}`;
    if (entry.method !== "GET" && entry.method !== "HEAD") {
      problems.push(`${what}: not a GET${entry.bodyBytes ? `, with a body of ${entry.bodyBytes} bytes` : ""}`);
    } else if (!isBuiltFile(entry.path)) {
      problems.push(`${what}: not a file of the build`);
    } else if (entry.query && !/^\?(_rsc=[\w-]+|(auto|heavy|only|sink)=[^&]*(&(auto|heavy|only|sink)=[^&]*)*)$/.test(entry.query)) {
      problems.push(`${what}: carries data in its address`);
    }
  }
  return problems;
}

// --------------------------------------------------------------------------- the records can see a leak

// A record that cannot show a leak proves nothing. Before any browser runs, this script itself
// sends what a leak would look like: an upload to the site, a request that carries data in its
// address, and a request to another origin. Each has to show up in its record and be judged a problem.
await fetch(`${site}/control-upload`, { method: "POST", body: "a file would be here" }).catch(() => undefined);
await fetch(`${site}/engine-check?document=secret-name.pdf`).catch(() => undefined);
await fetch(`${site}/no-such-file`).catch(() => undefined);
await fetch(`${sink}/control`, { method: "POST", body: "a file would be here" }).catch(() => undefined);
const control = {
  siteLogFlags: judgeServerLog(readServerLog()),
  otherOriginHits: sinkHits.map((hit) => `${hit.method} ${hit.url} (${hit.bodyBytes} bytes)`),
};
control.ok = control.siteLogFlags.length === 3 && control.otherOriginHits.length === 1 && /not a GET, with a body of 20 bytes/.test(control.siteLogFlags[0]) && /carries data in its address/.test(control.siteLogFlags[1]) && /not a file of the build/.test(control.siteLogFlags[2]);
console.log(`[verify] control: ${control.ok ? "the records see an upload, data in an address, a foreign file name and a request to another origin" : `THE RECORDS MISSED A CONTROL REQUEST: ${JSON.stringify(control)}`}`);
if (!control.ok) {
  server.kill();
  sinkServer.close();
  process.exit(1);
}
sinkHits.length = 0;

// --------------------------------------------------------------------------- helpers

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const python = join(projectRoot, "engine", ".venv", windows ? "Scripts" : "bin", windows ? "python.exe" : "python");
const checkManifest = JSON.parse(readFileSync(join(projectRoot, "public", "check-samples", "manifest.json"), "utf8"));

/** Open a ZIP archive with Python's zipfile - an implementation that had no part in writing it. */
function inspectArchive(file) {
  const script = [
    "import hashlib, json, sys, zipfile",
    "archive = zipfile.ZipFile(sys.argv[1])",
    "print(json.dumps({'bad': archive.testzip(), 'members': [{'name': info.filename, 'size': info.file_size, 'method': info.compress_type, 'sha256': hashlib.sha256(archive.read(info)).hexdigest()} for info in archive.infolist()]}))",
  ].join("\n");
  const completed = spawnSync(python, ["-c", script, file], { encoding: "utf8" });
  if (completed.status !== 0) {
    return { error: (completed.stderr || "python failed").trim().split("\n").pop() };
  }
  return JSON.parse(completed.stdout);
}

/** Every process that descends from a browser's process, with its command line. */
function descendantProcesses(ancestor) {
  let all = [];
  try {
    if (windows) {
      const listed = spawnSync("powershell", ["-NoProfile", "-Command", 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)`t$($_.ParentProcessId)`t$($_.CommandLine)" }'], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
      all = listed.stdout
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const [pid, parent, ...command] = line.split("\t");
          return { pid: Number(pid), parent: Number(parent), command: command.join(" ") };
        });
    } else {
      const listed = spawnSync("ps", ["-eo", "pid=,ppid=,args="], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
      all = listed.stdout
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [pid, parent, ...command] = line.trim().split(/\s+/);
          return { pid: Number(pid), parent: Number(parent), command: command.join(" ") };
        });
    }
  } catch {
    return [];
  }
  const family = new Set([ancestor]);
  // A few rounds are enough: browsers nest their processes two or three deep.
  for (let round = 0; round < 6; round += 1) {
    for (const entry of all) {
      if (family.has(entry.parent)) {
        family.add(entry.pid);
      }
    }
  }
  return all.filter((entry) => entry.pid !== ancestor && family.has(entry.pid));
}

function machine() {
  const processors = cpus();
  return {
    system: `${osVersion()} (${release()})`,
    processor: processors[0]?.model.trim() ?? "unknown",
    logicalProcessors: processors.length,
    memoryGigabytes: Math.round((totalmem() / 1024 ** 3) * 10) / 10,
    node: process.version,
  };
}

// --------------------------------------------------------------------------- one browser, driven through a small common interface

/** Chromium browsers and Firefox through Puppeteer; the Windows build of WebKit through Playwright. */
async function launch(id) {
  const spec = BROWSERS[id];
  if (id === "webkit") {
    const folder = option("playwright", "");
    if (!folder) {
      throw new Error("give the folder that holds playwright-core with --playwright");
    }
    process.env.PLAYWRIGHT_BROWSERS_PATH = option("webkit-cache", join(folder, "playwright-browsers"));
    const { webkit } = await import(pathToFileURL(join(folder, "node_modules", "playwright-core", "index.mjs")).href);
    const browser = await webkit.launch({ headless: true });
    const context = await browser.newContext({ acceptDownloads: true });
    const downloads = mkdtempSync(join(tmpdir(), "paperloom-downloads-webkit-"));
    return {
      kind: "playwright",
      version: `WebKit ${browser.version()} (Playwright build for Windows)`,
      newPage: () => context.newPage(),
      /** Click something that saves a file; gives the path of the saved file. */
      saveByClick: async (page, selector, name) => {
        const [download] = await Promise.all([page.waitForEvent("download", { timeout: 20_000 }), page.click(selector)]);
        const file = join(downloads, name);
        await download.saveAs(file);
        return file;
      },
      close: async () => {
        await browser.close();
        rmSync(downloads, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      },
    };
  }
  if (!spec.path || !existsSync(spec.path)) {
    throw new Error(`${spec.name} was not found at "${spec.path}"`);
  }
  // A profile of its own in a temporary folder: the visitor's own browser and its windows are not touched.
  const profile = mkdtempSync(join(tmpdir(), `paperloom-${id}-`));
  const downloads = mkdtempSync(join(tmpdir(), `paperloom-downloads-${id}-`));
  const browser = await puppeteer.launch({
    browser: id === "firefox" ? "firefox" : "chrome",
    executablePath: spec.path,
    headless: true,
    userDataDir: profile,
    // Firefox: save downloads into the test's folder without asking.
    ...(id === "firefox"
      ? { extraPrefsFirefox: { "browser.download.folderList": 2, "browser.download.dir": downloads, "browser.download.useDownloadDir": true, "browser.download.always_ask_before_handling_new_types": false, "browser.helperApps.neverAsk.saveToDisk": "application/zip,application/json,application/pdf" } }
      : {}),
    args: id === "firefox" ? [] : ["--no-first-run", "--no-default-browser-check", "--disable-extensions"],
    // Every call into a page is short (long steps are waited for by asking again), so a call that
    // does not come back within two minutes is a page that is gone.
    protocolTimeout: 120_000,
  });
  return {
    kind: "puppeteer",
    browser,
    chromium: id !== "firefox",
    version: await browser.version(),
    newPage: () => browser.newPage(),
    /** Click something that saves a file; gives the path of the saved file, or null if none appeared. */
    saveByClick: async (page, selector, name) => {
      if (id !== "firefox") {
        const root = await browser.target().createCDPSession();
        await root.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
      }
      await page.click(selector);
      const file = join(downloads, name);
      for (let round = 0; round < 40; round += 1) {
        await sleep(500);
        // A file that is still being written has a companion with another ending.
        if (existsSync(file) && readdirSync(downloads).every((entry) => !/\.(crdownload|part)$/.test(entry))) {
          return file;
        }
      }
      return null;
    },
    close: async () => {
      await browser.close().catch(() => undefined);
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      rmSync(downloads, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}

/** Record what a page (and, where the browser tells, its workers) asks for, and what it prints. */
function observe(page, record) {
  const entries = new Map();
  // Not every browser's driver can tell everything about a request; what it cannot tell is left out.
  const ask = (question, fallback) => {
    try {
      return question();
    } catch {
      return fallback;
    }
  };
  page.on("request", (request) => {
    const entry = {
      method: ask(() => request.method(), "GET"),
      url: request.url(),
      type: ask(() => request.resourceType(), "unknown"),
      hasBody: Boolean(ask(() => request.postData(), null)),
      stopped: null,
    };
    entries.set(request, entry);
    record.requests.push(entry);
  });
  // A request the browser itself refused (by the policy) was never sent; it is kept apart.
  page.on("requestfailed", (request) => {
    const failure = ask(() => request.failure(), null);
    const entry = entries.get(request);
    if (entry) {
      entry.stopped = (typeof failure === "string" ? failure : failure?.errorText) ?? "failed";
    }
  });
  page.on("console", (message) => {
    const type = typeof message.type === "function" ? message.type() : "log";
    if (type === "error" || type === "warning" || type === "warn") {
      record.console.push(`${type}: ${message.text()}`.slice(0, 400));
    }
  });
  page.on("pageerror", (error) => {
    record.errors.push(String(error?.message ?? error).slice(0, 400));
  });
  page.on("error", (error) => {
    record.crashes.push(String(error?.message ?? error).slice(0, 200));
  });
  page.on("crash", () => {
    record.crashes.push("the page crashed");
  });
}

const newRecord = () => ({ requests: [], console: [], errors: [], crashes: [] });

/** Did the browser refuse this request itself, because of the policy? */
function isStoppedByPolicy(request) {
  return typeof request.stopped === "string" && /BLOCKED_BY_CSP|BLOCKED_BY_CLIENT|csp|Content Security Policy|NS_ERROR_CONTENT_BLOCKED|blocked/i.test(request.stopped);
}

/** What is wrong with the browser's own record of requests; empty when nothing is. */
function judgeRequests(requests) {
  const problems = [];
  for (const request of requests) {
    const url = new URL(request.url);
    if (url.protocol === "blob:" || url.protocol === "data:" || url.protocol === "about:") {
      continue;
    }
    if (url.origin !== site && isStoppedByPolicy(request)) {
      // One of the check's own attempts, stopped by the browser before anything was sent.
      continue;
    }
    if (url.origin !== site) {
      problems.push(`${request.method} ${request.url}: another origin`);
    } else if (request.method !== "GET" || request.hasBody) {
      problems.push(`${request.method} ${url.pathname}: not a plain GET`);
    } else if (!isBuiltFile(url.pathname)) {
      problems.push(`GET ${url.pathname}: not a file of the build`);
    }
  }
  return problems;
}

async function waitForCheck(page, minutes) {
  const deadline = Date.now() + minutes * 60_000;
  for (;;) {
    const state = await page.evaluate(() => window.__paperloomCheck?.state ?? null).catch(() => "gone");
    if (state === "done") {
      return page.evaluate(() => window.__paperloomCheck.report);
    }
    if (state === "gone" || Date.now() > deadline) {
      return null;
    }
    await sleep(500);
  }
}

async function verify(id) {
  const spec = BROWSERS[id];
  const result = { browser: spec.name, engine: spec.engine, id, version: null, ran: new Date().toISOString(), machine: machine(), site, headersFrom: "out/_headers (the file Cloudflare Pages and Netlify read)", control, steps: [], problems: [] };
  const step = (name, ok, detail, value) => {
    result.steps.push({ name, status: ok === null ? "info" : ok ? "pass" : "fail", ...(detail ? { detail } : {}), ...(value === undefined ? {} : { value }) });
    if (ok === false) {
      result.problems.push(`${name}${detail ? `: ${detail}` : ""}`);
    }
    console.log(`[verify] ${id}: ${ok === null ? "info" : ok ? "ok  " : "FAIL"} ${name}${ok === false && detail ? ` - ${detail}` : ""}`);
  };

  let driver;
  try {
    driver = await launch(id);
  } catch (error) {
    step("The browser starts", false, String(error.message ?? error));
    return result;
  }
  result.version = driver.version;
  step("The browser starts", true, undefined, driver.version);

  try {
    // ----------------------------------------------------------------------- 1. the ordinary pages
    const logStart = readServerLog().length;
    const sinkStart = sinkHits.length;
    const ordinary = newRecord();
    const visitor = await driver.newPage();
    observe(visitor, ordinary);
    const links = new Set();
    for (const path of ["/", "/tools", "/privacy", "/security", "/terms", "/verification-build", "/engine-check"]) {
      await visitor.goto(`${site}${path}`, { waitUntil: driver.kind === "playwright" ? "networkidle" : "networkidle0", timeout: 60_000 });
      for (const href of await visitor.evaluate(() => Array.from(document.querySelectorAll("a[href]"), (link) => link.getAttribute("href")))) {
        links.add(href);
      }
    }
    // A static build holds the local tools only; nothing in it may point at a page that is not there, or at another site.
    const dead = [...links].filter((href) => {
      if (/^(mailto:|#)/.test(href)) {
        return false;
      }
      const url = new URL(href, site);
      return url.origin !== site || !isBuiltFile(url.pathname);
    });
    step("No link of the site leads to a page that is not in the build, or to another site", dead.length === 0, dead.slice(0, 8).join(", "), { linksChecked: links.size });
    // Moving between pages inside the application (its router fetches the next page's data).
    await visitor.goto(`${site}/`, { waitUntil: driver.kind === "playwright" ? "networkidle" : "networkidle0", timeout: 60_000 });
    await visitor.evaluate(() => document.querySelector('a[href="/engine-check"]')?.click());
    await sleep(1500);
    const routed = await visitor.evaluate(() => window.location.pathname);
    step("Moving between pages works under the policy", routed === "/engine-check", routed);
    const policyFacts = await visitor.evaluate(() => ({
      meta: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content") ?? null,
      closed: window.__paperloomClosed ?? null,
      firstScriptIsLockdown: (document.querySelector("script")?.textContent ?? "").includes("lockdown"),
      hydrated: Boolean(document.querySelector("[data-engine-check]")),
    }));
    step("Every page carries its policy, and the lock-down is its first script", Boolean(policyFacts.meta) && policyFacts.firstScriptIsLockdown && Array.isArray(policyFacts.closed), JSON.stringify(policyFacts.closed));
    step("The pages come alive (their scripts pass the policy)", policyFacts.hydrated === true);
    const engineEarly = [...ordinary.requests.map((request) => request.url), ...readServerLog().slice(logStart).map((entry) => entry.path)].filter((address) => /\/engine\/|\.wasm|turbopack-worker/.test(address));
    step("Ordinary pages fetch no engine file and start no worker", engineEarly.length === 0, engineEarly.slice(0, 3).join(", "));
    step("Ordinary pages print no error", ordinary.errors.length === 0 && ordinary.console.filter((line) => line.startsWith("error")).length === 0, [...ordinary.errors, ...ordinary.console].slice(0, 3).join(" | "), { console: ordinary.console.slice(0, 10) });
    const ordinaryProblems = [...judgeRequests(ordinary.requests), ...judgeServerLog(readServerLog().slice(logStart))];
    step("Ordinary pages only GET files of the build", ordinaryProblems.length === 0, ordinaryProblems.slice(0, 5).join(" | "), { requestsSeenByTheBrowser: ordinary.requests.length, requestsSeenByTheServer: readServerLog().length - logStart });
    step("Nothing was sent to another origin by ordinary pages", sinkHits.length === sinkStart, JSON.stringify(sinkHits.slice(sinkStart, sinkStart + 3)));
    const headers = await visitor.evaluate(async () => {
      const response = await fetch("/engine-check", { cache: "no-store" });
      return Object.fromEntries(["content-security-policy", "x-content-type-options", "referrer-policy", "permissions-policy", "cross-origin-opener-policy", "cross-origin-resource-policy", "connection-allowlist", "x-frame-options"].map((name) => [name, response.headers.get(name)]));
    });
    step("The response headers of out/_headers arrive", Boolean(headers["content-security-policy"]) && headers["x-content-type-options"] === "nosniff" && headers["referrer-policy"] === "no-referrer", JSON.stringify(headers), headers);
    await visitor.close();

    // ----------------------------------------------------------------------- 2. the engine check
    const checkLogStart = readServerLog().length;
    const checkSinkStart = sinkHits.length;
    const record = newRecord();
    const page = await driver.newPage();
    observe(page, record);
    const started = Date.now();
    await page.goto(`${site}/engine-check?auto=1${heavy ? "&heavy=1" : ""}&sink=${encodeURIComponent(sink)}`, { waitUntil: "load", timeout: 60_000 });
    const report = await waitForCheck(page, 15);
    if (!report) {
      step("The engine check runs to its end", false, record.crashes[0] ?? record.errors[0] ?? "no report within 15 minutes");
    } else {
      step("The engine check runs to its end", true, undefined, { seconds: Math.round((Date.now() - started) / 1000), totals: report.totals });
      result.report = report;
      const failed = report.sections.flatMap((section) => section.checks.filter((check) => check.status === "fail").map((check) => `${section.id}: ${check.name}${check.detail ? ` (${check.detail})` : ""}`));
      step("Every check of the page passes", failed.length === 0, failed.slice(0, 6).join(" | "), { failed });
    }
    step("The page did not crash", record.crashes.length === 0, record.crashes.join(" | "));
    if (report) {
      // What a person sees at the top of the page when the check has finished.
      try {
        await (driver.kind === "playwright" ? page.setViewportSize({ width: 1180, height: 760 }) : page.setViewport({ width: 1180, height: 760 }));
        await page.evaluate(() => window.scrollTo(0, 0));
        await sleep(300);
        await page.screenshot({ path: join(target, `${id}.png`) });
      } catch {
        // A picture is a convenience, not a result.
      }
    }

    const checkLog = readServerLog().slice(checkLogStart);
    const logProblems = judgeServerLog(checkLog);
    step("Record (b), the file server: only GET requests for files of the build, none with a body", logProblems.length === 0, logProblems.slice(0, 5).join(" | "), {
      requests: checkLog.length,
      // What the test server sent for each engine file (Brotli at quality 9; the build's budgets are measured at quality 11).
      engineFiles: Object.fromEntries(checkLog.filter((entry) => entry.path.startsWith("/engine/")).map((entry) => [entry.path, { sentBytes: entry.sentBytes, timesFetched: checkLog.filter((other) => other.path === entry.path).length }])),
      methods: [...new Set(checkLog.map((entry) => entry.method))],
    });
    const requestProblems = judgeRequests(record.requests);
    const sawWorkerRequests = record.requests.some((request) => /\/engine\/.*\.wasm/.test(request.url));
    step("Record (a), the browser's own: only GET requests to this site", requestProblems.length === 0, requestProblems.slice(0, 5).join(" | "), {
      requests: record.requests.length,
      includesTheWorkersRequests: sawWorkerRequests,
      attemptsStoppedByThePolicy: record.requests.filter((request) => new URL(request.url).origin !== site && isStoppedByPolicy(request)).map((request) => `${request.method} ${request.url} (${request.stopped})`),
    });
    const hits = sinkHits.slice(checkSinkStart);
    step("Record (c), the listener on another origin: nothing arrived", hits.length === 0, JSON.stringify(hits.slice(0, 5)), { hits: hits.length });
    result.network = { server: { requests: checkLog.length, problems: logProblems }, browser: { requests: record.requests.length, includesWorkers: sawWorkerRequests, problems: requestProblems }, otherOrigin: { hits } };
    result.console = { errors: record.errors.slice(0, 20), messages: record.console.slice(0, 40) };

    // ----------------------------------------------------------------------- 3. the files that came out
    if (report) {
      const archive = await page.evaluate(async () => {
        const blob = window.__paperloomCheck?.files?.["results.zip"];
        if (!blob) {
          return null;
        }
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let text = "";
        for (let offset = 0; offset < bytes.length; offset += 0x8000) {
          text += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
        }
        return btoa(text);
      });
      if (!archive) {
        step("The archive of several results opens in an independent reader", false, "the page kept no archive");
      } else {
        const file = join(work, `${id}-results.zip`);
        writeFileSync(file, Buffer.from(archive, "base64"));
        const inspected = inspectArchive(file);
        const expected = checkManifest.cases.find((entry) => entry.id === "protect-several").expected.outputs;
        const same = !inspected.error && inspected.bad === null && inspected.members.length === expected.length && inspected.members.every((member, index) => member.name === expected[index].name && member.sha256 === expected[index].sha256 && member.method === 0);
        step("The archive of several results opens in Python's zipfile and holds exactly the expected files", same, inspected.error ?? JSON.stringify(inspected.members.map((member) => member.name)), { archiveSha256: sha256(readFileSync(file)), members: inspected.members?.map((member) => ({ name: member.name, size: member.size })) });
        // And the way a visitor gets it: a click, and the browser's own download.
        try {
          const saved = await driver.saveByClick(page, '[data-save="archive"]', "results.zip");
          step("A result saved with a click arrives on disk unchanged", Boolean(saved) && sha256(readFileSync(saved)) === sha256(readFileSync(file)), saved ? "the saved file differs from the result" : "no file appeared in the download folder");
        } catch (error) {
          step("A result saved with a click arrives on disk unchanged", false, String(error.message ?? error).slice(0, 200));
        }
      }
    }
    await page.close().catch(() => undefined);

    // ----------------------------------------------------------------------- 4. memory until the browser refuses
    {
      const ramp = newRecord();
      const rampPage = await driver.newPage();
      observe(rampPage, ramp);
      await rampPage.goto(`${site}/engine-check?auto=1&only=ramp&sink=${encodeURIComponent(sink)}`, { waitUntil: "load", timeout: 60_000 });
      const rampReport = await waitForCheck(rampPage, 10);
      if (!rampReport) {
        step("Memory taken until the browser refuses: the page survives", false, ramp.crashes[0] ?? "the page did not answer any more", { crashes: ramp.crashes });
      } else {
        const section = rampReport.sections.find((entry) => entry.id === "ramp");
        const failed = (section?.checks ?? []).filter((check) => check.status === "fail");
        result.ramp = section;
        step("Memory taken until the browser refuses: a clean “out of memory”, and the page works on", failed.length === 0 && ramp.crashes.length === 0, failed.map((check) => `${check.name} (${check.detail ?? ""})`).join(" | "), section?.checks.find((check) => check.status === "info")?.value);
      }
      await rampPage.close().catch(() => undefined);
    }

    // ----------------------------------------------------------------------- 5. a task that ends with the page
    {
      // First the ordinary case: the visitor leaves while a task runs. That is not a failure of the
      // device, and no note may stay.
      const leaver = await driver.newPage();
      await leaver.goto(`${site}/engine-check?auto=1&only=interrupt`, { waitUntil: "load", timeout: 60_000 });
      await waitForCheck(leaver, 3);
      const whileRunning = await leaver.evaluate(() => sessionStorage.getItem("paperloom.task"));
      await leaver.goto(`${site}/privacy`, { waitUntil: "load", timeout: 60_000 });
      const afterLeaving = await leaver.evaluate(() => ({ task: sessionStorage.getItem("paperloom.task"), limit: localStorage.getItem("paperloom.limit") }));
      step("A page that is left on purpose while a task runs leaves no note behind", whileRunning !== null && afterLeaving.task === null && afterLeaving.limit === null, JSON.stringify({ whileRunning, afterLeaving }));
      await leaver.close().catch(() => undefined);
    }
    {
      const tab = await driver.newPage();
      await tab.goto(`${site}/engine-check?auto=1&only=interrupt`, { waitUntil: "load", timeout: 60_000 });
      const first = await waitForCheck(tab, 3);
      let ended = "nothing";
      let section = null;
      if (driver.kind === "puppeteer" && driver.chromium) {
        // The processes that run the pages are ended from outside, the way the system ends them when
        // memory is short: no event reaches the page.
        const root = await driver.browser.target().createCDPSession();
        const { processInfo } = await root.send("SystemInfo.getProcessInfo");
        const renderers = processInfo.filter((entry) => entry.type === "renderer").map((entry) => entry.id);
        for (const pid of renderers) {
          try {
            process.kill(pid);
          } catch {
            // Already gone.
          }
        }
        await sleep(2000);
        ended = `the ${renderers.length} processes that run this browser's pages were ended from outside`;
        // The page object of the test is as dead as the page; the tab itself is asked to open the address.
        try {
          const session = await tab.target().createCDPSession();
          await session.send("Page.navigate", { url: `${site}/engine-check?auto=1&only=interrupted` });
          const read = "JSON.stringify(window.__paperloomCheck && window.__paperloomCheck.state === 'done' ? window.__paperloomCheck.report : null)";
          for (let round = 0; round < 120 && !section; round += 1) {
            await sleep(500);
            const answer = await session.send("Runtime.evaluate", { expression: read, returnByValue: true }).catch(() => null);
            const report = answer?.result?.value ? JSON.parse(answer.result.value) : null;
            section = report?.sections.find((entry) => entry.id === "interrupted") ?? null;
          }
        } catch (error) {
          ended += ` (the tab could not be opened again: ${String(error.message ?? error).slice(0, 120)})`;
        }
      } else if (driver.kind === "puppeteer") {
        // Firefox: the processes that run web pages are children of the browser, marked as "tab".
        const contentProcesses = descendantProcesses(driver.browser.process()?.pid ?? -1).filter((entry) => /-contentproc/.test(entry.command) && /\btab\s*$/.test(entry.command));
        for (const entry of contentProcesses) {
          try {
            process.kill(entry.pid);
          } catch {
            // Already gone.
          }
        }
        await sleep(2500);
        if (contentProcesses.length > 0) {
          ended = `the ${contentProcesses.length} processes that run this browser's pages were ended from outside`;
          await tab.goto(`${site}/engine-check?auto=1&only=interrupted`, { waitUntil: "load", timeout: 30_000 }).catch((error) => {
            ended += ` (opening the tab again: ${String(error.message ?? error).slice(0, 100)})`;
          });
          const second = await waitForCheck(tab, 2);
          section = second?.sections.find((entry) => entry.id === "interrupted") ?? null;
        }
      }
      if (ended === "nothing") {
        step("A task that ends with the page is noticed afterwards", null, "not tested here: the test has no way to end this browser's page process from outside");
      } else if (!first || !section) {
        step("A task that ends with the page is noticed afterwards", false, "the page gave no report after it was ended", { ended });
      } else {
        const failed = section.checks.filter((check) => check.status === "fail");
        result.interrupted = { ended, checks: section.checks };
        step("A task that ends with the page is noticed afterwards, and the device gets a lower limit", failed.length === 0, failed.map((check) => `${check.name} (${check.detail ?? ""})`).join(" | "), { ended });
      }
      await tab.close().catch(() => undefined);
    }

    // ----------------------------------------------------------------------- 6. after everything
    const allProblems = judgeServerLog(readServerLog().slice(logStart));
    step("Over the whole run the site received nothing but GET requests for its files", allProblems.length === 0, allProblems.slice(0, 5).join(" | "), { requests: readServerLog().length - logStart });
    step("Over the whole run nothing reached another origin", sinkHits.length === sinkStart, JSON.stringify(sinkHits.slice(sinkStart, sinkStart + 5)));
  } catch (error) {
    step("The run completed", false, String(error?.stack ?? error).slice(0, 600));
  } finally {
    await driver.close().catch(() => undefined);
  }
  return result;
}

// --------------------------------------------------------------------------- run

const summary = [];
try {
  for (const id of wanted) {
    if (!BROWSERS[id]) {
      console.error(`[verify] unknown browser "${id}"`);
      continue;
    }
    console.log(`\n[verify] ===== ${BROWSERS[id].name} =====`);
    const result = await verify(id);
    writeFileSync(join(target, `${id}.json`), `${JSON.stringify(result, null, 2)}\n`);
    summary.push({ id, browser: result.browser, version: result.version, steps: result.steps.length, failed: result.problems.length, problems: result.problems });
  }
} finally {
  server.kill();
  sinkServer.close();
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

const all = readdirSync(target)
  .filter((name) => name.endsWith(".json") && !["summary.json", "connection-allowlist.json", "engine-memory-node.json"].includes(name))
  .map((name) => JSON.parse(readFileSync(join(target, name), "utf8")))
  .filter((entry) => Array.isArray(entry.steps));
writeFileSync(
  join(target, "summary.json"),
  `${JSON.stringify(
    all.map((entry) => ({
      id: entry.id,
      browser: entry.browser,
      engine: entry.engine,
      version: entry.version,
      ran: entry.ran,
      steps: entry.steps.length,
      failedSteps: entry.problems,
      checksOfThePage: entry.report?.totals ?? null,
      notTested: entry.steps.filter((entry2) => entry2.status === "info").map((entry2) => `${entry2.name}: ${entry2.detail ?? ""}`),
    })),
    null,
    2,
  )}\n`,
);

console.log("\n[verify] summary");
for (const entry of summary) {
  console.log(`[verify] ${entry.failed === 0 ? "PASS" : "FAIL"} ${entry.browser} ${entry.version ?? ""}: ${entry.steps - entry.failed} of ${entry.steps} steps${entry.failed ? `\n         ${entry.problems.join("\n         ")}` : ""}`);
}
process.exit(summary.some((entry) => entry.failed > 0) ? 1 : 0);
