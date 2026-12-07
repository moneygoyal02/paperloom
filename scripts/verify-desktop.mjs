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
// (out/_headers), opens the site's ordinary pages, runs the engine check, and then uses every local
// tool the way a visitor does (tests/ui/local-tools.mjs), with files that carry markers. It keeps
// three records of what the browser asked for:
//
//   (a) the browser's own record of requests, including those of workers, where the browser gives one;
//   (b) the log of the file server: everything that reached this site, with headers;
//   (c) a listener on another port: everything addressed to another origin.
//
// Allowed is: GET, for a file of the build, without a body. Anything else fails the run, (c) has
// to stay empty, and no marker may occur in any address, header or body. Before any browser runs,
// the records are shown to see a leak: by requests the script sends itself, and by the same walk
// on a tool that still uses the server (`npm run build` has to be the last server build for that;
// --no-control leaves it out and says so in the report).
//
// The report of each browser is written to the folder of the step that is being verified,
// docs/verification/phase-4b/ (--out for another folder). The folders of earlier steps are
// their records and are not written to again.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { createServer as createNetServer } from "node:net";
import { cpus, release, tmpdir, totalmem, version as osVersion } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import puppeteer from "puppeteer-core";

import { LOCAL_TOOL_SLUGS, prepareLocalFiles, resultFolders, SCENARIOS, Ui } from "../tests/ui/local-tools.mjs";
import { removeNewTraces, tracesInWindows } from "./browser-traces.mjs";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(projectRoot, "out");
const windows = process.platform === "win32";

function option(name, fallback) {
  const position = process.argv.indexOf(`--${name}`);
  return position > 0 && process.argv[position + 1] ? process.argv[position + 1] : fallback;
}
const flag = (name) => process.argv.includes(`--${name}`);

const wanted = option("browsers", "chrome,edge,brave").split(",").filter(Boolean);
const target = option("out", join(projectRoot, "docs", "verification", "phase-4b"));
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

// --------------------------------------------------------------------------- markers

// Every file of the walk through the tools has a name that occurs nowhere else and carries random
// strings in its text and in its details; the passwords and the texts that are typed are such
// strings too (tests/ui/make_local_files.py). None of them may occur in anything a browser sends:
// as it is, in small letters, as hexadecimal, as Base64 or as two-byte characters.
const walksTheTools = !flag("no-tools");
const marked = walksTheTools ? prepareLocalFiles({ markers: true }) : null;

function formsOf(value) {
  const bytes = Buffer.from(value, "latin1");
  const forms = [
    [value, "as it is"],
    [value.toLowerCase(), "in small letters"],
    [bytes.toString("hex"), "as hexadecimal"],
    [bytes.toString("hex").toUpperCase(), "as hexadecimal"],
    [Buffer.from(value, "utf16le").toString("latin1"), "as two-byte characters"],
  ];
  // Base64, wherever the text starts in what was encoded: the characters that this text alone decides.
  for (const lead of [0, 1, 2]) {
    const encoded = Buffer.concat([Buffer.alloc(lead), bytes]).toString("base64");
    forms.push([encoded.slice(Math.ceil((lead * 8) / 6), Math.floor(((lead + bytes.length) * 8) / 6)), "as Base64"]);
  }
  return forms;
}
const MARKER_FORMS = (marked?.markers ?? []).flatMap((marker) => formsOf(marker.value).map(([text, form]) => ({ text, form, what: marker.what })));

/** Where a marker occurs in what was sent; empty when nowhere. `sent` is a list of { where, text }. */
function findMarkers(sent) {
  const found = new Set();
  for (const piece of sent) {
    for (const marker of MARKER_FORMS) {
      if (piece.text.includes(marker.text)) {
        found.add(`${marker.what}, ${marker.form}, in ${piece.where}`);
      }
    }
  }
  return [...found];
}

function unescaped(address) {
  try {
    return decodeURIComponent(address);
  } catch {
    return address;
  }
}
const headerLines = (headers) => Object.entries(headers ?? {}).map(([name, value]) => `${name}: ${Array.isArray(value) ? value.join(", ") : value}`);
/** Everything the browser says it sent with a request, as one text. */
const sentByBrowser = (request) => ({ where: `the browser's record of ${request.method} ${request.url.slice(0, 120)}`, text: [request.method, request.url, unescaped(request.url), ...headerLines(request.headers), request.body ?? ""].join("\n") });
/** Everything the server received with a request, as one text. */
const sentToServer = (entry) => ({
  where: `the server's log of ${entry.method} ${entry.path}`,
  text: [entry.method, `${entry.path}${entry.query}`, unescaped(`${entry.path}${entry.query}`), ...headerLines(entry.headers), Buffer.from(entry.bodySample ?? "", "base64").toString("latin1")].join("\n"),
});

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

/**
 * A new profile of Firefox takes its first run as an installation, and a driver sets aside the notices
 * that would hold it back: from the profiles of this test Firefox 161 added "Firefox" and "Firefox Private
 * Browsing" to the visitor's Start menu, within seconds of every start. With these settings a profile
 * takes the start with Windows and the entry for private windows as done already, and does not weigh the
 * messages of its first run - which is what wrote the other entry: without the third setting it is back
 * five seconds after a start. What a browser adds all the same is taken away when it is closed
 * (scripts/browser-traces.mjs).
 *
 * A copy of Firefox kept only for tests should also carry the file distribution/policies.json that keeps
 * it from fetching updates (docs/05-testing.md, section 16), or the browser a record names is not the
 * browser of the next run.
 */
