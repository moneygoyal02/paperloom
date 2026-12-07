/**
 * Browser test: drives the real website in headless Chrome the way a person would.
 *
 *   npm run build && npm run test:ui
 *
 * It starts its own production server on a free port with a private data folder,
 * walks through the pages on desktop, tablet and phone sizes, and runs real tasks
 * through the interface (files, options, progress, result, download).
 *
 * A tool either works on the visitor's device or still uses the server of this build
 * (src/lib/tools/registry.ts) - since step 4b of phase 4 that is one tool, EPUB to PDF, and what
 * is tested of uploading, of results kept on a server and of deleting them is tested with it.
 * The result of a server tool is sent back to the server's PDF inspector. The result of a local
 * tool exists in the browser tab only: it is read from there and looked at in this process,
 * with the same inspector called directly - and the test fails if the page of a local tool sent
 * anything at all (tests/ui/local-tools.mjs holds these runs, which scripts/verify-desktop.mjs
 * repeats on the static build in every desktop browser).
 *
 * Screenshots are written to tests/ui/screenshots. Any browser console error fails the run.
 *
 * Environment: CHROME_PATH (browser to use), PAPERLOOM_URL (test a running server instead),
 * ONLY (run only the checks whose name contains this text, e.g. ONLY=crop; several texts are
 * separated by "|").
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import puppeteer from "puppeteer-core";

import { LOCAL_TOOL_SLUGS, prepareLocalFiles, resultFolders, SCENARIOS, Ui } from "./local-tools.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SAMPLES = path.join(ROOT, "tests", ".tmp", "samples");
const SHOTS = path.join(ROOT, "tests", "ui", "screenshots");
const VIEWPORTS = {
  desktop: { width: 1440, height: 900, deviceScaleFactor: 1 },
  tablet: { width: 820, height: 1180, deviceScaleFactor: 1, hasTouch: true },
  mobile: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

const sample = (name) => path.join(SAMPLES, name);
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

// A second name for this computer, known only to the test browser. Opened through it, the site
// is in the position of a server reached from a phone on the same network: plain HTTP on an
// address that is neither localhost nor APP_URL, which browsers do not treat as a secure context.
const NETWORK_NAME = "paperloom-on-the-network.test";

// --------------------------------------------------------------------------- server and browser

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ];
  const found = candidates.find((candidate) => candidate && existsSync(candidate));
  if (!found) {
    throw new Error("No Chrome, Chromium or Edge was found. Set CHROME_PATH to run the browser test.");
  }
  return found;
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function startServer() {
  if (process.env.PAPERLOOM_URL) {
    return { url: process.env.PAPERLOOM_URL.replace(/\/+$/, ""), stop: async () => undefined, log: () => "" };
  }
  if (!existsSync(path.join(ROOT, ".next", "BUILD_ID"))) {
    throw new Error("No production build found. Run `npm run build` first.");
  }
  if (!existsSync(sample("report.pdf"))) {
    const python = path.join(ROOT, "engine", ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
    const made = spawnSync(existsSync(python) ? python : "python3", ["-m", "pytest", "tests/export_samples.py", "-q"], { cwd: path.join(ROOT, "engine"), env: { ...process.env, SAMPLES_DIR: SAMPLES }, encoding: "utf8" });
    if (made.status !== 0) {
      throw new Error(`Could not generate the sample documents:\n${made.stdout}\n${made.stderr}`);
    }
  }
  const port = await freePort();
  const dataDir = path.join(ROOT, "tests", ".tmp", `data-ui-${Date.now().toString(36)}`);
  mkdirSync(dataDir, { recursive: true });
  const url = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    PORT: String(port),
    HOST: "127.0.0.1",
    APP_URL: url,
    DATA_DIR: dataDir,
    APP_SECRET: "ui-test-secret-0123456789-abcdefghijklmnopqrstuvwxyz",
    QUEUE_MODE: "inline",
    WORKER_CONCURRENCY: "2",
    TRUST_PROXY: "false",
    MAX_FILE_MB: "50",
    MAX_OFFICE_FILE_MB: "15",
    MAX_FILES_PER_TASK: "10",
    MAX_BATCH_FILES: "5",
    RATE_LIMIT_UPLOADS_PER_MINUTE: "100000",
    RATE_LIMIT_JOBS_PER_MINUTE: "100000",
    RATE_LIMIT_API_PER_MINUTE: "1000000",
  };
  const child = spawn(process.execPath, ["server.mjs"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk.toString("utf8")));
  child.stderr.on("data", (chunk) => (output += chunk.toString("utf8")));
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (child.exitCode !== null) {
      throw new Error(`The server exited during start-up:\n${output}`);
    }
    try {
      if ((await fetch(`${url}/api/health`)).ok) {
        break;
      }
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline) {
      throw new Error(`The server did not start:\n${output}`);
    }
    await sleep(200);
  }
  return {
    url,
    log: () => output,
    stop: async () => {
      await new Promise((resolve) => {
        child.once("exit", resolve);
        if (process.platform === "win32") {
          spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { windowsHide: true });
        } else {
          child.kill("SIGTERM");
        }
      });
      for (let attempt = 0; attempt < 20; attempt += 1) {
        try {
          rmSync(dataDir, { recursive: true, force: true });
          break;
        } catch {
          await sleep(250);
        }
      }
    },
  };
}

// --------------------------------------------------------------------------- test bookkeeping

const results = [];
const problems = [];
let server;
let browser;

/** Console noise that is not a defect of the site. */
function ignorable(text) {
  return /Download the React DevTools|favicon\.ico/.test(text);
}

async function newPage(viewport = "desktop") {
  const page = await browser.newPage();
  await page.setViewport(VIEWPORTS[viewport]);
  if (viewport === "mobile") {
    await page.setUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1");
  }
  page.setDefaultTimeout(45_000);
  // Everything the page asks for, for the check that a tool that works on the device sends nothing.
  page.sent = [];
  page.on("request", (request) => {
    page.sent.push({ method: request.method(), url: request.url(), body: Boolean(request.hasPostData?.() || request.postData()) });
  });
  const expected = new Set();
  page.expectFailure = (pattern) => expected.add(pattern);
  page.on("console", (message) => {
    if (message.type() === "error" && !ignorable(message.text()) && ![...expected].some((pattern) => pattern.test(message.text()))) {
      problems.push(`console error on ${page.url()}: ${message.text()}`);
    }
  });
  page.on("pageerror", (error) => problems.push(`uncaught error on ${page.url()}: ${error.message}\n${(error.stack ?? "").split("\n").slice(0, 30).join("\n")}`));
  page.on("response", (response) => {
    const status = response.status();
    const target = response.url();
    if (status >= 500 || (status === 404 && !/favicon/.test(target))) {
      if (![...expected].some((pattern) => pattern.test(target) || pattern.test(String(status)))) {
        problems.push(`HTTP ${status} for ${target}`);
      }
    }
  });
  return page;
}

/** Whether a check is wanted: all are, unless ONLY names parts of the names of those that are (several, separated by "|"). */
function wantedCheck(name) {
  const only = (process.env.ONLY ?? "").split("|").map((part) => part.trim().toLowerCase()).filter(Boolean);
  return only.length === 0 || only.some((part) => name.toLowerCase().includes(part));
}

