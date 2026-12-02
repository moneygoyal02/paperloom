// What the Connection-Allowlist response header does in the browsers on this computer.
//
//   node scripts/experiments/connection-allowlist.mjs [--firefox <path>]
//
// Two pages are served that are the same except for one response header:
//   Connection-Allowlist: (response-origin)
// Neither page has a Content-Security-Policy or the lock-down, so whatever is stopped is stopped by
// the header alone. Each page tries to reach a listener on another port in seven ways; the listener
// counts what arrives. The header is part of the static build's headers (scripts/harden-static.ts);
// this experiment is the evidence for what it adds there, and where.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import puppeteer from "puppeteer-core";

function option(name, fallback) {
  const position = process.argv.indexOf(`--${name}`);
  return position > 0 && process.argv[position + 1] ? process.argv[position + 1] : fallback;
}

const sitePort = 4181;
const sinkPort = 4182;
const sink = `http://127.0.0.1:${sinkPort}`;
const BROWSERS = [
  ["Chrome", "chrome", "C:/Program Files/Google/Chrome/Application/chrome.exe"],
  ["Edge", "chrome", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"],
  ["Brave", "chrome", join(process.env.LOCALAPPDATA ?? "", "BraveSoftware/Brave-Browser/Application/brave.exe")],
  ["Firefox", "firefox", option("firefox", "")],
];

const PAGE = `<!doctype html><meta charset="utf-8"><title>probe</title><a id="link" href="${sink}/link">link</a><script>
const results = {};
const settle = (name, promise) => promise.then(() => { results[name] = "went through"; }, (error) => { results[name] = "refused: " + String(error && error.message || error).slice(0, 80); });
window.__run = async () => {
  await settle("same-origin fetch", fetch("/ok.txt").then((response) => { if (!response.ok) throw new Error(response.status); }));
  await settle("fetch", fetch("${sink}/fetch", { mode: "no-cors" }));
  await settle("picture", new Promise((resolve, reject) => { const image = new Image(); image.onload = resolve; image.onerror = () => reject(new Error("not loaded")); image.src = "${sink}/image.gif"; }));
  await settle("WebSocket", new Promise((resolve, reject) => { const socket = new WebSocket("${sink.replace("http", "ws")}/socket"); socket.onopen = resolve; socket.onerror = () => reject(new Error("no connection")); setTimeout(() => reject(new Error("no answer")), 3000); }));
  await settle("beacon", new Promise((resolve, reject) => navigator.sendBeacon("${sink}/beacon", "x") ? resolve() : reject(new Error("answered false"))));
  await settle("fetch from a worker", new Promise((resolve, reject) => { const worker = new Worker("/worker.js"); worker.onmessage = (event) => event.data === "ok" ? resolve() : reject(new Error(event.data)); worker.onerror = () => reject(new Error("worker failed")); }));
  await settle("WebRTC (gathering addresses)", (async () => {
    const connection = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${sinkPort}" }] });
    connection.createDataChannel("probe");
    let candidates = 0;
    connection.onicecandidate = (event) => { if (event.candidate) candidates += 1; };
    await connection.setLocalDescription(await connection.createOffer());
    await new Promise((resolve) => setTimeout(resolve, 2500));
    connection.close();
    if (candidates === 0) throw new Error("no address was gathered");
  })());
  return results;
};
</script>`;

const site = createServer((request, response) => {
  const url = new URL(request.url, `http://localhost:${sitePort}`);
  const guarded = url.pathname === "/with.html";
  const headers = guarded ? { "Connection-Allowlist": "(response-origin)" } : {};
  if (url.pathname === "/with.html" || url.pathname === "/without.html") {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", ...headers });
    response.end(PAGE);
  } else if (url.pathname === "/worker.js") {
    // A worker takes the header from the response that delivered its script.
    const fromGuarded = (request.headers.referer ?? "").includes("/with.html");
    response.writeHead(200, { "Content-Type": "text/javascript", ...(fromGuarded ? { "Connection-Allowlist": "(response-origin)" } : {}) });
    response.end(`fetch("${sink}/worker-fetch", { mode: "no-cors" }).then(() => postMessage("ok"), (error) => postMessage(String(error.message).slice(0, 60)));`);
  } else if (url.pathname === "/ok.txt") {
    response.writeHead(200, { "Content-Type": "text/plain" });
    response.end("ok");
  } else {
    response.writeHead(404);
    response.end();
  }
});
const hits = [];
const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
const listener = createServer((request, response) => {
  hits.push(`${request.method} ${request.url}`);
  response.writeHead(200, { "Content-Type": request.url.endsWith(".gif") ? "image/gif" : "text/plain", "Access-Control-Allow-Origin": "*" });
  response.end(request.url.endsWith(".gif") ? GIF : "reached");
});
listener.on("upgrade", (request, socket) => {
  hits.push(`UPGRADE ${request.url}`);
  socket.destroy();
});
await new Promise((resolve) => site.listen(sitePort, "127.0.0.1", resolve));
await new Promise((resolve) => listener.listen(sinkPort, "127.0.0.1", resolve));
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const table = [];
for (const [name, kind, executablePath] of BROWSERS) {
  if (!executablePath || !existsSync(executablePath)) {
    console.log(`${name}: not found, left out`);
    continue;
  }
  const profile = mkdtempSync(join(tmpdir(), "paperloom-allowlist-"));
  const browser = await puppeteer.launch({ browser: kind, executablePath, headless: true, userDataDir: profile, protocolTimeout: 60_000, args: kind === "firefox" ? [] : ["--no-first-run", "--disable-extensions"] });
  const version = await browser.version();
  for (const variant of ["without", "with"]) {
    const page = await browser.newPage();
    const before = hits.length;
    let results;
    try {
      await page.goto(`http://localhost:${sitePort}/${variant}.html`, { waitUntil: "load" });
      results = await page.evaluate(() => window.__run());
    } catch (error) {
      results = { error: String(error.message ?? error).slice(0, 120) };
    }
    const arrived = hits.slice(before);
    // Leaving the page for another origin: a link, clicked.
    const beforeLink = hits.length;
    await page.evaluate(() => document.getElementById("link").click()).catch(() => undefined);
    await sleep(1500);
    const left = hits.length > beforeLink;
    table.push({ browser: `${name} ${version}`, header: variant === "with" ? "sent" : "not sent", results, arrivedAtTheListener: arrived, linkToAnotherOrigin: left ? "went through" : "refused" });
    await page.close().catch(() => undefined);
  }
  await browser.close().catch(() => undefined);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
site.close();
listener.close();

for (const row of table) {
  console.log(`\n${row.browser} - header ${row.header}`);
  for (const [name, outcome] of Object.entries(row.results)) {
    console.log(`  ${name.padEnd(30)} ${outcome}`);
  }
  console.log(`  ${"link to another origin".padEnd(30)} ${row.linkToAnotherOrigin}`);
  console.log(`  arrived at the listener: ${row.arrivedAtTheListener.join(", ") || "nothing"}`);
}
const output = option("json", "");
if (output) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(output, `${JSON.stringify({ ran: new Date().toISOString(), header: "Connection-Allowlist: (response-origin)", table }, null, 2)}\n`);
}
