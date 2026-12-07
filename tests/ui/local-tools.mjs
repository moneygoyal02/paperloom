/**
 * The tools, used the way a visitor uses them: files are added, options are set, the task runs,
 * and what comes out is looked at with qpdf and MuPDF in the test process (the Python of the
 * checks: npm run setup:checks). There is no server that could look at it - a result exists in
 * the browser tab only.
 *
 * Two callers, both on the built site (npm run build) behind scripts/serve-static.mjs:
 *
 *   tests/ui/smoke.mjs          in Chrome, at three screen sizes;
 *   scripts/verify-desktop.mjs  in every browser of the desktop verification, with files that
 *                               carry markers and with every request recorded.
 *
 * A scenario only uses the small `Ui` below, which is the same for Puppeteer (Chrome, Edge, Brave,
 * Firefox) and for Playwright (the WebKit build for Windows).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { exportSamples, requireChecksPython } from "../../scripts/checks-python.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SAMPLES = path.join(ROOT, "tests", ".tmp", "samples");

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const MB = 1024 * 1024;

// --------------------------------------------------------------------------- the test process as inspector

function python(parameters, input) {
  const completed = spawnSync(requireChecksPython(), ["-X", "utf8", ...parameters], { cwd: ROOT, encoding: "utf8", input, maxBuffer: 64 * MB });
  if (completed.status !== 0) {
    throw new Error(`python ${parameters[0]} failed: ${(completed.stderr || completed.stdout || "").trim().split("\n").slice(-3).join(" | ")}`);
  }
  return completed.stdout;
}

/**
 * A PDF as qpdf and MuPDF see it: `ok` means that neither found a fault and nothing had to be
 * repaired. `look` asks for more (tests/ui/check_pdf.py): where phrases stand on the pages, and
 * which parts of pages look different from the file the result was made from.
 */
export function checkPdf(file, password = "", look = null) {
  return JSON.parse(python([path.join(HERE, "check_pdf.py"), file, password, ...(look ? [JSON.stringify(look)] : [])]));
}

/**
 * What a second reader says about a PDF (tests/ui/inspect_pdf.py; MuPDF, which had no part in
 * writing the file): `info` - its pages and their sizes, whether it is protected -, `search` -
 * where phrases and patterns stand, given as `terms` and `patterns` -, and `form-fields`. A file
 * it cannot read is answered with `{ error: { code } }`: PASSWORD_REQUIRED for one under a
 * password that was not given.
 */
export function inspectPdf(file, ask, { password = null, ...options } = {}) {
  const lines = python([path.join(HERE, "inspect_pdf.py")], JSON.stringify({ ask, path: file, password, options })).trim().split("\n");
  return JSON.parse(lines[lines.length - 1]);
}

/**
 * A picture as Pillow reads it. With `against` - a PDF, a page number, a resolution - MuPDF draws
 * that page as well and the two pictures are compared (tests/ui/check_picture.py).
 */
export function checkPicture(file, against = null) {
  const parameters = against ? [against.pdf, String(against.page), String(against.dpi), ...(against.password ? [against.password] : [])] : [];
  return JSON.parse(python([path.join(HERE, "check_picture.py"), file, ...parameters]));
}

/** The files of a ZIP archive as Python's zipfile reads them. */
export function archiveMembers(file) {
  const script = [
    "import hashlib, json, sys, zipfile",
    "archive = zipfile.ZipFile(sys.argv[1])",
    "print(json.dumps({'bad': archive.testzip(), 'members': [{'name': info.filename, 'size': info.file_size, 'sha256': hashlib.sha256(archive.read(info)).hexdigest()} for info in archive.infolist()]}))",
  ].join("\n");
  return JSON.parse(python(["-c", script, file]));
}

/**
 * The digital signatures of a PDF as pyHanko judges them (tests/ui/check_signatures.py): a
 * program that had no part in making them. With `original`, the answer also says whether the
 * file begins with the bytes of that one - a signature that was added to a file as it came.
 */
export function checkSignatures(file, password = "", original = "") {
  return JSON.parse(python([path.join(HERE, "check_signatures.py"), file, password, original]));
}

/**
 * A presentation as python-pptx reads it (tests/ui/check_pptx.py). With `folder`, the picture
 * of every slide is written there.
 */
export function checkPresentation(file, folder = null) {
  return JSON.parse(python([path.join(HERE, "check_pptx.py"), file, ...(folder ? [folder] : [])]));
}

/**
 * The files the scenarios work with (tests/ui/make_local_files.py). With `markers`, every file has
 * a name of its own and carries random strings; the answer lists them all.
 */
export function prepareLocalFiles({ markers = false } = {}) {
  if (!existsSync(path.join(SAMPLES, "report.pdf"))) {
    exportSamples(SAMPLES);
  }
  const target = path.join(ROOT, "tests", ".tmp", markers ? "local-files-marked" : "local-files");
  const described = JSON.parse(python([path.join(HERE, "make_local_files.py"), SAMPLES, target, ...(markers ? ["--markers"] : [])]));
  return { ...described, folder: target };
}

// --------------------------------------------------------------------------- one page, driven the same way everywhere

export class Ui {
  /**
   * @param page a Puppeteer or a Playwright page
   * @param settings `kind`: "puppeteer" or "playwright"; `base`: the address of the site;
   *   `onFilesChosen`: called when the first file is handed to the page.
   */
  constructor(page, settings) {
    this.page = page;
    this.kind = settings.kind ?? "puppeteer";
    this.base = settings.base;
    this.onFilesChosen = settings.onFilesChosen ?? null;
  }

  async open(target) {
    const response = await this.page.goto(this.base + target, { waitUntil: this.kind === "playwright" ? "networkidle" : "networkidle2", timeout: 60_000 });
    assert.ok(response && response.status() < 400, `${target} answered ${response?.status()}`);
    await this.wait(() => Boolean(document.querySelector("h1")));
  }

  /** The page of a local tool, ready for files: its scripts run and the device is known. */
  async openTool(slug) {
    await this.open(`/${slug}`);
    await this.wait(() => /on this device/.test(document.querySelector("main")?.textContent ?? ""));
  }

  wait(check, argument, timeout = 60_000) {
    return this.kind === "playwright" ? this.page.waitForFunction(check, argument, { timeout }) : this.page.waitForFunction(check, { timeout }, argument);
  }

  evaluate(action, argument) {
    return this.page.evaluate(action, argument);
  }

  /** Hand files to a file input, as the browser does when a visitor has chosen them. */
  async upload(files, selector = '[data-testid="file-input"]') {
    this.onFilesChosen?.();
    await this.wait((css) => Boolean(document.querySelector(css)), selector);
    if (this.kind === "playwright") {
      await this.page.setInputFiles(selector, files);
      return;
    }
    try {
      const input = await this.page.$(selector);
      await input.uploadFile(...files);
    } catch {
      // A driver that cannot set the files of an input: the files are made inside the page instead.
      await this.evaluate(
        ({ css, entries }) => {
          const transfer = new DataTransfer();
          for (const entry of entries) {
            const bytes = Uint8Array.from(atob(entry.data), (character) => character.charCodeAt(0));
            transfer.items.add(new File([bytes], entry.name));
          }
          const input = document.querySelector(css);
          input.files = transfer.files;
          input.dispatchEvent(new Event("change", { bubbles: true }));
        },
        { css: selector, entries: files.map((file) => ({ name: path.basename(file), data: readFileSync(file).toString("base64") })) },
      );
    }
  }

  /** Add files to a tool that lists them as cards, and wait until each is checked. */
  async addFiles(files) {
    await this.upload(files);
    await this.wait((count) => [...document.querySelectorAll('[data-testid="file-card"]')].filter((card) => card.querySelector('[data-testid="file-ready"]')?.textContent.trim() === "Ready").length === count, files.length);
  }

  /** Add files to a tool that shows pages, and wait until every page is drawn. */
  async addPages(files, pages) {
    await this.upload(files);
    await this.wait((count) => document.querySelectorAll('[data-testid="page-card"] canvas').length === count, pages);
  }

  async press(selector) {
    await this.wait((css) => Boolean(document.querySelector(css)), selector);
    await this.evaluate((css) => document.querySelector(css).click(), selector);
  }

  /** Press the visible element of this kind whose text is, or starts with, `text`. */
  async pressText(css, text) {
    const pressed = await this.evaluate(
      ({ selector, label }) => {
        const candidates = [...document.querySelectorAll(selector)].filter((element) => element.offsetParent !== null);
        const target = candidates.find((element) => element.textContent.trim() === label) ?? candidates.find((element) => element.textContent.trim().startsWith(label));
        target?.click();
        return Boolean(target);
      },
      { selector: css, label: text },
    );
    assert.ok(pressed, `no visible ${css} with the text “${text}”`);
  }

  async type(selector, text) {
    await this.wait((css) => Boolean(document.querySelector(css)), selector);
    await this.page.focus(selector);
    await this.page.keyboard.type(text);
  }

  /** Replace what a field holds, the way select-all and typing does. */
  async fill(selector, text) {
    await this.wait((css) => Boolean(document.querySelector(css)), selector);
    await this.page.focus(selector);
    await this.evaluate((css) => document.querySelector(css).select(), selector);
    await this.page.keyboard.press("Backspace");
    await this.page.keyboard.type(text);
  }

  /** The selector of the field of the options panel that has this label. */
  async field(label) {
    const id = await this.evaluate((text) => [...document.querySelectorAll("aside label[for]")].find((element) => element.textContent.trim().startsWith(text))?.getAttribute("for") ?? null, label);
    assert.ok(id, `the options have no field called “${label}”`);
    return `[id="${id}"]`;
  }

  /** Take one of the choices of a group of choices. */
  async choose(label) {
    const chosen = await this.evaluate((text) => {
      const choice = [...document.querySelectorAll("aside label")].find((element) => element.querySelector('input[type="radio"]') && element.textContent.trim().startsWith(text));
      choice?.querySelector("input").click();
      return Boolean(choice);
    }, label);
    assert.ok(chosen, `the options have no choice called “${label}”`);
  }

  async toggle(label, on) {
    const found = await this.evaluate(
      ({ text, wanted }) => {
        const row = [...document.querySelectorAll("aside label")].find((element) => element.querySelector('input[role="switch"]') && element.textContent.trim().startsWith(text));
        const input = row?.querySelector("input");
        if (input && input.checked !== wanted) {
          input.click();
        }
        return Boolean(input);
      },
      { text: label, wanted: on },
    );
    assert.ok(found, `the options have no switch called “${label}”`);
  }

  /** Take the entry with this value from a drop-down list. */
  async select(selector, value) {
    await this.wait((css) => Boolean(document.querySelector(css)), selector);
    await (this.kind === "playwright" ? this.page.selectOption(selector, value) : this.page.select(selector, value));
  }

  /** A password that has to be typed twice. */
  async typeNewPassword(label, password) {
    await this.type(await this.field(label), password);
    await this.type(`aside input[aria-label="Repeat ${label.toLowerCase()}"]`, password);
  }

  async text(selector = "main") {
    return this.evaluate((css) => document.querySelector(css)?.textContent ?? "", selector);
  }

  // ------------------------------------------------------------------------- the editor

  /**
   * A point of the page that is being edited, in window coordinates: `x` and `y` are parts of
   * its width and height. The window is scrolled so that the point is on screen.
   */
  async pagePoint(x, y, scroll = true) {
    await this.wait(() => Boolean(document.querySelector('[data-testid="editor-overlay"]')));
    const point = await this.evaluate(
      async ({ partX, partY, move }) => {
        const overlay = document.querySelector('[data-testid="editor-overlay"]');
        if (move) {
          const before = overlay.getBoundingClientRect();
          // "instant": the site scrolls smoothly, and a click sent during the animation would miss.
          window.scrollBy({ top: before.top + before.height * partY - window.innerHeight / 2, behavior: "instant" });
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }
        const box = overlay.getBoundingClientRect();
        const spot = { x: box.left + box.width * partX, y: box.top + box.height * partY };
        // What a click at this point reaches: the page, or something that lies over it - on a
        // small screen the bar with the action button covers the lower edge of the window.
        const reached = document.elementFromPoint(spot.x, spot.y);
        const onThePage = reached !== null && (reached === overlay || overlay.contains(reached));
        const covering = onThePage ? null : reached ? `${reached.tagName.toLowerCase()} “${(reached.getAttribute("aria-label") ?? reached.textContent ?? "").trim().slice(0, 40)}”` : "nothing: it is outside the window";
        return { ...spot, covering };
      },
      { partX: x, partY: y, move: scroll },
    );
    assert.equal(point.covering, null, `the point ${x}, ${y} of the page cannot be clicked: a click there reaches ${point.covering}`);
    return { x: point.x, y: point.y };
  }

  /** The middle of an element, in window coordinates, and its size. */
  async boxOf(selector) {
    await this.wait((css) => Boolean(document.querySelector(css)), selector);
    return this.evaluate((css) => {
      const box = document.querySelector(css).getBoundingClientRect();
      return { x: box.left, y: box.top, width: box.width, height: box.height };
    }, selector);
  }

  async click(point) {
    await this.page.mouse.click(point.x, point.y);
  }

  /** Press the mouse button at one point, move to another, and let go. */
  async drag(from, to, steps = 12) {
    await this.page.mouse.move(from.x, from.y);
    await this.page.mouse.down();
    for (let index = 1; index <= steps; index += 1) {
      await this.page.mouse.move(from.x + ((to.x - from.x) * index) / steps, from.y + ((to.y - from.y) * index) / steps);
      await sleep(15);
    }
    await this.page.mouse.up();
  }

  /** Type into whatever has the keyboard. */
  async keys(text) {
    await this.page.keyboard.type(text);
  }

  /** Take a tool from the toolbar of the editor. */
  async tool(name) {
    await this.press(`[data-testid="tool-${name}"]`);
  }

  /** Wait until the editor holds this many elements. */
  async placed(count) {
    await this.wait((wanted) => Number(document.querySelector('[data-testid="editor-overlay"]')?.dataset.count) === wanted, count, 20_000);
  }

  /** Turn to another page of the document that is being edited. */
  async turnTo(pageNumber) {
    for (let turns = 0; turns < 50; turns += 1) {
      const shown = Number(await this.evaluate(() => document.querySelector('input[aria-label="Page number"]')?.value ?? "0"));
      if (shown === pageNumber) {
        return;
      }
      await this.press(shown < pageNumber ? '[aria-label="Next page"]' : '[aria-label="Previous page"]');
      await this.wait((before) => Number(document.querySelector('input[aria-label="Page number"]')?.value) !== before, shown, 10_000);
    }
    throw new Error(`the editor does not turn to page ${pageNumber}`);
  }

  /** Press the action button and wait for what follows: the result, a question, or an error. */
  async start() {
    await this.wait(() => {
      const buttons = [...document.querySelectorAll('[data-testid="action-button"]')].filter((button) => button.offsetParent !== null);
      return buttons.length > 0 && buttons.every((button) => !button.disabled);
    });
    const hint = await this.evaluate(() => document.querySelector('[data-testid="action-hint"]')?.textContent.trim() ?? "");
    assert.equal(hint, "", `the action is not ready: ${hint}`);
    await this.evaluate(() => [...document.querySelectorAll('[data-testid="action-button"]')].find((button) => button.offsetParent !== null).click());
  }

  async outcome(timeout = 180_000) {
    await this.wait(() => Boolean(document.querySelector('[data-testid="result-panel"], [data-testid="job-error"], [data-testid="large-warning"]')), undefined, timeout);
    return this.evaluate(() => {
      if (document.querySelector('[data-testid="result-panel"]')) {
        return { state: "result", text: document.querySelector('[data-testid="result-panel"]').textContent };
      }
      if (document.querySelector('[data-testid="large-warning"]')) {
        return { state: "question", text: document.querySelector('[data-testid="large-warning"]').textContent };
      }
      return { state: "error", text: document.querySelector('[data-testid="job-error"]').textContent };
    });
  }

  /** Run the task to its result. */
  async run(timeout = 180_000) {
    await this.start();
    const outcome = await this.outcome(timeout);
    if (outcome.state !== "result") {
      throw new Error(`the task did not give a result (${outcome.state}): ${outcome.text}`);
    }
    return outcome;
  }

  /**
   * What the print engine of this browser makes of a document: the PDF it writes when it is
   * asked through the driver, in a tab of its own that holds nothing but the document. This is
   * the engine behind the browser's print dialog, not the dialog - which no driver can press.
   * `background` is what the dialog calls "Background graphics". Gives null where the driver
   * has no way to ask (the WebKit build for Windows).
   */
  async printed(html, file, { background = false } = {}) {
    if (this.kind === "playwright") {
      return null;
    }
    const tab = await this.page.browser().newPage();
    try {
      await tab.setContent(html, { waitUntil: "load" });
      // The paper asked of the engine is deliberately another one (US Legal): the rule in the document has to win.
      await tab.pdf({ path: file, preferCSSPageSize: true, format: "legal", printBackground: background });
    } finally {
      await tab.close().catch(() => undefined);
    }
    return file;
  }

  /**
   * The results as the page offers them, written into `folder`. They are read through the
   * addresses of the download links, which exist in this tab only.
   */
  async results(folder) {
    const offered = await this.evaluate(async () => {
      const read = async (address) => {
        const bytes = new Uint8Array(await (await fetch(address)).arrayBuffer());
        let text = "";
        for (let offset = 0; offset < bytes.length; offset += 0x8000) {
          text += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
        }
        return btoa(text);
      };
      const links = [...document.querySelectorAll('[data-testid="output-link"]')];
      const all = document.querySelector('[data-testid="download-all"]');
      return {
        place: document.querySelector('[data-testid="result-place"]')?.textContent.trim() ?? "",
        panel: document.querySelector('[data-testid="result-panel"]')?.textContent ?? "",
        outputs: await Promise.all(links.map(async (link) => ({ name: link.getAttribute("download"), address: link.getAttribute("href"), data: await read(link.getAttribute("href")) }))),
        all: all ? { name: all.getAttribute("download"), address: all.getAttribute("href"), label: all.textContent.trim(), data: links.length > 1 ? await read(all.getAttribute("href")) : null } : null,
      };
    });
    mkdirSync(folder, { recursive: true });
    assert.match(offered.place, /Made on this device/, `the result does not say that it was made on this device: “${offered.place}”`);
    const files = offered.outputs.map((output, index) => {
      assert.ok(output.address.startsWith("blob:"), `result ${index + 1} is offered at ${output.address}, which is not an address of this tab`);
      assert.ok(output.name && !/[\\/]/.test(output.name), `result ${index + 1} has no usable name: ${output.name}`);
      const target = path.join(folder, `${index + 1}-${output.name}`);
      const bytes = Buffer.from(output.data, "base64");
      writeFileSync(target, bytes);
      return { name: output.name, path: target, bytes: bytes.length, sha256: sha256(bytes) };
    });
    assert.ok(offered.all, "the result has no download button");
    assert.ok(offered.all.address.startsWith("blob:"), `the download button leads to ${offered.all.address}`);
    let archive = null;
    if (files.length > 1) {
      assert.match(offered.all.label, new RegExp(`Download all \\(${files.length} files, ZIP\\)`), `the download button says “${offered.all.label}”`);
      const target = path.join(folder, offered.all.name);
      writeFileSync(target, Buffer.from(offered.all.data, "base64"));
      archive = { name: offered.all.name, path: target };
    } else {
      assert.equal(offered.all.address, offered.outputs[0].address, "with one result, the download button gives that file");
    }
    return { place: offered.place, panel: offered.panel, files, archive };
  }
}