async function step(name, action) {
  if (!wantedCheck(name)) {
    return;
  }
  const started = Date.now();
  const before = problems.length;
  try {
    await action();
    const fresh = problems.slice(before);
    if (fresh.length) {
      throw new Error(`browser problems: ${fresh.join(" | ")}`);
    }
    results.push({ name, ok: true, ms: Date.now() - started });
    console.log(`  ok   ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
  } catch (error) {
    results.push({ name, ok: false, ms: Date.now() - started, error: error instanceof Error ? error.message : String(error) });
    console.log(`  FAIL ${name}\n       ${(error instanceof Error ? error.stack || error.message : String(error)).split("\n").slice(0, 40).join("\n       ")}`);
    const pages = await browser.pages();
    const last = pages[pages.length - 1];
    if (last) {
      await last.screenshot({ path: path.join(SHOTS, `FAILED-${name.replace(/[^a-z0-9]+/gi, "-").slice(0, 60)}.png`) }).catch(() => undefined);
    }
  }
}

async function shot(page, name, fullPage = false) {
  await sleep(400); // let entrance animations finish, so the picture shows the settled state
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage });
}

async function open(page, target) {
  const response = await page.goto(server.url + target, { waitUntil: "networkidle2" });
  assert.ok(response && response.status() < 400, `${target} answered ${response?.status()}`);
  await page.waitForSelector("h1");
}

async function assertNoOverflow(page, label) {
  const overflow = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const offenders = [];
    for (const element of document.querySelectorAll("body *")) {
      const box = element.getBoundingClientRect();
      if (box.width > 0 && box.right > width + 1 && getComputedStyle(element).position !== "fixed") {
        let clipped = false;
        for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
          const style = getComputedStyle(parent);
          if (style.overflowX !== "visible" || style.overflow !== "visible") {
            clipped = true;
            break;
          }
        }
        if (!clipped) {
          offenders.push(`${element.tagName.toLowerCase()}.${String(element.className).split(" ").slice(0, 3).join(".")} (${Math.round(box.right)} > ${width})`);
        }
      }
    }
    return { scrollWidth: document.documentElement.scrollWidth, width, offenders: offenders.slice(0, 5) };
  });
  assert.ok(overflow.scrollWidth <= overflow.width + 1, `${label}: the page scrolls sideways (${overflow.scrollWidth} > ${overflow.width}); ${overflow.offenders.join(", ")}`);
}

// --------------------------------------------------------------------------- helpers for tool pages

async function upload(page, files, selector = '[data-testid="file-input"]') {
  const input = await page.waitForSelector(selector, { visible: false });
  await input.uploadFile(...files.map(sample));
}

async function runTool(page, timeout = 180_000) {
  await page.waitForFunction(
    () => {
      const buttons = [...document.querySelectorAll('[data-testid="action-button"]')].filter((button) => button.offsetParent !== null);
      return buttons.length > 0 && buttons.every((button) => !button.disabled);
    },
    { timeout: 60_000 },
  );
  const hint = await page.$eval('[data-testid="action-hint"]', (element) => element.textContent.trim());
  assert.equal(hint, "", `the action is not ready: ${hint}`);
  await page.evaluate(() => {
    const button = [...document.querySelectorAll('[data-testid="action-button"]')].find((candidate) => candidate.offsetParent !== null);
    button.click();
  });
  await page.waitForFunction(() => document.querySelector('[data-testid="result-panel"]') || document.querySelector('[data-testid="job-error"]'), { timeout });
  const failure = await page.$('[data-testid="job-error"]');
  if (failure) {
    throw new Error(`the task failed: ${await failure.evaluate((element) => element.textContent)}`);
  }
}

/**
 * The engine's inspector, called in this process: what /api/inspect answers, for a file on disk.
 * The result of a local tool never reaches a server, so the server cannot be asked about it.
 */
function inspectFile(file, action, extra = {}) {
  const python = path.join(ROOT, "engine", ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  const job = { action: "inspect", inspect: action, inputs: [{ path: file, name: path.basename(file), kind: "pdf", role: "main", password: extra.password ?? null }], options: extra, outputDir: path.dirname(file) };
  const completed = spawnSync(python, ["-X", "utf8", "-m", "pdfengine"], { cwd: path.join(ROOT, "engine"), input: JSON.stringify(job), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const messages = completed.stdout
    .split("\n")
    .filter((line) => line.trim().startsWith("{"))
    .map((line) => JSON.parse(line));
  const answer = messages.find((message) => message.event === "result");
  if (answer) {
    return answer.data;
  }
  const failure = messages.find((message) => message.event === "error");
  return { error: { code: failure?.code ?? "INTERNAL", message: failure?.message ?? (completed.stderr || "the inspector gave no answer").trim().split("\n").pop() } };
}

/**
 * Look at a result file. One that a server tool made is sent back to the server's inspector, from
 * inside the page (same cookies). One that a local tool made is read out of the tab - its address
 * starts with "blob:" - and inspected in this process; `local` tells which it was.
 */
async function inspectResult(page, action = "info", extra = {}, index = 0) {
  const link = await page.evaluate((position) => {
    const anchor = document.querySelectorAll('[data-testid="output-link"]')[position];
    return { address: anchor.getAttribute("href"), name: anchor.getAttribute("download") };
  }, index);
  if (!link.address.startsWith("blob:")) {
    const checked = await page.evaluate(
      async (inspection, more, position) => {
        const anchor = document.querySelectorAll('[data-testid="output-link"]')[position];
        const file = await fetch(anchor.getAttribute("href"));
        const blob = await file.blob();
        const head = new Uint8Array(await blob.slice(0, 5).arrayBuffer());
        const sent = await fetch("/api/uploads?tool=compress-pdf", { method: "POST", headers: { "X-File-Name": "check.pdf", "Content-Type": "application/octet-stream" }, body: blob });
        const uploaded = await sent.json();
        const response = await fetch("/api/inspect", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ uploadId: uploaded.id, action: inspection, ...more }) });
        return { status: file.status, disposition: file.headers.get("content-disposition"), magic: String.fromCharCode(...head), size: blob.size, inspect: await response.json() };
      },
      action,
      extra,
      index,
    );
    return { ...checked, local: false, name: /filename="([^"]+)"/.exec(checked.disposition ?? "")?.[1] ?? link.name };
  }
  const data = await page.evaluate(async (address) => {
    const bytes = new Uint8Array(await (await fetch(address)).arrayBuffer());
    let text = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      text += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(text);
  }, link.address);
  const bytes = Buffer.from(data, "base64");
  const folder = mkdtempSync(path.join(tmpdir(), "paperloom-result-"));
  try {
    const file = path.join(folder, "result.pdf");
    writeFileSync(file, bytes);
    return { status: 200, disposition: null, local: true, name: link.name, magic: bytes.subarray(0, 5).toString("latin1"), size: bytes.length, inspect: inspectFile(file, action, extra) };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Where the result says it is, and whether the page of a local tool kept everything to itself. */
async function assertMadeOnThisDevice(page, label) {
  const place = await page.$eval('[data-testid="result-place"]', (element) => element.textContent.trim());
  assert.match(place, /Made on this device/, `${label}: the result says “${place}”`);
  const addresses = await page.$$eval('[data-testid="output-link"], [data-testid="download-all"]', (links) => links.map((link) => link.getAttribute("href")));
  assert.ok(addresses.length > 0 && addresses.every((address) => address.startsWith("blob:")), `${label}: results are offered at ${addresses.join(", ")}`);
  assertNothingSent(page, label);
}

/** A page that only ever asked for files: no request with a body, none that is not a GET, none to the task routes of the server. */
function assertNothingSent(page, label) {
  const sent = page.sent.filter((request) => !/^(blob|data):/.test(request.url) && (request.method !== "GET" || request.body || /\/api\/(uploads|jobs|inspect)/.test(request.url)));
  assert.deepEqual(
    sent.map((request) => `${request.method} ${new URL(request.url).pathname}`),
    [],
    `${label}: the page sent something`,
  );
}

/** A point on the page being edited, as window coordinates. Scrolls so that the point is on screen. */
async function overlayPoint(page, fractionX, fractionY, scroll = true) {
  const overlay = await page.waitForSelector('[data-testid="editor-overlay"]');
  if (scroll) {
    // "instant": the site scrolls smoothly, and a click sent during the animation would miss.
    await overlay.evaluate((element, fraction) => {
      const box = element.getBoundingClientRect();
      window.scrollBy({ top: box.top + box.height * fraction - window.innerHeight / 2, behavior: "instant" });
    }, fractionY);
    await sleep(100);
  }
  const box = await overlay.boundingBox();
  return { x: box.x + box.width * fractionX, y: box.y + box.height * fractionY };
}

/** Replace the content of a text field, the way select-all and typing does. */
async function retype(page, selector, text) {
  const field = await page.waitForSelector(selector);
  await field.focus();
  await field.evaluate((element) => element.select());
  await page.keyboard.press("Backspace");
  await page.keyboard.type(text);
}

/** The centre of an element in window coordinates, scrolled into view first. */
async function centreOf(page, selector) {
  const element = await page.waitForSelector(selector);
  await element.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
  await sleep(100);
  const box = await element.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
}

async function drag(page, from, to, steps = 12) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let index = 1; index <= steps; index += 1) {
    await page.mouse.move(from.x + ((to.x - from.x) * index) / steps, from.y + ((to.y - from.y) * index) / steps);
    await sleep(15);
  }
  await page.mouse.up();
}

async function clickText(page, selector, text) {
  const clicked = await page.evaluate(
    (css, label) => {
      const target = [...document.querySelectorAll(css)].find((element) => element.textContent.trim().includes(label) && element.offsetParent !== null);
      if (target) {
        target.click();
      }
      return Boolean(target);
    },
    selector,
    text,
  );
  assert.ok(clicked, `no visible ${selector} with the text “${text}”`);
}

// --------------------------------------------------------------------------- the walk-through

async function pagesAndLayout() {
  const targets = ["/", "/tools", "/merge-pdf", "/edit-pdf", "/security", "/privacy", "/terms"];
  for (const viewport of Object.keys(VIEWPORTS)) {
    await step(`pages render without sideways scrolling (${viewport})`, async () => {
      const page = await newPage(viewport);
      for (const target of targets) {
        await open(page, target);
        await assertNoOverflow(page, `${target} at ${viewport}`);
        if (["/", "/tools", "/merge-pdf", "/security"].includes(target)) {
          await shot(page, `${viewport}${target === "/" ? "-home" : target.replace(/\//g, "-")}`, target === "/");
        }
      }
      await page.close();
    });
  }

  await step("homepage has the hero upload, popular tools, six categories, how-it-works and FAQ", async () => {
    const page = await newPage("desktop");
    await open(page, "/");
    const facts = await page.evaluate(() => ({
      title: document.title,
      h1: document.querySelector("h1")?.textContent ?? "",
      toolLinks: new Set([...document.querySelectorAll("main a[href^='/']")].map((link) => link.getAttribute("href")).filter((href) => /-pdf|-pages|-text|-images|-shapes|-signatures|-annotations|-forms|-metadata|-permissions|-numbers|-watermark|-to-/.test(href))).size,
      headings: [...document.querySelectorAll("h2")].map((heading) => heading.textContent.trim()),
      faqItems: document.querySelectorAll("#faq details, #faq [aria-expanded]").length,
      footerLinks: document.querySelectorAll("footer a").length,
      heroButton: [...document.querySelectorAll("button")].some((button) => button.textContent.trim() === "Select files"),
    }));
    assert.match(facts.title, /Paperloom/);
    assert.ok(facts.h1.length > 10);
    assert.equal(facts.toolLinks, 43, `the homepage links to ${facts.toolLinks} tools`);
    assert.ok(facts.heroButton, "the hero upload button is missing");
    assert.ok(facts.headings.length >= 5, `sections found: ${facts.headings.join(" | ")}`);
    assert.ok(facts.faqItems >= 4, "the FAQ is missing");
    assert.ok(facts.footerLinks >= 47, `the footer lists the 43 tools and the service pages (${facts.footerLinks} links)`);
    await page.close();
  });

  await step("homepage tool explorer: category tabs and the search box narrow the list", async () => {
    const page = await newPage("desktop");
    await open(page, "/");
    const shown = () => page.$$eval("#tools a[href^='/']", (links) => links.map((link) => link.getAttribute("href")));
    assert.equal((await shown()).length, 43);
    await clickText(page, '#tools [role="tab"]', "Optimize PDF");
    await page.waitForFunction(() => document.querySelectorAll("#tools a[href^='/']").length === 5);
    assert.ok((await shown()).includes("/compress-pdf"), "the Optimize tab lists the optimize tools");
    await clickText(page, '#tools [role="tab"]', "All tools");
    await page.type('#tools input[type="search"]', "watermark");
    await page.waitForFunction(() => document.querySelectorAll("#tools a[href^='/']").length <= 3);
    const found = await shown();
    assert.ok(found.includes("/add-watermark") && found.length >= 1, `searching “watermark” shows ${JSON.stringify(found)}`);
    await retype(page, '#tools input[type="search"]', "zzzz");
    await page.waitForFunction(() => document.querySelector("#tools").textContent.includes("No tool matches"));
    assert.equal((await shown()).length, 0);
    await page.close();
  });

  await step("desktop navigation: the mega menu lists every tool and navigates, and a new page starts at its top", async () => {
    const page = await newPage("desktop");
    await open(page, "/");
    await clickText(page, "header nav button", "All tools");
    await page.waitForFunction(() => document.querySelectorAll("header a[href]").length > 43);
    await shot(page, "desktop-mega-menu");
    await Promise.all([page.waitForNavigation(), clickText(page, "header a", "Compress PDF")]);
    assert.ok(page.url().endsWith("/compress-pdf"));
    await page.waitForSelector('[data-testid="file-input"]', { visible: false });

    // A page change has to show the new page from its top. The site scrolls smoothly to anchors, and
    // Next.js only switches that off for the change when the root element declares it; otherwise the
    // new page glides upwards from wherever the visitor was.
    await open(page, "/");
    const scrolling = await page.evaluate(() => ({
      style: getComputedStyle(document.documentElement).scrollBehavior,
      declared: document.documentElement.getAttribute("data-scroll-behavior"),
    }));
    assert.ok(scrolling.style !== "smooth" || scrolling.declared === "smooth", "the pages scroll smoothly without declaring it, so a page change glides to the top instead of starting there");
    const card = await page.waitForSelector('main a[href="/split-pdf"]');
    await card.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
    assert.ok((await page.evaluate(() => window.scrollY)) > 200, "the link used for this check is not far enough down the page");
    await Promise.all([page.waitForFunction(() => location.pathname === "/split-pdf"), card.click()]);
    await page.waitForSelector('[data-testid="file-input"]', { visible: false });
    assert.equal(await page.evaluate(() => window.scrollY), 0, "the new page does not start at its top");
    await page.close();
  });

  await step("mobile navigation: the drawer opens, expands a category and navigates", async () => {
    const page = await newPage("mobile");
    await open(page, "/");
    await page.click('button[aria-label="Open menu"]');
    const drawer = await page.waitForSelector('[data-testid="mobile-drawer"]');
    const panel = await drawer.boundingBox();
    assert.ok(panel.height >= 840 && panel.y === 0, `the menu covers the full height of the screen (it is ${Math.round(panel.height)} px tall at y=${panel.y})`);
    assert.ok(panel.x + panel.width <= 390.5 && panel.width >= 300, "the menu fits the width of the screen");
    const reachable = await page.evaluate(() => {
      const visible = (element) => {
        const box = element.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest('[data-testid="mobile-drawer"]') !== null;
      };
      const panelElement = document.querySelector('[data-testid="mobile-drawer"]');
      return {
        categories: [...panelElement.querySelectorAll("button[aria-expanded]")].filter(visible).length,
        note: visible(panelElement.querySelector('[data-testid="drawer-note"]')),
        accountControls: [...panelElement.querySelectorAll("a, button")].map((element) => element.textContent.trim()).filter((label) => /^(Sign up|Log in|Log out|Pricing|Account and history)$/.test(label)),
      };
    });
    assert.equal(reachable.categories, 6, "all six categories can be tapped");
    assert.ok(reachable.note, "the menu says that the tools are free and need no account");
    assert.deepEqual(reachable.accountControls, [], "the menu offers no sign-in, sign-up or pricing");
    await clickText(page, '[data-testid="mobile-drawer"] button', "Organize PDF");
    await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="mobile-drawer"] a')].some((link) => link.textContent.trim() === "Merge PDF" && link.offsetParent !== null));
    await shot(page, "mobile-menu");
    await Promise.all([page.waitForNavigation(), clickText(page, '[data-testid="mobile-drawer"] a', "Split PDF")]);
    assert.ok(page.url().endsWith("/split-pdf"));
    await page.waitForFunction(() => !document.querySelector('button[aria-label="Close menu"]'), { timeout: 5000 }).catch(() => {
      throw new Error("the drawer stayed open after navigating");
    });
    const header = await page.evaluate(() => ({
      menu: Boolean(document.querySelector('button[aria-label="Open menu"]')?.offsetParent),
      visibleLinks: [...document.querySelectorAll("header a")].filter((link) => link.offsetParent !== null).map((link) => link.textContent.trim()),
    }));
    assert.ok(header.menu, "the menu button is visible on a phone");
    assert.deepEqual(header.visibleLinks, ["Paperloom"], "on a phone the header shows only the logo and the menu button");
    await page.close();
  });

  await step("unknown addresses show the not-found page", async () => {
    const page = await newPage("desktop");
    page.expectFailure(/no-such-tool|404/);
    const response = await page.goto(`${server.url}/no-such-tool`, { waitUntil: "networkidle2" });
    assert.equal(response.status(), 404);
    assert.ok((await page.$eval("h1", (heading) => heading.textContent)).length > 0);
    await page.close();
  });
}

