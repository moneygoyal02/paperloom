/**
 * HTML to PDF with a real browser engine (headless Chromium through puppeteer-core).
 * Falls back to the engine's basic MuPDF renderer when no Chromium is installed.
 */
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { getConfig } from "../config";
import { EngineFailure, runEngineTool, type EngineInput, type EngineResult } from "../engine";
import { assertPublicUrl, BlockedUrlError, fetchPublicText, isPublicHost } from "../net-guard";

interface HtmlJob {
  inputs: EngineInput[];
  options: Record<string, unknown>;
  outputDir: string;
  workDir: string;
}

type Progress = (value: number, message: string | null) => void;

const PAPER: Record<string, { width: number; height: number }> = {
  a3: { width: 297, height: 420 },
  a4: { width: 210, height: 297 },
  a5: { width: 148, height: 210 },
  letter: { width: 215.9, height: 279.4 },
  legal: { width: 215.9, height: 355.6 },
};
const MARGINS: Record<string, number> = { none: 0, small: 10, big: 20 };
const MAX_SINGLE_PAGE_PX = 19_000; // PDF pages are limited to 200 inches

function safeName(raw: string): string {
  const cleaned = raw.replace(/[^\p{L}\p{N}._ -]+/gu, "-").replace(/-+/g, "-").replace(/^[-.\s]+|[-.\s]+$/g, "");
  return (cleaned || "page").slice(0, 80);
}

function decodeHtml(buffer: Buffer): string {
  if (buffer.subarray(0, 2).equals(Buffer.from([0xff, 0xfe])) || buffer.subarray(0, 2).equals(Buffer.from([0xfe, 0xff]))) {
    return new TextDecoder("utf-16").decode(buffer);
  }
  return new TextDecoder("utf-8").decode(buffer);
}