// --------------------------------------------------------------------------- what a result has to be

/** A result that both readers accept as it is. `look` asks them for more (see `checkPdf`). */
function sound(file, password = "", look = null) {
  const facts = checkPdf(file.path, password, look);
  assert.ok(facts.ok, `${file.name}: ${facts.passwordRequired ? "needs a password" : (facts.error ?? JSON.stringify({ qpdf: facts.problems, repairedByMuPDF: facts.repairedByMuPDF }))}`);
  return facts;
}

/** An editor with a file opened in it: its first page is drawn, and can be drawn on. */
async function openEditor(ui, slug, file) {
  await ui.openTool(slug);
  await ui.upload([file]);
  await ui.wait(() => Boolean(document.querySelector('[data-testid="editor-overlay"]')) && document.querySelector("canvas")?.width > 100);
}

/**
 * What was put on the pages shows where it was put, and nowhere else. The inspector was given
 * regions of the pages (`look.regions`); `least` says, for each of them in their order, which
 * part of it at least has to look different from the file the result was made from. Outside
 * the regions the pages look as they did.
 */
function showsOnlyThere(facts, least, what) {
  assert.equal(facts.changed.inside.length, least.length, `${what}: one expectation for each region`);
  for (const [index, share] of least.entries()) {
    assert.ok(facts.changed.inside[index] >= share, `${what}: region ${index + 1} shows ${(facts.changed.inside[index] * 100).toFixed(2)} % of change, expected at least ${(share * 100).toFixed(2)} %`);
  }
  for (const [page, share] of Object.entries(facts.changed.outside)) {
    assert.ok(share <= 0.002, `${what}: ${(share * 100).toFixed(2)} % of page ${page} changed outside of what was put on it`);
  }
}

/**
 * A device that has learned a limit: what a page finds in the browser when a task of this many
 * megabytes ended with the page (src/engine/limits.ts). It counts from the next page that is opened.
 */
const learnLimit = (ui, megabytes) => ui.evaluate((bytes) => localStorage.setItem("paperloom.limit", JSON.stringify({ bytes, date: new Date().toISOString().slice(0, 10) })), megabytes * MB);

const forgetLimit = (ui) => ui.evaluate(() => localStorage.removeItem("paperloom.limit")).catch(() => undefined);

/** The line that says how much memory the task takes of what the device gives: its verdict and its words. */
const meterOf = (ui) =>
  ui.evaluate(() => {
    const element = document.querySelector('[data-testid="device-meter"]');
    return { verdict: element?.getAttribute("data-verdict") ?? null, text: element?.textContent ?? "" };
  });

/** Wait until that line gives this verdict: "run", "warn" (the visitor is asked first) or "refuse". */
const verdictIs = (ui, wanted, timeout = 20_000) => ui.wait((expected) => document.querySelector('[data-testid="device-meter"]')?.getAttribute("data-verdict") === expected, wanted, timeout);

/** Whether two boxes `[left, top, right, bottom]` have a part in common. */
const overlap = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/** Several results travel as one archive that holds exactly these files, unchanged. */
function soundArchive(result) {
  assert.ok(result.archive, "several results are offered as one archive");
  const archive = archiveMembers(result.archive.path);
  assert.equal(archive.bad, null, "the archive has a damaged member");
  assert.deepEqual(
    archive.members.map((member) => ({ name: member.name, sha256: member.sha256 })),
    result.files.map((file) => ({ name: file.name, sha256: file.sha256 })),
    "the archive does not hold exactly the files that are listed",
  );
  return archive.members.length;
}

/**
 * A picture of a page that shows what a second renderer shows. The two renderers do not draw the
 * edge of a letter alike, so pixels differ a little everywhere there is text; nothing may be
 * missing or out of place (docs/13-phase-3a-verification.md, "Drawing").
 */
function showsThePage(file, against, expected) {
  const facts = checkPicture(file.path, against);
  assert.ok(facts.ok, `${file.name}: ${facts.error}`);
  assert.equal(facts.format, expected.format, file.name);
  assert.equal(facts.mode, expected.mode, file.name);
  assert.deepEqual([facts.width, facts.height], [facts.against.width, facts.against.height], `${file.name} has the size MuPDF gives the page`);
  if (expected.dpi) {
    assert.deepEqual(facts.dpi, [expected.dpi, expected.dpi], `${file.name} says at which resolution it was drawn`);
  }
  assert.ok(facts.against.meanDifference <= (expected.format === "JPEG" ? 5 : 4), `${file.name} differs from MuPDF's picture of the page by ${facts.against.meanDifference} of 255 on average`);
  assert.ok(facts.against.coarseShare <= 0.005, `${file.name}: ${(facts.against.coarseShare * 100).toFixed(2)} % of the page looks different from MuPDF's picture`);
  return facts;
}

/** The words of a text, in their order. */
const wordsOf = (text) => text.split(/\s+/).filter(Boolean);

const told = (result, facts, extra = {}) => ({
  outputs: result.files.map((file, index) => ({ name: file.name, bytes: file.bytes, ...(facts[index] ? { pages: facts[index].pages } : {}) })),
  ...(result.archive ? { archive: result.archive.name } : {}),
  ...extra,
});

// --------------------------------------------------------------------------- what the tools of step 4b need

/** A picture of four pixels as a PNG file in Base64: what a web page that was saved as one file carries its pictures as. */
const DOT = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR4nGP4z8DwH4QZYAwAR8oH+Rkn8RUAAAAASUVORK5CYII=";

/**
 * A web page as somebody saved it: one picture is written into it, and everything else a page
 * can ask a browser for lies behind an address - a style sheet, pictures, a frame and what a
 * script fetches at another origin (`elsewhere`), and files beside the page. It also says where
 * its addresses start from, sends the reader on after no time, sets a paper of its own (A5), and
 * runs scripts. None of the addresses may be asked for, and none of the scripts may run.
 */