// --------------------------------------------------------------------------- phones

const OTHER_PAGES = ["/", "/tools", "/security", "/privacy", "/terms"];

/** One workspace of every kind, with what has to be on screen before it is judged. */
const PHONE_WORKSPACES = [
  { tool: "/merge-pdf", files: ["report.pdf", "appendix.pdf"], ready: () => [...document.querySelectorAll('[data-testid="file-card"]')].filter((card) => card.querySelector('[data-testid="file-ready"]')).length === 2 },
  { tool: "/add-watermark", files: ["report.pdf"], ready: () => Boolean(document.querySelector('[data-testid="file-card"] [data-testid="file-ready"]')) },
  { tool: "/remove-metadata", files: ["report.pdf"], ready: () => Boolean(document.querySelector('[data-testid="file-card"] [data-testid="file-ready"]')) },
  { tool: "/organize-pdf", files: ["report.pdf"], ready: () => document.querySelectorAll('[data-testid="page-card"] canvas').length === 3 },
  { tool: "/rotate-pdf", files: ["mixed-sizes.pdf"], ready: () => document.querySelectorAll('[data-testid="page-card"] canvas').length === 12 },
  { tool: "/crop-pdf", files: ["report.pdf"], ready: () => Boolean(document.querySelector('[data-testid="crop-frame"]')) },
  { tool: "/edit-pdf", files: ["report.pdf"], ready: () => document.querySelector('[data-testid="editor-overlay"]') !== null && document.querySelector("canvas")?.width > 100 },
  { tool: "/redact-pdf", files: ["customer-letter.pdf"], ready: () => document.querySelector('[data-testid="editor-overlay"]') !== null && document.querySelector("canvas")?.width > 100 },
  { tool: "/fill-pdf-forms", files: ["form.pdf"], ready: () => Boolean(document.querySelector('[data-field="full_name"]')) },
  { tool: "/compare-pdf", files: ["report.pdf", "appendix.pdf"], ready: () => [...document.querySelectorAll('[data-testid="file-card"]')].filter((card) => card.querySelector('[data-testid="file-ready"]')).length === 2 },
  { tool: "/html-to-pdf", files: [], ready: () => Boolean(document.querySelector('[data-testid="html-tab-code"]')) },
];

/** A phone shows exactly one action button, pinned to the bottom edge of the screen. */
async function assertPinnedAction(page, label) {
  const bottoms = await page.$$eval('[data-testid="action-button"]', (buttons) => buttons.filter((button) => button.offsetParent !== null).map((button) => Math.round(button.getBoundingClientRect().bottom)));
  assert.equal(bottoms.length, 1, `${label}: exactly one action button is visible on a phone`);
  const screen = VIEWPORTS.mobile.height;
  assert.ok(bottoms[0] <= screen && bottoms[0] > screen - 150, `${label}: the action button is pinned to the bottom of the screen (its bottom edge is at ${bottoms[0]} of ${screen})`);
}

/** Touch the middle of an element, the way a finger does (touch events, not mouse events). */
async function tap(page, target) {
  const point = typeof target === "string" ? await centreOf(page, target) : target;
  await page.touchscreen.tap(point.x, point.y);
}

async function phones() {
  await step("all 43 tool pages on a phone: title, upload area, nothing wider than the screen", async () => {
    const page = await newPage("mobile");
    await open(page, "/tools");
    const tools = await page.evaluate(
      (others) => [...new Set([...document.querySelectorAll("main a[href^='/']")].map((link) => link.getAttribute("href")))].filter((href) => /^\/[a-z0-9-]+$/.test(href) && !others.includes(href)),
      OTHER_PAGES,
    );
    assert.equal(tools.length, 43, `the tool directory links to ${tools.length} tools: ${tools.join(" ")}`);
    for (const tool of tools) {
      await open(page, tool);
      const facts = await page.evaluate(() => {
        const start = [...document.querySelectorAll("main button")].find((button) => button.offsetParent !== null && /^(Select|Choose|Convert)\b/.test(button.textContent.trim()));
        const box = start?.getBoundingClientRect();
        return {
          title: document.querySelector("h1")?.textContent.trim() ?? "",
          upload: Boolean(document.querySelector('[data-testid="file-input"]')),
          pasting: Boolean(document.querySelector('[data-testid="html-tab-code"]')),
          start: start ? { label: start.textContent.trim(), left: Math.round(box.left), right: Math.round(box.right) } : null,
          width: document.documentElement.clientWidth,
        };
      });
      assert.ok(facts.title.length > 3, `${tool} has no title`);
      assert.ok(facts.upload || facts.pasting, `${tool} has neither an upload area nor a place to paste HTML`);
      if (facts.upload) {
        assert.ok(facts.start, `${tool} has no button to choose files`);
        assert.ok(facts.start.left >= 0 && facts.start.right <= facts.width, `${tool}: the “${facts.start.label}” button does not fit the screen (${facts.start.left} to ${facts.start.right} of ${facts.width})`);
      }
      await assertNoOverflow(page, `${tool} on a phone`);
    }
    await page.close();
  });

  await step("every kind of workspace fits a phone: files, pages, crop, editor, forms, compare, HTML", async () => {
    const page = await newPage("mobile");
    for (const workspace of PHONE_WORKSPACES) {
      await open(page, workspace.tool);
      if (workspace.files.length) {
        await upload(page, workspace.files);
      }
      await page.waitForFunction(workspace.ready, { timeout: 60_000 });
      await sleep(300);
      await assertNoOverflow(page, `${workspace.tool} workspace on a phone`);
      await assertPinnedAction(page, workspace.tool);
      await shot(page, `mobile-workspace${workspace.tool.replace(/\//g, "-")}`);
    }
    await page.close();
  });

  await step("remove pages on a phone, by touch: tap two pages, run", async () => {
    const page = await newPage("mobile");
    await open(page, "/remove-pages");
    await upload(page, ["mixed-sizes.pdf"]);
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="page-card"] canvas').length === 12, { timeout: 60_000 });
    const boxes = await page.$$('[data-testid="page-card"] [role="checkbox"]');
    for (const index of [1, 4]) {
      await boxes[index].evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
      await sleep(100);
      const box = await boxes[index].boundingBox();
      await tap(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    }
    await page.waitForFunction(() => document.querySelector('[data-testid="page-range"]').value === "2, 5", { timeout: 5000 }).catch(async () => {
      throw new Error(`tapping pages 2 and 5 should select them; the range box shows “${await page.$eval('[data-testid="page-range"]', (input) => input.value)}”`);
    });
    await assertNoOverflow(page, "remove pages on a phone");
    await assertPinnedAction(page, "remove pages");
    await shot(page, "mobile-remove-pages");
    await runTool(page);
    await assertMadeOnThisDevice(page, "remove pages on a phone");
    const checked = await inspectResult(page, "info");
    assert.equal(checked.inspect.pages, 10);
    await page.close();
  });

  await step("add text on a phone, by touch: choose the tool, tap the page, type, run", async () => {
    const page = await newPage("mobile");
    await open(page, "/add-text");
    await upload(page, ["report.pdf"]);
    await page.waitForSelector('[data-testid="editor-overlay"]');
    await page.waitForFunction(() => document.querySelector("canvas")?.width > 100);
    const sheet = await (await page.$('[data-testid="editor-overlay"]')).boundingBox();
    assert.ok(sheet.width <= VIEWPORTS.mobile.width && sheet.width > VIEWPORTS.mobile.width * 0.7, `the page is shown ${Math.round(sheet.width)} px wide on a ${VIEWPORTS.mobile.width} px screen`);
    await tap(page, '[data-testid="tool-text"]');
    await tap(page, await overlayPoint(page, 0.15, 0.5));
    await page.waitForSelector('[data-testid="text-editor"]');
    await page.keyboard.type("Typed on a phone");
    await tap(page, await overlayPoint(page, 0.8, 0.8, false));
    await page.waitForFunction(() => !document.querySelector('[data-testid="text-editor"]'));
    await assertNoOverflow(page, "editor on a phone");
    await assertPinnedAction(page, "add text");
    await shot(page, "mobile-add-text");
    await runTool(page);
    await assertMadeOnThisDevice(page, "add text on a phone");
    const found = await inspectResult(page, "search", { terms: ["Typed on a phone"] });
    assert.equal(found.inspect.matches.length, 1, "the typed text is in the PDF");
    const [x, y] = found.inspect.matches[0].rect;
    assert.ok(Math.abs(x - 0.15) < 0.04 && Math.abs(y - 0.5) < 0.04, `the text landed at (${x}, ${y}) instead of where the finger tapped (0.15, 0.5)`);
    await page.close();
  });

  await step("opened through another address over plain HTTP, as from a phone on the same network: pages are alive, a task runs", async () => {
    const address = new URL(server.url);
    if (!["127.0.0.1", "localhost"].includes(address.hostname)) {
      console.log("       (skipped: needs the test's own local server)");
      return;
    }
    address.hostname = NETWORK_NAME;
    const base = address.origin;
    const page = await newPage("mobile");
    // Browsers ignore this header on plain HTTP and report it; it is meant for the HTTPS deployment.
    page.expectFailure(/Cross-Origin-Opener-Policy/);
    const response = await page.goto(`${base}/merge-pdf`, { waitUntil: "networkidle2" });
    assert.equal(response.status(), 200);
    assert.equal(await page.evaluate(() => window.isSecureContext), false, "the check must run where the browser does not see a secure context");

    // The menu only opens once the page's scripts are running.
    await page.click('button[aria-label="Open menu"]');
    await page.waitForSelector('[data-testid="mobile-drawer"]');
    await page.click('button[aria-label="Close menu"]');

    // A tool that works on the device needs no secure context: workers and WebAssembly are enough.
    await upload(page, ["report.pdf", "appendix.pdf"]);
    await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="file-card"]')].filter((card) => card.querySelector('[data-testid="file-ready"]') && card.querySelector("canvas")).length === 2, { timeout: 60_000 });
    await runTool(page);
    await assertMadeOnThisDevice(page, "merge through a plain HTTP address");
    const checked = await inspectResult(page, "info");
    assert.equal(checked.inspect.pages, 5, "the two files were merged on the device");

    // Here the browser offers no AES of its own (crypto.subtle is missing), so the engine encrypts by itself.
    await page.goto(`${base}/protect-pdf`, { waitUntil: "networkidle2" });
    assert.equal(await page.evaluate(() => typeof crypto.subtle), "undefined", "this address has no crypto.subtle");
    await upload(page, ["report.pdf"]);
    await page.waitForFunction(() => document.querySelector('[data-testid="file-card"] [data-testid="file-ready"]'), { timeout: 60_000 });
    await (await page.$('aside input[type="password"]')).type("typed on plain HTTP");
    await page.type('aside input[aria-label^="Repeat"]', "typed on plain HTTP");
    await runTool(page);
    await assertMadeOnThisDevice(page, "protect through a plain HTTP address");
    assert.equal((await inspectResult(page, "info")).inspect.error?.code, "PASSWORD_REQUIRED", "the file was encrypted without the browser's own AES");
    assert.equal((await inspectResult(page, "info", { password: "typed on plain HTTP" })).inspect.pages, 3, "and opens with the password that was typed");

    // The tool that still uses the server: the upload, the task and the download all depend on the
    // visitor cookie and the same-site check accepting the address the visitor really uses.
    await page.goto(`${base}/epub-to-pdf`, { waitUntil: "networkidle2" });
    await upload(page, ["novella.epub"]);
    await page.waitForFunction(() => document.querySelector('[data-testid="file-card"] [data-testid="file-ready"]'), { timeout: 60_000 });
    await runTool(page);
    const served = await inspectResult(page, "info");
    assert.equal(served.status, 200);
    assert.equal(served.local, false);
    assert.ok(served.inspect.pages >= 2, "the file went to the server and the result can be downloaded through this address");
    assert.equal(new URL(page.url()).hostname, NETWORK_NAME, "the visitor stays on the address they came through");
    await page.close();
  });
}

