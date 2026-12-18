// How fast the pages come up on a slow device and a slow connection.
//
//   node scripts/experiments/throttled-pages.mjs --url http://localhost:4173 [--chrome <path>] [--runs 3] [--label after]
//
// Opens the homepage, a tool page that lists files (Merge PDF) and the editor's page (Edit PDF)
// in headless Chrome with the connection of a slow 4G network (1.6 Mbit/s down, 750 kbit/s up,
// 150 ms of latency) and a processor four times slower than this computer's - the profile of
// Lighthouse -, each page several times from an empty cache, and writes down the median of:
// the first contentful paint, the largest contentful paint, the moment the page is alive (its
// scripts have run: the box for files names the limit of the device), and the bytes it
// transferred. Prints a table and, with --json <file>, writes the figures.
import { writeFileSync } from "node:fs";

import puppeteer from "puppeteer-core";

function option(name, fallback) {
  const position = process.argv.indexOf(`--${name}`);
  return position > 0 && process.argv[position + 1] ? process.argv[position + 1] : fallback;
}

const base = option("url", "http://localhost:4173").replace(/\/+$/, "");
const executablePath = option("chrome", "C:/Program Files/Google/Chrome/Application/chrome.exe");
const runs = Number(option("runs", "3"));
const label = option("label", "");
const jsonFile = option("json", "");
const PAGES = ["/", "/merge-pdf", "/edit-pdf"];

const SLOW_4G = { offline: false, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8, latency: 150 };
const CPU_SLOWDOWN = 4;

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

async function measure(browser, path) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const client = await page.createCDPSession();
  await client.send("Network.enable");
  await client.send("Network.setCacheDisabled", { cacheDisabled: true });
  await client.send("Network.emulateNetworkConditions", SLOW_4G);
  await client.send("Emulation.setCPUThrottlingRate", { rate: CPU_SLOWDOWN });
  let transferred = 0;
  client.on("Network.loadingFinished", (event) => {
    transferred += event.encodedDataLength;
  });
  await page.evaluateOnNewDocument(() => {
    window.__lcp = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        window.__lcp = entry.startTime;
      }
    }).observe({ type: "largest-contentful-paint", buffered: true });
  });
  const started = Date.now();
  await page.goto(`${base}${path}`, { waitUntil: "load", timeout: 120_000 });
  // Alive: the page's scripts have run. On a tool page the box for files names the limit of
  // the device, which only a script knows; on the homepage the box for files is interactive.
  await page.waitForFunction(
    (where) => (where === "/" ? Boolean(document.querySelector("main input[type=file]")) && document.querySelector("#tools input[type=search]") !== null : /on this device/.test(document.querySelector("main")?.textContent ?? "")),
    { timeout: 120_000 },
    path,
  );
  const alive = Date.now() - started;
  await new Promise((resolve) => setTimeout(resolve, 500));
  const timings = await page.evaluate(() => {
    const paint = performance.getEntriesByType("paint").find((entry) => entry.name === "first-contentful-paint");
    const navigation = performance.getEntriesByType("navigation")[0];
    return { fcp: paint ? paint.startTime : null, lcp: window.__lcp || null, load: navigation ? navigation.loadEventEnd : null, scripts: performance.getEntriesByType("resource").filter((entry) => entry.initiatorType === "script").length };
  });
  await context.close();
  return { ...timings, alive, transferred };
}

const browser = await puppeteer.launch({ executablePath, headless: true, args: ["--no-first-run"] });
const results = {};
try {
  for (const path of PAGES) {
    const samples = [];
    for (let run = 0; run < runs; run += 1) {
      samples.push(await measure(browser, path));
    }
    results[path] = {
      fcpMs: Math.round(median(samples.map((sample) => sample.fcp ?? 0))),
      lcpMs: Math.round(median(samples.map((sample) => sample.lcp ?? 0))),
      loadMs: Math.round(median(samples.map((sample) => sample.load ?? 0))),
      aliveMs: Math.round(median(samples.map((sample) => sample.alive))),
      transferredKb: Math.round(median(samples.map((sample) => sample.transferred)) / 1000),
      scripts: samples[0].scripts,
    };
  }
} finally {
  await browser.close();
}

console.log(`${label ? `${label}: ` : ""}slow 4G, CPU ${CPU_SLOWDOWN}x slower, empty cache, median of ${runs}`);
console.log("page          first paint   largest paint   load     alive    transferred  scripts");
for (const [path, figures] of Object.entries(results)) {
  console.log(`${path.padEnd(13)} ${String(figures.fcpMs).padStart(8)} ms ${String(figures.lcpMs).padStart(11)} ms ${String(figures.loadMs).padStart(6)} ms ${String(figures.aliveMs).padStart(6)} ms ${String(figures.transferredKb).padStart(9)} kB ${String(figures.scripts).padStart(8)}`);
}
if (jsonFile) {
  writeFileSync(jsonFile, `${JSON.stringify({ label, profile: { network: "slow 4G (1.6 Mbit/s down, 750 kbit/s up, 150 ms)", cpuSlowdown: CPU_SLOWDOWN, cache: "empty", runs }, pages: results }, null, 2)}\n`);
}