const FIREFOX_LEAVES_WINDOWS_ALONE = {
  "browser.startup.windowsLaunchOnLogin.alreadyApplied": true,
  "browser.privacySegmentation.createdShortcut": true,
  "browser.newtabpage.activity-stream.asrouter.providers.onboarding": JSON.stringify({ id: "onboarding", type: "local", localProvider: "OnboardingMessageProvider", enabled: false }),
};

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
  // Only for Firefox: the other browsers are installed ones, which the person at the computer may be
  // using while the test runs, and what they write then is not the test's to remove.
  const tracesBefore = id === "firefox" ? tracesInWindows(spec.path) : null;
  const browser = await puppeteer.launch({
    browser: id === "firefox" ? "firefox" : "chrome",
    executablePath: spec.path,
    headless: true,
    userDataDir: profile,
    // Firefox: save downloads into the test's folder without asking.
    ...(id === "firefox"
      ? { extraPrefsFirefox: { "browser.download.folderList": 2, "browser.download.dir": downloads, "browser.download.useDownloadDir": true, "browser.download.always_ask_before_handling_new_types": false, "browser.helperApps.neverAsk.saveToDisk": "application/zip,application/json,application/pdf", ...FIREFOX_LEAVES_WINDOWS_ALONE } }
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
      const own = browser.process();
      await browser.close().catch(() => undefined);
      // A browser whose page processes were ended from outside does not always go when it is asked
      // to: Firefox stayed, with its helpers, after the run. What this script started, it ends.
      if (own?.pid && own.exitCode === null) {
        await sleep(1500);
        if (own.exitCode === null) {
          if (process.platform === "win32") {
            spawnSync("taskkill", ["/T", "/F", "/PID", String(own.pid)], { windowsHide: true });
          } else {
            own.kill("SIGKILL");
          }
        }
      }
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      rmSync(downloads, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      if (tracesBefore) {
        for (const what of removeNewTraces(tracesBefore, tracesInWindows(spec.path))) {
          console.log(`[verify] ${id}: note While it ran, the browser ${what}; this was taken away again`);
        }
      }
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
    const body = ask(() => request.postData(), null) ?? null;
    const entry = {
      time: Date.now(),
      method: ask(() => request.method(), "GET"),
      url: request.url(),
      type: ask(() => request.resourceType(), "unknown"),
      hasBody: Boolean(body) || Boolean(ask(() => request.hasPostData(), false)),
      // Kept for the search for markers: everything the browser says it sent.
      headers: ask(() => request.headers(), {}) ?? {},
      body: typeof body === "string" ? body : body ? Buffer.from(body).toString("latin1") : "",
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
function judgeRequests(requests, origin = site) {
  const problems = [];
  for (const request of requests) {
    const url = new URL(request.url);
    if (url.protocol === "blob:" || url.protocol === "data:" || url.protocol === "about:") {
      continue;
    }
    if (url.origin !== origin && isStoppedByPolicy(request)) {
      // One of the check's own attempts, stopped by the browser before anything was sent.
      continue;
    }
    if (url.origin !== origin) {
      problems.push(`${request.method} ${request.url}: another origin`);
    } else if (request.method !== "GET" || request.hasBody) {
      problems.push(`${request.method} ${url.pathname}: not a plain GET`);
    } else if (!isBuiltFile(url.pathname)) {
      problems.push(`GET ${url.pathname}: not a file of the build`);
    }
  }
  return problems;
}

/**
 * A question to the browser with a deadline of its own. The driver waits two minutes for any
 * answer, and a tab whose process was ended may never give one: without this, a loop of such
 * questions holds a run up for hours (seen once, on 7 December 2026, in Chrome 139 on a
 * computer that was busy with other work: after the walk through the tools the tab that had
 * been ended did not come back).
 */
function within(promise, milliseconds, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: no answer within ${Math.round(milliseconds / 1000)} s`)), milliseconds);
  });
  // The question itself may still fail later, when nobody waits for it any more.
  promise.catch(() => undefined);
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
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

// --------------------------------------------------------------------------- the walk can see an upload

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port: found } = probe.address();
      probe.close(() => resolve(found));
    });
  });
}

/**
 * The control of docs/09-phase-2-plan.md, section 7.3: a test that cannot see a leak proves nothing.
 *
 * The same walk and the same records are pointed at a tool that still uses the server - in the
 * build with a server, which runs behind a small forwarder that keeps the log the file server of
 * the static build keeps. The file carries markers like the files of the real walk. The records
 * have to report the upload, and the search has to find the markers in it.
 *
 * Since step 4b of phase 4 one tool is left that does: EPUB to PDF. Its file is a book whose
 * title, author and one line are markers, stored in it without compression.
 */
async function controlOnAServerTool(browserId) {
  const outcome = { tool: "epub-to-pdf", build: "the build with a server (npm run build), behind a forwarder that logs every request", browser: BROWSERS[browserId].name, ok: false };
  const serverPort = await freePort();
  const forwarderPort = await freePort();
  const origin = `http://localhost:${forwarderPort}`;
  const dataFolder = mkdtempSync(join(tmpdir(), "paperloom-control-"));
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: projectRoot,
    env: {
      ...process.env,
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      PORT: String(serverPort),
      HOST: "127.0.0.1",
      APP_URL: origin,
      DATA_DIR: dataFolder,
      APP_SECRET: "control-test-secret-0123456789-abcdefghijklmnopqrstuvwxyz",
      QUEUE_MODE: "inline",
      TRUST_PROXY: "false",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));

  // The forwarder: passes every request on unchanged and writes down what the file server writes down.
  const log = [];
  const forwarder = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks);
      const url = new URL(request.url ?? "/", origin);
      log.push({ time: new Date().toISOString(), method: request.method, path: url.pathname, query: url.search, bodyBytes: body.length, headers: request.headers, bodySample: body.subarray(0, 1024 * 1024).toString("base64") });
      const passedOn = httpRequest({ host: "127.0.0.1", port: serverPort, method: request.method, path: request.url, headers: request.headers }, (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      });
      passedOn.on("error", () => {
        response.writeHead(502);
        response.end();
      });
      passedOn.end(body);
    });
  });
  await new Promise((resolve) => forwarder.listen(forwarderPort, "127.0.0.1", resolve));

  let driver = null;
  try {
    const deadline = Date.now() + 60_000;
    for (;;) {
      if (child.exitCode !== null) {
        throw new Error(`the build with a server did not start: ${output.trim().split("\n").pop() ?? ""} - run \`npm run build\` after \`npm run build:static\``);
      }
      if (await fetch(`http://127.0.0.1:${serverPort}/api/health`).then((answer) => answer.ok, () => false)) {
        break;
      }
      if (Date.now() > deadline) {
        throw new Error("the build with a server did not answer within a minute");
      }
      await sleep(200);
    }
    driver = await launch(browserId);
    const record = newRecord();
    const page = await driver.newPage();
    observe(page, record);
    const ui = new Ui(page, { kind: driver.kind, base: origin });
    await ui.open("/epub-to-pdf");
    await ui.upload([marked.files.book]);
    await ui.wait(() => document.querySelector('[data-testid="file-card"] [data-testid="file-ready"]')?.textContent.trim() === "Uploaded");
    await ui.start();
    outcome.taskEndedWith = (await ui.outcome()).state;
    await sleep(500);
    await page.close().catch(() => undefined);

    outcome.browserRecordFlags = judgeRequests(record.requests, origin).filter((problem) => /not a plain GET/.test(problem));
    outcome.serverLogFlags = judgeServerLog(log).filter((problem) => /not a GET/.test(problem));
    outcome.markersFound = findMarkers([...record.requests.map(sentByBrowser), ...log.map(sentToServer)]);
    const uploadSeenByBrowser = outcome.browserRecordFlags.some((problem) => /\/api\/uploads/.test(problem));
    const uploadSeenByServer = outcome.serverLogFlags.some((problem) => /\/api\/uploads.*with a body of \d+ bytes/.test(problem));
    const nameFound = outcome.markersFound.some((found) => /the name of the file used as book/.test(found));
    const contentFound = outcome.markersFound.some((found) => /(the title|the author|a line of text).*the file used as book.*the server's log/.test(found));
    outcome.ok = uploadSeenByBrowser && uploadSeenByServer && nameFound && contentFound;
    outcome.seen = { uploadInTheBrowsersRecord: uploadSeenByBrowser, uploadInTheServersLog: uploadSeenByServer, nameOfTheFile: nameFound, contentOfTheFile: contentFound };
  } catch (error) {
    outcome.error = String(error?.message ?? error).slice(0, 400);
  } finally {
    await driver?.close().catch(() => undefined);
    forwarder.close();
    await new Promise((resolve) => {
      if (child.exitCode !== null) {
        resolve();
        return;
      }
      child.once("exit", resolve);
      if (windows) {
        spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { windowsHide: true });
      } else {
        child.kill("SIGTERM");
      }
    });
    rmSync(dataFolder, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
  }
  return outcome;
}