async function coreTools() {
  await step("merge: homepage upload, tool chooser, reorder by drag, run, download", async () => {
    const page = await newPage("desktop");
    await open(page, "/");
    const heroInput = await page.waitForSelector("main input[type=file]", { visible: false });
    await heroInput.uploadFile(sample("report.pdf"), sample("appendix.pdf"));
    await page.waitForFunction(() => document.querySelector('[role="dialog"] input[type="search"]'));
    await shot(page, "desktop-home-tool-chooser");
    await page.type('[role="dialog"] input[type="search"]', "merge");
    assert.equal(await page.$eval('[role="dialog"] input[type="search"]', (input) => input.value), "merge", "the search field keeps the focus while typing");
    assert.equal(await page.$$eval('[role="dialog"] .grid button', (buttons) => buttons.length), 1, "the list is filtered to the matching tool");
    await Promise.all([page.waitForNavigation(), clickText(page, '[role="dialog"] button', "Merge PDF")]);
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="file-card"]').length === 2);
    await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="file-card"]')].every((card) => card.querySelector('[data-testid="file-ready"]') && card.querySelector("canvas")));
    const names = () => page.$$eval('[data-testid="file-card"]', (cards) => cards.map((card) => card.querySelector("p").textContent.trim()));
    assert.deepEqual(await names(), ["report.pdf", "appendix.pdf"]);
    assert.deepEqual(await page.$$eval('[data-testid="file-ready"]', (marks) => marks.map((mark) => mark.textContent.trim())), ["Ready", "Ready"], "files handed over from the homepage are ready at once: nothing is uploaded");
    assert.ok((await page.$$eval('[data-testid="file-card"]', (cards) => cards.map((card) => card.textContent))).every((text) => /\d pages/.test(text)), "page counts are shown");

    // Drag the second card in front of the first.
    const cards = await page.$$('[data-testid="file-card"]');
    const first = await cards[0].boundingBox();
    const second = await cards[1].boundingBox();
    await drag(page, { x: second.x + second.width / 2, y: second.y + 80 }, { x: first.x + 20, y: first.y + 80 }, 20);
    await page.waitForFunction(() => document.querySelector('[data-testid="file-card"] p').textContent.trim() === "appendix.pdf");
    await shot(page, "desktop-merge-files");
    await runTool(page);
    await shot(page, "desktop-merge-result");
    await assertMadeOnThisDevice(page, "merge");
    const checked = await inspectResult(page, "search", { terms: ["Beta page 1", "Alpha page 1"] });
    assert.equal(checked.local, true, "the merged file exists in this tab only");
    assert.equal(checked.magic, "%PDF-");
    assert.match(checked.name, /\.pdf$/, "the download carries a file name");
    const pageOf = (text) => checked.inspect.matches.find((match) => match.text.includes(text))?.page;
    assert.equal(pageOf("Beta page 1"), 1, "the dragged order was used");
    assert.equal(pageOf("Alpha page 1"), 3);

    // "Process another file" returns to the empty upload box.
    await page.click('[data-testid="restart"]');
    await page.waitForSelector('[data-testid="file-input"]', { visible: false });
    assert.equal((await page.$$('[data-testid="file-card"]')).length, 0);
    await page.close();
  });

  await step("upload validation: wrong type, too many files, remove and replace", async () => {
    const page = await newPage("desktop");
    await open(page, "/split-pdf");
    await upload(page, ["notes.txt"]);
    await page.waitForFunction(() => document.querySelector('[role="alert"]')?.textContent.includes("not supported here"));
    assert.equal((await page.$$('[data-testid="file-card"]')).length, 0, "the rejected file was not added");
    await shot(page, "desktop-upload-rejected");

    await open(page, "/merge-pdf");
    await upload(page, ["report.pdf"]);
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="file-card"]').length === 1);
    assert.match(await page.$eval('[data-testid="action-hint"]', (element) => element.textContent), /at least 2 files/, "merge explains that it needs a second file");
    assert.ok(await page.$eval('[data-testid="action-button"]', (button) => button.disabled));
    const replace = await page.$('[data-testid="file-card"] input[type=file]');
    await replace.uploadFile(sample("appendix.pdf"));
    await page.waitForFunction(() => document.querySelector('[data-testid="file-card"] p')?.textContent.trim() === "appendix.pdf");
    await page.click('[data-testid="file-card"] button[aria-label^="Remove"]');
    await page.waitForSelector('[data-testid="file-input"]', { visible: false });
    assert.equal((await page.$$('[data-testid="file-card"]')).length, 0, "removing the only file returns to the upload box");
    await page.close();
  });

  await step("remove pages: thumbnails, click and shift-click selection, range box, run", async () => {
    const page = await newPage("desktop");
    await open(page, "/remove-pages");
    await upload(page, ["mixed-sizes.pdf"]);
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="page-card"] canvas').length === 12, { timeout: 60_000 });
    const cards = await page.$$('[data-testid="page-card"] [role="checkbox"]');
    await cards[1].click();
    await page.keyboard.down("Shift");
    await cards[3].click();
    await page.keyboard.up("Shift");
    await page.waitForFunction(() => document.querySelector('[data-testid="page-range"]').value === "2-4", { timeout: 5000 }).catch(async () => {
      throw new Error(`shift-click should select pages 2-4 and the text box should follow; it shows “${await page.$eval('[data-testid="page-range"]', (input) => input.value)}”`);
    });
    // Typing a range must not be disturbed by the box following the selection.
    await retype(page, '[data-testid="page-range"]', "1-3, 12");
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="page-card"] [aria-checked="true"]').length === 4);
    assert.equal(await page.$eval('[data-testid="page-range"]', (input) => input.value), "1-3, 12", "the typed text stays as typed");
    await retype(page, '[data-testid="page-range"]', "2-4, 12");
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="page-card"] [aria-checked="true"]').length === 4);
    await retype(page, '[data-testid="page-range"]', "40");
    await page.waitForFunction(() => document.body.textContent.includes("that exist in this document"));
    await retype(page, '[data-testid="page-range"]', "2-4, 12");
    await page.waitForFunction(() => !document.body.textContent.includes("that exist in this document"));
    await shot(page, "desktop-remove-pages");
    await runTool(page);
    await assertMadeOnThisDevice(page, "remove pages");
    const checked = await inspectResult(page, "info");
    assert.equal(checked.inspect.pages, 8);
    await page.close();
  });

  await step("organize: drag a page, rotate, delete, add a blank page, run", async () => {
    const page = await newPage("desktop");
    await open(page, "/organize-pdf");
    await upload(page, ["report.pdf"]);
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="page-card"] canvas').length === 3, { timeout: 60_000 });
    const cards = await page.$$('[data-testid="page-card"]');
    const first = await cards[0].boundingBox();
    const third = await cards[2].boundingBox();
    // Move page 3 to the front.
    await drag(page, { x: third.x + third.width / 2, y: third.y + third.height / 2 }, { x: first.x + 10, y: first.y + first.height / 2 }, 24);
    await page.waitForFunction(() => document.querySelector('[data-testid="page-card"] [role="checkbox"]').getAttribute("aria-label") === "Page 3");
    // Rotate what is now the second card (page 1) and delete the last one (page 2).
    const after = await page.$$('[data-testid="page-card"]');
    await after[1].hover();
    await (await after[1].$('button[aria-label="Rotate right"]')).click();
    await after[2].hover();
    await (await after[2].$('button[aria-label="Delete page"]')).click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="page-card"]').length === 2);
    await shot(page, "desktop-organize");
    await runTool(page);
    await assertMadeOnThisDevice(page, "organize");
    const info = await inspectResult(page, "info");
    assert.equal(info.inspect.pages, 2);
    assert.equal(info.inspect.pageSizes[1][2], 90, "the rotation was applied");
    const found = await inspectResult(page, "search", { terms: ["Alpha page 3", "Alpha page 1", "Alpha page 2"] });
    const pageOf = (text) => found.inspect.matches.find((match) => match.text.includes(text))?.page;
    assert.equal(pageOf("Alpha page 3"), 1);
    assert.equal(pageOf("Alpha page 1"), 2);
    assert.equal(pageOf("Alpha page 2"), undefined, "the deleted page is gone");
    await page.close();
  });

  await step("compress on a phone: options, progress, result with savings", async () => {
    const page = await newPage("mobile");
    await open(page, "/compress-pdf");
    await upload(page, ["photos.pdf"]);
    await page.waitForFunction(() => document.querySelector('[data-testid="file-card"] [data-testid="file-ready"]'), { timeout: 60_000 });
    await clickText(page, "label", "Extreme");
    await assertNoOverflow(page, "compress workspace on a phone");
    await shot(page, "mobile-compress-workspace");
    const sticky = await page.$$eval('[data-testid="action-button"]', (buttons) => buttons.filter((button) => button.offsetParent !== null).map((button) => Math.round(button.getBoundingClientRect().bottom)));
    assert.equal(sticky.length, 1, "exactly one action button is visible on a phone");
    assert.ok(sticky[0] <= 844 && sticky[0] > 700, `the action button is pinned to the bottom of the screen (bottom at ${sticky[0]})`);
    await runTool(page);
    await assertNoOverflow(page, "result on a phone");
    await shot(page, "mobile-compress-result", true);
    const text = await page.$eval('[data-testid="result-panel"]', (panel) => panel.textContent);
    assert.match(text, /\d+\s?% smaller|saved|smaller/i, "the result shows how much was saved");
    const checked = await inspectResult(page, "info");
    assert.equal(checked.inspect.pages, 4);
    assert.ok(checked.size < 1_000_000, `the compressed file has ${checked.size} bytes`);
    await page.close();
  });

  await step("password-protected file: prompt, wrong password, right password, unlock", async () => {
    const page = await newPage("desktop");
    await open(page, "/unlock-pdf");
    await upload(page, ["locked.pdf"]);
    await page.waitForSelector("#pdf-password");
    await shot(page, "desktop-password-prompt");
    await page.type("#pdf-password", "not-it");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.body.textContent.includes("That password is not correct"));
    await page.type("#pdf-password", "s3cret!");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => !document.querySelector("#pdf-password") && document.querySelector('[data-testid="file-card"] canvas'));
    await runTool(page);
    await assertMadeOnThisDevice(page, "unlock");
    const checked = await inspectResult(page, "info");
    assert.equal(checked.inspect.encrypted, false);
    assert.equal(checked.inspect.pages, 3);
    await page.close();
  });

  await step("a damaged file gives a readable error, not a broken page", async () => {
    const page = await newPage("desktop");
    await open(page, "/rotate-pdf");
    await upload(page, ["not-really.pdf"]);
    await page.waitForFunction(() => /damaged|could not be (opened|read)|not a (real|valid) PDF/i.test(document.querySelector("main").textContent), { timeout: 60_000 });
    assertNothingSent(page, "a damaged file in a local tool");
    await shot(page, "desktop-damaged-file");
    await page.close();
  });

  await step("preview: the full-size viewer turns pages and zooms, on a desktop and on a phone", async () => {
    const canvasBox = (page) => page.$eval('[role="dialog"] canvas', (canvas) => ({ width: canvas.getBoundingClientRect().width, height: canvas.getBoundingClientRect().height }));
    for (const viewport of ["desktop", "mobile"]) {
      const page = await newPage(viewport);
      await open(page, "/compress-pdf");
      await upload(page, ["mixed-sizes.pdf"]);
      await page.waitForFunction(() => document.querySelector('[data-testid="file-card"] canvas'), { timeout: 60_000 });
      await page.hover('[data-testid="file-card"]');
      await page.click('[data-testid="file-card"] button[aria-label^="Preview"]');
      await page.waitForFunction(() => document.querySelector('[role="dialog"] canvas')?.width > 100);
      // The page is drawn once, at the width of the dialog: wide on a desktop, the screen width on a phone.
      await page
        .waitForFunction((limit) => document.querySelector('[role="dialog"] canvas').getBoundingClientRect().width <= limit, { timeout: 10_000 }, VIEWPORTS[viewport].width)
        .catch(async () => {
          throw new Error(`the page stays ${Math.round((await canvasBox(page)).width)} px wide on the ${VIEWPORTS[viewport].width} px ${viewport} screen`);
        });
      const first = await canvasBox(page);
      assert.ok(first.height > first.width, "page 1 is an upright page");
      assert.ok(first.width > VIEWPORTS[viewport].width * 0.4, `the page uses the ${viewport} screen (it is ${Math.round(first.width)} px wide)`);

      // Page 3 of the sample lies on its side: turning pages must show a different page, not the same picture.
      await page.click('[role="dialog"] button[aria-label="Next page"]');
      await page.click('[role="dialog"] button[aria-label="Next page"]');
      await page.waitForFunction(() => document.querySelector('[role="dialog"] input[aria-label="Page number"]').value === "3");
      await page.waitForFunction(() => {
        const box = document.querySelector('[role="dialog"] canvas').getBoundingClientRect();
        return box.width > box.height;
      });

      const before = await canvasBox(page);
      await page.click('[role="dialog"] button[aria-label="Zoom in"]');
      await page.waitForFunction((width) => document.querySelector('[role="dialog"] canvas').getBoundingClientRect().width > width * 1.2, {}, before.width);
      assert.match(await page.$eval('[role="dialog"]', (dialog) => dialog.textContent), /125%/);
      await page.click('[role="dialog"] button[aria-label="Zoom out"]');
      await page.waitForFunction((width) => Math.abs(document.querySelector('[role="dialog"] canvas').getBoundingClientRect().width - width) < 2, {}, before.width);

      await retype(page, '[role="dialog"] input[aria-label="Page number"]', "12");
      await page.waitForFunction(() => document.querySelector('[role="dialog"] button[aria-label="Next page"]').disabled);
      await shot(page, `${viewport}-viewer`);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
      await page.close();
    }
  });

  await step("drag and drop: files dropped on the upload box are added once, and more can be dropped anywhere", async () => {
    const page = await newPage("desktop");
    await open(page, "/merge-pdf");
    // A drag that carries real files, built inside the page from the sample bytes.
    const carry = (names) =>
      page.evaluate(
        (entries) => {
          const transfer = new DataTransfer();
          for (const entry of entries) {
            const bytes = Uint8Array.from(atob(entry.data), (character) => character.charCodeAt(0));
            transfer.items.add(new File([bytes], entry.name, { type: "application/pdf" }));
          }
          window.testDrag = transfer;
        },
        names.map((name) => ({ name, data: readFileSync(sample(name)).toString("base64") })),
      );
    const fire = (type, x, y) =>
      page.evaluate(
        (eventType, left, top) => {
          const target = document.elementFromPoint(left, top) ?? document.body;
          const event = new DragEvent(eventType, { dataTransfer: window.testDrag, bubbles: true, cancelable: true, clientX: left, clientY: top });
          target.dispatchEvent(event);
          return { target: target.tagName, types: [...(event.dataTransfer?.types ?? [])], files: event.dataTransfer?.files.length ?? -1 };
        },
        type,
        x,
        y,
      );
    const uploaded = (count) => page.waitForFunction((expected) => [...document.querySelectorAll('[data-testid="file-card"]')].filter((card) => card.querySelector('[data-testid="file-ready"]')).length === expected, { timeout: 60_000 }, count);

    await carry(["report.pdf", "appendix.pdf"]);
    const box = await centreOf(page, "main button");
    const entered = await fire("dragenter", box.x, box.y);
    await page.waitForFunction(() => document.body.textContent.includes("Drop to add files"), { timeout: 5000 }).catch(() => {
      throw new Error(`no drop overlay after dragging files over the page (the drag hit <${entered.target}> carrying ${JSON.stringify(entered.types)} with ${entered.files} files)`);
    });
    await shot(page, "desktop-drop-overlay");
    await fire("dragover", box.x, box.y);
    await fire("drop", box.x, box.y);
    await uploaded(2);
    await sleep(500);
    assert.equal((await page.$$('[data-testid="file-card"]')).length, 2, "each dropped file appears once");
    assert.ok(!(await page.evaluate(() => document.body.textContent.includes("Drop to add files"))), "the drop overlay is gone after the drop");

    // A third file dropped somewhere on the page, not on a particular box.
    await carry(["mixed-sizes.pdf"]);
    await fire("dragenter", 40, 300);
    await fire("dragover", 40, 300);
    await fire("drop", 40, 300);
    await uploaded(3);
    await sleep(500);
    assert.equal((await page.$$('[data-testid="file-card"]')).length, 3);
    await runTool(page);
    await assertMadeOnThisDevice(page, "merge of dropped files");
    const checked = await inspectResult(page, "info");
    assert.equal(checked.inspect.pages, 17, "the three dropped files were merged: 3 + 2 + 12 pages");
    await page.close();
  });

  await step("result: pass the file on to another tool, then delete everything from the server", async () => {
    const page = await newPage("desktop");
    await open(page, "/epub-to-pdf");
    await upload(page, ["novella.epub"]);
    await page.waitForFunction(() => document.querySelector('[data-testid="file-card"] [data-testid="file-ready"]'));
    await runTool(page);
    const passedOn = await page.evaluate(async () => {
      const heading = [...document.querySelectorAll('[data-testid="result-panel"] p')].find((paragraph) => paragraph.textContent.trim() === "Continue with this file");
      const button = heading?.parentElement.querySelector("button");
      const download = await fetch(document.querySelector('[data-testid="output-link"]').getAttribute("href"));
      const fileName = /filename="([^"]+)"/.exec(download.headers.get("content-disposition") ?? "")?.[1] ?? "";
      button?.click();
      return { tool: button?.textContent.trim() ?? "", fileName };
    });
    assert.ok(passedOn.tool.length > 3, "the result offers tools to continue with");
    assert.match(passedOn.fileName, /^novella.*\.pdf$/, `unexpected result name “${passedOn.fileName}”`);
    await page.waitForFunction(() => location.pathname !== "/epub-to-pdf", { timeout: 30_000 });
    await page.waitForFunction(
      () => [...document.querySelectorAll('[data-testid="file-card"]')].some((card) => card.querySelector('[data-testid="file-ready"]')) || document.querySelector('[data-testid="page-card"] canvas, [data-testid="editor-overlay"], [data-testid="crop-frame"]'),
      { timeout: 60_000 },
    );
    assert.ok((await page.$eval("main", (main) => main.textContent)).includes(passedOn.fileName), `“${passedOn.fileName}” is loaded in the next tool (${passedOn.tool})`);
    await shot(page, "desktop-continue-with");

    // Second task, then "Delete files now": the result must be gone from the server, not just from the page.
    await open(page, "/epub-to-pdf");
    await upload(page, ["novella.epub"]);
    await page.waitForFunction(() => document.querySelector('[data-testid="file-card"] [data-testid="file-ready"]'));
    await runTool(page);
    const link = await page.$eval('[data-testid="output-link"]', (anchor) => anchor.getAttribute("href"));
    assert.equal(await page.evaluate(async (target) => (await fetch(target)).status, link), 200);
    await clickText(page, '[data-testid="result-panel"] button', "Delete files now");
    await page.waitForFunction(() => document.querySelector('[data-testid="result-panel"]').textContent.includes("have been deleted from the server"));
    assert.equal((await page.$$('[data-testid="output-link"]')).length, 0, "no download links are offered for deleted files");
    page.expectFailure(/404|410|\/api\/jobs\//);
    const after = await page.evaluate(async (target) => (await fetch(target)).status, link);
    assert.ok(after === 404 || after === 410, `a deleted result still answers ${after}`);
    await page.close();
  });
}

