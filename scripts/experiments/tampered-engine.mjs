// Does the browser refuse an engine module that is not the file of the manifest?
//
//   node scripts/experiments/tampered-engine.mjs [--chrome <path>]
//
// One byte of the core module in out/ is changed, the static build is served, and the engine check
// is asked to run its first task. The module is fetched with the checksum of the manifest
// (src/engine/assets.ts), so the browser has to refuse it and the task has to end with
// ENGINE_UNAVAILABLE - not with a result. The file is put back afterwards.
import { spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import puppeteer from "puppeteer-core";

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const position = process.argv.indexOf("--chrome");
const executablePath = position > 0 ? process.argv[position + 1] : "C:/Program Files/Google/Chrome/Application/chrome.exe";
const manifest = JSON.parse(readFileSync(join(projectRoot, "out", "engine", "manifest.json"), "utf8"));
const built = join(projectRoot, "out", "engine", manifest.modules.core.file);
const original = join(projectRoot, "public", "engine", manifest.modules.core.file);
const port = 4176;
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const bytes = readFileSync(built);
// Somewhere in the middle of the code: the module stays the same size and still looks like a module.
bytes[Math.floor(bytes.length / 2)] ^= 0x01;
writeFileSync(built, bytes);

const server = spawn(process.execPath, [join(projectRoot, "scripts", "serve-static.mjs"), "--port", String(port)], { stdio: "ignore" });
const profile = mkdtempSync(join(tmpdir(), "paperloom-chrome-tamper-"));
let outcome = "no report";
try {
  await sleep(1500);
  const browser = await puppeteer.launch({ executablePath, headless: true, userDataDir: profile, protocolTimeout: 120_000 });
  const page = await browser.newPage();
  await page.goto(`http://localhost:${port}/engine-check?auto=1&only=loading`, { waitUntil: "load" });
  let report = null;
  for (let round = 0; round < 120 && !report; round += 1) {
    await sleep(500);
    report = await page.evaluate(() => (window.__paperloomCheck?.state === "done" ? window.__paperloomCheck.report : null));
  }
  const failed = report?.sections.flatMap((section) => section.checks.filter((check) => check.status === "fail")) ?? [];
  outcome = failed.map((check) => `${check.name}: ${check.detail}`).join("\n  ") || "NOTHING FAILED - the changed module was used";
  await browser.close();
} finally {
  server.kill();
  copyFileSync(original, built);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`${await puppeteer.launch({ executablePath, headless: true }).then(async (browser) => {
  const version = await browser.version();
  await browser.close();
  return version;
})}: with one byte of the core changed, the first task ended like this:\n  ${outcome}`);
process.exit(/ENGINE_UNAVAILABLE/.test(outcome) ? 0 : 1);