export async function htmlToPdf(job: HtmlJob, onProgress: Progress, timeoutMs: number): Promise<EngineResult> {
  const config = getConfig();
  const source = (job.options.source ?? {}) as { type?: string; url?: string; html?: string };
  const pageSize = String(job.options.pageSize ?? "a4");
  const landscape = job.options.orientation === "landscape";
  const margin = MARGINS[String(job.options.margin ?? "small")] ?? 10;
  const viewportWidth = Number(job.options.viewportWidth ?? 1200);

  let html: string | null = null;
  let name = "page";
  let targetUrl: URL | null = null;
  try {
    if (source.type === "url") {
      targetUrl = await assertPublicUrl(String(source.url ?? ""));
      name = safeName(targetUrl.hostname + (targetUrl.pathname.length > 1 ? targetUrl.pathname.replace(/\/+/g, "-") : ""));
    } else if (source.type === "file") {
      const input = job.inputs.find((item) => item.role === "main");
      if (!input) {
        throw new EngineFailure("INVALID_OPTIONS", "Upload the HTML file to convert.");
      }
      html = decodeHtml(await readFile(input.path));
      name = safeName(path.parse(input.name).name);
    } else {
      html = String(source.html ?? "");
      name = "pasted-html";
    }
  } catch (error) {
    if (error instanceof BlockedUrlError) {
      throw new EngineFailure("URL_BLOCKED", error.message);
    }
    throw error;
  }
  if (html !== null && !html.trim()) {
    throw new EngineFailure("EMPTY_FILE", "There is no HTML to convert.");
  }

  if (!config.tools.chrome) {
    // No browser on this server: fetch the page ourselves and use the basic renderer.
    if (targetUrl) {
      onProgress(0.15, "Fetching the page");
      try {
        html = (await fetchPublicText(targetUrl.toString())).text;
      } catch (error) {
        throw new EngineFailure("URL_UNREACHABLE", error instanceof BlockedUrlError ? error.message : "The page could not be reached. Check the address and try again.");
      }
    }
    return runEngineTool(
      { tool: "html-to-pdf", inputs: [], options: { ...job.options, html, outputName: name }, outputDir: job.outputDir, workDir: job.workDir },
      { onProgress, timeoutMs },
    );
  }

  const puppeteer = (await import("puppeteer-core")).default;
  // A throw-away profile on a short path: browser profiles nest deeply, and below a job
  // folder they can run into the 260 character path limit on Windows.
  const profileDir = await mkdtemp(path.join(tmpdir(), "paperloom-cr-"));
  const browser = await puppeteer
    .launch({
      executablePath: config.tools.chrome,
      headless: true,
      userDataDir: profileDir,
      args: [
        "--disable-gpu",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-background-networking",
        "--disable-sync",
        "--disable-default-apps",
        "--mute-audio",
        "--hide-scrollbars",
        ...(config.chromeNoSandbox ? ["--no-sandbox", "--disable-setuid-sandbox"] : []),
      ],
    })
    .catch(async (error: unknown) => {
      await rm(profileDir, { recursive: true, force: true }).catch(() => undefined);
      console.error("[html-to-pdf] the browser could not be started:", error instanceof Error ? error.message : error);
      throw new EngineFailure("CONVERSION_FAILED", "The page could not be converted because the browser engine did not start on the server.");
    });
  const deadline = setTimeout(() => {
    browser.close().catch(() => undefined);
  }, timeoutMs);
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: viewportWidth, height: 900 });
    page.on("dialog", (dialog) => {
      dialog.dismiss().catch(() => undefined);
    });

    let blocked = 0;
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      const requestUrl = request.url();
      const decide = async (): Promise<boolean> => {
        if (requestUrl.startsWith("data:") || requestUrl.startsWith("blob:") || requestUrl === "about:blank") {
          return true;
        }
        let parsed: URL;
        try {
          parsed = new URL(requestUrl);
        } catch {
          return false;
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          return false; // file:, ftp:, chrome: and friends never leave the sandbox
        }
        return isPublicHost(parsed.hostname);
      };
      decide()
        .then((allowed) => {
          if (allowed) {
            return request.continue();
          }
          blocked += 1;
          return request.abort("blockedbyclient");
        })
        .catch(() => undefined);
    });

    onProgress(0.2, targetUrl ? "Loading the page" : "Rendering the HTML");
    const navigationTimeout = Math.min(60_000, Math.max(10_000, timeoutMs - 15_000));
    try {
      if (targetUrl) {
        const response = await page.goto(targetUrl.toString(), { waitUntil: "networkidle2", timeout: navigationTimeout });
        if (!response || response.status() >= 400) {
          throw new EngineFailure("URL_UNREACHABLE", `The page answered with an error${response ? ` (HTTP ${response.status()})` : ""}. Check the address and try again.`);
        }
      } else {
        await page.setContent(html as string, { waitUntil: "load", timeout: navigationTimeout });
        // Give images, fonts and scripts referenced by the markup a moment to finish.
        await page.waitForNetworkIdle({ idleTime: 500, timeout: 15_000 }).catch(() => undefined);
      }
    } catch (error) {
      if (error instanceof EngineFailure) {
        throw error;
      }
      const reason = error instanceof Error ? error.message : "";
      if (/Navigation timeout|Timed out/i.test(reason)) {
        // Slow third-party resources should not sink the conversion: print what has loaded.
        onProgress(0.5, "The page is slow; converting what has loaded");
      } else if (/ERR_BLOCKED_BY_CLIENT/i.test(reason)) {
        throw new EngineFailure("URL_BLOCKED", "This address cannot be reached from the converter. Private, local and internal addresses are blocked.");
      } else {
        throw new EngineFailure("URL_UNREACHABLE", "The page could not be loaded. Check the address and try again.");
      }
    }

    await page.emulateMediaType("screen");
    onProgress(0.7, "Creating the PDF");
    const output = path.join(job.outputDir, `${name}.pdf`);
    const printBackground = job.options.printBackground !== false;
    if (pageSize === "single") {
      const contentHeight = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0));
      await page.pdf({
        path: output,
        width: `${viewportWidth}px`,
        height: `${Math.min(MAX_SINGLE_PAGE_PX, Math.max(200, contentHeight + 2))}px`,
        printBackground,
        pageRanges: "1",
        margin: { top: 0, right: 0, bottom: 0, left: 0 },
      });
    } else {
      const paper = PAPER[pageSize] ?? PAPER.a4;
      await page.pdf({
        path: output,
        width: `${landscape ? paper.height : paper.width}mm`,
        height: `${landscape ? paper.width : paper.height}mm`,
        printBackground,
        margin: { top: `${margin}mm`, right: `${margin}mm`, bottom: `${margin}mm`, left: `${margin}mm` },
      });
    }
    const size = (await stat(output)).size;
    if (size === 0) {
      throw new EngineFailure("CONVERSION_FAILED", "The page could not be converted to PDF.");
    }
    const title = (await page.title().catch(() => "")).slice(0, 200);
    const notes = blocked > 0 ? [`${blocked} request${blocked === 1 ? "" : "s"} to private or non-web addresses ${blocked === 1 ? "was" : "were"} blocked while loading the page.`] : [];
    return {
      outputs: [{ file: `${name}.pdf`, name: `${name}.pdf`, mime: "application/pdf", size }],
      stats: { engine: "chromium", title, blockedRequests: blocked },
      notes,
    };
  } catch (error) {
    if (error instanceof EngineFailure) {
      throw error;
    }
    const reason = error instanceof Error ? error.message : String(error);
    if (/Target closed|Protocol error|Connection closed|browser has disconnected/i.test(reason)) {
      throw new EngineFailure("TIMEOUT", "The page took too long to convert and was stopped.");
    }
    console.error("[html-to-pdf] conversion failed:", error);
    throw new EngineFailure("CONVERSION_FAILED", "The page could not be converted to PDF.");
  } finally {
    clearTimeout(deadline);
    await browser.close().catch(() => undefined);
    // The browser releases its profile a moment after closing; retry briefly, the janitor catches leftovers.
    await rm(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
  }
}