// --------------------------------------------------------------------------- the tools that work on the device

async function localTools() {
  await step("every tool that works on the device has a run from files to result", async () => {
    const covered = new Set(SCENARIOS.map((scenario) => scenario.tool));
    assert.deepEqual(
      LOCAL_TOOL_SLUGS.filter((slug) => !covered.has(slug)),
      [],
      "tools without a run",
    );
    for (const wanted of [
      "password prompt",
      "damaged file",
      "batch",
      "ZIP download",
      "cancel",
      "memory estimate, warning and refusal",
      "pages are drawn on the device",
      "text is read on the device",
      "text typed on a page",
      "pictures placed on pages",
      "marks that follow the lines of the text",
      "remarks beside the page",
      "a question about a file that is answered on the device",
      "remarks and fields made part of the page",
      "pages turned into pictures inside a PDF",
      "the pixels of a placed picture in the memory estimate",
      "the pages of a file in the memory estimate",
      // The tools of step 3c.
      "plain text is laid out on the device",
      "pictures stand in the page itself",
      "the pictures of a file are made smaller on the device",
      "a helper from other authors, fetched by the task that needs it",
      "two files, one report",
      "content is taken out of a page on the device",
      "the search runs on the device",
      "what was redacted is in no byte of the result",
      "a picture under a mark is cut on the device",
      // The tools of step 4b of phase 4.
      "a document that is printed by the browser itself",
      "nothing a document names is fetched",
      "scripts of a document are not run",
      "a digital signature made on the device",
      "a certificate and its password that stay on the device",
      "an earlier signature that is not broken",
    ]) {
      assert.ok(SCENARIOS.some((scenario) => scenario.covers.includes(wanted)), `no run covers: ${wanted}`);
    }
  });

  // The files of these runs are made only if one of the runs is wanted (ONLY=... leaves most out).
  const smallScreens = (viewport) => `on this device, ${viewport} size: merge, split, rotate, page numbers, protect, unlock, pages as pictures, a form, flattening, a comparison, a redaction`;
  const names = [...SCENARIOS.map((scenario) => `on this device: ${scenario.title}`), smallScreens("tablet"), smallScreens("mobile")];
  const wanted = names.some((name) => wantedCheck(name));
  const prepared = wanted ? prepareLocalFiles() : null;
  const folders = resultFolders(path.join(ROOT, "tests", ".tmp", "local-results"));
  const kit = prepared ? { files: prepared.files, secrets: prepared.secrets, folder: folders } : null;

  // The runs whose result is shown in docs/screenshots, with the name of the picture.
  const pictured = {
    "pdf-to-jpg": "desktop-pages-as-pictures",
    "crop-white-margins": "desktop-crop-white-margins",
    "edit-pdf": "desktop-edit-result",
    "flatten-to-pictures": "desktop-flatten-to-pictures",
    "compare-pdf": "desktop-compare-result",
    "redact-pdf": "desktop-redact-result",
    "optimize-pdf": "desktop-optimize-result",
    "pdf-to-txt-recognised": "desktop-recognised-text",
    "pdf-to-powerpoint": "desktop-pdf-to-powerpoint-result",
    "html-to-pdf": "desktop-html-to-pdf",
    "sign-pdf-certificate": "desktop-sign-certificate-result",
    "sign-pdf-second-signature": "desktop-sign-second-signature-result",
  };
  for (const scenario of SCENARIOS) {
    await step(`on this device: ${scenario.title}`, async () => {
      const page = await newPage("desktop");
      const ui = new Ui(page, { kind: "puppeteer", base: server.url });
      await scenario.run(ui, kit);
      assertNothingSent(page, scenario.id);
      if (pictured[scenario.id]) {
        await shot(page, pictured[scenario.id]);
      }
      await page.close();
    });
  }

  // The same workflows where the options are below the files and the action button is pinned to the screen.
  const onSmallScreens = ["merge", "split-zip", "rotate-batch", "page-numbers", "protect", "unlock-password-prompt", "pdf-to-jpg", "fill-pdf-forms", "flatten-pdf", "compare-pdf", "redact-pdf"];
  for (const viewport of ["tablet", "mobile"]) {
    await step(smallScreens(viewport), async () => {
      const page = await newPage(viewport);
      const ui = new Ui(page, { kind: "puppeteer", base: server.url });
      for (const id of onSmallScreens) {
        const scenario = SCENARIOS.find((candidate) => candidate.id === id);
        await scenario.run(ui, { ...kit, folder: (name) => folders(`${viewport}-${name}`) });
        await assertNoOverflow(page, `the result of ${id} at ${viewport} size`);
      }
      assertNothingSent(page, `local tools at ${viewport} size`);
      await shot(page, `${viewport}-local-result`);
      await page.close();
    });
  }

  await step("all 43 tool pages say where they work: 42 on this device, 1 on the server of this build", async () => {
    const page = await newPage("desktop");
    await open(page, "/tools");
    const tools = await page.evaluate(
      (others) => [...new Set([...document.querySelectorAll("main a[href^='/']")].map((link) => link.getAttribute("href")))].filter((href) => /^\/[a-z0-9-]+$/.test(href) && !others.includes(href)),
      OTHER_PAGES,
    );
    assert.equal(tools.length, 43);
    assert.equal(LOCAL_TOOL_SLUGS.length, 42);
    const places = {};
    for (const tool of tools) {
      await open(page, tool);
      places[tool.slice(1)] = await page.evaluate(() => ({
        place: document.querySelector('[data-testid="place-note"]')?.getAttribute("data-place") ?? null,
        note: document.querySelector('[data-testid="place-note"]')?.textContent.trim() ?? "",
        privacy: document.querySelector('[data-testid="privacy-line"]')?.textContent.trim() ?? "",
        main: document.querySelector("main")?.textContent ?? "",
      }));
    }
    const onDevice = Object.keys(places).filter((slug) => places[slug].place === "device");
    assert.deepEqual(onDevice.sort(), [...LOCAL_TOOL_SLUGS].sort(), "the tools that say they work on this device");
    assert.deepEqual(Object.keys(places).filter((slug) => places[slug].place !== "device"), ["epub-to-pdf"], "the one tool that still uses the server");
    for (const [slug, said] of Object.entries(places)) {
      if (LOCAL_TOOL_SLUGS.includes(slug)) {
        assert.match(said.note, /Works on this device\. Your files are not uploaded\./, slug);
        if (slug === "html-to-pdf") {
          // No upload box on its first screen: the place for the file says it.
          assert.match(said.main, /The file stays on this device\./, slug);
        } else {
          assert.match(said.privacy, /stay on this device.*never uploaded/, slug);
        }
      } else {
        assert.equal(said.place, "server", `${slug} does not say that it uses the server`);
        assert.match(said.note, /still sends your files to the server of this development build/, slug);
        assert.doesNotMatch(said.privacy, /stay on this device|never uploaded/, slug);
      }
    }
    assertNothingSent(page, "opening the tool pages");
    await page.close();
  });

  await step("PDF to TXT, recognising the text of a scan: the choice is offered, and the file stays on this device with it", async () => {
    const page = await newPage("desktop");
    await open(page, "/pdf-to-txt");
    await upload(page, ["scanned.pdf"]);
    await page.waitForFunction(() => document.querySelector('[data-testid="file-card"] [data-testid="file-ready"]')?.textContent.trim() === "Ready", { timeout: 60_000 });
    const place = () => page.$eval('aside [data-testid="place-note"]', (note) => note.getAttribute("data-place"));
    assert.equal(await place(), "device");
    const switched = await page.evaluate(() => {
      const row = [...document.querySelectorAll("aside label")].find((element) => element.querySelector('input[role="switch"]') && element.textContent.trim().startsWith("Recognise text in scanned pages"));
      row?.querySelector("input").click();
      return Boolean(row) && !row.querySelector("input").disabled;
    });
    assert.ok(switched, "the page offers to recognise the text of scans");
    await page.waitForFunction(() => document.querySelector('aside input[role="switch"]:checked') !== null);
    // The reader works on this device like the engine: the note does not change, and nothing is sent.
    assert.equal(await place(), "device");
    assert.match(await page.$eval("aside", (aside) => aside.textContent), /reads English only.*fetches a few megabytes the first time/, "the choice says that it reads English only, and what it fetches");
    await shot(page, "desktop-text-recognition");
    await runTool(page, 300_000);
    await assertMadeOnThisDevice(page, "the text of a scan");
    const panel = await page.$eval('[data-testid="result-panel"]', (element) => element.textContent);
    assert.match(panel, /Pages read with OCR\s*3/, "the result says that three pages were read from their pictures");
    const text = await page.evaluate(async () => (await fetch(document.querySelector('[data-testid="output-link"]').getAttribute("href"))).text());
    for (const number of [1, 2, 3]) {
      assert.match(text, new RegExp(`Alpha page ${number}`), `the heading of page ${number} was recognised`);
    }
    assert.match(text, /Quarterly revenue grew by twelve percent/);
    await page.close();
  });

  await step("Word to PDF: a document that places text boxes is told so when it is chosen, and again with its PDF", async () => {
    const page = await newPage("desktop");
    await open(page, "/word-to-pdf");
    // A sample of the reference: a text box with a frame, and a rectangle and an ellipse in front of the text.
    const input = await page.waitForSelector('[data-testid="file-input"]', { visible: false });
    await input.uploadFile(path.join(ROOT, "tests", "engine", "reference", "files", "word-boxes.docx"));
    await page.waitForSelector('[data-testid="document-caution"]', { timeout: 60_000 });
    const caution = await page.$eval('[data-testid="document-caution"]', (element) => element.textContent.trim());
    assert.equal(
      caution,
      "This document places 3 shapes, text boxes or tables freely on its pages. What is placed like that does not always come out as Word shows it - a shape can lose its fill or stand somewhere else, and text can run over it. Please compare the PDF with the document.",
    );
    assert.equal(await page.$eval('[data-testid="file-card"] [data-testid="file-caution"]', (element) => element.textContent.trim()), "Shapes or text boxes: may come out differently");
    // The document was looked into without the converter: nothing of it is fetched before the task starts.
    const fetchedOffice = () => page.sent.filter((request) => /\/engine\/office-[^/]*\.bin$/.test(new URL(request.url).pathname)).length;
    assert.equal(fetchedOffice(), 0, "the converter is not fetched to look into a document");
    await shot(page, "desktop-word-caution");
    await runTool(page, 300_000);
    assert.ok(fetchedOffice() > 0, "the task fetched the converter");
    await assertMadeOnThisDevice(page, "a Word document with text boxes");
    const panel = (await page.$eval('[data-testid="result-panel"]', (element) => element.textContent)).replace(/\s+/g, " ");
    assert.ok(panel.includes(caution), `the result does not repeat what was said of the document: ${panel}`);
    await shot(page, "desktop-word-caution-result");
    await page.close();
  });

  await step("Edit PDF with the eraser: content is taken out of the page on this device, in one task with a picture that is placed", async () => {
    const page = await newPage("desktop");
    await open(page, "/edit-pdf");
    await upload(page, ["report.pdf"]);
    await page.waitForSelector('[data-testid="editor-overlay"]');
    await page.waitForFunction(() => document.querySelector("canvas")?.width > 100);
    const place = () => page.$eval('aside [data-testid="place-note"]', (note) => note.getAttribute("data-place"));
    assert.equal(await place(), "device");
    await upload(page, ["logo.png"], '[data-testid="editor-image-input"]');
    await page.waitForFunction(() => Number(document.querySelector('[data-testid="editor-overlay"]').dataset.count) === 1);
    // The eraser: the heading of page 1 is taken out of the page.
    await page.click('[data-testid="tool-erase"]');
    await page.waitForFunction(() => /taken out of the file, and the place is left white/.test(document.querySelector("main").textContent), { timeout: 10_000 });
    await drag(page, await overlayPoint(page, 0.1, 0.075), await overlayPoint(page, 0.5, 0.12, false));
    await page.waitForFunction(() => Number(document.querySelector('[data-testid="editor-overlay"]').dataset.count) === 2);
    // Taking content out of a page is the work of this device too: the note stays as it is.
    assert.equal(await place(), "device");
    await shot(page, "desktop-edit-eraser");
    await runTool(page);
    await assertMadeOnThisDevice(page, "edit with the eraser");
    const found = await inspectResult(page, "search", { terms: ["Alpha page 1", "Quarterly revenue"] });
    assert.equal(found.local, true);
    assert.ok(!found.inspect.matches.some((match) => match.page === 1 && match.text.includes("Alpha page 1")), "the erased heading is gone from page 1");
    assert.ok(found.inspect.matches.some((match) => match.page === 1 && match.text.includes("Quarterly revenue")), "the rest of the page is kept");
    await page.close();
  });

  await step("Edit PDF: a mark of the eraser that is undone erases nothing", async () => {
    const page = await newPage("desktop");
    await open(page, "/edit-pdf");
    await upload(page, ["report.pdf"]);
    await page.waitForSelector('[data-testid="editor-overlay"]');
    await page.waitForFunction(() => document.querySelector("canvas")?.width > 100);
    await page.click('[data-testid="tool-rect"]');
    await drag(page, await overlayPoint(page, 0.1, 0.5), await overlayPoint(page, 0.4, 0.6, false));
    await page.click('[data-testid="tool-erase"]');
    await drag(page, await overlayPoint(page, 0.1, 0.075), await overlayPoint(page, 0.5, 0.12, false));
    await page.waitForFunction(() => Number(document.querySelector('[data-testid="editor-overlay"]').dataset.count) === 2);
    // Undo the eraser: what is left is the rectangle.
    await page.keyboard.down("Control");
    await page.keyboard.press("z");
    await page.keyboard.up("Control");
    await page.waitForFunction(() => Number(document.querySelector('[data-testid="editor-overlay"]').dataset.count) === 1);
    await runTool(page);
    await assertMadeOnThisDevice(page, "edit after the eraser was undone");
    const found = await inspectResult(page, "search", { terms: ["Alpha page 1"] });
    assert.ok(found.inspect.matches.some((match) => match.page === 1), "nothing was erased");
    await page.close();
  });

  await step("PDF to TXT of the same scan without that choice says that a scan has no text, and what to turn on", async () => {
    const page = await newPage("desktop");
    await open(page, "/pdf-to-txt");
    await upload(page, ["scanned.pdf"]);
    await page.waitForFunction(() => document.querySelector('[data-testid="file-card"] [data-testid="file-ready"]')?.textContent.trim() === "Ready", { timeout: 60_000 });
    await assert.rejects(runTool(page), /has no selectable text - it looks like a scanned document\. Turn on OCR to read scanned pages\./);
    assertNothingSent(page, "a scan without text recognition");
    await page.close();
  });

  await step("a result is passed on: between local tools inside the tab, and from the tool on the server to a local one by one download", async () => {
    const page = await newPage("desktop");
    const nextCard = (state) =>
      page.waitForFunction((wanted) => document.querySelector('[data-testid="file-card"] [data-testid="file-ready"]')?.textContent.trim() === wanted, { timeout: 60_000 }, state);

    // 1. Local to local: the file is handed over inside the tab.
    await open(page, "/merge-pdf");
    await upload(page, ["report.pdf", "appendix.pdf"]);
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="file-card"] [data-testid="file-ready"]').length === 2, { timeout: 60_000 });
    await runTool(page);
    const name = await page.$eval('[data-testid="output-link"]', (link) => link.getAttribute("download"));
    await clickText(page, '[data-testid="result-panel"] button', "Add page numbers");
    await page.waitForFunction(() => location.pathname === "/add-page-numbers", { timeout: 30_000 });
    await nextCard("Ready");
    assert.ok((await page.$eval("main", (main) => main.textContent)).includes(name), `“${name}” is loaded in the next tool`);
    await runTool(page);
    await assertMadeOnThisDevice(page, "merge, then page numbers");
    assert.equal((await inspectResult(page, "info")).inspect.pages, 5);
    assertNothingSent(page, "a result passed on between two local tools");

    // 2. Server to local: the book is uploaded for the one tool that still uses the server; its
    // result is fetched into the tab - one download - and stays there. (The other direction has
    // no tool left: nothing that still uses the server takes a PDF.)
    await open(page, "/epub-to-pdf");
    assert.equal(await page.$eval('[data-testid="place-note"]', (note) => note.getAttribute("data-place")), "server", "the tool says that it uses the server");
    await upload(page, ["novella.epub"]);
    await nextCard("Uploaded");
    assert.equal(page.sent.filter((request) => request.method === "POST" && /\/api\/uploads/.test(request.url)).length, 1, "the book was uploaded once");
    await runTool(page);
    assert.match(await page.$eval('[data-testid="result-place"]', (element) => element.textContent), /Available for/);
    page.sent.length = 0;
    await clickText(page, '[data-testid="result-panel"] button', "Compress PDF");
    await page.waitForFunction(() => location.pathname === "/compress-pdf", { timeout: 30_000 });
    await nextCard("Ready");
    const fetched = page.sent.filter((request) => /\/api\//.test(request.url) && !/\/api\/session/.test(request.url));
    assert.ok(fetched.length === 1 && fetched[0].method === "GET" && /\/api\/jobs\/[^/]+\/files\/0/.test(fetched[0].url), `the result was downloaded from the server once: ${fetched.map((request) => `${request.method} ${new URL(request.url).pathname}`).join(", ")}`);
    page.sent.length = 0;
    await clickText(page, "label", "Extreme");
    // A book of text has little to make smaller, and the tool says so instead of handing the same
    // file back: either answer is the work of this device on the file that came from the server.
    const answer = await runTool(page).then(
      () => "smaller",
      (error) => (/No smaller file could be produced/.test(error.message) ? "as small as it was" : Promise.reject(error)),
    );
    if (answer === "smaller") {
      await assertMadeOnThisDevice(page, "a book from the server, then compress");
      assert.ok((await inspectResult(page, "info")).inspect.pages >= 2);
    }
    assertNothingSent(page, "compressing what came from the server");
    await page.close();
  });
}