// --------------------------------------------------------------------------- the tools, used like a visitor

/**
 * What a page may still fetch once files have been chosen: an engine module, a font file or a
 * file of one of the two helpers from other authors (qpdf, and Tesseract with what it has learned
 * about English) under its hashed name; a script of the build that is loaded when it is needed
 * (the engine's worker and the loaders of its modules, PDF.js for the previews with its own data files); a part of the
 * typeface the pages are set in (the browser fetches the letters of an alphabet when text in that
 * alphabet first appears on screen - a file name, or the text typed for a watermark); and the
 * router's data for a page of this site that a link on the page leads to. All of them are files
 * of the build, the same for every visitor, asked for with GET and without a body - which the
 * three records check for every request, before and after. What such a request can tell the host
 * is that this part of the site was needed, not which file, name or text needed it
 * (docs/11-phase-2b-verification.md). Anything else after that moment fails the walk.
 */
const AFTER_THE_FILES = [
  // The two files of the Office module end in .bin: each holds its parts compressed already.
  { what: "engine module, font or helper", test: /^\/engine\/[A-Za-z]+(-[A-Za-z]+)?-[0-9a-f]{16}\.(wasm|ttf|traineddata|bin)$/ },
  { what: "script of the build", test: /^\/_next\/static\/[^?]+\.js$/ },
  { what: "part of the pages' typeface", test: /^\/_next\/static\/media\/inter-[a-z-]+\.[\w-]+\.woff2$/ },
  { what: "PDF.js and its data", test: /^\/pdfjs\/[^?]+$/ },
  { what: "router data of a page of the site", test: /^\/[^?]*\.txt\?_rsc=[\w-]+$/ },
];

/**
 * The window the tools are used in: the same in every browser, and wide enough for the layout of
 * a computer (the options beside the files). Without it each driver takes a size of its own -
 * 800 by 600 in one, 1280 by 720 in the other - and the browsers would be shown two layouts.
 * The layouts of a tablet and a phone are walked by the browser test (tests/ui/smoke.mjs).
 */
const WALK_WINDOW = { width: 1280, height: 720 };