function savedWebPage(secrets, elsewhere) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${secrets.htmlTitle}</title>
<base href="${elsewhere}/base/">
<meta http-equiv="refresh" content="0; url=${elsewhere}/refresh">
<link rel="stylesheet" href="${elsewhere}/style.css">
<link rel="icon" href="beside/icon.png">
<style>
@import url("${elsewhere}/imported.css");
@page { size: A5; margin: 5mm; }
body { font-family: Georgia, serif; }
h1 { color: rgb(200, 0, 0); background: rgb(255, 240, 200) url("${elsewhere}/background.png"); padding: 12px; }
</style>
<script>document.title = "changed by a script"; document.write("<p id='written'>written by a script</p>"); fetch("${elsewhere}/fetched-by-a-script");</script>
</head><body onload="document.body.dataset.ran = 'yes'">
<h1 id="heading">${secrets.htmlTitle}</h1>
<p id="line">${secrets.htmlLine}</p>
<img id="inside" alt="inside" src="data:image/png;base64,${DOT}" width="40" height="40">
<img id="beside" alt="beside" src="pictures/chart.png">
<img id="elsewhere" alt="elsewhere" src="${elsewhere}/picture.png">
<iframe src="${elsewhere}/frame.html"></iframe>
<a id="link" href="https://example.org/more">More</a>
<form action="${elsewhere}/form"><input name="q" value="kept as it is"></form>
${"<p>Paragraph of the body text that makes the document longer than one page when it is printed.</p>".repeat(60)}
</body></html>`;
}

/** Draw a signature in the dialog of the editor; it is put on the page, which then holds `count` elements. */
async function drawSignature(ui, count) {
  await ui.tool("signature");
  const pad = await ui.boxOf('[data-testid="signature-pad"]');
  await ui.drag({ x: pad.x + 40, y: pad.y + pad.height * 0.7 }, { x: pad.x + pad.width * 0.4, y: pad.y + pad.height * 0.3 }, 16);
  await ui.drag({ x: pad.x + pad.width * 0.4, y: pad.y + pad.height * 0.3 }, { x: pad.x + pad.width - 40, y: pad.y + pad.height * 0.65 }, 16);
  await ui.press('[data-testid="signature-apply"]');
  await ui.wait(() => !document.querySelector('[data-testid="signature-pad"]') && Boolean(document.querySelector('[data-testid="editor-overlay"] img')));
  await ui.placed(count);
}

/** Hand a certificate file to Sign PDF; the fields that belong to it appear when it has been checked. */
async function chooseCertificate(ui, file) {
  await ui.upload([file], 'aside input[type="file"]');
  await ui.wait((name) => document.querySelector("aside").textContent.includes(name) && [...document.querySelectorAll("aside label[for]")].some((label) => label.textContent.trim().startsWith("Certificate password")), path.basename(file));
}

/** Start the task again after it was refused: what was said about the refusal goes, and the result comes. */
async function runAfterARefusal(ui, timeout = 180_000) {
  await ui.start();
  await ui.wait(() => !document.querySelector('[data-testid="job-error"]'), undefined, 30_000);
  const outcome = await ui.outcome(timeout);
  if (outcome.state !== "result") {
    throw new Error(`the task did not give a result (${outcome.state}): ${outcome.text}`);
  }
  return outcome;
}

// --------------------------------------------------------------------------- the scenarios

/**
 * `tool` is the tool a scenario uses; every one of the local tools has at least one scenario
 * that runs it from adding files to reading the result. `covers` names what else it shows.
 * `draws` marks a scenario whose task has to see the pages: it runs in the module that draws
 * them, and must not fetch the core as well; every other task must not fetch that module.
 * `places` marks a scenario of the tools that put something on pages: its task runs in the
 * module of those tools - or, where it has to see the pages (`draws`), in the one that draws -
 * and fetches neither of the other two. `helpers` names the helpers from other authors a
 * scenario needs - "qpdf" for fast web view, "tesseract" and "tesseract-eng" for the text of
 * scans: its task fetches them, and no task of any other scenario does. `signs` marks a scenario
 * whose task makes a digital signature: it runs in the module that signs - which holds the
 * tools that put something on pages as well - and fetches none of the other three.
 */
export const SCENARIOS = [
  {
    id: "merge",
    tool: "merge-pdf",
    title: "Merge PDF: two files become one, in the order given",
    covers: ["several files into one"],
    async run(ui, kit) {
      await ui.openTool("merge-pdf");
      await ui.addFiles([kit.files.report, kit.files.appendix]);
      await ui.run();
      const result = await ui.results(kit.folder("merge"));
      assert.equal(result.files.length, 1);
      const facts = sound(result.files[0]);
      assert.equal(facts.pages, 5);
      assert.match(facts.texts[0], /Alpha page 1/);
      assert.match(facts.texts[3], /Beta page 1/);
      return told(result, [facts]);
    },
  },
  {
    id: "split-zip",
    tool: "split-pdf",
    title: "Split PDF: every five pages, three files, downloaded as one ZIP archive",
    covers: ["ZIP download"],
    async run(ui, kit) {
      await ui.openTool("split-pdf");
      await ui.addFiles([kit.files.mixed]);
      await ui.choose("Fixed size");
      await ui.fill(await ui.field("Pages per file"), "5");
      await ui.run();
      const result = await ui.results(kit.folder("split-zip"));
      const facts = result.files.map((file) => sound(file));
      assert.deepEqual(
        facts.map((entry) => entry.pages),
        [5, 5, 2],
      );
      const members = soundArchive(result);
      let saved = "not tried by this caller";
      if (kit.saveByClick) {
        // The way a visitor gets it: a click, and the browser's own download.
        const file = await kit.saveByClick(ui.page, '[data-testid="download-all"]', result.archive.name);
        assert.ok(file, "no file appeared in the download folder");
        assert.equal(sha256(readFileSync(file)), sha256(readFileSync(result.archive.path)), "the saved archive differs from the one the page holds");
        saved = "saved with a click, unchanged";
      }
      return told(result, facts, { archiveMembers: members, download: saved });
    },
  },
  {
    id: "remove-pages",
    tool: "remove-pages",
    title: "Remove pages: four of twelve, typed as a range",
    covers: [],
    async run(ui, kit) {
      await ui.openTool("remove-pages");
      await ui.addPages([kit.files.mixed], 12);
      await ui.fill('[data-testid="page-range"]', "2-4, 12");
      await ui.wait(() => document.querySelectorAll('[data-testid="page-card"] [aria-checked="true"]').length === 4);
      await ui.run();
      const result = await ui.results(kit.folder("remove-pages"));
      const facts = sound(result.files[0]);
      assert.equal(facts.pages, 8);
      return told(result, [facts]);
    },
  },
  {
    id: "extract-pages",
    tool: "extract-pages",
    title: "Extract pages: three pages, each as a file of its own",
    covers: ["ZIP download"],
    async run(ui, kit) {
      await ui.openTool("extract-pages");
      await ui.addPages([kit.files.mixed], 12);
      await ui.fill('[data-testid="page-range"]', "1, 3, 5");
      await ui.wait(() => document.querySelectorAll('[data-testid="page-card"] [aria-checked="true"]').length === 3);
      await ui.toggle("Save each page as its own PDF", true);
      await ui.run();
      const result = await ui.results(kit.folder("extract-pages"));
      const facts = result.files.map((file) => sound(file));
      assert.deepEqual(
        facts.map((entry) => entry.pages),
        [1, 1, 1],
      );
      return told(result, facts, { archiveMembers: soundArchive(result) });
    },
  },
  {
    id: "organize",
    tool: "organize-pdf",
    title: "Organize pages: turn one, delete one, add a blank one",
    covers: [],
    async run(ui, kit) {
      await ui.openTool("organize-pdf");
      await ui.addPages([kit.files.report], 3);
      await ui.evaluate(() => document.querySelectorAll('[data-testid="page-card"]')[0].querySelector('button[aria-label="Rotate right"]').click());
      await ui.evaluate(() => document.querySelectorAll('[data-testid="page-card"]')[2].querySelector('button[aria-label="Delete page"]').click());
      await ui.wait(() => document.querySelectorAll('[data-testid="page-card"]').length === 2);
      await ui.pressText("button", "Blank page");
      await ui.wait(() => document.querySelectorAll('[data-testid="page-card"]').length === 3);
      await ui.run();
      const result = await ui.results(kit.folder("organize"));
      const facts = sound(result.files[0]);
      assert.equal(facts.pages, 3);
      assert.equal(facts.rotations[0], 90, "the first page was turned");
      assert.match(facts.texts[0], /Alpha page 1/);
      assert.match(facts.texts[1], /Alpha page 2/);
      assert.equal(facts.texts[2].trim(), "", "the last page is the blank one; page 3 is gone");
      return told(result, [facts]);
    },
  },
  {
    id: "rotate-batch",
    tool: "rotate-pdf",
    title: "Rotate PDF: two files in one task, every page turned",
    covers: ["batch", "ZIP download"],
    async run(ui, kit) {
      await ui.openTool("rotate-pdf");
      await ui.addPages([kit.files.report, kit.files.appendix], 5);
      await ui.pressText("button", "All right");
      await ui.run();
      const result = await ui.results(kit.folder("rotate-batch"));
      const facts = result.files.map((file) => sound(file));
      assert.deepEqual(
        facts.map((entry) => entry.pages),
        [3, 2],
        "each file gets its own result, in the order given",
      );
      assert.ok(facts.every((entry) => entry.rotations.every((angle) => angle === 90)), "every page of both files was turned");
      return told(result, facts, { archiveMembers: soundArchive(result) });
    },
  },
  {
    id: "page-numbers",
    tool: "add-page-numbers",
    title: "Add page numbers: a text of one's own with the number and the total",
    covers: [],
    async run(ui, kit) {
      await ui.openTool("add-page-numbers");
      await ui.addFiles([kit.files.report]);
      await ui.fill(await ui.field("Text"), `${kit.secrets.numbering} {n} / {p}`);
      await ui.run();
      const result = await ui.results(kit.folder("page-numbers"));
      const facts = sound(result.files[0]);
      assert.equal(facts.pages, 3);
      assert.ok(facts.texts[1].includes(`${kit.secrets.numbering} 2 / 3`), `page 2 does not carry its number: ${JSON.stringify(facts.texts[1].slice(-80))}`);
      return told(result, [facts]);
    },
  },
  {
    id: "page-numbers-other-alphabets",
    tool: "add-page-numbers",
    title: "Add page numbers in Cyrillic and Chinese: the fonts are fetched when the text needs them",
    covers: ["font on demand"],
    async run(ui, kit) {
      await ui.openTool("add-page-numbers");
      await ui.addFiles([kit.files.report]);
      await ui.fill(await ui.field("Text"), "Страница {n} / 頁");
      await ui.run();
      const result = await ui.results(kit.folder("page-numbers-other-alphabets"));
      const facts = sound(result.files[0]);
      assert.ok(facts.texts[2].includes("Страница 3") && facts.texts[2].includes("頁"), `page 3 does not carry its number in both alphabets: ${JSON.stringify(facts.texts[2].slice(-40))}`);
      assert.ok(facts.fonts.length >= 3, `the fonts for the text are in the file: ${facts.fonts.join(", ")}`);
      return told(result, [facts], { fonts: facts.fonts });
    },
  },
  {
    id: "watermark-text",
    tool: "add-watermark",
    title: "Add watermark: a text across every page",
    covers: [],
    async run(ui, kit) {
      await ui.openTool("add-watermark");
      await ui.addFiles([kit.files.report]);
      await ui.fill(await ui.field("Text"), kit.secrets.watermark);
      await ui.run();
      const result = await ui.results(kit.folder("watermark-text"));
      const facts = sound(result.files[0]);
      assert.ok(facts.texts.length === 3 && facts.texts.every((text) => text.includes(kit.secrets.watermark)), "the watermark is on every page");
      return told(result, [facts]);
    },
  },
  {
    id: "watermark-picture",
    tool: "add-watermark",
    title: "Add watermark: a PNG picture, read by the picture decoders that are fetched for it",
    covers: ["a second file that is used, not worked on"],
    async run(ui, kit) {
      await ui.openTool("add-watermark");
      await ui.addFiles([kit.files.report]);
      await ui.choose("Image");
      await ui.upload([kit.files.logo], 'aside input[type="file"]');
      await ui.wait((name) => document.querySelector("aside").textContent.includes(name), path.basename(kit.files.logo));
      await ui.run();
      const result = await ui.results(kit.folder("watermark-picture"));
      const facts = sound(result.files[0]);
      assert.ok(facts.images.length === 3 && facts.images.every((count) => count === 1), `every page shows the picture: ${facts.images.join(", ")}`);
      return told(result, [facts]);
    },
  },
  {
    id: "crop-margins",
    tool: "crop-pdf",
    title: "Crop PDF: 20 mm off the left and the right, 10 mm off the top and the bottom",
    covers: [],
    async run(ui, kit) {
      await ui.openTool("crop-pdf");
      await ui.upload([kit.files.report]);
      await ui.wait(() => Boolean(document.querySelector('[data-testid="crop-frame"]')));
      await ui.choose("Trim margins");
      await ui.fill(await ui.field("Left"), "20");
      await ui.fill(await ui.field("Right"), "20");
      await ui.run();
      const result = await ui.results(kit.folder("crop-margins"));
      const facts = sound(result.files[0]);
      const millimetre = 72 / 25.4;
      const [width, height] = facts.sizes[0];
      assert.ok(Math.abs(width - (595.3 - 40 * millimetre)) < 1 && Math.abs(height - (841.9 - 20 * millimetre)) < 1, `the page is ${width} x ${height} points`);
      return told(result, [facts], { pageSize: facts.sizes[0] });
    },
  },
  {
    id: "crop-white-margins",
    tool: "crop-pdf",
    title: "Crop PDF: the white margins are found by looking at the pages",
    covers: ["pages are drawn on the device"],
    draws: true,
    async run(ui, kit) {
      await ui.openTool("crop-pdf");
      await ui.upload([kit.files.report]);
      await ui.wait(() => Boolean(document.querySelector('[data-testid="crop-frame"]')));
      await ui.choose("Auto-trim");
      await ui.run();
      const result = await ui.results(kit.folder("crop-white-margins"));
      const facts = sound(result.files[0]);
      assert.equal(facts.pages, 3);
      const before = checkPdf(kit.files.report);
      for (const [index, [width, height]] of facts.sizes.entries()) {
        assert.ok(width < before.sizes[index][0] - 30 && height < before.sizes[index][1] - 200, `page ${index + 1} is ${width} x ${height} points: its margins are gone`);
      }
      // Nothing of the pages is lost: a reader finds the same words.
      assert.deepEqual(facts.texts.map(wordsOf), before.texts.map(wordsOf));
      return told(result, [facts], { pageSize: facts.sizes[0] });
    },
  },
  {
    id: "repair",
    tool: "repair-pdf",
    title: "Repair PDF: a file whose table of contents is destroyed",
    covers: ["a damaged file that can be read"],
    async run(ui, kit) {
      await ui.openTool("repair-pdf");
      await ui.addFiles([kit.files.brokenXref]);
      await ui.run();
      const result = await ui.results(kit.folder("repair"));
      const facts = sound(result.files[0]);
      assert.equal(facts.pages, 3);
      assert.match(result.panel, /Yes, repaired/, "the result says that damage was found and repaired");
      return told(result, [facts]);
    },
  },
  {
    id: "remove-metadata",
    tool: "remove-metadata",
    title: "Remove metadata: the details are shown first, and are gone afterwards",
    covers: ["a question about the file, answered on the device"],
    async run(ui, kit) {
      const before = checkPdf(kit.files.report);
      const title = before.details["/Title"];
      assert.ok(title && title.length > 5, "the sample file has a title");
      await ui.openTool("remove-metadata");
      await ui.addFiles([kit.files.report]);
      await ui.wait((text) => document.querySelector("aside").textContent.includes(text), title);
      await ui.run();
      const result = await ui.results(kit.folder("remove-metadata"));
      const facts = sound(result.files[0]);
      assert.deepEqual(facts.details, {}, "the details are empty");
      assert.equal(facts.hasXmp, false);
      assert.ok(!readFileSync(result.files[0].path).includes(Buffer.from(title, "latin1")), "the title is nowhere in the file any more");
      return told(result, [facts], { removedTitle: true });
    },
  },
  {
    id: "jpg-to-pdf",
    tool: "jpg-to-pdf",
    title: "JPG to PDF: two photos, one page each",
    covers: [],
    async run(ui, kit) {
      await ui.openTool("jpg-to-pdf");
      await ui.addFiles([kit.files.landscape, kit.files.phonePhoto]);
      await ui.run();
      const result = await ui.results(kit.folder("jpg-to-pdf"));
      const facts = sound(result.files[0]);
      assert.equal(facts.pages, 2);
      assert.deepEqual(facts.images, [1, 1]);
      return told(result, [facts]);
    },
  },
  {
    id: "png-to-pdf",
    tool: "png-to-pdf",
    title: "PNG to PDF: a PNG and a TIFF of three pages",
    covers: ["picture decoders on demand"],
    async run(ui, kit) {
      await ui.openTool("png-to-pdf");
      await ui.addFiles([kit.files.logo, kit.files.fax]);
      await ui.run();
      const result = await ui.results(kit.folder("png-to-pdf"));
      const facts = sound(result.files[0]);
      assert.equal(facts.pages, 4, "one page for the PNG and three for the TIFF");
      return told(result, [facts]);
    },
  },
  {
    id: "pdf-to-jpg",
    tool: "pdf-to-jpg",
    title: "PDF to JPG: three pages become three pictures, in one ZIP archive",
    covers: ["pages are drawn on the device", "ZIP download"],
    draws: true,
    async run(ui, kit) {
      await ui.openTool("pdf-to-jpg");
      await ui.addFiles([kit.files.report]);
      await ui.run();
      const result = await ui.results(kit.folder("pdf-to-jpg"));
      assert.equal(result.files.length, 3);
      assert.deepEqual(
        result.files.map((file) => file.name.replace(/^.*-page-/, "page-")),
        ["page-01.jpg", "page-02.jpg", "page-03.jpg"],
      );
      const facts = result.files.map((file, index) => showsThePage(file, { pdf: kit.files.report, page: index + 1, dpi: 150 }, { format: "JPEG", mode: "RGB", dpi: 150 }));
      assert.deepEqual([facts[0].width, facts[0].height], [1241, 1754], "a sheet of A4 at 150 dots per inch");
      const members = soundArchive(result);
      return told(result, [], { pictures: facts.map((entry) => `${entry.width} x ${entry.height}, ${entry.against.meanDifference} from MuPDF's`), archiveMembers: members });
    },
  },
  {
    id: "pdf-to-png",
    tool: "pdf-to-png",
    title: "PDF to PNG: one page of a protected file, for the screen, on a transparent ground",
    covers: ["pages are drawn on the device", "password prompt"],
    draws: true,
    async run(ui, kit) {
      await ui.openTool("pdf-to-png");
      await ui.upload([kit.files.locked]);
      await ui.type("#pdf-password", kit.secrets.samplePassword);
      await ui.page.keyboard.press("Enter");
      await ui.wait(() => !document.querySelector("#pdf-password") && Boolean(document.querySelector('[data-testid="file-card"] canvas')));
      await ui.choose("Screen");
      await ui.fill(await ui.field("Pages"), "2");
      await ui.toggle("Transparent background", true);
      await ui.run();
      const result = await ui.results(kit.folder("pdf-to-png"));
      assert.equal(result.files.length, 1);
      assert.match(result.files[0].name, /-page-02\.png$/);
      const facts = showsThePage(result.files[0], { pdf: kit.files.locked, page: 2, dpi: 96, password: kit.secrets.samplePassword }, { format: "PNG", mode: "RGBA", dpi: 96 });
      assert.deepEqual([facts.width, facts.height], [794, 1123], "a sheet of A4 at 96 dots per inch");
      // A page of text: most of the paper shows through, and the ink of the letters does not.
      assert.ok(facts.clearShare > 0.5 && facts.clearShare < 0.999, `where the page shows nothing the picture is clear (${facts.clearShare} of it)`);
      assert.ok(facts.opaqueShare > 0.0005, `where the page shows something the picture is not (${facts.opaqueShare} of it)`);
      return told(result, [], { picture: `${facts.width} x ${facts.height}, ${facts.clearShare} of it clear` });
    },
  },
  {
    id: "pictures-out-of-a-pdf",
    tool: "pdf-to-jpg",
    title: "PDF to JPG: the four photographs of a file are taken out of it",
    covers: ["pictures inside a file are unpacked on the device", "ZIP download"],
    draws: true,
    async run(ui, kit) {
      await ui.openTool("pdf-to-jpg");
      await ui.addFiles([kit.files.photos]);
      await ui.choose("Embedded images");
      await ui.run();
      const result = await ui.results(kit.folder("pictures-out-of-a-pdf"));
      assert.equal(result.files.length, 4);
      const facts = result.files.map((file) => checkPicture(file.path));
      for (const [index, entry] of facts.entries()) {
        assert.ok(entry.ok && entry.format === "JPEG", `${result.files[index].name}: ${entry.error ?? entry.format}`);
        assert.deepEqual([entry.width, entry.height, entry.mode], [2400, 1800, "RGB"], `${result.files[index].name} has the size it has inside the file`);
      }
      soundArchive(result);
      return told(result, [], { pictures: facts.map((entry) => `${entry.width} x ${entry.height}`) });
    },
  },
  {
    id: "pdf-to-txt",
    tool: "pdf-to-txt",
    title: "PDF to TXT: the text of two files, one text file each",
    covers: ["text is read on the device", "several files, one result each"],
    draws: true,
    async run(ui, kit) {
      await ui.openTool("pdf-to-txt");
      await ui.addFiles([kit.files.report, kit.files.appendix]);
      await ui.run();
      const result = await ui.results(kit.folder("pdf-to-txt"));
      assert.equal(result.files.length, 2);
      const words = [];
      for (const [index, source] of [kit.files.report, kit.files.appendix].entries()) {
        assert.match(result.files[index].name, /\.txt$/);
        const text = readFileSync(result.files[index].path, "utf8");
        const pages = checkPdf(source).texts;
        assert.deepEqual(text.match(/^--- Page \d+ ---$/gm), pages.map((_, page) => `--- Page ${page + 1} ---`), `${result.files[index].name} names every page`);
        // A second reader of the PDF finds the same words on every page. (It gives them in the
        // order of the file, this tool as they stand on the page: the words are compared, not their order.)
        const ours = text.split(/^--- Page \d+ ---$/m).slice(1).map(wordsOf);
        assert.deepEqual(
          ours.map((page) => [...page].sort()),
          pages.map((page) => wordsOf(page).sort()),
          `${result.files[index].name} holds the words MuPDF reads`,
        );
        words.push(ours.flat().length);
      }
      assert.match(readFileSync(result.files[0].path, "utf8"), /Alpha page 1/);
      assert.match(readFileSync(result.files[1].path, "utf8"), /Beta page 1/);
      soundArchive(result);
      return told(result, [], { words });
    },
  },
  {
    id: "pdf-to-txt-of-a-scan",
    tool: "pdf-to-txt",
    title: "PDF to TXT: a scan has no text of its own, and the answer says so",
    covers: ["an answer of the engine instead of a result"],
    draws: true,
    async run(ui, kit) {
      // What a second reader finds in the scan. The file of the network test carries one line of
      // text on its first page (its marker); the file of the browser test carries none.
      const pages = checkPdf(kit.files.scanned).texts;
      await ui.openTool("pdf-to-txt");
      await ui.addFiles([kit.files.scanned]);
      await ui.start();
      const outcome = await ui.outcome();
      if (pages.every((page) => page.trim() === "")) {
        assert.equal(outcome.state, "error", `a scan gives no text file: ${outcome.text}`);
        assert.match(outcome.text, /has no selectable text - it looks like a scanned document/);
        return { outputs: [], refused: true };
      }
      assert.equal(outcome.state, "result", `the one line of text in the file is read: ${outcome.text}`);
      const result = await ui.results(kit.folder("pdf-to-txt-of-a-scan"));
      const text = readFileSync(result.files[0].path, "utf8");
      assert.deepEqual(text.split(/^--- Page \d+ ---$/m).slice(1).map(wordsOf), pages.map(wordsOf), "the text file holds that line and nothing else: the pictures of the pages are not read");
      return told(result, [], { words: wordsOf(pages.join(" ")).length });
    },
  },
  // ------------------------------------------------------------------ the tools of step 3c
  {
    id: "pdf-to-txt-recognised",
    tool: "pdf-to-txt",
    title: "PDF to TXT: the text of a scan is recognised on the device, by a reader that is fetched when a page needs it",
    covers: ["a helper from other authors, fetched by the task that needs it"],
    draws: true,
    helpers: ["tesseract", "tesseract-eng"],
    async run(ui, kit) {
      // The file of the network test carries one line of text on its first page (its marker):
      // that page has its text and is not read from its picture. The other pages are.
      const own = checkPdf(kit.files.scanned).texts.map((page) => page.trim());
      await ui.openTool("pdf-to-txt");
      await ui.addFiles([kit.files.scanned]);
      await ui.toggle("Recognise text in scanned pages", true);
      const outcome = await ui.run(300_000);
      const result = await ui.results(kit.folder("pdf-to-txt-recognised"));
      assert.equal(result.files.length, 1);
      const pages = readFileSync(result.files[0].path, "utf8")
        .split(/^--- Page \d+ ---$/m)
        .slice(1);
      assert.equal(pages.length, own.length, "every page of the scan is in the text file");
      let recognised = 0;
      for (const [index, page] of pages.entries()) {
        if (own[index] !== "") {
          assert.deepEqual(wordsOf(page), wordsOf(own[index]), `page ${index + 1} has text of its own, which is taken as it is`);
          continue;
        }
        recognised += 1;
        // What the sheets said before they were scanned.
        assert.match(page, new RegExp(`Alpha page ${index + 1}`), `the heading of page ${index + 1} is read from its picture`);
        assert.match(page, /Quarterly revenue grew by twelve percent/, `page ${index + 1}`);
        assert.match(page, /follow-up report in March/, `page ${index + 1}`);
      }
      assert.ok(recognised >= 2, "pages were read from their pictures");
      assert.match(outcome.text, new RegExp(`Pages read with OCR\\s*${recognised}`), `the result says how many pages were read from their pictures: ${outcome.text}`);
      return told(result, [], { recognisedPages: recognised });
    },
  },
  {
    id: "txt-to-pdf",
    tool: "txt-to-pdf",
    title: "TXT to PDF: notes in four alphabets become pages; the fonts for three of them are fetched when the text has been read",
    covers: ["plain text is laid out on the device", "fonts are fetched when the text needs them"],
    places: true,
    async run(ui, kit) {
      await ui.openTool("txt-to-pdf");
      await ui.addFiles([kit.files.text]);
      await ui.run();
      const result = await ui.results(kit.folder("txt-to-pdf"));
      assert.equal(result.files.length, 1);
      assert.match(result.files[0].name, /\.pdf$/);
      const facts = sound(result.files[0]);
      // A second reader finds every word of the file on the pages, in their order - Cyrillic,
      // Japanese and Greek among them, a line that had to be broken, and one after a tab.
      const typed = readFileSync(kit.files.text, "utf8");
      assert.deepEqual(wordsOf(facts.texts.join("\n")), wordsOf(typed.replace(/\f/g, "\n")), "the pages hold the words of the text file, in their order");
      for (const phrase of ["Кириллица", "日本語", "Ελληνικά"]) {
        assert.ok(facts.texts[0].includes(phrase), `“${phrase}” is on the first page`);
      }
      // The mark in the text that starts a new page does so.
      const before = facts.texts.findIndex((page) => page.includes("Before the break"));
      assert.ok(before >= 0 && !facts.texts[before].includes("After the break") && facts.texts[before + 1].includes("After the break"), "the page break of the text file is a page break of the PDF");
      assert.ok(facts.sizes.every((size) => size[0] === 595.3 && size[1] === 841.9), `sheets of A4: ${JSON.stringify(facts.sizes[0])}`);
      // The typewriter face every reader has, and parts of two fonts for the other alphabets.
      assert.ok(facts.fonts.includes("Courier") && facts.fonts.some((font) => /NotoSans/.test(font)) && facts.fonts.some((font) => /DroidSansFallback/.test(font)), `fonts: ${facts.fonts.join(", ")}`);
      return told(result, [facts], { fonts: facts.fonts });
    },
  },
  {
    id: "pdf-to-html",
    tool: "pdf-to-html",
    title: "PDF to HTML: a report and a file of photographs, each as one web page that needs no other file and leads nowhere",
    covers: ["pictures stand in the page itself", "several files, one result each"],
    draws: true,
    async run(ui, kit) {
      await ui.openTool("pdf-to-html");
      await ui.addFiles([kit.files.report, kit.files.photos]);
      await ui.run();
      const result = await ui.results(kit.folder("pdf-to-html"));
      assert.equal(result.files.length, 2);
      const pages = result.files.map((file) => readFileSync(file.path, "utf8"));
      for (const [index, page] of pages.entries()) {
        assert.match(result.files[index].name, /\.html$/);
        assert.ok(page.startsWith("<!DOCTYPE html>") && page.trimEnd().endsWith("</html>"), `${result.files[index].name} begins and ends as a web page does`);
        // Nothing in it runs, and nothing in it is fetched: whoever opens it tells no one.
        assert.doesNotMatch(page, /<(script|iframe|object|embed|link|base|form)\b/i, result.files[index].name);
        assert.doesNotMatch(page, /\son[a-z]+\s*=/i, `${result.files[index].name} reacts to nothing`);
        const addresses = [...page.matchAll(/\s(?:src|href|action|srcset|poster)\s*=\s*"([^"]*)"/gi)].map((match) => match[1]);
        assert.ok(
          addresses.every((address) => address.startsWith("data:image/")),
          `${result.files[index].name} points to ${addresses.find((address) => !address.startsWith("data:image/"))?.slice(0, 60)}`,
        );
        assert.doesNotMatch(page, /url\(|@import/i, `${result.files[index].name}: its style sheet fetches nothing`);
      }
      // The text of the report, page by page, as a second reader of the PDF finds it.
      const report = checkPdf(kit.files.report);
      const sheets = pages[0].split(/<div id="page-\d+"/).slice(1);
      assert.equal(sheets.length, report.pages, "one sheet for every page");
      const shown = (sheet) => wordsOf(sheet.replace(/^[^>]*>/, "").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'"));
      for (const [index, sheet] of sheets.entries()) {
        assert.deepEqual(shown(sheet).sort(), wordsOf(report.texts[index]).sort(), `page ${index + 1} of the report holds the words MuPDF reads`);
      }
      // The photographs are in the page as the JPEG files they are in the PDF.
      const pictures = [...pages[1].matchAll(/src="data:image\/jpeg;base64,([^"]+)"/g)].map((match) => Buffer.from(match[1], "base64"));
      assert.equal(pictures.length, 4, "the four photographs");
      for (const [index, picture] of pictures.entries()) {
        const file = path.join(kit.folder("pdf-to-html"), `photograph-${index + 1}.jpg`);
        writeFileSync(file, picture);
        const facts = checkPicture(file);
        assert.ok(facts.ok && facts.format === "JPEG" && facts.width === 2400 && facts.height === 1800, `photograph ${index + 1}: ${JSON.stringify(facts)}`);
      }
      soundArchive(result);
      return told(result, [], { pictures: pictures.length });
    },
  },
  {
    id: "compress-pdf",
    tool: "compress-pdf",
    title: "Compress PDF: a file of photographs and one of 600 pages get smaller, and their pages still show what they showed",
    covers: ["the pictures of a file are made smaller on the device", "several files, one result each"],
    draws: true,
    async run(ui, kit) {
      const sources = [kit.files.photos, kit.files.long];
      await ui.openTool("compress-pdf");
      await ui.addFiles(sources);
      await ui.choose("Extreme");
      const outcome = await ui.run(300_000);
      const result = await ui.results(kit.folder("compress-pdf"));
      assert.equal(result.files.length, 2);
      const before = sources.map((file) => ({ bytes: statSync(file).size, facts: checkPdf(file) }));
      // The photographs: every page drawn by a second reader, and compared with the page as it was.
      const whole = before[0].facts.texts.map((_, index) => [index + 1, 0, 0, 1, 1]);
      const facts = [sound(result.files[0], "", { against: sources[0], regions: whole }), sound(result.files[1])];
      for (const [index, file] of result.files.entries()) {
        assert.equal(facts[index].pages, before[index].facts.pages, `${file.name} has the pages it had`);
        assert.deepEqual(facts[index].texts, before[index].facts.texts, `${file.name} has the text it had`);
        assert.ok(file.bytes < before[index].bytes, `${file.name}: ${file.bytes} bytes from ${before[index].bytes}`);
      }
      assert.ok(result.files[0].bytes < before[0].bytes / 4, `the photographs take less than a quarter: ${result.files[0].bytes} bytes from ${before[0].bytes}`);
      for (const [index, pictures] of facts[0].pictures.entries()) {
        assert.equal(pictures.length, 1, `page ${index + 1} has its photograph`);
        assert.ok(pictures[0].width < before[0].facts.pictures[index][0].width, `the photograph of page ${index + 1} has fewer pixels: ${pictures[0].width} across from ${before[0].facts.pictures[index][0].width}`);
      }
      // Smaller, not different: next to no part of a page looks clearly different.
      for (const [index, share] of facts[0].changed.inside.entries()) {
        assert.ok(share <= 0.03, `${(share * 100).toFixed(2)} % of page ${index + 1} looks different after compressing`);
      }
      assert.match(outcome.text, /\d+(\.\d+)?% smaller/, `the result says what was saved: ${outcome.text}`);
      soundArchive(result);
      return told(result, facts, { bytesBefore: before.map((entry) => entry.bytes) });
    },
  },
  {
    id: "optimize-pdf",
    tool: "optimize-pdf",
    title: "Optimize PDF: pictures at 96 dpi and in grey, the details removed, and the file arranged for fast web view by qpdf",
    covers: ["a helper from other authors, fetched by the task that needs it"],
    draws: true,
    helpers: ["qpdf"],
    async run(ui, kit) {
      await ui.openTool("optimize-pdf");
      await ui.addFiles([kit.files.photos]);
      await ui.select(await ui.field("Maximum image resolution"), "96");
      await ui.toggle("Convert images to greyscale", true);
      await ui.toggle("Linearize for fast web view", true);
      await ui.toggle("Document metadata", true);
      const outcome = await ui.run(300_000);
      const result = await ui.results(kit.folder("optimize-pdf"));
      assert.equal(result.files.length, 1);
      const before = { bytes: statSync(kit.files.photos).size, facts: checkPdf(kit.files.photos) };
      const facts = sound(result.files[0]);
      assert.equal(facts.pages, before.facts.pages);
      assert.deepEqual(facts.texts, before.facts.texts, "the text is as it was");
      // qpdf wrote it, and qpdf checks it: the tables at its beginning say where everything is.
      assert.equal(facts.linearized, true, "the file is arranged for fast web view");
      assert.equal(facts.linearizationSound, true, `qpdf finds fault with the arrangement: ${facts.linearizationSays}`);
      for (const [index, pictures] of facts.pictures.entries()) {
        assert.ok(pictures.length === 1 && pictures[0].colours === "DeviceGray", `the photograph of page ${index + 1} is grey: ${JSON.stringify(pictures)}`);
        assert.ok(pictures[0].width < before.facts.pictures[index][0].width / 2, `... and has fewer pixels: ${pictures[0].width} across`);
      }
      assert.deepEqual(facts.details, {}, "what the document said about itself is gone");
      assert.equal(facts.hasXmp, false);
      assert.ok(result.files[0].bytes < before.bytes / 4, `${result.files[0].bytes} bytes from ${before.bytes}`);
      for (const done of ["Images converted to greyscale", "Document metadata removed", "Linearized for fast web view"]) {
        assert.ok(outcome.text.includes(done), `the result lists “${done}”: ${outcome.text}`);
      }
      return told(result, [facts], { bytesBefore: before.bytes, linearized: facts.linearized });
    },
  },
  {
    id: "compare-pdf",
    tool: "compare-pdf",
    title: "Compare PDFs: two versions of a report - the changed wording and the added page are listed, and marked on sheets that show both",
    covers: ["two files, one report", "what the result page says about the task"],
    draws: true,
    async run(ui, kit) {
      await ui.openTool("compare-pdf");
      await ui.addFiles([kit.files.report, kit.files.reportV2]);
      const outcome = await ui.run();
      // The list of changes on the result page: two words on page 2, and the page that was added.
      for (const said of ["twelve", "fifteen", "Appendix added in version two"]) {
        assert.ok(outcome.text.includes(said), `the list of changes names “${said}”: ${outcome.text.slice(0, 400)}`);
      }
      const result = await ui.results(kit.folder("compare-pdf"));
      assert.equal(result.files.length, 1);
      const facts = sound(result.files[0]);
      assert.equal(facts.pages, 5, "a first page, and a sheet for each of the four pairs of pages");
      assert.match(facts.texts[0], /Comparison report/);
      assert.match(facts.texts[0], /Changed passages: \d+/);
      // Every sheet shows the page of the old version and the page of the new one: a second
      // reader finds the heading of each on its sheet - twice where both versions have the page.
      for (const number of [1, 2, 3]) {
        const sheet = facts.texts[number];
        assert.ok(sheet.includes(`Old - page ${number}`) && sheet.includes(`New - page ${number}`), `sheet ${number}: ${sheet.slice(0, 200)}`);
        assert.equal(sheet.split(`Alpha page ${number}`).length - 1, 2, `sheet ${number} shows page ${number} of both versions`);
      }
      assert.ok(facts.texts[2].includes("twelve") && facts.texts[2].includes("fifteen"), "the old and the new wording are both on the sheet of page 2");
      assert.ok(facts.texts[4].includes("Old - no page 4") && facts.texts[4].includes("Appendix added in version two"), `the added page: ${facts.texts[4]}`);
      // Wide sheets: two pages side by side.
      assert.ok(facts.sizes[1][0] > 2 * 595 && facts.sizes[1][1] > 841, JSON.stringify(facts.sizes[1]));
      return told(result, [facts], { sheets: facts.pages - 1 });
    },
  },
  {
    id: "compare-pdf-by-the-look",
    tool: "compare-pdf",
    title: "Compare PDFs by laying the pages over each other: the pages that look different are named, and shown as pictures",
    covers: ["pages are drawn on the device"],
    draws: true,
    async run(ui, kit) {
      await ui.openTool("compare-pdf");
      await ui.addFiles([kit.files.report, kit.files.reportV2]);
      await ui.choose("Content overlay");
      const outcome = await ui.run();
      const named = [...outcome.text.matchAll(/Page (\d+): [\d.]+%/g)].map((match) => Number(match[1]));
      assert.ok(named.includes(2) && named.includes(4) && !named.includes(3), `pages 2 and 4 look different, page 3 does not: ${JSON.stringify(named)}`);
      assert.match(outcome.text, new RegExp(`Pages with visual differences \\(${named.length}\\)`));
      const result = await ui.results(kit.folder("compare-pdf-by-the-look"));
      const facts = sound(result.files[0]);
      assert.equal(facts.pages, 5);
      assert.match(facts.texts[0], /Visual differences/);
      assert.deepEqual(facts.images.slice(1), [1, 1, 1, 1], "each pair of pages is one picture");
      return told(result, [facts], { pagesThatDiffer: named });
    },
  },
  // ------------------------------------------------------------------ the tools that put something on pages
  {
    id: "add-text",
    tool: "add-text",
    title: "Add text: typed where the page was clicked, and today's date on another page",
    covers: ["text typed on a page"],
    places: true,
    async run(ui, kit) {
      await openEditor(ui, "add-text", kit.files.report);
      await ui.tool("text");
      await ui.click(await ui.pagePoint(0.2, 0.6));
      await ui.wait(() => Boolean(document.querySelector('[data-testid="text-editor"]')));
      await ui.keys(kit.secrets.typed);
      // A click beside the text ends the typing; it places nothing.
      await ui.click(await ui.pagePoint(0.8, 0.75, false));
      await ui.wait(() => !document.querySelector('[data-testid="text-editor"]'));
      await ui.placed(1);
      await ui.turnTo(2);
      await ui.tool("date");
      await ui.click(await ui.pagePoint(0.5, 0.5));
      await ui.placed(2);
      await ui.run();
      const result = await ui.results(kit.folder("add-text"));
      const facts = sound(result.files[0], "", {
        phrases: [kit.secrets.typed],
        against: kit.files.report,
        regions: [
          [1, 0.18, 0.56, 0.95, 0.64],
          [2, 0.48, 0.46, 0.98, 0.54],
        ],
      });
      assert.equal(facts.pages, 3);
      const found = facts.phrases[kit.secrets.typed];
      assert.equal(found.length, 1, "the typed text is in the PDF once");
      const [left, top, , bottom] = found[0].box;
      assert.ok(found[0].page === 1 && Math.abs(left - 0.2) < 0.02 && Math.abs((top + bottom) / 2 - 0.6) < 0.03, `the text stands where the page was clicked: ${JSON.stringify(found[0])}`);
      assert.ok(facts.texts[1].includes(String(new Date().getFullYear())), "today's date is on page 2");
      showsOnlyThere(facts, [0.003, 0.003], "add text");
      return told(result, [facts], { textAt: found[0].box });
    },
  },
  {
    id: "add-text-other-alphabets",
    tool: "add-text",
    title: "Add text: Cyrillic and Greek letters bring a font with them",
    covers: ["a font that is fetched for text on a page"],
    places: true,
    async run(ui, kit) {
      const typed = "Проверено Ελέγχθηκε";
      await openEditor(ui, "add-text", kit.files.report);
      await ui.tool("text");
      await ui.click(await ui.pagePoint(0.2, 0.6));
      await ui.wait(() => Boolean(document.querySelector('[data-testid="text-editor"]')));
      await ui.keys(typed);
      await ui.click(await ui.pagePoint(0.8, 0.75, false));
      await ui.wait(() => !document.querySelector('[data-testid="text-editor"]'));
      await ui.run();
      const result = await ui.results(kit.folder("add-text-other-alphabets"));
      const facts = sound(result.files[0], "", { phrases: ["Проверено", "Ελέγχθηκε"] });
      assert.ok(facts.phrases["Проверено"].length === 1 && facts.phrases["Ελέγχθηκε"].length === 1, `a reader finds both words on the page: ${JSON.stringify(facts.phrases)}`);
      assert.ok(facts.fonts.some((font) => /Noto/i.test(font)), `the PDF carries the font for them: ${facts.fonts.join(", ")}`);
      return told(result, [facts], { fonts: facts.fonts });
    },
  },
  {
    id: "add-images",
    tool: "add-images",
    title: "Add images: a PNG on one page and a JPEG on another",
    covers: ["pictures placed on pages", "a task that is started in the moment a picture appears"],
    places: true,
    async run(ui, kit) {
      await openEditor(ui, "add-images", kit.files.report);
      await ui.upload([kit.files.logo], '[data-testid="editor-image-input"]');
      await ui.placed(1);
      await ui.turnTo(2);
      // A picture appears on the page when the browser has read it - outside any click or key -
      // and may still be being checked then. The action button is pressed in that very moment,
      // by the page itself: quicker than any visitor, and no slower than a script could be.
      // Either the task cannot be started yet, or it starts with both pictures. What must not
      // happen is a task that runs with the first picture alone, as it could a moment before.
      await ui.evaluate(() => {
        window.__atThatMoment = null;
        const watcher = new MutationObserver(() => {
          if (document.querySelector('[data-testid="editor-overlay"]')?.dataset.count !== "2") {
            return;
          }
          watcher.disconnect();
          // One step later: what the page does in answer to its own change has happened by then.
          queueMicrotask(() => {
            const button = [...document.querySelectorAll('[data-testid="action-button"]')].find((entry) => entry.offsetParent !== null);
            window.__atThatMoment = { startable: !button.disabled, hint: document.querySelector('[data-testid="action-hint"]')?.textContent.trim() ?? "" };
            button.click();
          });
        });
        watcher.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-count"] });
      });
      await ui.upload([kit.files.landscape], '[data-testid="editor-image-input"]');
      await ui.wait(() => window.__atThatMoment !== null, undefined, 20_000);
      const atThatMoment = await ui.evaluate(() => window.__atThatMoment);
      if (atThatMoment.startable) {
        // The picture was checked before it appeared, and the press has started the task.
        const outcome = await ui.outcome();
        assert.equal(outcome.state, "result", `the task that was started in that moment: ${outcome.text}`);
      } else {
        assert.equal(atThatMoment.hint, "An image is still being checked.", "why the task cannot be started in that moment");
        await ui.placed(2);
        await ui.run();
      }
      const result = await ui.results(kit.folder("add-images"));
      // A picture is placed 40 % of the page wide, three tenths from the left and from the top;
      // its height follows from its own shape: the logo is square, the photograph three by two.
      const facts = sound(result.files[0], "", {
        against: kit.files.report,
        regions: [
          [1, 0.3, 0.3, 0.7, 0.3 + (0.4 * 595.3) / 841.9],
          [2, 0.3, 0.3, 0.7, 0.3 + (0.4 * (800 / 1200) * 595.3) / 841.9],
        ],
      });
      assert.deepEqual(facts.images, [1, 1, 0], "each of the two pages shows its picture");
      showsOnlyThere(facts, [0.2, 0.9], "add images");
      return told(result, [facts], { pictures: facts.images, pressedWhenThePictureAppeared: atThatMoment.startable ? "the task started, with both pictures" : "the task could not be started yet" });
    },
  },
  {
    id: "add-shapes",
    tool: "add-shapes",
    title: "Add shapes: a rectangle, an ellipse, a line and an arrow, drawn by dragging",
    covers: ["shapes drawn on a page"],
    places: true,
    async run(ui, kit) {
      await openEditor(ui, "add-shapes", kit.files.report);
      const shapes = [
        ["rect", [0.1, 0.5], [0.4, 0.6]],
        ["ellipse", [0.5, 0.5], [0.8, 0.6]],
        ["line", [0.1, 0.7], [0.5, 0.74]],
        ["arrow", [0.1, 0.8], [0.9, 0.84]],
      ];
      for (const [index, [name, from, to]] of shapes.entries()) {
        await ui.tool(name);
        await ui.drag(await ui.pagePoint(from[0], from[1]), await ui.pagePoint(to[0], to[1], false));
        await ui.placed(index + 1);
      }
      await ui.run();
      const result = await ui.results(kit.folder("add-shapes"));
      const facts = sound(result.files[0], "", { against: kit.files.report, regions: shapes.map(([, from, to]) => [1, from[0] - 0.02, from[1] - 0.02, to[0] + 0.02, to[1] + 0.02]) });
      assert.equal(facts.pages, 3);
      showsOnlyThere(facts, shapes.map(() => 0.004), "add shapes");
      // Shapes are part of the page, not remarks beside it.
      assert.deepEqual(facts.annotations, [[], [], []]);
      return told(result, [facts], { changed: facts.changed.inside });
    },
  },
  {
    id: "add-signatures",
    tool: "add-signatures",
    title: "Add signatures: drawn in the dialog, placed on the page, with the date beside it",
    covers: ["a picture that is made in the browser and travels inside the task"],
    places: true,
    async run(ui, kit) {
      await openEditor(ui, "add-signatures", kit.files.report);
      await ui.tool("signature");
      const pad = await ui.boxOf('[data-testid="signature-pad"]');
      assert.equal(await ui.evaluate(() => document.querySelector('[data-testid="signature-apply"]').disabled), true, "an empty signature cannot be applied");
      await ui.drag({ x: pad.x + 40, y: pad.y + pad.height * 0.7 }, { x: pad.x + pad.width * 0.4, y: pad.y + pad.height * 0.3 }, 16);
      await ui.drag({ x: pad.x + pad.width * 0.4, y: pad.y + pad.height * 0.3 }, { x: pad.x + pad.width - 40, y: pad.y + pad.height * 0.65 }, 16);
      await ui.press('[data-testid="signature-apply"]');
      await ui.wait(() => !document.querySelector('[data-testid="signature-pad"]') && Boolean(document.querySelector('[data-testid="editor-overlay"] img')));
      await ui.placed(1);
      await ui.tool("date");
      await ui.click(await ui.pagePoint(0.6, 0.95));
      await ui.placed(2);
      await ui.run();
      const result = await ui.results(kit.folder("add-signatures"));
      // The signature is placed 28 % of the page wide, at 58 % from the left and 78 % from the top.
      const facts = sound(result.files[0], "", { against: kit.files.report, regions: [[1, 0.56, 0.76, 0.9, 0.925], [1, 0.58, 0.925, 1, 0.975]] });
      assert.deepEqual(facts.images, [1, 0, 0], "the signature is a picture on the first page");
      assert.ok(facts.texts[0].includes(String(new Date().getFullYear())), "the date is on the page");
      showsOnlyThere(facts, [0.004, 0.003], "add signatures");
      return told(result, [facts]);
    },
  },
  {
    id: "highlight-text",
    tool: "highlight-text",
    title: "Highlight text: every occurrence of a phrase, and a line that was dragged over",
    covers: ["marks that follow the lines of the text"],
    places: true,
    draws: true,
    async run(ui, kit) {
      await openEditor(ui, "highlight-text", kit.files.report);
      await ui.type('[data-testid="editor-search"]', kit.secrets.phrase);
      await ui.pressText("button", "Add phrase");
      await ui.wait((phrase) => [...document.querySelectorAll("li")].some((entry) => entry.textContent.includes(phrase)), kit.secrets.phrase);
      // The first line of the paragraph on page 1, from its beginning to its middle.
      await ui.tool("underline");
      await ui.drag(await ui.pagePoint(0.12, 0.147), await ui.pagePoint(0.6, 0.159, false));
      await ui.placed(1);
      await ui.run();
      const result = await ui.results(kit.folder("highlight-text"));
      const facts = sound(result.files[0], "", { phrases: [kit.secrets.phrase, "Paperloom keeps every document tidy"] });
      const occurrences = facts.phrases[kit.secrets.phrase];
      assert.ok(occurrences.length >= 1, "a second reader finds the phrase in the file");
      const marks = facts.annotations.flatMap((list, index) => list.map((annotation) => ({ ...annotation, page: index + 1 })));
      const highlights = marks.filter((annotation) => annotation.type === "Highlight");
      assert.equal(highlights.length, occurrences.length, `every occurrence is highlighted once: ${JSON.stringify(marks)}`);
      for (const occurrence of occurrences) {
        assert.ok(highlights.some((mark) => mark.page === occurrence.page && overlap(mark.box, occurrence.box)), `the highlight lies on the phrase: ${JSON.stringify(occurrence)}`);
      }
      const underlines = marks.filter((annotation) => annotation.type === "Underline");
      assert.equal(underlines.length, 1, "the line that was dragged over is underlined");
      const line = facts.phrases["Paperloom keeps every document tidy"].find((entry) => entry.page === 1);
      assert.ok(underlines[0].page === 1 && overlap(underlines[0].box, line.box), `the underline follows the line of text: ${JSON.stringify(underlines[0])} against ${JSON.stringify(line)}`);
      // It follows the text, not the box that was dragged: it begins where the line begins and is as high as the line.
      assert.ok(Math.abs(underlines[0].box[0] - line.box[0]) < 0.01 && underlines[0].box[3] - underlines[0].box[1] < 0.03, JSON.stringify(underlines[0].box));
      return told(result, [facts], { highlights: highlights.length, underlines: underlines.length });
    },
  },
  {
    id: "draw-on-pdf",
    tool: "draw-on-pdf",
    title: "Draw on PDF: two strokes of the pen",
    covers: ["a drawing made by hand"],
    places: true,
    async run(ui, kit) {
      await openEditor(ui, "draw-on-pdf", kit.files.report);
      await ui.tool("ink");
      await ui.drag(await ui.pagePoint(0.2, 0.5), await ui.pagePoint(0.4, 0.56, false), 20);
      await ui.drag(await ui.pagePoint(0.4, 0.56, false), await ui.pagePoint(0.6, 0.5, false), 20);
      // Strokes drawn one after the other are one drawing.
      await ui.placed(1);
      await ui.run();
      const result = await ui.results(kit.folder("draw-on-pdf"));
      const facts = sound(result.files[0], "", { against: kit.files.report, regions: [[1, 0.18, 0.48, 0.62, 0.58]] });
      showsOnlyThere(facts, [0.004], "draw on PDF");
      assert.deepEqual(facts.annotations, [[], [], []], "the drawing is part of the page");
      return told(result, [facts], { changed: facts.changed.inside });
    },
  },
  {
    id: "add-annotations",
    tool: "add-annotations",
    title: "Add annotations: a sticky note, a typed comment, a rectangle and an arrow, as remarks a reader lists",
    covers: ["remarks beside the page"],
    places: true,
    async run(ui, kit) {
      await openEditor(ui, "add-annotations", kit.files.report);
      await ui.fill(await ui.field("Author"), "Reviewer One");
      await ui.tool("note");
      await ui.click(await ui.pagePoint(0.8, 0.3));
      await ui.wait(() => document.activeElement?.getAttribute("aria-label") === "Note text");
      await ui.keys(kit.secrets.note);
      await ui.tool("comment");
      await ui.placed(1);
      await ui.drag(await ui.pagePoint(0.1, 0.5), await ui.pagePoint(0.6, 0.56, false));
      await ui.wait(() => document.activeElement?.getAttribute("aria-label") === "Comment text");
      await ui.keys(kit.secrets.comment);
      await ui.tool("rect");
      await ui.placed(2);
      await ui.drag(await ui.pagePoint(0.1, 0.7), await ui.pagePoint(0.4, 0.78, false));
      await ui.placed(3);
      await ui.tool("arrow");
      await ui.drag(await ui.pagePoint(0.5, 0.74), await ui.pagePoint(0.9, 0.7, false));
      await ui.placed(4);
      await ui.run();
      const result = await ui.results(kit.folder("add-annotations"));
      const facts = sound(result.files[0]);
      const remarks = facts.annotations[0];
      assert.deepEqual(remarks.map((remark) => remark.type).sort(), ["FreeText", "Line", "Square", "Text"], `the first page has the four remarks: ${JSON.stringify(remarks)}`);
      assert.equal(remarks.find((remark) => remark.type === "Text").says, kit.secrets.note, "the sticky note says what was typed");
      assert.equal(remarks.find((remark) => remark.type === "FreeText").says, kit.secrets.comment, "the comment says what was typed");
      assert.ok(remarks.every((remark) => remark.by === "Reviewer One"), `each remark names who made it: ${JSON.stringify(remarks.map((remark) => remark.by))}`);
      const square = remarks.find((remark) => remark.type === "Square").box;
      assert.ok(Math.abs(square[0] - 0.1) < 0.02 && Math.abs(square[1] - 0.7) < 0.02 && Math.abs(square[2] - 0.4) < 0.02 && Math.abs(square[3] - 0.78) < 0.02, `the rectangle is where it was dragged: ${JSON.stringify(square)}`);
      assert.deepEqual([facts.annotations[1], facts.annotations[2]], [[], []]);
      // The text of the pages is what it was: remarks sit beside it.
      assert.deepEqual(facts.texts.map(wordsOf).map((words) => words.slice(0, 3)), checkPdf(kit.files.report).texts.map(wordsOf).map((words) => words.slice(0, 3)));
      return told(result, [facts], { remarks: remarks.map((remark) => remark.type) });
    },
  },
  {
    id: "edit-pdf",
    tool: "edit-pdf",
    title: "Edit PDF: text, a picture, a shape, a drawing, a highlight and a note in one task",
    covers: ["the editor with all its tools"],
    places: true,
    draws: true,
    async run(ui, kit) {
      await openEditor(ui, "edit-pdf", kit.files.report);
      // The eraser is one of the tools of the editor in every build: it has a scenario of its own.
      const eraserOffered = await ui.evaluate(() => Boolean(document.querySelector('[data-testid="tool-erase"]')));
      await ui.tool("text");
      await ui.click(await ui.pagePoint(0.2, 0.62));
      await ui.wait(() => Boolean(document.querySelector('[data-testid="text-editor"]')));
      await ui.keys(kit.secrets.typed);
      // A click beside the text ends the typing. It stays near the middle of the window: on a
      // small screen the lower edge of the window belongs to the bar with the action button.
      await ui.click(await ui.pagePoint(0.85, 0.7, false));
      await ui.wait(() => !document.querySelector('[data-testid="text-editor"]'));
      await ui.placed(1);
      await ui.upload([kit.files.logo], '[data-testid="editor-image-input"]');
      await ui.placed(2);
      await ui.tool("rect");
      await ui.drag(await ui.pagePoint(0.1, 0.7), await ui.pagePoint(0.28, 0.78, false));
      await ui.placed(3);
      await ui.tool("ink");
      await ui.drag(await ui.pagePoint(0.4, 0.8), await ui.pagePoint(0.7, 0.86, false), 20);
      await ui.placed(4);
      await ui.tool("highlight");
      await ui.drag(await ui.pagePoint(0.12, 0.147), await ui.pagePoint(0.6, 0.159, false));
      await ui.placed(5);
      await ui.tool("note");
      await ui.click(await ui.pagePoint(0.9, 0.08));
      await ui.wait(() => document.activeElement?.getAttribute("aria-label") === "Note text");
      await ui.keys(kit.secrets.note);
      await ui.tool("select");
      await ui.placed(6);
      await ui.run();
      const result = await ui.results(kit.folder("edit-pdf"));
      const facts = sound(result.files[0], "", {
        phrases: [kit.secrets.typed, "Paperloom keeps every document tidy"],
        against: kit.files.report,
        regions: [
          [1, 0.18, 0.58, 0.95, 0.66],
          [1, 0.3, 0.3, 0.7, 0.3 + (0.4 * 595.3) / 841.9],
          [1, 0.08, 0.68, 0.3, 0.8],
          [1, 0.38, 0.78, 0.72, 0.88],
          [1, 0.1, 0.135, 0.66, 0.17],
          [1, 0.86, 0.05, 0.94, 0.11],
        ],
      });
      assert.equal(facts.phrases[kit.secrets.typed].length, 1, "the typed text is on the page");
      assert.deepEqual(facts.images, [1, 0, 0], "so is the picture");
      const remarks = facts.annotations[0];
      assert.deepEqual(remarks.map((remark) => remark.type).sort(), ["Highlight", "Text"], `the highlight and the note are remarks: ${JSON.stringify(remarks)}`);
      assert.equal(remarks.find((remark) => remark.type === "Text").says, kit.secrets.note);
      const line = facts.phrases["Paperloom keeps every document tidy"].find((entry) => entry.page === 1);
      assert.ok(overlap(remarks.find((remark) => remark.type === "Highlight").box, line.box), "the highlight follows the line that was dragged over");
      showsOnlyThere(facts, [0.003, 0.2, 0.004, 0.004, 0.1, 0.02], "edit PDF");
      return told(result, [facts], { eraserOffered, remarks: remarks.map((remark) => remark.type) });
    },
  },
  {
    id: "edit-pdf-eraser",
    tool: "edit-pdf",
    title: "Edit PDF with the eraser: a heading is taken out of the page - out of its text too, not only out of sight - and a line is typed in the same task",
    covers: ["content is taken out of a page on the device", "the editor removes and adds in one task"],
    places: true,
    draws: true,
    async run(ui, kit) {
      await openEditor(ui, "edit-pdf", kit.files.report);
      // The heading of page 1 stands 71 to 95 points below the top of the sheet.
      await ui.tool("erase");
      await ui.drag(await ui.pagePoint(0.1, 0.075), await ui.pagePoint(0.5, 0.12, false));
      await ui.placed(1);
      await ui.tool("text");
      await ui.click(await ui.pagePoint(0.2, 0.62));
      await ui.wait(() => Boolean(document.querySelector('[data-testid="text-editor"]')));
      await ui.keys(kit.secrets.typed);
      await ui.click(await ui.pagePoint(0.85, 0.7, false));
      await ui.wait(() => !document.querySelector('[data-testid="text-editor"]'));
      await ui.placed(2);
      await ui.run();
      const result = await ui.results(kit.folder("edit-pdf-eraser"));
      const facts = sound(result.files[0], "", {
        phrases: [kit.secrets.typed, "Alpha page 1", "Paperloom keeps every document tidy"],
        absent: ["Alpha page 1"],
        against: kit.files.report,
        regions: [
          [1, 0.08, 0.055, 0.52, 0.14],
          [1, 0.18, 0.58, 0.95, 0.66],
        ],
      });
      // Gone from what a reader shows and finds, and from the bytes of the file.
      assert.equal(facts.phrases["Alpha page 1"].length, 0, "the heading that was erased is not found on any page");
      assert.deepEqual(facts.stillThere, [], "the erased heading is nowhere in the file");
      assert.ok(!facts.texts[0].includes("Alpha page 1") && facts.texts[1].includes("Alpha page 2"), "the other pages keep their headings");
      assert.equal(facts.phrases["Paperloom keeps every document tidy"].length, 3, "the text below the heading is kept on every page");
      assert.equal(facts.phrases[kit.secrets.typed].length, 1, "the typed text is on the page");
      // The place of the heading is empty now, the typed line shows, and the rest of the page looks as it did.
      showsOnlyThere(facts, [0.01, 0.003], "the eraser");
      return told(result, [facts], { erased: "Alpha page 1" });
    },
  },
  {
    id: "redact-pdf",
    tool: "redact-pdf",
    title: "Redact PDF: a name and what looks like an e-mail address, a phone, a card and a social security number are found, marked and taken out of the file",
    covers: ["the search runs on the device", "what was redacted is in no byte of the result"],
    draws: true,
    async run(ui, kit) {
      const secrets = ["Dana Whitfield", "dana.whitfield@example.com", "415-555-0134", "4111 1111 1111 1111", "123-45-6789"];
      const before = checkPdf(kit.files.letter, "", { absent: secrets });
      assert.deepEqual(before.stillThere, secrets, "the file holds what is to be removed");
      await openEditor(ui, "redact-pdf", kit.files.letter);
      for (const pattern of ["E-mail addresses", "Phone numbers", "Card numbers", "US social security numbers"]) {
        await ui.pressText("label", pattern);
      }
      await ui.type('[data-testid="editor-search"]', "dana whitfield");
      await ui.pressText("button", "Find and mark");
      // One mark for each: the name, the address, the phone number, the card number that is
      // one (the other row of sixteen digits is not), and the social security number.
      await ui.placed(5);
      assert.match(await ui.text(), /5 matches marked on 1 page/);
      const outcome = await ui.run();
      assert.match(outcome.text, /Redactions applied\s*5 on 1 page/, outcome.text);
      const result = await ui.results(kit.folder("redact-pdf"));
      const kept = ["Order total: 1,280.00", "Not a card: 1234 5678 9012 3456", "Customer record - CONFIDENTIAL"];
      // What the document says about itself goes too, unless the visitor keeps it. (The sample
      // has a title that is also the heading of its page, which stays: that one is not looked for.)
      const details = Object.values(before.details).filter((value) => value && value !== "None" && !before.texts.some((page) => page.includes(value)));
      assert.ok(details.length >= 1, "the file says something about itself that is not on its page");
      const facts = sound(result.files[0], "", { phrases: [...secrets, ...kept], absent: [...secrets, ...details] });
      for (const secret of secrets) {
        assert.equal(facts.phrases[secret].length, 0, `a second reader still finds “${secret}” on the page`);
      }
      assert.deepEqual(facts.stillThere, [], "what was redacted, and what the document said about itself, is nowhere in the file");
      for (const phrase of kept) {
        assert.equal(facts.phrases[phrase].length, 1, `“${phrase}” was not marked and is kept`);
      }
      for (const label of ["Name:", "Email:", "Phone:", "Card:", "SSN:"]) {
        assert.ok(facts.texts[0].includes(label), `the word “${label}” in front of what was removed is kept`);
      }
      assert.deepEqual(facts.details, {}, "the details of the document are removed");
      assert.deepEqual(facts.images, before.images, "the photograph, which no mark touches, is kept");
      return told(result, [facts], { redactions: 5 });
    },
  },
  {
    id: "redact-a-photograph",
    tool: "redact-pdf",
    title: "Redact PDF: a box drawn over a part of a photograph - the picture in the file has no pixels there any more",
    covers: ["a picture under a mark is cut on the device", "the task is judged by the pictures it has to make again"],
    draws: true,
    async run(ui, kit) {
      await openEditor(ui, "redact-pdf", kit.files.photos);
      // The photograph of page 1 lies between 0.12 and 0.88 of the width and 0.11 and 0.51 of the height.
      await ui.tool("redact");
      await ui.drag(await ui.pagePoint(0.3, 0.2), await ui.pagePoint(0.6, 0.4, false));
      await ui.placed(1);
      const outcome = await ui.run(300_000);
      assert.match(outcome.text, /Redactions applied\s*1 on 1 page/, outcome.text);
      const result = await ui.results(kit.folder("redact-a-photograph"));
      const before = checkPdf(kit.files.photos);
      const facts = sound(result.files[0], "", {
        against: kit.files.photos,
        regions: [[1, 0.28, 0.18, 0.62, 0.42]],
        blanked: [[1, 0.32, 0.22, 0.58, 0.38]],
      });
      assert.equal(facts.pages, before.pages);
      assert.deepEqual(facts.texts, before.texts, "the text of the pages is as it was");
      assert.deepEqual(facts.images, before.images, "every page keeps its photograph");
      // A black box where it was drawn, and the page as it was around it.
      showsOnlyThere(facts, [0.6], "the box over the photograph");
      // Not painted over: taken out. The picture as the file holds it is of one colour there.
      const under = facts.blanked[0];
      assert.ok(under.picture, "the box lies on the photograph");
      assert.ok(under.spread <= 24 && under.brightest <= 40, `the photograph still holds pixels under the box: ${JSON.stringify(under)}`);
      // Whole as it was, and as large: the photograph is not replaced by a picture of the page.
      assert.deepEqual([facts.pictures[0][0].width, facts.pictures[0][0].height], [before.pictures[0][0].width, before.pictures[0][0].height], "the photograph keeps its pixels elsewhere");
      return told(result, [facts], { underTheBox: under });
    },
  },
  {
    id: "fill-pdf-forms",
    tool: "fill-pdf-forms",
    title: "Fill PDF forms: the fields are read on the device, filled in, and stay fields",
    covers: ["a question about a file that is answered on the device"],
    places: true,
    async run(ui, kit) {
      await ui.openTool("fill-pdf-forms");
      await ui.upload([kit.files.form]);
      await ui.wait(() => Boolean(document.querySelector('[data-field="full_name"]')));
      assert.equal(await ui.evaluate(() => document.querySelector('[data-field="locked"]').disabled), true, "a field that may not be changed cannot be typed into");
      await ui.type('[data-field="full_name"]', kit.secrets.formName);
      await ui.type('[data-field="notes"]', kit.secrets.formNotes);
      await ui.press('[data-field="subscribe"]');
      await ui.select('[data-field="country"]', "Spain");
      await ui.press('input[data-field="plan"][aria-label$="pro"]');
      await ui.run();
      const result = await ui.results(kit.folder("fill-pdf-forms"));
      const facts = sound(result.files[0], "", { phrases: [kit.secrets.formName] });
      assert.equal(facts.hasForm, true, "the result is still a form");
      assert.deepEqual(facts.fields, { full_name: kit.secrets.formName, notes: kit.secrets.formNotes, subscribe: true, country: "Spain", locked: "fixed", plan: "pro" });
      // A reader that does not fill forms shows what was typed: every field has a picture of its value.
      assert.equal(facts.phrases[kit.secrets.formName].length, 1, "the name shows on the page");
      return told(result, [facts], { fields: Object.keys(facts.fields).length });
    },
  },
  {
    id: "fill-and-lock-a-form",
    tool: "fill-pdf-forms",
    title: "Fill PDF forms: filled in and locked, the answers are part of the page",
    covers: [],
    places: true,
    async run(ui, kit) {
      await ui.openTool("fill-pdf-forms");
      await ui.upload([kit.files.form]);
      await ui.wait(() => Boolean(document.querySelector('[data-field="full_name"]')));
      await ui.type('[data-field="full_name"]', kit.secrets.formName);
      await ui.press('[data-field="subscribe"]');
      await ui.toggle("Lock the form after filling", true);
      await ui.run();
      const result = await ui.results(kit.folder("fill-and-lock-a-form"));
      const facts = sound(result.files[0], "", { phrases: [kit.secrets.formName] });
      assert.equal(facts.hasForm, false, "the form is gone");
      assert.deepEqual(facts.fields, {}, "no field is left to be changed");
      assert.equal(facts.phrases[kit.secrets.formName].length, 1, "the name is text of the page now");
      return told(result, [facts]);
    },
  },
  {
    id: "flatten-pdf",
    tool: "flatten-pdf",
    title: "Flatten PDF: the remarks of one file and the form of another become part of their pages",
    covers: ["remarks and fields made part of the page"],
    places: true,
    async run(ui, kit) {
      const before = [checkPdf(kit.files.annotated), checkPdf(kit.files.form)];
      assert.ok(before[0].annotations[0].length >= 3 && Object.keys(before[1].fields).length >= 5, "the two files have remarks and fields to begin with");
      await ui.openTool("flatten-pdf");
      await ui.addFiles([kit.files.annotated, kit.files.form]);
      await ui.run();
      const result = await ui.results(kit.folder("flatten-pdf"));
      assert.equal(result.files.length, 2);
      soundArchive(result);
      const facts = result.files.map((file) => sound(file));
      for (const [index, file] of facts.entries()) {
        assert.deepEqual(file.annotations, [[]], `${result.files[index].name} has no remark left beside its page`);
        assert.deepEqual(file.fields, {}, `${result.files[index].name} has no field left`);
        assert.equal(file.hasForm, false);
      }
      // What the remarks said is on the page now, where a reader that shows no remarks shows it too.
      assert.match(facts[0].texts[0], /Reviewer comment/);
      assert.match(facts[1].texts[0], /Norway/, "the value of a field is text of the page");
      return told(result, facts);
    },
  },
  {
    id: "flatten-to-pictures",
    tool: "flatten-pdf",
    title: "Flatten PDF: every page becomes a picture of itself",
    covers: ["pages turned into pictures inside a PDF"],
    places: true,
    draws: true,
    async run(ui, kit) {
      await ui.openTool("flatten-pdf");
      await ui.addFiles([kit.files.report]);
      await ui.toggle("Flatten to images", true);
      await ui.select(await ui.field("Image resolution"), "150");
      await ui.run();
      const result = await ui.results(kit.folder("flatten-to-pictures"));
      const facts = sound(result.files[0], "", { against: kit.files.report, regions: [[1, 0, 0, 0.001, 0.001]] });
      const before = checkPdf(kit.files.report);
      assert.equal(facts.pages, 3);
      assert.deepEqual(facts.images, [1, 1, 1], "every page is one picture");
      assert.ok(facts.texts.every((text) => text.trim() === ""), "no text is left to be selected");
      assert.deepEqual(facts.sizes, before.sizes, "the pages are as large as they were");
      // The pictures show what the pages showed: letters have softer edges, nothing is missing or moved.
      assert.ok(facts.changed.outside["1"] < 0.03, `${(facts.changed.outside["1"] * 100).toFixed(2)} % of page 1 looks different from the page it was made from`);
      return told(result, [facts], { differs: facts.changed.outside["1"] });
    },
  },
  {
    id: "protect",
    tool: "protect-pdf",
    title: "Protect PDF: a password, typed twice",
    covers: ["a password that is typed"],
    async run(ui, kit) {
      await ui.openTool("protect-pdf");
      await ui.addFiles([kit.files.report]);
      await ui.typeNewPassword("Password to open the file", kit.secrets.password);
      await ui.run();
      const result = await ui.results(kit.folder("protect"));
      assert.equal(checkPdf(result.files[0].path).passwordRequired, true, "the result does not open without the password");
      const facts = sound(result.files[0], kit.secrets.password);
      assert.equal(facts.pages, 3);
      assert.equal(facts.encryption.bits, 256);
      return told(result, [facts], { encryption: `AES-${facts.encryption.bits}, revision ${facts.encryption.revision}` });
    },
  },
  {
    id: "unlock-password-prompt",
    tool: "unlock-pdf",
    title: "Unlock PDF: the file asks for its password; a wrong one is refused, the right one opens it",
    covers: ["password prompt"],
    async run(ui, kit) {
      await ui.openTool("unlock-pdf");
      await ui.upload([kit.files.locked]);
      await ui.type("#pdf-password", kit.secrets.wrongPassword);
      await ui.page.keyboard.press("Enter");
      await ui.wait(() => document.body.textContent.includes("That password is not correct"));
      await ui.fill("#pdf-password", kit.secrets.samplePassword);
      await ui.page.keyboard.press("Enter");
      await ui.wait(() => !document.querySelector("#pdf-password") && Boolean(document.querySelector('[data-testid="file-card"] canvas')));
      await ui.run();
      const result = await ui.results(kit.folder("unlock-password-prompt"));
      const facts = sound(result.files[0]);
      assert.equal(facts.encrypted, false);
      assert.equal(facts.pages, 3);
      return told(result, [facts]);
    },
  },
  {
    id: "change-permissions",
    tool: "change-permissions",
    title: "Change permissions: printing and form filling allowed, copying not, behind a permissions password",
    covers: ["a password that is typed"],
    async run(ui, kit) {
      await ui.openTool("change-permissions");
      await ui.addFiles([kit.files.report]);
      await ui.typeNewPassword("Permissions password", kit.secrets.ownerPassword);
      await ui.select(await ui.field("Printing"), "high");
      await ui.toggle("Allow filling in forms", true);
      await ui.toggle("Allow copying text and images", false);
      await ui.run();
      const result = await ui.results(kit.folder("change-permissions"));
      // Without a password the file opens, as a reader with these permissions.
      const asReader = sound(result.files[0]);
      assert.equal(asReader.encrypted, true);
      assert.equal(asReader.encryption.openedAsOwner, false);
      assert.deepEqual(
        { printing: asReader.encryption.allow.print_highres, forms: asReader.encryption.allow.modify_form, copying: asReader.encryption.allow.extract, changing: asReader.encryption.allow.modify_other },
        { printing: true, forms: true, copying: false, changing: false },
        "the permissions that were chosen are the ones in the file",
      );
      const asOwner = sound(result.files[0], kit.secrets.ownerPassword);
      assert.equal(asOwner.encryption.openedAsOwner, true, "the typed password is the permissions password");
      return told(result, [asReader]);
    },
  },
  {
    id: "damaged-file",
    tool: "rotate-pdf",
    title: "A file that is not a PDF is turned away with a readable message",
    covers: ["damaged file"],
    async run(ui, kit) {
      await ui.openTool("rotate-pdf");
      await ui.upload([kit.files.notPdf]);
      await ui.wait(() => /does not contain a valid PDF|damaged|could not be (opened|read)/i.test(document.querySelector("main").textContent));
      const page = await ui.evaluate(() => ({
        pages: document.querySelectorAll('[data-testid="page-card"]').length,
        canRun: [...document.querySelectorAll('[data-testid="action-button"]')].some((button) => button.offsetParent !== null && !button.disabled),
      }));
      assert.deepEqual(page, { pages: 0, canRun: false }, "nothing can be done with the file");
      return { outputs: [], refused: true };
    },
  },
  {
    id: "wrong-kind",
    tool: "split-pdf",
    title: "A text file is not accepted by a PDF tool",
    covers: ["file validation by content"],
    async run(ui, kit) {
      await ui.openTool("split-pdf");
      await ui.upload([kit.files.text]);
      await ui.wait(() => /not supported here/.test(document.querySelector('[role="alert"]')?.textContent ?? ""));
      assert.equal(await ui.evaluate(() => document.querySelectorAll('[data-testid="file-card"]').length), 0, "the rejected file was not added");
      return { outputs: [], refused: true };
    },
  },
  {
    id: "cancel",
    tool: "png-to-pdf",
    title: "A running task is cancelled; the next one runs in a new worker",
    covers: ["cancel"],
    async run(ui, kit) {
      const pictures = Object.keys(kit.files)
        .filter((key) => key.startsWith("slowPicture"))
        .map((key) => kit.files[key]);
      await ui.openTool("png-to-pdf");
      await ui.addFiles(pictures);
      await ui.start();
      await ui.press('[data-testid="cancel-task"]');
      const stopped = Date.now();
      await ui.wait(() => !document.querySelector('[data-testid="progress-panel"]') && [...document.querySelectorAll('[data-testid="action-button"]')].some((button) => button.offsetParent !== null), undefined, 10_000);
      const afterwards = await ui.evaluate(() => ({
        result: Boolean(document.querySelector('[data-testid="result-panel"]')),
        error: document.querySelector('[data-testid="job-error"]')?.textContent ?? null,
        files: document.querySelectorAll('[data-testid="file-card"]').length,
      }));
      assert.deepEqual(afterwards, { result: false, error: null, files: pictures.length }, "after cancelling the page is where it was before the task: files there, no result, no error");
      const millisecondsToStop = Date.now() - stopped;
      await ui.run();
      const result = await ui.results(kit.folder("cancel"));
      const facts = sound(result.files[0]);
      assert.equal(facts.pages, pictures.length);
      return told(result, [facts], { millisecondsUntilThePageWasBack: millisecondsToStop });
    },
  },
  {
    id: "device-limit",
    tool: "protect-pdf",
    title: "The limit of the device: shown, a file above it refused, a large task asked about first",
    covers: ["memory estimate, warning and refusal"],
    async run(ui, kit) {
      // A device that has learned a limit of 40 MB is given nine tenths of it for a task: 36 MB.
      await ui.openTool("protect-pdf");
      await learnLimit(ui, 40);
      try {
        await ui.openTool("protect-pdf");
        const limit = await ui.text("main");
        assert.match(limit, /about 8 MB each on this device/, "the upload area names the limit of this device");

        // 11 MB: more than this device takes at all.
        await ui.upload([kit.files.scanned]);
        await ui.wait(() => /too large to be processed on this device/.test(document.querySelector('[role="alert"]')?.textContent ?? ""));
        assert.equal(await ui.evaluate(() => document.querySelectorAll('[data-testid="file-card"]').length), 0, "the file that is too large was not added");

        // 8 MB: possible, but more than half of what the device is given.
        await ui.addFiles([kit.files.photos]);
        const meter = await meterOf(ui);
        assert.equal(meter.verdict, "warn", `the meter shows that the task is large for this device: “${meter.text}”`);
        assert.match(meter.text, /about 30 MB of the 35 MB this device may give it/, `the meter names what the task needs and what the device gives: “${meter.text}”`);
        await ui.typeNewPassword("Password to open the file", kit.secrets.password);
        await ui.start();
        const asked = await ui.outcome();
        assert.equal(asked.state, "question", `a task of that size asks first: ${asked.text}`);
        assert.match(asked.text, /large for this device/i);
        await ui.press('[data-testid="large-cancel"]');
        await ui.wait(() => !document.querySelector('[data-testid="large-warning"]') && [...document.querySelectorAll('[data-testid="action-button"]')].some((button) => button.offsetParent !== null));
        assert.equal(await ui.evaluate(() => Boolean(document.querySelector('[data-testid="result-panel"]'))), false, "saying no starts nothing");

        await ui.start();
        assert.equal((await ui.outcome()).state, "question");
        await ui.press('[data-testid="large-confirm"]');
        await ui.wait(() => Boolean(document.querySelector('[data-testid="result-panel"], [data-testid="job-error"]')), undefined, 120_000);
        const result = await ui.results(kit.folder("device-limit"));
        const facts = sound(result.files[0], kit.secrets.password);
        assert.equal(facts.pages, 4);
        return told(result, [facts], { limitShown: "about 8 MB each", meter: meter.text.trim() });
      } finally {
        await forgetLimit(ui);
      }
    },
  },
  {
    id: "device-limit-pictures",
    tool: "add-images",
    title: "The limit of the device counts the pictures that are placed: a large one is refused, a small one in its place runs",
    covers: ["the pixels of a placed picture in the memory estimate"],
    places: true,
    async run(ui, kit) {
      await ui.openTool("add-images");
      try {
        // A device that has learned a limit of 60 MB is given 54 MB for a task. The picture has
        // 9.7 million pixels in a file of 0.7 MB: unpacked it takes 37 MB, and more to be packed again.
        await learnLimit(ui, 60);
        await openEditor(ui, "add-images", kit.files.report);
        await verdictIs(ui, "run");
        await ui.upload([kit.files.slowPicture1], '[data-testid="editor-image-input"]');
        await ui.placed(1);
        await verdictIs(ui, "refuse");
        const refused = await meterOf(ui);
        assert.match(refused.text, /Use smaller pictures/, `the meter says what makes the task large: “${refused.text}”`);
        const blocked = await ui.evaluate(() => ({
          disabled: [...document.querySelectorAll('[data-testid="action-button"]')].filter((button) => button.offsetParent !== null).every((button) => button.disabled),
          hint: document.querySelector('[data-testid="action-hint"]')?.textContent.trim() ?? "",
        }));
        assert.deepEqual(blocked, { disabled: true, hint: "This task is too large for this device." });
        // Without that picture, and with a small one in its place, the task runs.
        await ui.press('[aria-label="Delete selected"]');
        await ui.placed(0);
        await ui.upload([kit.files.logo], '[data-testid="editor-image-input"]');
        await ui.placed(1);
        await verdictIs(ui, "run");
        await ui.run();
        const result = await ui.results(kit.folder("device-limit-pictures"));
        const facts = sound(result.files[0]);
        assert.deepEqual(facts.images, [1, 0, 0], "the small picture is on the page");
        return told(result, [facts], { refused: refused.text.trim() });
      } finally {
        await forgetLimit(ui);
      }
    },
  },
  {
    id: "device-limit-large-picture",
    tool: "add-images",
    title: "A picture that is large for the device, but possible: the visitor is asked first, and then the task runs",
    covers: ["the pixels of a placed picture in the question before a large task"],
    places: true,
    async run(ui, kit) {
      await ui.openTool("add-images");
      try {
        // With a learned limit of 100 MB a task is given 90 MB. The picture of 9.7 million pixels
        // is possible then, but takes more than half of that: the visitor is asked.
        await learnLimit(ui, 100);
        await openEditor(ui, "add-images", kit.files.report);
        await verdictIs(ui, "run");
        await ui.upload([kit.files.slowPicture1], '[data-testid="editor-image-input"]');
        await ui.placed(1);
        await verdictIs(ui, "warn");
        const warned = await meterOf(ui);
        await ui.start();
        const asked = await ui.outcome();
        assert.equal(asked.state, "question", `a task of that size asks first: ${asked.text}`);
        await ui.press('[data-testid="large-confirm"]');
        await ui.wait(() => Boolean(document.querySelector('[data-testid="result-panel"], [data-testid="job-error"]')), undefined, 120_000);
        const result = await ui.results(kit.folder("device-limit-large-picture"));
        const facts = sound(result.files[0]);
        assert.deepEqual(facts.images, [1, 0, 0], "the large picture is on the page");
        return told(result, [facts], { warned: warned.text.trim() });
      } finally {
        await forgetLimit(ui);
      }
    },
  },
  {
    id: "flatten-long-document",
    tool: "flatten-pdf",
    title: "Flatten PDF: turning 600 pages into pictures is judged by the pages, before anything is drawn",
    covers: ["the pages of a file in the memory estimate"],
    places: true,
    async run(ui, kit) {
      const verdict = (wanted) => verdictIs(ui, wanted, 60_000);
      await ui.openTool("flatten-pdf");
      // A device that has learned a limit of 400 MB is given 360 MB for a task.
      await learnLimit(ui, 400);
      try {
        await ui.openTool("flatten-pdf");
        await ui.addFiles([kit.files.long]);
        // The file is small, and what lies beside its pages is made part of them without drawing anything.
        await verdict("run");
        // As pictures, its 600 pages come to hundreds of megabytes that are held until the last one is drawn.
        await ui.toggle("Flatten to images", true);
        await verdict("refuse");
        const refused = await ui.evaluate(() => ({
          meter: document.querySelector('[data-testid="device-meter"]').textContent,
          hint: document.querySelector('[data-testid="action-hint"]')?.textContent.trim() ?? "",
          disabled: [...document.querySelectorAll('[data-testid="action-button"]')].filter((button) => button.offsetParent !== null).every((button) => button.disabled),
        }));
        assert.match(refused.meter, /every page becomes a picture/, `the meter says what makes the task large: “${refused.meter}”`);
        assert.deepEqual([refused.hint, refused.disabled], ["This task is too large for this device.", true]);
        // Without that choice the same file is no trouble again.
        await ui.toggle("Flatten to images", false);
        await verdict("run");
        return { outputs: [], refused: refused.meter.trim() };
      } finally {
        await forgetLimit(ui);
      }
    },
  },
  {
    id: "interrupted-task",
    tool: "merge-pdf",
    title: "A task that ended with the page is said once, and the device gets a lower limit",
    covers: ["what is remembered in the browser"],
    async run(ui) {
      await ui.openTool("merge-pdf");
      const before = await ui.text("main");
      // What a task leaves while it runs. A page that finds it when it loads was ended during that task.
      await ui.evaluate(() => sessionStorage.setItem("paperloom.task", JSON.stringify({ tool: "merge-pdf", bytes: 200 * 1024 * 1024, started: Date.now() - 5000 })));
      try {
        await ui.open("/merge-pdf");
        await ui.wait(() => Boolean(document.querySelector('[data-testid="interrupted-note"]')));
        const kept = await ui.evaluate(() => ({ task: sessionStorage.getItem("paperloom.task"), limit: JSON.parse(localStorage.getItem("paperloom.limit") ?? "null") }));
        assert.equal(kept.task, null, "the note of the task is taken once");
        assert.deepEqual(Object.keys(kept.limit ?? {}).sort(), ["bytes", "date"], "what is kept is a size and a date");
        assert.equal(kept.limit.bytes, 200 * 1024 * 1024);
        await ui.wait(() => /on this device/.test(document.querySelector("main").textContent));
        const after = await ui.text("main");
        const shown = (text) => /about ([\d.,]+ (?:MB|GB)) in total on this device/.exec(text)?.[1] ?? null;
        assert.ok(shown(before) && shown(after) && shown(before) !== shown(after), `the limit that is shown went down: ${shown(before)} before, ${shown(after)} after`);
        return { outputs: [], limitBefore: shown(before), limitAfter: shown(after) };
      } finally {
        await ui.evaluate(() => {
          sessionStorage.removeItem("paperloom.task");
          localStorage.removeItem("paperloom.limit");
        }).catch(() => undefined);
      }
    },
  },
  {
    id: "word-to-pdf",
    tool: "word-to-pdf",
    title: "Word to PDF: headings, small capitals and fonts that are not at hand become a page, by a converter that is fetched when the task starts",
    covers: ["the converter for Office documents is fetched by the task that needs it", "a font that is not at hand is replaced by one of its kind, and the result says by which"],
    helpers: ["office", "office-fonts"],
    async run(ui, kit) {
      await ui.openTool("word-to-pdf");
      // Before anything is chosen the page says what a task of this tool fetches.
      assert.match(await ui.text('[data-testid="office-download"]'), /is fetched when the first document is converted: about \d+ MB, once/);
      await ui.addFiles([kit.files.word]);
      await ui.run();
      const result = await ui.results(kit.folder("word-to-pdf"));
      assert.equal(result.files.length, 1);
      assert.match(result.files[0].name, /\.pdf$/);
      const facts = sound(result.files[0]);
      assert.equal(facts.pages, 1);
      const page = facts.texts[0].replace(/\s+/g, " ");
      // A second reader finds the line of the body, and the small capitals as the capitals they are drawn as.
      assert.ok(page.includes(kit.secrets.wordLine), "the line of the body is on the page");
      assert.ok(page.includes("SMALL CAPITALS OF A STYLE") && page.includes("then SMALL CAPITALS OF A RUN, then"), "small capitals are capitals on the page");
      assert.ok(["Carlito", "Caladea", "LiberationSans", "LiberationSerif", "LiberationMono"].every((family) => facts.fonts.some((font) => font.includes(family))), `fonts: ${facts.fonts.join(", ")}`);
      // The result says what was replaced by what - each font by one of its own kind.
      assert.match(result.panel, /Converted\s*1 document, 1 page/);
      for (const replaced of ["Arial Black by Liberation Sans", "Gill Sans MT by Carlito", "Constantia by Caladea", "Tickertape by Liberation Mono"]) {
        assert.ok(result.panel.includes(replaced), `the result does not say: ${replaced}`);
      }
      return told(result, [facts], { fonts: facts.fonts });
    },
  },
  {
    id: "excel-to-pdf",
    tool: "excel-to-pdf",
    title: "Excel to PDF: a workbook of amounts in three currencies, each written as Excel writes it",
    covers: ["the converter for Office documents is fetched by the task that needs it"],
    helpers: ["office", "office-fonts"],
    async run(ui, kit) {
      await ui.openTool("excel-to-pdf");
      await ui.addFiles([kit.files.workbook]);
      await ui.run();
      const result = await ui.results(kit.folder("excel-to-pdf"));
      assert.equal(result.files.length, 1);
      const facts = sound(result.files[0]);
      assert.equal(facts.pages, 1);
      const page = facts.texts[0].replace(/\s+/g, " ");
      assert.ok(page.includes(kit.secrets.workbookLine), "the text of a cell is on the page");
      // The amounts as Excel writes them: the sign of the currency, and the minus sign before it.
      for (const amount of ["1,170.00 \u20ac", "-312.50 \u20ac", "\u00a31,170.00", "-\u00a3312.50", "(312.50)", "2,607.15"]) {
        assert.ok(page.includes(amount), `${amount} is not on the page: ${page}`);
      }
      assert.equal(page.split("$").length - 1, 4, "the dollar of the accounting format stands in every row");
      return told(result, [facts]);
    },
  },
  {
    id: "powerpoint-to-pdf",
    tool: "powerpoint-to-pdf",
    title: "PowerPoint to PDF: two slides, two pages - the first without the shapes of the master its layout hides",
    covers: ["the converter for Office documents is fetched by the task that needs it"],
    helpers: ["office", "office-fonts"],
    async run(ui, kit) {
      await ui.openTool("powerpoint-to-pdf");
      await ui.addFiles([kit.files.slides]);
      await ui.run();
      const result = await ui.results(kit.folder("powerpoint-to-pdf"));
      assert.equal(result.files.length, 1);
      const facts = sound(result.files[0]);
      assert.equal(facts.pages, 2);
      const [first, second] = facts.texts.map((text) => text.replace(/\s+/g, " "));
      assert.ok(first.includes("Mark of the first layout") && !first.includes("Band of the master"), `the first slide: ${first}`);
      assert.ok(second.includes("Band of the master") && second.includes("A TITLE IN SMALL CAPITALS") && second.includes(kit.secrets.slidesLine), `the second slide: ${second}`);
      // A slide is a page of its own size: four to three, ten inches wide.
      assert.ok(facts.sizes.every((size) => size[0] === 720 && size[1] === 540), `pages of ${JSON.stringify(facts.sizes[0])}`);
      return told(result, [facts]);
    },
  },
  // ------------------------------------------------------------------------- the tools of step 4b of phase 4
  {
    id: "linearize-pdf",
    tool: "linearize-pdf",
    title: "Linearize PDF: a report and a protected file are arranged for fast web view by qpdf, and the protected one stays protected as it was",
    covers: ["a helper from other authors, fetched by the task that needs it", "password prompt", "batch", "ZIP download"],
    helpers: ["qpdf"],
    async run(ui, kit) {
      await ui.openTool("linearize-pdf");
      await ui.upload([kit.files.report, kit.files.locked]);
      // The protected file asks for its password, as it does in every tool.
      await ui.type("#pdf-password", kit.secrets.samplePassword);
      await ui.page.keyboard.press("Enter");
      await ui.wait(() => !document.querySelector("#pdf-password") && document.querySelectorAll('[data-testid="file-card"] canvas').length === 2 && document.querySelectorAll('[data-testid="file-card"] [data-testid="file-ready"]').length === 2);
      const outcome = await ui.run(300_000);
      const result = await ui.results(kit.folder("linearize-pdf"));
      assert.equal(result.files.length, 2);
      assert.ok(result.files.every((file) => /-web\.pdf$/.test(file.name)), `the results are named ${result.files.map((file) => file.name).join(", ")}`);

      // The report: every page and every detail as it was, and qpdf - which wrote it - finds the tables of an arranged file in order.
      const before = checkPdf(kit.files.report);
      const plain = sound(result.files[0]);
      assert.equal(plain.linearized, true, "the report is arranged for fast web view");
      assert.equal(plain.linearizationSound, true, `qpdf finds fault with the arrangement: ${plain.linearizationSays}`);
      assert.equal(plain.pages, before.pages);
      assert.deepEqual(plain.texts, before.texts, "the text is as it was");
      assert.deepEqual(plain.details, before.details, "what the document says about itself is as it was");
      assert.equal(plain.encrypted, false);

      // The protected file: still closed to whoever has no password, and open with the one it had.
      assert.equal(checkPdf(result.files[1].path).passwordRequired, true, "the protected file opens without its password");
      const closed = sound(result.files[1], kit.secrets.samplePassword);
      const closedBefore = checkPdf(kit.files.locked, kit.secrets.samplePassword);
      assert.equal(closed.linearized, true, "the protected file is arranged for fast web view");
      assert.equal(closed.linearizationSound, true, `qpdf finds fault with the arrangement: ${closed.linearizationSays}`);
      assert.deepEqual({ bits: closed.encryption.bits, revision: closed.encryption.revision, allow: closed.encryption.allow }, { bits: closedBefore.encryption.bits, revision: closedBefore.encryption.revision, allow: closedBefore.encryption.allow }, "its protection is the one it had");
      assert.deepEqual(closed.texts, closedBefore.texts);
      assert.ok(!/damaged|faults/.test(outcome.text), `the result speaks of a fault: ${outcome.text}`);
      const members = soundArchive(result);

      // A file whose table of objects is off: qpdf as it is built for a browser does not read
      // around the fault, and the answer names the tool that does. The page is not opened anew
      // for it: "Process another file" empties it, as a visitor would.
      await ui.press('[data-testid="restart"]');
      await ui.wait(() => !document.querySelector('[data-testid="result-panel"]') && document.querySelectorAll('[data-testid="file-card"]').length === 0);
      await ui.addFiles([kit.files.brokenXref]);
      await ui.start();
      const refused = await ui.outcome();
      assert.equal(refused.state, "error", `a damaged file gave: ${refused.text}`);
      assert.match(refused.text, /cannot be linearized as it is: its structure could not be read\. Repair PDF writes a clean copy of it, which can be linearized\./);
      return told(result, [plain, closed], { linearized: [plain.linearized, closed.linearized], archiveMembers: members, damagedFile: "sent to Repair PDF" });
    },
  },
  {
    id: "pdf-to-powerpoint",
    tool: "pdf-to-powerpoint",
    title: "PDF to PowerPoint: a report and a file of photographs become two presentations - a slide for every page, each a picture of its page",
    covers: ["pages are drawn on the device", "several files, one result each", "ZIP download"],
    draws: true,
    async run(ui, kit) {
      await ui.openTool("pdf-to-powerpoint");
      const sources = [kit.files.report, kit.files.photos];
      await ui.addFiles(sources);
      const outcome = await ui.run(300_000);
      const folder = kit.folder("pdf-to-powerpoint");
      const result = await ui.results(folder);
      assert.equal(result.files.length, 2);
      const kinds = [];
      const slideCounts = [];
      for (const [index, file] of result.files.entries()) {
        assert.match(file.name, /\.pptx$/, `result ${index + 1} is named ${file.name}`);
        const before = checkPdf(sources[index]);
        // python-pptx reads the presentation, Pillow its pictures; neither had a part in writing them.
        const read = checkPresentation(file.path, path.join(folder, `pictures-${index + 1}`));
        assert.equal(read.bad, null, `${file.name} has a damaged part`);
        assert.equal(read.slides.length, before.pages, `${file.name}: a slide for every page`);
        // The slides have the size of the first page.
        assert.ok(Math.abs(read.slide[0] - before.sizes[0][0]) < 0.5 && Math.abs(read.slide[1] - before.sizes[0][1]) < 0.5, `${file.name}: slides of ${read.slide.join(" x ")} points, a first page of ${before.sizes[0].join(" x ")}`);
        for (const [number, slide] of read.slides.entries()) {
          const what = `${file.name}, slide ${number + 1}`;
          assert.deepEqual({ shapes: slide.shapes, pictures: slide.pictures.length, texts: slide.texts }, { shapes: 1, pictures: 1, texts: [] }, `${what} holds one picture and nothing else`);
          const picture = slide.pictures[0];
          const [width, height] = before.sizes[number];
          // The picture lies where the page lies in the slide: over all of it when the page has the size of the first one.
          const scale = Math.min(read.slide[0] / width, read.slide[1] / height);
          const expected = [(read.slide[0] - width * scale) / 2, (read.slide[1] - height * scale) / 2, width * scale, height * scale];
          assert.ok(picture.box.every((value, at) => Math.abs(value - expected[at]) < 0.6), `${what}: the picture lies at ${picture.box.join(", ")}, the page at ${expected.map((value) => value.toFixed(1)).join(", ")}`);
          // ... and shows what a second renderer makes of the page at the same 200 dots per inch.
          const shown = showsThePage({ name: what, path: picture.file }, { pdf: sources[index], page: number + 1, dpi: 200 }, { format: picture.format, mode: "RGB", dpi: 200 });
          assert.ok(["PNG", "JPEG"].includes(shown.format), `${what} is a ${shown.format} file`);
          kinds.push(shown.format);
        }
        slideCounts.push(read.slides.length);
      }
      // Pages of text stay PNG files, every pixel as it was drawn; pages that are photographs become JPEG files.
      assert.ok(kinds.slice(0, slideCounts[0]).every((kind) => kind === "PNG"), `the pages of the report are stored as ${kinds.slice(0, slideCounts[0]).join(", ")}`);
      assert.ok(kinds.slice(slideCounts[0]).every((kind) => kind === "JPEG"), `the photographs are stored as ${kinds.slice(slideCounts[0]).join(", ")}`);
      assert.match(outcome.text, new RegExp(`Slides made\\s*${slideCounts[0] + slideCounts[1]} slides`), `the result says how many slides were made: ${outcome.text}`);
      return { ...told(result, []), slides: slideCounts, pictures: kinds, archiveMembers: soundArchive(result) };
    },
  },
  {
    id: "html-to-pdf",
    tool: "html-to-pdf",
    title: "HTML to PDF: a saved web page is shown without anything it names being asked for, with the paper that was chosen, and handed to the browser's own print",
    covers: ["a document that is printed by the browser itself", "nothing a document names is fetched", "scripts of a document are not run"],
    async run(ui, kit) {
      await ui.open("/html-to-pdf");
      // The page's scripts run: the button says what it waits for.
      await ui.wait(() => document.querySelector('[data-testid="action-hint"]')?.textContent.trim() === "Choose the HTML file to print.");
      const offered = await ui.evaluate(() => ({
        ways: [...document.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent.trim()),
        address: document.querySelectorAll('[data-testid="html-tab-url"], [data-testid="html-url"], input[type="url"]').length,
        says: document.querySelector('[data-testid="print-hint"]')?.textContent ?? "",
      }));
      assert.deepEqual(offered.ways, ["HTML file", "Paste code"], "a file or pasted code - no web address");
      assert.equal(offered.address, 0, "the page has no field for a web address");
      assert.match(offered.says, /opens the print dialog of your browser\. Choose Save as PDF as the printer there/);

      // A web page as somebody saved it, with everything a page can ask a browser for.
      const folder = kit.folder("html-to-pdf");
      const file = path.join(folder, `${kit.secrets.htmlName}.html`);
      writeFileSync(file, savedWebPage(kit.secrets, kit.elsewhere ?? "http://127.0.0.1:9"));
      await ui.upload([file], '[data-testid="html-file-input"]');
      const frameShows = (id) => ui.wait((wanted) => Boolean(document.querySelector('[data-testid="html-frame"]')?.contentDocument?.getElementById(wanted)), id);
      await frameShows("heading");
      const rulesHold = (text) => ui.wait((wanted) => (document.querySelector('[data-testid="html-frame"]')?.contentDocument?.querySelector('style[data-paperloom="print"]')?.textContent ?? "").includes(wanted), text);
      await rulesHold("210mm 297mm");

      const shown = await ui.evaluate(() => {
        const frame = document.querySelector('[data-testid="html-frame"]');
        const inner = frame.contentDocument;
        const rules = inner.querySelector('style[data-paperloom="print"]');
        const first = inner.head.firstElementChild;
        return {
          rights: frame.getAttribute("sandbox"),
          reachable: !frame.hasAttribute("inert"),
          policyFirst: first?.getAttribute("http-equiv") === "Content-Security-Policy" ? first.getAttribute("content") : null,
          title: inner.title,
          heading: inner.getElementById("heading")?.textContent ?? null,
          line: inner.getElementById("line")?.textContent ?? null,
          writtenByAScript: Boolean(inner.getElementById("written")),
          ranOnLoad: inner.body.dataset.ran ?? null,
          taken: ["script", "iframe", "link", "base", "meta[http-equiv=refresh]"].filter((selector) => inner.querySelector(selector) !== null),
          handler: inner.body.getAttribute("onload"),
          inside: { written: (inner.getElementById("inside")?.getAttribute("src") ?? "").startsWith("data:image/png"), pixels: inner.getElementById("inside")?.naturalWidth ?? 0 },
          beside: inner.getElementById("beside")?.getAttribute("src") ?? null,
          elsewhere: inner.getElementById("elsewhere")?.getAttribute("src") ?? null,
          link: inner.getElementById("link")?.getAttribute("href") ?? null,
          form: inner.querySelector("form")?.getAttribute("action") ?? null,
          field: inner.querySelector("form input")?.value ?? null,
          styles: [...inner.querySelectorAll("style")].map((style) => style.textContent).join("\n"),
          rules: rules?.textContent ?? "",
          rulesLast: inner.body.lastElementChild === rules,
          leftOut: [...document.querySelectorAll('[data-testid="html-left-out"] li')].map((item) => item.textContent.trim()),
        };
      });
      assert.equal(shown.rights, "allow-same-origin allow-modals", "the frame may be read and printed by its page, and nothing else: no scripts, no forms, no windows");
      assert.equal(shown.reachable, false, "nothing in the frame can be clicked or reached with the keyboard");
      assert.equal(shown.policyFirst, "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:", "the document begins with a policy of its own that lets nothing in from anywhere");
      assert.deepEqual({ title: shown.title, heading: shown.heading, line: shown.line }, { title: kit.secrets.htmlTitle, heading: kit.secrets.htmlTitle, line: kit.secrets.htmlLine }, "the document shows what is written in it");
      assert.deepEqual({ written: shown.writtenByAScript, ran: shown.ranOnLoad, handler: shown.handler }, { written: false, ran: null, handler: null }, "no script of the document ran");
      assert.deepEqual(shown.taken, [], "what would run, lead away or fetch something is not in the frame");
      assert.deepEqual(shown.inside, { written: true, pixels: 2 }, "the picture that is written into the document is shown");
      assert.deepEqual({ beside: shown.beside, elsewhere: shown.elsewhere, form: shown.form }, { beside: null, elsewhere: null, form: null }, "pictures behind an address have no address any more, and the form leads nowhere");
      assert.equal(shown.link, "https://example.org/more", "a link stays a link in the PDF");
      assert.equal(shown.field, "kept as it is", "what a field of a form shows is kept");
      assert.ok(!/@import|background\.png|127\.0\.0\.1|localhost/.test(shown.styles), `the styles still name an address: ${shown.styles.slice(0, 300)}`);
      assert.deepEqual(
        shown.leftOut,
        [
          "Not shown: 2 pictures, 2 style sheets and one picture or font named in the styles that are not part of this file but lie behind an address. Nothing is fetched from anywhere.",
          "Left out: one embedded page, plug-in or media file.",
          "One script was not run: what a script would have written into the page is not there.",
        ],
        "the page says what it left out",
      );
      // The paper of the tool - A4 with small margins, backgrounds printed - comes after the document's own rule (A5), and so wins.
      assert.ok(shown.rulesLast && shown.rules.includes("@page { size: 210mm 297mm; margin: 10mm; }") && shown.rules.includes("print-color-adjust: exact"), `the rules of the tool: ${shown.rules}`);
      assert.ok(shown.styles.indexOf("size: A5") >= 0 && shown.styles.indexOf("size: A5") < shown.styles.indexOf("size: 210mm 297mm"), "the document's own paper stands before the tool's");

      // What this browser's print engine makes of that document, backgrounds left to the document.
      const firstDocument = await ui.evaluate(() => document.querySelector('[data-testid="html-frame"]').getAttribute("srcdoc"));
      const firstPrint = await ui.printed(firstDocument, path.join(folder, "printed-a4.pdf"));

      // Another paper, turned, with wide margins and without backgrounds.
      await ui.select(await ui.field("Page size"), "letter");
      await ui.choose("Landscape");
      await ui.choose("Big");
      await ui.toggle("Print background colours and images", false);
      // The frame is written anew after every choice, and shows the last one a moment after it was made.
      const chosen = "@page { size: 279.4mm 215.9mm; margin: 20mm; }";
      await ui.wait((wanted) => document.querySelector('[data-testid="html-frame"]')?.contentDocument?.querySelector('style[data-paperloom="print"]')?.textContent === wanted, chosen, 30_000).catch(() => undefined);
      const rules = await ui.evaluate(() => document.querySelector('[data-testid="html-frame"]').contentDocument.querySelector('style[data-paperloom="print"]').textContent);
      assert.equal(rules, chosen, "the paper that was chosen, and no word about backgrounds");
      const secondDocument = await ui.evaluate(() => document.querySelector('[data-testid="html-frame"]').getAttribute("srcdoc"));
      const secondPrint = await ui.printed(secondDocument, path.join(folder, "printed-letter.pdf"));

      // The button hands the document in the frame - and nothing else of the page - to the browser's own print.
      const press = async () => {
        await frameShows("heading");
        await ui.evaluate(() => {
          const frame = document.querySelector('[data-testid="html-frame"]');
          window.__printed = [];
          frame.contentWindow.print = () => window.__printed.push({ title: frame.contentDocument.title, frame: frame.contentWindow !== window });
        });
        await ui.start();
        await ui.wait(() => Boolean(document.querySelector('[data-testid="html-printed"]')));
        return ui.evaluate(() => ({
          calls: window.__printed,
          says: document.querySelector('[data-testid="html-printed"]').textContent,
          result: document.querySelectorAll('[data-testid="result-panel"], [data-testid="output-link"], [data-testid="progress-panel"]').length,
        }));
      };
      const handed = await press();
      assert.deepEqual(handed.calls, [{ title: kit.secrets.htmlTitle, frame: true }], "the print of the frame was asked for once, with the title of the document");
      assert.match(handed.says, /The print dialog of your browser was opened for this document\. Choose Save as PDF as the printer there/);
      assert.equal(handed.result, 0, "there is no task and no result: the browser writes the PDF where its dialog is told to");

      // Pasted code goes the same way.
      await ui.press('[data-testid="html-tab-code"]');
      await ui.type('[data-testid="html-code"]', `<h1 id="heading">Pasted</h1><p id="line">${kit.secrets.pastedLine}</p><script>document.title = "x"</script>`);
      await ui.wait((wanted) => document.querySelector('[data-testid="html-frame"]')?.contentDocument?.getElementById("line")?.textContent === wanted, kit.secrets.pastedLine);
      await ui.wait(() => document.querySelector('[data-testid="action-hint"]')?.textContent.trim() === "");
      const pasted = await press();
      assert.deepEqual(pasted.calls, [{ title: "document", frame: true }], "pasted code is printed under a name of its own, and its script did not run");

      // The printouts of the engine behind the dialog, where the driver can ask for them.
      let engine = "the driver of this browser cannot ask its print engine for a file";
      if (firstPrint && secondPrint) {
        const a4 = sound({ name: "the printout on A4", path: firstPrint }, "", { colour: { page: 1, rgb: [255, 240, 200] } });
        const letter = sound({ name: "the printout on US Letter", path: secondPrint }, "", { colour: { page: 1, rgb: [255, 240, 200] } });
        assert.ok(Math.abs(a4.sizes[0][0] - 595.3) < 1.5 && Math.abs(a4.sizes[0][1] - 841.9) < 1.5, `asked for US Legal, the document says A5 and the tool A4: the page is ${a4.sizes[0].join(" x ")} points`);
        assert.ok(Math.abs(letter.sizes[0][0] - 792) < 1.5 && Math.abs(letter.sizes[0][1] - 612) < 1.5, `US Letter, turned: the page is ${letter.sizes[0].join(" x ")} points`);
        assert.ok(a4.pages >= 2 && letter.pages > a4.pages, `the document runs over ${a4.pages} pages of A4 and ${letter.pages} of US Letter with wide margins`);
        for (const printout of [a4, letter]) {
          const text = printout.texts.join(" ").replace(/\s+/g, " ");
          assert.ok(text.includes(kit.secrets.htmlTitle) && text.includes(kit.secrets.htmlLine), "the printout holds the text of the document");
          assert.ok(!text.includes("written by a script"), "... and nothing a script would have written");
          // The picture inside the document is printed. Where a picture lay behind an address, a browser
          // may put its own small mark for a missing picture beside the text that stands for it.
          const pictures = printout.pictures[0];
          assert.equal(pictures.filter((picture) => picture.width === 2 && picture.height === 2).length, 1, `the picture inside the document is printed once: ${JSON.stringify(pictures)}`);
          assert.ok(pictures.every((picture) => picture.width <= 24 && picture.height <= 24), `no other picture is printed than a browser's mark for a missing one: ${JSON.stringify(pictures)}`);
          assert.ok(text.includes("beside") && text.includes("elsewhere"), "the words that stand for the missing pictures are printed");
        }
        // The background of the heading: printed because the tool says so, although the engine was asked to leave backgrounds out - and left out when the tool does not say so.
        assert.ok(a4.coloured > 0.005, `with “Print background colours and images”, ${(a4.coloured * 100).toFixed(2)} % of the first page has the colour of the heading's background`);
        assert.equal(letter.coloured, 0, "without it, the background is not printed");
        engine = `A4 ${a4.sizes[0].join(" x ")} pt on ${a4.pages} pages, US Letter turned ${letter.sizes[0].join(" x ")} pt on ${letter.pages} pages; backgrounds follow the choice of the tool`;
      }
      return { outputs: [], printed: true, leftOut: shown.leftOut.length, printEngine: engine };
    },
  },
  {
    id: "sign-pdf-certificate",
    tool: "sign-pdf",
    title: "Sign PDF with a certificate alone: a wrong password is refused in words; with the right one the signature is added to the file as it came",
    covers: ["a digital signature made on the device", "a certificate and its password that stay on the device", "a second file that is used, not worked on"],
    signs: true,
    async run(ui, kit) {
      await openEditor(ui, "sign-pdf", kit.files.report);
      await chooseCertificate(ui, kit.files.certificate);
      await ui.type(await ui.field("Certificate password"), kit.secrets.wrongCertificatePassword);
      await ui.start();
      const refused = await ui.outcome();
      assert.equal(refused.state, "error", `a wrong password gave: ${refused.text}`);
      assert.ok(refused.text.includes(`The certificate could not be opened: the password for “${path.basename(kit.files.certificate)}” is not correct.`), refused.text);

      // The certificate is still chosen, and the field still holds what was typed: only the password is typed again.
      // (The options were drawn anew when the task ended, so the field is looked up again.)
      assert.ok((await ui.text("aside")).includes(path.basename(kit.files.certificate)), "the certificate is still chosen after the refusal");
      await ui.fill(await ui.field("Certificate password"), kit.secrets.certificatePassword);
      await runAfterARefusal(ui);
      const result = await ui.results(kit.folder("sign-pdf-certificate"));
      assert.equal(result.files.length, 1);
      assert.match(result.files[0].name, /-signed\.pdf$/);
      // Nothing was placed on the pages: the file is the one that came, with the signature added behind it.
      const facts = sound(result.files[0], "", { against: kit.files.report, regions: [[1, 0, 0, 0.02, 0.02]] });
      assert.equal(facts.pages, 3);
      showsOnlyThere(facts, [0], "a signature without a mark");
      const judged = checkSignatures(result.files[0].path, "", kit.files.report);
      assert.equal(judged.startsWithOriginal, true, "the result begins with the bytes of the file that came");
      assert.equal(judged.signatures.length, 1);
      const [signature] = judged.signatures;
      assert.deepEqual({ intact: signature.intact, valid: signature.valid, covers: signature.covers, certifies: signature.certifies }, { intact: true, valid: true, covers: "ENTIRE_FILE", certifies: null }, "pyHanko finds the signature sound, over the whole file");
      assert.equal(signature.signer, kit.secrets.certificateSigner, "the signature is the one of the certificate that was chosen");
      assert.deepEqual(signature.how, { key: "sha256_rsa", checksum: "sha256" });
      assert.match(result.panel, /Digital signature\s*Applied(?! and certified)/, "the result says that a digital signature was applied");
      assert.ok(result.panel.includes("Signed by:") && result.panel.includes(kit.secrets.certificateSigner), "... and by whom");
      return told(result, [facts], { signature: { field: signature.field, key: signature.how.key, covers: signature.covers, addedToTheFileAsItCame: judged.startsWithOriginal } });
    },
  },
  {
    id: "sign-pdf-mark-and-certificate",
    tool: "sign-pdf",
    title: "Sign PDF with a drawn signature and a certificate: the mark is on the page, and the signature certifies the document under the name, reason and place that were typed",
    covers: ["a digital signature made on the device", "a picture that is made in the browser and travels inside the task"],
    signs: true,
    async run(ui, kit) {
      await openEditor(ui, "sign-pdf", kit.files.report);
      await drawSignature(ui, 1);
      await chooseCertificate(ui, kit.files.certificateEc);
      await ui.type(await ui.field("Certificate password"), kit.secrets.certificateEcPassword);
      await ui.type(await ui.field("Signer name"), kit.secrets.signerName);
      await ui.type(await ui.field("Reason"), kit.secrets.reason);
      await ui.type(await ui.field("Location"), kit.secrets.location);
      await ui.toggle("Certify: forbid any further changes", true);
      await ui.run();
      const result = await ui.results(kit.folder("sign-pdf-mark-and-certificate"));
      // The signature is placed 28 % of the page wide, at 58 % from the left and 78 % from the top.
      const facts = sound(result.files[0], "", { against: kit.files.report, regions: [[1, 0.56, 0.76, 0.9, 0.925]] });
      assert.deepEqual(facts.images, [1, 0, 0], "the drawn signature is a picture on the first page");
      showsOnlyThere(facts, [0.004], "sign with a mark");
      const judged = checkSignatures(result.files[0].path, "", kit.files.report);
      assert.equal(judged.startsWithOriginal, false, "with a mark on a page the file is written anew, and then signed");
      assert.equal(judged.signatures.length, 1);
      const [signature] = judged.signatures;
      assert.deepEqual({ intact: signature.intact, valid: signature.valid, covers: signature.covers, certifies: signature.certifies, allowed: signature.allowed }, { intact: true, valid: true, covers: "ENTIRE_FILE", certifies: "NO_CHANGES", allowed: true }, "pyHanko finds a sound signature that certifies the document and allows no change");
      assert.equal(signature.signer, kit.secrets.certificateEcSigner);
      assert.deepEqual({ name: signature.says.name, reason: signature.says.reason, location: signature.says.location }, { name: kit.secrets.signerName, reason: kit.secrets.reason, location: kit.secrets.location }, "the signature says what was typed");
      assert.deepEqual(signature.how, { key: "sha256_ecdsa", checksum: "sha256" });
      // The time is the time of this device.
      const stamped = /^D:(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(signature.says.time ?? "");
      assert.ok(stamped, `the signature names a time: ${signature.says.time}`);
      assert.match(result.panel, /Digital signature\s*Applied and certified/);
      return told(result, [facts], { signature: { field: signature.field, key: signature.how.key, certifies: signature.certifies, time: signature.says.time } });
    },
  },
  {
    id: "sign-pdf-second-signature",
    tool: "sign-pdf",
    title: "Sign PDF on a file that is signed already: a mark on its pages is refused, because it would break the earlier signature; the certificate alone adds a second one, and the first stays valid",
    covers: ["a digital signature made on the device", "an earlier signature that is not broken"],
    signs: true,
    async run(ui, kit) {
      await openEditor(ui, "sign-pdf", kit.files.signedByAnother);
      await chooseCertificate(ui, kit.files.certificate);
      await ui.type(await ui.field("Certificate password"), kit.secrets.certificatePassword);
      // Today's date placed on the page: the file would have to be written anew.
      await ui.tool("date");
      await ui.click(await ui.pagePoint(0.6, 0.9));
      await ui.placed(1);
      await ui.start();
      const refused = await ui.outcome();
      assert.equal(refused.state, "error", `a mark on a signed file gave: ${refused.text}`);
      assert.match(refused.text, /is signed digitally already\. Anything placed on its pages would change the file and make that signature invalid\. To add your digital signature beside it, sign with the certificate alone and place nothing on the pages\./);

      await ui.press('[role="toolbar"] [aria-label="Undo"]');
      await ui.placed(0);
      await runAfterARefusal(ui);
      const result = await ui.results(kit.folder("sign-pdf-second-signature"));
      const facts = sound(result.files[0]);
      const judged = checkSignatures(result.files[0].path, "", kit.files.signedByAnother);
      assert.equal(judged.startsWithOriginal, true, "the result begins with the signed file as it came");
      assert.equal(judged.signatures.length, 2);
      const [earlier, ours] = judged.signatures;
      // The first signature covers what it covered, and what came after it is what a signature may be followed by.
      assert.deepEqual({ intact: earlier.intact, valid: earlier.valid, covers: earlier.covers, changedSince: earlier.changedSince, allowed: earlier.allowed }, { intact: true, valid: true, covers: "ENTIRE_REVISION", changedSince: "FORM_FILLING", allowed: true }, "the earlier signature is still sound");
      assert.equal(earlier.signer, kit.secrets.earlierSigner);
      assert.deepEqual({ intact: ours.intact, valid: ours.valid, covers: ours.covers }, { intact: true, valid: true, covers: "ENTIRE_FILE" }, "the new signature is sound, over the whole file");
      assert.equal(ours.signer, kit.secrets.certificateSigner);
      assert.notEqual(ours.field, earlier.field, "each signature has a field of its own");
      assert.ok(result.panel.includes("The file already carried 1 digital signature. Yours was added after it, and nothing of what was signed before was changed."), `the result does not speak of the earlier signature: ${result.panel}`);
      return told(result, [facts], { signatures: judged.signatures.map((entry) => ({ field: entry.field, covers: entry.covers, sound: entry.intact && entry.valid })) });
    },
  },
  {
    id: "sign-pdf-mark-only",
    tool: "sign-pdf",
    title: "Sign PDF without a certificate: the drawn signature is put on the page, and the result says that this is a visible mark, not a digital signature",
    covers: ["a picture that is made in the browser and travels inside the task"],
    places: true,
    async run(ui, kit) {
      await openEditor(ui, "sign-pdf", kit.files.report);
      // Nothing placed and no certificate: there is nothing to sign with, and the button says so.
      const idle = await ui.evaluate(() => ({ hint: document.querySelector('[data-testid="action-hint"]')?.textContent.trim() ?? "", canRun: [...document.querySelectorAll('[data-testid="action-button"]')].some((button) => button.offsetParent !== null && !button.disabled) }));
      assert.equal(idle.canRun, false, `with nothing placed and no certificate the action is offered (${idle.hint})`);
      await drawSignature(ui, 1);
      await ui.run();
      const result = await ui.results(kit.folder("sign-pdf-mark-only"));
      const facts = sound(result.files[0], "", { against: kit.files.report, regions: [[1, 0.56, 0.76, 0.9, 0.925]] });
      assert.deepEqual(facts.images, [1, 0, 0], "the drawn signature is a picture on the first page");
      showsOnlyThere(facts, [0.004], "a visible mark");
      assert.equal(checkSignatures(result.files[0].path).signatures.length, 0, "the file carries no digital signature");
      assert.ok(result.panel.includes("This is an electronic signature (a visible mark). Add a certificate to also apply a cryptographic digital signature."), `the result does not say what kind of signature this is: ${result.panel}`);
      assert.doesNotMatch(result.panel, /Digital signature\s*Applied/);
      return told(result, [facts], { digitalSignature: false });
    },
  },
  // ------------------------------------------------------------------------- the tool of step 4c of phase 4
  {
    id: "epub-to-pdf",
    tool: "epub-to-pdf",
    title: "EPUB to PDF: a book of two chapters is set on the paper that was chosen, with its headings as bookmarks, by the converter of the Office tools",
    covers: ["the converter for Office documents is fetched by the task that needs it", "an e-book is read on this device and written as a document, which the converter sets on pages"],
    helpers: ["office", "office-fonts"],
    async run(ui, kit) {
      await ui.openTool("epub-to-pdf");
      // The first thing the page says of the tool, in one sentence: what does not work in the PDF of a book.
      assert.equal(await ui.text('[data-testid="tool-notes"] li'), "Links inside the book - from its table of contents to a chapter, from a number to its footnote - are plain text in the PDF, not links.");
      // Before anything is chosen the page says what a task of this tool fetches.
      assert.match(await ui.text('[data-testid="office-download"]'), /The converter that sets the pages of a book - the one Word to PDF uses - is fetched when the first book is converted: about \d+ MB, once/);
      await ui.addFiles([kit.files.book]);
      await ui.select(await ui.field("Page size"), "a4");
      await ui.run();
      const result = await ui.results(kit.folder("epub-to-pdf"));
      assert.equal(result.files.length, 1);
      assert.match(result.files[0].name, /\.pdf$/);
      const facts = sound(result.files[0]);
      // The paper that was chosen, on every page.
      assert.ok(facts.pages >= 2 && facts.sizes.every((size) => size[0] === 595.3 && size[1] === 841.9), `${facts.pages} pages of ${JSON.stringify(facts.sizes[0])}`);
      // A second reader finds the text of both chapters, in their order, and the line that was written into the first.
      const text = facts.texts.join("\n").replace(/\s+/g, " ");
      const places = ["Chapter One", kit.secrets.bookLine, "Chapter Two"].map((words) => text.indexOf(words));
      assert.ok(places.every((place) => place >= 0) && places[0] < places[1] && places[1] < places[2], `the text of the book is not on the pages in its order: ${places.join(", ")}`);
      assert.ok(facts.texts[0].trim().startsWith("Chapter One"), "the first page begins with the first heading");
      assert.ok(text.split("The lighthouse keeper counted the ships each evening.").length - 1 >= 30, "the paragraphs of the first chapter");
      // The headings of the book are the bookmarks of the PDF, and what the book says of itself is what the PDF says of itself.
      assert.equal(facts.outline, 2, "a bookmark for each of the two headings");
      assert.equal(facts.details["/Title"], kit.secrets.bookTitle);
      assert.equal(facts.details["/Author"], kit.secrets.bookAuthor);
      assert.ok(facts.fonts.some((font) => font.includes("LiberationSerif")), `fonts: ${facts.fonts.join(", ")}`);
      // The result says how much was converted, and what became of the headings.
      assert.match(result.panel, /Converted\s*1 book, \d+ pages/);
      assert.ok(result.panel.includes("The bookmarks of the PDF are the 2 headings of the book."), `the result does not say what the bookmarks are: ${result.panel}`);
      return told(result, [facts], { bookmarks: facts.outline });
    },
  },
];

/** The local tools, for the check that each has a scenario. */
export const LOCAL_TOOL_SLUGS = [
  "merge-pdf",
  "split-pdf",
  "remove-pages",
  "extract-pages",
  "organize-pdf",
  "rotate-pdf",
  "add-page-numbers",
  "add-watermark",
  "crop-pdf",
  "repair-pdf",
  "remove-metadata",
  "jpg-to-pdf",
  "png-to-pdf",
  "protect-pdf",
  "unlock-pdf",
  "change-permissions",
  "pdf-to-jpg",
  "pdf-to-png",
  "pdf-to-txt",
  "edit-pdf",
  "add-text",
  "add-images",
  "add-shapes",
  "add-signatures",
  "highlight-text",
  "draw-on-pdf",
  "add-annotations",
  "fill-pdf-forms",
  "flatten-pdf",
  "txt-to-pdf",
  "pdf-to-html",
  "compress-pdf",
  "optimize-pdf",
  "compare-pdf",
  "redact-pdf",
  "word-to-pdf",
  "excel-to-pdf",
  "powerpoint-to-pdf",
  "linearize-pdf",
  "pdf-to-powerpoint",
  "html-to-pdf",
  "sign-pdf",
  "epub-to-pdf",
];

/** A folder for the results of each scenario, below `root`. */
export function resultFolders(root) {
  return (name) => {
    const folder = path.join(root, name);
    mkdirSync(folder, { recursive: true });
    return folder;
  };
}

export { sleep };