async function editingTools() {
  await step("editor toolbar: every control is visible without scrolling, on desktop, tablet and phone", async () => {
    for (const viewport of Object.keys(VIEWPORTS)) {
      const page = await newPage(viewport);
      // Edit PDF has the most tools (11); Add shapes shows the names of its tools on wide screens.
      for (const tool of ["/edit-pdf", "/add-shapes"]) {
        await open(page, tool);
        await upload(page, ["report.pdf"]);
        await page.waitForSelector('[data-testid="editor-overlay"]');
        const bar = await page.$eval('[role="toolbar"]', (toolbar) => {
          const box = toolbar.getBoundingClientRect();
          const controls = [...toolbar.querySelectorAll("button, input")];
          const outside = controls.filter((control) => {
            const inner = control.getBoundingClientRect();
            return inner.width === 0 || inner.left < box.left - 1 || inner.right > box.right + 1;
          });
          return {
            controls: controls.length,
            outside: outside.map((control) => control.getAttribute("aria-label") || control.textContent.trim()),
            scrolls: toolbar.scrollWidth > toolbar.clientWidth + 1,
            labels: controls.map((control) => control.getAttribute("aria-label") || control.textContent.trim()),
          };
        });
        assert.deepEqual(bar.outside, [], `${tool} at ${viewport}: controls outside the visible toolbar`);
        assert.ok(!bar.scrolls, `${tool} at ${viewport}: the toolbar scrolls sideways`);
        for (const expected of ["Undo", "Redo", "Delete selected", "Previous page", "Page number", "Next page", "Zoom out", "Zoom in"]) {
          assert.ok(bar.labels.includes(expected), `${tool} at ${viewport}: no “${expected}” control`);
        }
        await shot(page, `${viewport}-toolbar${tool.replace(/\//g, "-")}`);
      }
      await page.close();
    }
  });

  await step("add text: place, type, restyle, drag, run", async () => {
    const page = await newPage("desktop");
    await open(page, "/add-text");
    await upload(page, ["report.pdf"]);
    await page.waitForSelector('[data-testid="editor-overlay"]');
    await page.waitForFunction(() => document.querySelector("canvas")?.width > 100);
    assert.match(await page.$eval('[data-testid="action-hint"]', (element) => element.textContent), /Add something/);
    await page.click('[data-testid="tool-text"]');
    const spot = await overlayPoint(page, 0.2, 0.6);
    await page.mouse.click(spot.x, spot.y);
    await page.waitForSelector('[data-testid="text-editor"]');
    await page.keyboard.type("Typed in the browser");
    const outside = await overlayPoint(page, 0.8, 0.75, false);
    await page.mouse.click(outside.x, outside.y);
    await page.waitForFunction(() => !document.querySelector('[data-testid="text-editor"]'));
    // Move the finished text with the select tool.
    await page.click('[data-testid="tool-select"]');
    const start = await overlayPoint(page, 0.25, 0.6);
    await drag(page, start, await overlayPoint(page, 0.25, 0.7, false));
    // Restyle the selected text. Typing "24" used to end as "44": the field forced every key into its limits.
    await retype(page, 'input[aria-label="Font size"]', "24");
    assert.equal(await page.$eval('input[aria-label="Font size"]', (input) => input.value), "24", "the size field keeps what was typed");
    await shot(page, "desktop-add-text");
    await runTool(page);
    await assertMadeOnThisDevice(page, "add text");
    const found = await inspectResult(page, "search", { terms: ["Typed in the browser"] });
    assert.equal(found.inspect.matches.length, 1, "the typed text is in the PDF");
    const [x, y, , height] = found.inspect.matches[0].rect;
    assert.ok(Math.abs(x - 0.2) < 0.03, `text x is ${x}, expected about 0.2`);
    assert.ok(Math.abs(y - 0.69) < 0.04, `text y is ${y}, expected about 0.69 after dragging it down`);
    assert.ok(height > 0.029 && height < 0.045, `the text is ${(height * 842).toFixed(1)} pt tall on the page, expected about 24 pt type`);
    await page.close();
  });

  await step("edit: shapes by dragging, undo and redo, delete with the keyboard", async () => {
    const page = await newPage("desktop");
    await open(page, "/add-shapes");
    await upload(page, ["report.pdf"]);
    await page.waitForSelector('[data-testid="editor-overlay"]');
    await page.waitForFunction(() => document.querySelector("canvas")?.width > 100);
    await page.click('[data-testid="tool-rect"]');
    await drag(page, await overlayPoint(page, 0.1, 0.5), await overlayPoint(page, 0.4, 0.6, false));
    await page.click('[data-testid="tool-arrow"]');
    await drag(page, await overlayPoint(page, 0.1, 0.8), await overlayPoint(page, 0.9, 0.8, false));
    const count = () => page.$eval('[data-testid="editor-overlay"]', (overlay) => Number(overlay.dataset.count));
    const waitForCount = (expected) => page.waitForFunction((wanted) => Number(document.querySelector('[data-testid="editor-overlay"]').dataset.count) === wanted, { timeout: 5000 }, expected);
    assert.equal(await count(), 2, "a rectangle and an arrow were drawn");
    await page.keyboard.down("Control");
    await page.keyboard.press("z");
    await page.keyboard.up("Control");
    await waitForCount(1).catch(() => {
      throw new Error("Ctrl+Z did not undo the arrow");
    });
    await page.keyboard.down("Control");
    await page.keyboard.press("y");
    await page.keyboard.up("Control");
    await waitForCount(2).catch(() => {
      throw new Error("Ctrl+Y did not bring the arrow back");
    });
    // Select the arrow with the select tool and delete it with the keyboard, then undo that.
    await page.click('[data-testid="tool-select"]');
    const onArrow = await overlayPoint(page, 0.5, 0.8);
    await page.mouse.click(onArrow.x, onArrow.y);
    await page.keyboard.press("Delete");
    await waitForCount(1).catch(() => {
      throw new Error("the selected arrow was not deleted with the Delete key");
    });
    await page.keyboard.down("Control");
    await page.keyboard.press("z");
    await page.keyboard.up("Control");
    await waitForCount(2);
    await shot(page, "desktop-add-shapes");
    await runTool(page);
    await assertMadeOnThisDevice(page, "add shapes");
    const checked = await inspectResult(page, "info");
    assert.equal(checked.inspect.pages, 3);
    await page.close();
  });

  await step("sign: draw a signature in the dialog, place it, run", async () => {
    const page = await newPage("desktop");
    await open(page, "/add-signatures");
    await upload(page, ["report.pdf"]);
    await page.waitForSelector('[data-testid="editor-overlay"]');
    await page.waitForFunction(() => document.querySelector("canvas")?.width > 100);
    await page.click('[data-testid="tool-signature"]');
    const pad = await (await page.waitForSelector('[data-testid="signature-pad"]')).boundingBox();
    assert.ok(await page.$eval('[data-testid="signature-apply"]', (button) => button.disabled), "an empty signature cannot be applied");
    await drag(page, { x: pad.x + 40, y: pad.y + pad.height * 0.7 }, { x: pad.x + pad.width * 0.4, y: pad.y + pad.height * 0.3 }, 16);
    await drag(page, { x: pad.x + pad.width * 0.4, y: pad.y + pad.height * 0.3 }, { x: pad.x + pad.width - 40, y: pad.y + pad.height * 0.65 }, 16);
    await shot(page, "desktop-signature-dialog");
    await page.click('[data-testid="signature-apply"]');
    await page.waitForFunction(() => !document.querySelector('[data-testid="signature-pad"]') && document.querySelector('[data-testid="editor-overlay"] img'));
    await shot(page, "desktop-signature-placed");
    await runTool(page);
    await assertMadeOnThisDevice(page, "add signatures");
    const checked = await inspectResult(page, "info");
    assert.equal(checked.inspect.pages, 3);
    assert.ok(checked.size > 3500, "the signature image was embedded");
    await page.close();
  });

  await step("redact: search finds the text, areas are marked, the text is gone afterwards", async () => {
    const page = await newPage("desktop");
    await open(page, "/redact-pdf");
    await upload(page, ["customer-letter.pdf"]);
    await page.waitForSelector('[data-testid="editor-search"]');
    await page.waitForFunction(() => document.querySelector("canvas")?.width > 100);
    await page.type('[data-testid="editor-search"]', "Dana Whitfield");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="editor-overlay"] > *').length >= 1, { timeout: 30_000 });
    await shot(page, "desktop-redact");
    await runTool(page);
    const found = await inspectResult(page, "search", { terms: ["Dana Whitfield", "Order total"] });
    assert.ok(!found.inspect.matches.some((match) => match.text.includes("Dana")), "the redacted name is gone");
    assert.ok(found.inspect.matches.some((match) => match.text.includes("Order total")), "other text is kept");
    await page.close();
  });

  await step("crop: resize the frame by its handle, run", async () => {
    const page = await newPage("desktop");
    await open(page, "/crop-pdf");
    await upload(page, ["report.pdf"]);
    const handle = await centreOf(page, '[data-testid="crop-handle-se"]');
    const frame = await (await page.$('[data-testid="crop-frame"]')).boundingBox();
    // Pull the bottom-right corner up and to the left, to about 60 % of the width and half the height.
    await drag(page, handle, { x: frame.x + frame.width * 0.6, y: frame.y + frame.height * 0.5 });
    await shot(page, "desktop-crop");
    await runTool(page);
    await assertMadeOnThisDevice(page, "crop with a frame");
    const checked = await inspectResult(page, "info");
    const [width, height] = checked.inspect.pageSizes[0];
    assert.ok(width < 595 * 0.75 && height < 842 * 0.65, `the page is still ${width} x ${height}`);
    await page.close();
  });

  await step("fill a form: type, tick, choose, run, values are in the file", async () => {
    const page = await newPage("desktop");
    await open(page, "/fill-pdf-forms");
    await upload(page, ["form.pdf"]);
    await page.waitForSelector('[data-field="full_name"]', { timeout: 60_000 });
    await page.type('[data-field="full_name"]', "Grace Hopper");
    const note = "A longer note, typed quickly to make sure nothing is lost on the way. ".repeat(2).trim();
    await page.type('[data-field="notes"]', note);
    await page.click('[data-field="subscribe"]');
    await page.select('[data-field="country"]', "Spain");
    await page.click('input[data-field="plan"][aria-label$="pro"]');
    assert.ok(await page.$eval('[data-field="locked"]', (input) => input.disabled), "read-only fields cannot be edited");
    await shot(page, "desktop-fill-forms");
    await runTool(page);
    // The fields were read by the engine on this device, and the form was filled in there.
    await assertMadeOnThisDevice(page, "fill a form");
    const fields = (await inspectResult(page, "form-fields")).inspect.fields;
    const value = (name) => fields.find((field) => field.name === name);
    assert.equal(value("full_name").value, "Grace Hopper");
    assert.equal(value("notes").value, note);
    assert.equal(value("subscribe").checked, true);
    assert.equal(value("country").value, "Spain");
    assert.ok(fields.some((field) => field.name === "plan" && field.onState === "pro" && field.checked));
    await page.close();
  });

  await step("HTML to PDF: code typed quickly arrives whole, is shown, and the frame's own print is asked for - nothing is sent", async () => {
    const page = await newPage("desktop");
    await open(page, "/html-to-pdf");
    await page.click('[data-testid="html-tab-code"]');
    // Deliberately long and typed without pauses: fast input once made React abort with "Maximum update depth exceeded".
    const markup = `<h1 id="heading">Made in the browser test</h1>${"<p>Paragraph typed quickly, one key after the other.</p>".repeat(4)}`;
    await page.type('[data-testid="html-code"]', markup);
    assert.equal(await page.$eval('[data-testid="html-code"]', (area) => area.value), markup, "every typed character arrived");
    await page.waitForFunction(() => document.querySelector('[data-testid="html-frame"]')?.contentDocument?.getElementById("heading")?.textContent === "Made in the browser test", { timeout: 30_000 });
    await page.waitForFunction(() => document.querySelector('[data-testid="action-hint"]')?.textContent.trim() === "" && [...document.querySelectorAll('[data-testid="action-button"]')].some((button) => button.offsetParent !== null && !button.disabled));
    // The print dialog cannot be pressed by a test: what is asked of the browser is counted instead.
    await page.evaluate(() => {
      const frame = document.querySelector('[data-testid="html-frame"]');
      window.__printed = 0;
      frame.contentWindow.print = () => {
        window.__printed += 1;
      };
    });
    await page.evaluate(() => [...document.querySelectorAll('[data-testid="action-button"]')].find((button) => button.offsetParent !== null).click());
    await page.waitForSelector('[data-testid="html-printed"]');
    assert.equal(await page.evaluate(() => window.__printed), 1, "the print of the frame was asked for once");
    assert.equal((await page.$$('[data-testid="result-panel"], [data-testid="output-link"]')).length, 0, "there is no result to download: the browser writes the PDF itself");
    assert.equal((await page.$$('[data-testid="html-tab-url"], [data-testid="html-url"]')).length, 0, "no web address can be entered");
    assertNothingSent(page, "HTML to PDF");
    await shot(page, "desktop-html-to-pdf-pasted");
    await page.close();
  });

  await step("protect: the password must be typed twice before the action unlocks", async () => {
    const page = await newPage("desktop");
    await open(page, "/protect-pdf");
    await upload(page, ["report.pdf"]);
    await page.waitForFunction(() => document.querySelector('[data-testid="file-card"] [data-testid="file-ready"]'));
    assert.ok(await page.$eval('[data-testid="action-button"]', (button) => button.disabled), "no password yet");
    const fields = await page.$$('aside input[type="password"]');
    await fields[0].type("a long enough password");
    await page.type('aside input[aria-label^="Repeat"]', "a long enough passw0rd");
    await page.waitForFunction(() => document.body.textContent.includes("The passwords do not match"));
    assert.ok(await page.$eval('[data-testid="action-button"]', (button) => button.disabled));
    await retype(page, 'aside input[aria-label^="Repeat"]', "a long enough password");
    await page.waitForFunction(() => !document.body.textContent.includes("The passwords do not match"));
    await shot(page, "desktop-protect");
    await runTool(page);
    await assertMadeOnThisDevice(page, "protect");
    const checked = await inspectResult(page, "info");
    assert.equal(checked.inspect.error?.code, "PASSWORD_REQUIRED", "the result needs the password to open");
    assert.equal((await inspectResult(page, "info", { password: "a long enough password" })).inspect.pages, 3, "and opens with the password that was typed");
    await page.close();
  });
}