/**
 * The two files of the Office module - the converter of another author, and its fonts - by the
 * names they have in public/engine. Like the helpers they are no modules of the engine: a
 * scenario names them when its task fetches them, and no other task may.
 */
const OFFICE_FILES = ["office", "office-fonts"];

/**
 * The files of the two helpers from other authors, by the names they have in public/engine: as
 * the manifest of the engine lists them, so that a language added to the reader of scanned
 * pages is known here without a change. The files of the Office module are listed with them.
 */
const HELPER_FILES = [...Object.keys(JSON.parse(readFileSync(join(projectRoot, "public", "engine", "manifest.json"), "utf8")).helpers), ...OFFICE_FILES];

/** Where the picture of a page goes whose run failed: beside the other working files, not into the report. */
const failures = join(projectRoot, "tests", ".tmp", "verify-failures");

async function walkTheTools(driver, id) {
  const folders = resultFolders(join(work, `results-${id}`));
  const outcomes = [];
  for (const scenario of SCENARIOS) {
    const record = newRecord();
    const outcome = { id: scenario.id, tool: scenario.tool, title: scenario.title, covers: scenario.covers, draws: scenario.draws === true, places: scenario.places === true, signs: scenario.signs === true, helpers: scenario.helpers ?? [], status: "pass" };
    const logStart = readServerLog().length;
    const sinkStart = sinkHits.length;
    let chosenAt = null;
    let page = null;
    const started = Date.now();
    try {
      page = await driver.newPage();
      await (driver.kind === "playwright" ? page.setViewportSize(WALK_WINDOW) : page.setViewport(WALK_WINDOW));
      observe(page, record);
      const ui = new Ui(page, {
        kind: driver.kind,
        base: site,
        onFilesChosen: () => {
          chosenAt ??= Date.now();
        },
      });
      // `elsewhere` is the listener on another origin: a document that names addresses names addresses there,
      // and whatever was asked of them would stand in record (c).
      outcome.told = await scenario.run(ui, { files: marked.files, secrets: marked.secrets, folder: folders, saveByClick: driver.saveByClick, elsewhere: sink });
    } catch (error) {
      outcome.status = "fail";
      outcome.error = String(error?.message ?? error).slice(0, 600);
      // What the page looked like when it failed, for whoever looks into it. (WebKit's driver
      // puts a style sheet into the page for a picture, which the policy of the page refuses and
      // reports: in a run that has failed already, that report is one line more.)
      try {
        mkdirSync(failures, { recursive: true });
        await page?.screenshot({ path: join(failures, `${id}-${scenario.id}.png`) });
      } catch {
        // A picture is a convenience, not a result.
      }
    }
    outcome.milliseconds = Date.now() - started;
    // What is still on its way arrives in the records before they are read.
    await sleep(400);
    const log = readServerLog().slice(logStart);
    outcome.requests = { seenByTheBrowser: record.requests.length, seenByTheServer: log.length };
    outcome.problems = [...new Set([...judgeRequests(record.requests), ...judgeServerLog(log)])];
    const later =
      chosenAt === null
        ? []
        : [
            ...record.requests
              .filter((request) => request.time >= chosenAt)
              .map((request) => new URL(request.url))
              .filter((url) => !["blob:", "data:", "about:"].includes(url.protocol))
              .map((url) => `${url.pathname}${url.search}`),
            ...log.filter((entry) => Date.parse(entry.time) >= chosenAt).map((entry) => `${entry.path}${entry.query}`),
          ];
    outcome.fetchedAfterTheFilesWereChosen = [...new Set(later)].sort();
    // The modules of the engine the page asked for, by either record, during the whole scenario -
    // and the files of the two helpers from other authors, which are no modules of the engine.
    const engineFiles = [...new Set([...record.requests.map((request) => new URL(request.url).pathname), ...log.map((entry) => entry.path)].map((address) => /^\/engine\/([a-z]+(?:-[a-z]+)?)-[0-9a-f]{16}\.(?:wasm|traineddata|bin)$/.exec(address)?.[1]).filter(Boolean))].sort();
    outcome.engineModules = engineFiles.filter((name) => !HELPER_FILES.includes(name));
    // A browser fetches one of the two builds of Tesseract: the one without SIMD instructions stands for the other.
    outcome.helpersFetched = [...new Set(engineFiles.filter((name) => HELPER_FILES.includes(name)).map((name) => (name === "tesseract-plain" ? "tesseract" : name)))].sort();
    outcome.tesseractBuild = engineFiles.includes("tesseract-plain") ? "without SIMD instructions" : engineFiles.includes("tesseract") ? "with SIMD instructions" : null;
    outcome.notAllowedAfterTheFilesWereChosen = outcome.fetchedAfterTheFilesWereChosen.filter((address) => !AFTER_THE_FILES.some((kind) => kind.test.test(address)));
    outcome.markers = findMarkers([...record.requests.map(sentByBrowser), ...log.map(sentToServer)]);
    outcome.otherOrigin = sinkHits.slice(sinkStart).map((hit) => `${hit.method} ${hit.url}`);
    outcome.console = record.console.filter((line) => line.startsWith("error"));
    outcome.pageErrors = [...record.errors, ...record.crashes];
    outcomes.push(outcome);
    await page?.close().catch(() => undefined);
    console.log(`[verify] ${id}:   ${outcome.status === "pass" ? "ok  " : "FAIL"} ${scenario.title}${outcome.error ? ` - ${outcome.error.split("\n")[0]}` : ""}`);
  }
  return outcomes;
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
    for (const path of ["/", "/tools", "/privacy", "/security", "/terms", "/engine-check", "/merge-pdf", "/add-watermark"]) {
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
    // The build holds the local tools and no other: every tool the pages link to is one of them, and each of them has its page.
    const linkedTools = [...links].map((href) => new URL(href, site).pathname.slice(1)).filter((slug) => /^[a-z0-9]+(-[a-z0-9]+)+$/.test(slug) && !["engine-check", "verification-build"].includes(slug));
    const foreignTools = [...new Set(linkedTools)].filter((slug) => !LOCAL_TOOL_SLUGS.includes(slug));
    const missingTools = LOCAL_TOOL_SLUGS.filter((slug) => !builtFiles.has(`/${slug}.html`) || !linkedTools.includes(slug));
    // The three tools that left with step 4b of phase 4, and whatever still needs the server of a
    // development build: none of them has a page in a static build.
    const serverTools = ["pdf-to-word", "pdf-to-excel", "pdf-to-pdfa", "pdf-to-powerpoint", "epub-to-pdf", "html-to-pdf", "sign-pdf", "linearize-pdf"].filter((slug) => !LOCAL_TOOL_SLUGS.includes(slug) && builtFiles.has(`/${slug}.html`));
    step(`The build holds the ${LOCAL_TOOL_SLUGS.length} local tools and no other tool`, foreignTools.length === 0 && missingTools.length === 0 && serverTools.length === 0, `not local: ${[...foreignTools, ...serverTools].join(", ")}; missing: ${missingTools.join(", ")}`, { tools: LOCAL_TOOL_SLUGS });
    // PDF to TXT had a choice that needed a server until step 3c (recognising the text of scans). The
    // page says that this, too, happens on the device - and nothing on it speaks of a server.
    await visitor.goto(`${site}/pdf-to-txt`, { waitUntil: driver.kind === "playwright" ? "networkidle" : "networkidle0", timeout: 60_000 });
    const toolPage = await visitor.evaluate(() => ({ text: document.body.textContent, placeNotes: document.querySelectorAll('[data-testid="place-note"]').length, privacy: document.querySelector('[data-testid="privacy-line"]')?.textContent.trim() ?? "" }));
    step(
      "A tool page says that files stay on the device - recognising the text of scans included - and speaks of no server",
      /stay on this device/.test(toolPage.privacy) && toolPage.placeNotes === 0 && /Turn on OCR to recognise the text/.test(toolPage.text) && /It runs on your device like everything else/.test(toolPage.text) && !/development build|uploaded to the server|uses the server/i.test(toolPage.text),
      toolPage.privacy,
    );
    // Moving between pages inside the application (its router fetches the next page's data).
    await visitor.goto(`${site}/`, { waitUntil: driver.kind === "playwright" ? "networkidle" : "networkidle0", timeout: 60_000 });
    await visitor.evaluate(() => document.querySelector('main a[href="/split-pdf"]')?.click());
    await sleep(1500);
    const routed = await visitor.evaluate(() => window.location.pathname);
    step("Moving between pages works under the policy", routed === "/split-pdf", routed);
    const policyFacts = await visitor.evaluate(() => ({
      meta: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content") ?? null,
      closed: window.__paperloomClosed ?? null,
      firstScriptIsLockdown: (document.querySelector("script")?.textContent ?? "").includes("lockdown"),
      // The upload area names the limit of the device only once the page's scripts have run.
      hydrated: Boolean(document.querySelector('[data-testid="file-input"]')) && /on this device/.test(document.querySelector("main")?.textContent ?? ""),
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

    // ----------------------------------------------------------------------- 3b. every local tool, used like a visitor
    if (walksTheTools) {
      const walkLogStart = readServerLog().length;
      const walkSinkStart = sinkHits.length;
      const outcomes = await walkTheTools(driver, id);
      result.tools = outcomes;
      const failed = outcomes.filter((outcome) => outcome.status !== "pass");
      // A complete run ends with a result that was read - or, for the one tool whose PDF the browser
      // writes itself, with the document handed to the browser's print.
      const covered = new Set(outcomes.filter((outcome) => outcome.status === "pass" && ((outcome.told?.outputs?.length ?? 0) > 0 || outcome.told?.printed === true)).map((outcome) => outcome.tool));
      const withoutRun = LOCAL_TOOL_SLUGS.filter((slug) => !covered.has(slug));
      step(`Each of the ${LOCAL_TOOL_SLUGS.length} local tools runs from choosing files to reading the result (HTML to PDF: to the browser's own print)`, withoutRun.length === 0, `no complete run for: ${withoutRun.join(", ")}`, {
        window: `${WALK_WINDOW.width} x ${WALK_WINDOW.height}`,
        runs: outcomes.length,
        results: outcomes.reduce((sum, outcome) => sum + (outcome.told?.outputs?.length ?? 0), 0),
        seconds: Math.round(outcomes.reduce((sum, outcome) => sum + outcome.milliseconds, 0) / 1000),
      });
      step("Every run of the walk passes: password prompt, damaged file, batch, ZIP download, cancelling, the limit of the device", failed.length === 0, failed.map((outcome) => `${outcome.id}: ${outcome.error}`).join(" | "), {
        runs: outcomes.map((outcome) => ({ id: outcome.id, tool: outcome.tool, status: outcome.status, covers: outcome.covers, milliseconds: outcome.milliseconds })),
      });
      const leaks = outcomes.flatMap((outcome) => outcome.problems.map((problem) => `${outcome.id}: ${problem}`));
      step("While the tools are used, records (a) and (b) hold nothing but GET requests for files of the build, none with a body", leaks.length === 0, leaks.slice(0, 6).join(" | "), {
        requestsSeenByTheBrowser: outcomes.reduce((sum, outcome) => sum + outcome.requests.seenByTheBrowser, 0),
        requestsSeenByTheServer: outcomes.reduce((sum, outcome) => sum + outcome.requests.seenByTheServer, 0),
      });
      const late = outcomes.flatMap((outcome) => outcome.notAllowedAfterTheFilesWereChosen.map((address) => `${outcome.id}: ${address}`));
      const kinds = Object.fromEntries(AFTER_THE_FILES.map((kind) => [kind.what, [...new Set(outcomes.flatMap((outcome) => outcome.fetchedAfterTheFilesWereChosen.filter((address) => kind.test.test(address))))].sort()]));
      step("After the files are chosen, a page fetches only engine modules, fonts and helpers, scripts of the build, and data of the site's own pages", late.length === 0, late.slice(0, 6).join(" | "), kinds);
      // Four modules run tasks, and each of the three larger ones holds the core: a task fetches
      // one of them. The module that draws pages is five times the size of the core; the module
      // of the tools that put something on pages is a little larger than the core; the module
      // that signs holds that one and what a digital signature takes. (A task that fetches none
      // of them - fast web view is qpdf's work, and a printout the browser's - breaks no rule.)
      const moduleOf = (outcome) => (outcome.signs ? "sign" : outcome.draws ? "render" : outcome.places ? "edit" : "core");
      const whatItDoes = { sign: "makes a digital signature", render: "has to see the pages", edit: "puts something on pages", core: "does none of these" };
      const wrongModule = outcomes
        .filter((outcome) => ["core", "edit", "render", "sign"].some((module) => module !== moduleOf(outcome) && outcome.engineModules.includes(module)))
        .map((outcome) => `${outcome.id} (${whatItDoes[moduleOf(outcome)]}): ${outcome.engineModules.join(", ")}`);
      const fetchedBy = (module) => outcomes.filter((outcome) => moduleOf(outcome) === module && outcome.engineModules.includes(module)).length;
      step(
        "A task fetches one of the four modules that run tasks, and the right one: the one that signs only for a digital signature, the one that draws pages only where pages have to be seen, the one of the tools that put something on pages only for those, the core for everything else",
        wrongModule.length === 0 && fetchedBy("sign") > 0 && fetchedBy("render") > 0 && fetchedBy("edit") > 0 && fetchedBy("core") > 0,
        wrongModule.join(" | ") || `runs that fetched their module: core ${fetchedBy("core")}, edit ${fetchedBy("edit")}, render ${fetchedBy("render")}, sign ${fetchedBy("sign")}`,
        { modulesByScenario: Object.fromEntries(outcomes.map((outcome) => [outcome.id, outcome.engineModules])) },
      );
      // The two helpers from other authors are larger than the core of the engine: a task fetches
      // one only when it cannot do without it - qpdf for fast web view, Tesseract and what it has
      // learned about English for a scanned page -, and no other task fetches any of them.
      const helperProblems = outcomes
        .filter((outcome) => JSON.stringify(outcome.helpersFetched) !== JSON.stringify([...outcome.helpers].sort()))
        .map((outcome) => `${outcome.id}: fetched ${outcome.helpersFetched.join(", ") || "none"}, needs ${outcome.helpers.join(", ") || "none"}`);
      const helped = outcomes.filter((outcome) => outcome.helpers.length > 0);
      // The Office module is the largest file of the build by far: fetched by a task of the three
      // tools that convert Office documents, with the decoder that unpacks it, and by no other.
      const converting = outcomes.filter((outcome) => OFFICE_FILES.some((name) => outcome.helpers.includes(name)));
      const officeProblems = outcomes
        .filter((outcome) => OFFICE_FILES.some((name) => outcome.helpersFetched.includes(name) !== outcome.helpers.includes(name)))
        .map((outcome) => `${outcome.id}: fetched ${outcome.helpersFetched.join(", ") || "none"}, needs ${outcome.helpers.join(", ") || "none"}`);
      step(
        "The Office module and its fonts are fetched by the tasks that convert a Word, an Excel and a PowerPoint document, and by no other",
        officeProblems.length === 0 && ["word-to-pdf", "excel-to-pdf", "powerpoint-to-pdf"].every((tool) => converting.some((outcome) => outcome.tool === tool && outcome.status === "pass")),
        officeProblems.join(" | ") || `runs that converted: ${converting.map((outcome) => `${outcome.id} (${outcome.status})`).join(", ") || "none"}`,
        { byScenario: Object.fromEntries(converting.map((outcome) => [outcome.id, { fetched: outcome.helpersFetched, modules: outcome.engineModules }])) },
      );
      step(
        "The two helpers from other authors are fetched by the tasks that need them - qpdf for fast web view, Tesseract for the text of a scan - and by no other",
        helperProblems.length === 0 && helped.some((outcome) => outcome.helpers.includes("qpdf")) && helped.some((outcome) => outcome.helpers.includes("tesseract")),
        helperProblems.join(" | ") || "no run needed a helper",
        { helpersByScenario: Object.fromEntries(helped.map((outcome) => [outcome.id, outcome.helpersFetched])), tesseract: helped.map((outcome) => outcome.tesseractBuild).find(Boolean) ?? null },
      );
      // What needed a server until step 3c is offered by this build, and done on the device: the
      // eraser of the editor takes content out of a page. (Recognising the text of scans is a run of its own above.)
      const editor = outcomes.find((outcome) => outcome.id === "edit-pdf");
      const eraser = outcomes.find((outcome) => outcome.id === "edit-pdf-eraser");
      step(
        "Edit PDF offers its eraser, and what it erases is gone from the file",
        editor?.told?.eraserOffered === true && eraser?.status === "pass" && eraser.told?.erased === "Alpha page 1",
        editor && eraser ? `eraserOffered: ${JSON.stringify(editor.told?.eraserOffered)}, the run with the eraser: ${eraser.status}` : "the scenarios did not run",
      );
      const found = outcomes.flatMap((outcome) => outcome.markers.map((marker) => `${outcome.id}: ${marker}`));
      step(`None of the ${marked.markers.length} markers - names, text, details and passwords of the files, and what was typed - occurs in any address, header or body`, found.length === 0, found.slice(0, 6).join(" | "), {
        markers: marked.markers.length,
        formsSearchedFor: MARKER_FORMS.length,
        piecesSearched: outcomes.reduce((sum, outcome) => sum + outcome.requests.seenByTheBrowser + outcome.requests.seenByTheServer, 0),
      });
      const elsewhere = sinkHits.slice(walkSinkStart);
      step("While the tools are used, record (c) stays empty: nothing reaches another origin", elsewhere.length === 0, JSON.stringify(elsewhere.slice(0, 3)));
      const noisy = outcomes.flatMap((outcome) => [...outcome.console, ...outcome.pageErrors].map((line) => `${outcome.id}: ${line}`));
      step("The walk causes no error in a page and no violation of the policy", noisy.length === 0, noisy.slice(0, 5).join(" | "));

      // What is left in the browser when the tools have been used and their pages are closed.
      const keeper = await driver.newPage();
      await keeper.goto(`${site}/merge-pdf`, { waitUntil: "load", timeout: 60_000 });
      const kept = await keeper.evaluate(async () => {
        const entries = (store) => Object.fromEntries(Array.from({ length: store.length }, (_, index) => [store.key(index), store.getItem(store.key(index))]));
        return {
          localStorage: entries(localStorage),
          sessionStorage: entries(sessionStorage),
          cookies: document.cookie,
          databases: typeof indexedDB.databases === "function" ? (await indexedDB.databases()).map((database) => database.name) : null,
          caches: typeof caches === "undefined" ? null : await caches.keys().catch(() => null),
          serviceWorkers: navigator.serviceWorker ? (await navigator.serviceWorker.getRegistrations().catch(() => [])).length : 0,
        };
      });
      await keeper.close().catch(() => undefined);
      const keptText = JSON.stringify(kept);
      const keptMarkers = findMarkers([{ where: "the browser's storage", text: keptText }]);
      const empty = Object.keys(kept.localStorage).length === 0 && Object.keys(kept.sessionStorage).length === 0 && kept.cookies === "" && (kept.databases ?? []).length === 0 && (kept.caches ?? []).length === 0 && kept.serviceWorkers === 0;
      step("After the walk the browser keeps nothing: no stored note, cookie, database, cache or service worker, and no trace of a file", empty && keptMarkers.length === 0, keptText.slice(0, 300), kept);
      result.toolsNetwork = { serverRequests: readServerLog().length - walkLogStart, otherOrigin: elsewhere.length, markersFound: found.length };
    } else {
      step("The walk through the local tools", null, "left out on this run (--no-tools)");
    }

    // ----------------------------------------------------------------------- 3c. HTML to PDF: the frame keeps its document to itself
    if (walksTheTools) {
      // The page takes out of a document whatever names an address; the walk above shows that, and
      // would have reported a refusal of the policy as an error. This is the guard behind it: what
      // names an address inside the frame all the same is not fetched - neither a file of this
      // site, which the policy of the page around the frame allows, nor one of another origin.
      const guard = newRecord();
      const guardPage = await driver.newPage();
      observe(guardPage, guard);
      const picture = [...builtFiles].find((file) => /^\/[^/]+\.(svg|png|ico)$/.test(file)) ?? null;
      try {
        if (!picture) {
          throw new Error("the build has no picture at its top to ask for");
        }
        const ui = new Ui(guardPage, { kind: driver.kind, base: site });
        await ui.open("/html-to-pdf");
        await ui.wait(() => document.querySelector('[data-testid="action-hint"]')?.textContent.trim() === "Choose the HTML file to print.");
        await ui.press('[data-testid="html-tab-code"]');
        await ui.type('[data-testid="html-code"]', '<p id="line">A document that asks for nothing.</p>');
        await ui.wait(() => Boolean(document.querySelector('[data-testid="html-frame"]')?.contentDocument?.getElementById("line")));
        await sleep(300);
        const guardLogStart = readServerLog().length;
        const guardSinkStart = sinkHits.length;
        // Whether pictures come to be shown is asked of the pictures themselves, for two and a half
        // seconds: `addresses` are put into the frame's document (`where` "frame") or made by the page.
        const askFor = (where, addresses, sheet) =>
          guardPage.evaluate(
            async ({ place, wanted, styleSheet }) => {
              const inner = document.querySelector('[data-testid="html-frame"]').contentDocument;
              const images = wanted.map((address) => {
                const image = place === "frame" ? inner.createElement("img") : new Image();
                image.src = address;
                if (place === "frame") {
                  inner.body.appendChild(image);
                }
                return image;
              });
              if (styleSheet) {
                const link = inner.createElement("link");
                link.rel = "stylesheet";
                link.href = styleSheet;
                inner.head.appendChild(link);
              }
              const settle = (image) =>
                new Promise((resolve) => {
                  const started = Date.now();
                  const look = () => {
                    if (image.complete && image.naturalWidth > 0) {
                      resolve("shown");
                    } else if (Date.now() - started > 2500) {
                      resolve("not shown");
                    } else {
                      setTimeout(look, 100);
                    }
                  };
                  look();
                });
              return Promise.all(images.map(settle));
            },
            { place: where, wanted: addresses, styleSheet: sheet ?? null },
          );
        const inTheFrame = await askFor("frame", [picture, `${sink}/guard-picture.png`], `${sink}/guard-style.css`);
        await sleep(500);
        const arrived = readServerLog().slice(guardLogStart).map((entry) => `${entry.path}${entry.query}`);
        const elsewhere = sinkHits.slice(guardSinkStart).map((hit) => `${hit.method} ${hit.url}`);
        // The control: the same picture in the page around the frame, which may show the files of its own site.
        const [aroundTheFrame] = await askFor("page", [picture]);
        const kept = inTheFrame.every((state) => state === "not shown") && !arrived.includes(picture) && elsewhere.length === 0;
        step(
          "HTML to PDF: what names an address inside the frame is not fetched - a picture of this site, which the page around the frame does show, and a picture and a style sheet of another origin",
          kept && aroundTheFrame === "shown",
          JSON.stringify({ inTheFrame, aroundTheFrame, arrivedAtTheSite: arrived, arrivedElsewhere: elsewhere }),
          { picture, inTheFrame, aroundTheFrame, arrivedAtTheSite: arrived, arrivedElsewhere: elsewhere, refusalsInTheConsole: guard.console.length },
        );
      } catch (error) {
        step("HTML to PDF: what names an address inside the frame is not fetched", false, String(error?.message ?? error).slice(0, 300));
      }
      await guardPage.close().catch(() => undefined);
    }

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
        // A tab without a process does not have to answer at all, so every question to it has a
        // deadline of its own: the driver's is three minutes for each, and this loop asks many.
        try {
          const session = await within(tab.target().createCDPSession(), 15_000, "attaching to the tab");
          await within(session.send("Page.navigate", { url: `${site}/engine-check?auto=1&only=interrupted` }), 30_000, "opening the address in the tab");
          const read = "JSON.stringify(window.__paperloomCheck && window.__paperloomCheck.state === 'done' ? window.__paperloomCheck.report : null)";
          const deadline = Date.now() + 90_000;
          let unanswered = 0;
          while (!section && Date.now() < deadline && unanswered < 6) {
            await sleep(500);
            const answer = await within(session.send("Runtime.evaluate", { expression: read, returnByValue: true }), 5_000, "the tab").catch(() => undefined);
            unanswered = answer === undefined ? unanswered + 1 : 0;
            const report = answer?.result?.value ? JSON.parse(answer.result.value) : null;
            section = report?.sections.find((entry) => entry.id === "interrupted") ?? null;
          }
          if (!section) {
            ended += unanswered >= 6 ? " (the tab did not answer any more after it was asked to open the address)" : " (the tab gave no report within 90 s)";
          }
        } catch (error) {
          ended += ` (the tab could not be opened again: ${String(error.message ?? error).slice(0, 120)})`;
        }
        if (!section) {
          // What the step asks is what the next page of this site finds in the browser - and that
          // is as true of a new tab as of the old one, which has not come back.
          try {
            const next = await within(driver.newPage(), 30_000, "a new tab");
            await next.goto(`${site}/engine-check?auto=1&only=interrupted`, { waitUntil: "load", timeout: 60_000 });
            const second = await waitForCheck(next, 2);
            section = second?.sections.find((entry) => entry.id === "interrupted") ?? null;
            ended += section ? "; the report was read in a new tab" : "; a new tab gave no report either";
            await within(next.close(), 10_000, "closing the new tab").catch(() => undefined);
          } catch (error) {
            ended += `; a new tab could not be opened: ${String(error.message ?? error).slice(0, 120)}`;
          }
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
      // A tab whose process is gone may not answer the request to close either; the browser is closed after this anyway.
      await within(tab.close(), 10_000, "closing the tab").catch(() => undefined);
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

// Before any browser is judged: the walk and its records, on a tool that uses the server, see the upload.
if (walksTheTools && !flag("no-control")) {
  // In the first browser of the run that is there, so that its own record (a) is the one shown to see the upload.
  const controlBrowser = wanted.find((id) => BROWSERS[id] && (id === "webkit" ? option("playwright", "") !== "" : existsSync(BROWSERS[id].path)));
  if (!controlBrowser) {
    control.serverTool = { ok: false, error: "none of the browsers of this run was found, so the control could not be made" };
  } else {
    console.log(`[verify] control on a tool that uses the server, in ${BROWSERS[controlBrowser].name} ...`);
    control.serverTool = await controlOnAServerTool(controlBrowser);
  }
  console.log(`[verify] control: ${control.serverTool.ok ? `the walk sees the upload of a server tool (${control.serverTool.serverLogFlags.length} requests with a body in the server's log, ${control.serverTool.markersFound.length} marker hits)` : `THE WALK DID NOT REPORT THE UPLOAD OF A SERVER TOOL: ${JSON.stringify(control.serverTool).slice(0, 900)}`}`);
  if (!control.serverTool.ok) {
    server.kill();
    sinkServer.close();
    process.exit(1);
  }
} else if (walksTheTools) {
  control.serverTool = { ok: null, skipped: "--no-control: the walk was not shown to see an upload on this run" };
  console.log("[verify] control on a server tool: LEFT OUT (--no-control)");
}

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