async function noAccounts() {
  await step("no accounts: no sign-in, pricing or history anywhere, and the old addresses are gone", async () => {
    const page = await newPage("desktop");
    for (const target of ["/", "/merge-pdf", "/tools", "/security"]) {
      await open(page, target);
      const found = await page.evaluate(() => ({
        controls: [...document.querySelectorAll("header a, header button, footer a")].map((element) => element.textContent.trim()).filter((label) => /^(Sign up|Log in|Log out|Pricing|API|History|Create account|Account and history)$/.test(label)),
        links: [...document.querySelectorAll("a[href]")].map((link) => link.getAttribute("href")).filter((href) => /^\/(login|register|account|pricing|api-docs|forgot-password|reset-password)(\?|$)/.test(href)),
        badge: [...document.querySelectorAll("header span")].some((element) => element.textContent.trim() === "Free, no account needed" && element.offsetParent !== null),
      }));
      assert.deepEqual(found.controls, [], `${target} still shows account or pricing controls`);
      assert.deepEqual(found.links, [], `${target} still links to a removed page`);
      assert.ok(found.badge, `${target}: the header says that the tools are free and need no account`);
    }

    // A whole task on the server without ever being asked to sign in, and without a quota line under the button.
    await open(page, "/epub-to-pdf");
    await upload(page, ["novella.epub"]);
    await page.waitForFunction(() => document.querySelector('[data-testid="file-card"] [data-testid="file-ready"]'), { timeout: 60_000 });
    const sidebar = await page.$eval("aside", (aside) => aside.textContent);
    assert.doesNotMatch(sidebar, /tasks left|plan\b|account/i, "the options panel mentions no quota, plan or account");
    await shot(page, "desktop-no-account-workspace");
    await runTool(page);
    assert.ok((await inspectResult(page, "info")).inspect.pages >= 2);
    const cookies = (await page.cookies()).map((cookie) => cookie.name);
    assert.deepEqual(cookies, ["pl_visitor"], "the only cookie is the anonymous visitor identifier");

    // The pages that left with the accounts, and those of the three tools that left with step 4b of phase 4.
    for (const removed of ["/login", "/register", "/account", "/pricing", "/api-docs", "/pdf-to-word", "/pdf-to-excel", "/pdf-to-pdfa"]) {
      page.expectFailure(/404/);
      const response = await page.goto(`${server.url}${removed}`, { waitUntil: "networkidle2" });
      assert.equal(response.status(), 404, `${removed} is gone`);
    }
    await page.close();
  });
}

// --------------------------------------------------------------------------- main

async function main() {
  rmSync(SHOTS, { recursive: true, force: true });
  mkdirSync(SHOTS, { recursive: true });
  server = await startServer();
  console.log(`Browser test against ${server.url}`);
  browser = await puppeteer.launch({
    executablePath: findChrome(),
    headless: true,
    args: ["--disable-gpu", "--no-first-run", "--window-size=1440,900", `--host-resolver-rules=MAP ${NETWORK_NAME} 127.0.0.1`, ...(process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : [])],
  });
  try {
    await pagesAndLayout();
    await phones();
    await coreTools();
    await localTools();
    await editingTools();
    await noAccounts();
  } finally {
    await browser.close().catch(() => undefined);
    const tail = server.log().split("\n").filter((line) => /error|failed unexpectedly|crashed/i.test(line)).slice(-10);
    if (tail.length) {
      console.log(`\nServer log lines worth a look:\n${tail.join("\n")}`);
    }
    await server.stop();
  }
  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length} of ${results.length} browser checks passed, ${readdirSync(SHOTS).length} screenshots in tests/ui/screenshots.`);
  if (failed.length) {
    for (const failure of failed) {
      console.log(` - ${failure.name}: ${failure.error.split("\n")[0]}`);
    }
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
