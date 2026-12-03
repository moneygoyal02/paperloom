/**
 * The tools that work on the visitor's device, used the way a visitor uses them: files are added,
 * options are set, the task runs, and what comes out is looked at with qpdf and MuPDF in the test
 * process. There is no server that could look at it - and for these tools there must not be one.
 *
 * Two callers:
 *
 *   tests/ui/smoke.mjs          the build with a server, in Chrome, at three screen sizes;
 *   scripts/verify-desktop.mjs  the static build, in every browser of the desktop verification,
 *                               with files that carry markers and with every request recorded.
 *
 * A scenario only uses the small `Ui` below, which is the same for Puppeteer (Chrome, Edge, Brave,
 * Firefox) and for Playwright (the WebKit build for Windows).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PYTHON = path.join(ROOT, "engine", ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
const SAMPLES = path.join(ROOT, "tests", ".tmp", "samples");

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const MB = 1024 * 1024;

// --------------------------------------------------------------------------- the test process as inspector

function python(parameters, input) {
  const completed = spawnSync(PYTHON, ["-X", "utf8", ...parameters], { cwd: ROOT, encoding: "utf8", input, maxBuffer: 64 * MB });
  if (completed.status !== 0) {
    throw new Error(`python ${parameters[0]} failed: ${(completed.stderr || completed.stdout || "").trim().split("\n").slice(-3).join(" | ")}`);
  }
  return completed.stdout;
}

/** A PDF as qpdf and MuPDF see it: `ok` means that neither found a fault and nothing had to be repaired. */
export function checkPdf(file, password = "") {
  return JSON.parse(python([path.join(HERE, "check_pdf.py"), file, password]));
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
 * The files the scenarios work with (tests/ui/make_local_files.py). With `markers`, every file has
 * a name of its own and carries random strings; the answer lists them all.
 */
export function prepareLocalFiles({ markers = false } = {}) {
  if (!existsSync(path.join(SAMPLES, "report.pdf"))) {
    const made = spawnSync(PYTHON, ["-m", "pytest", "tests/export_samples.py", "-q"], { cwd: path.join(ROOT, "engine"), env: { ...process.env, SAMPLES_DIR: SAMPLES }, encoding: "utf8" });
    if (made.status !== 0) {
      throw new Error(`Could not generate the sample documents:\n${made.stdout}\n${made.stderr}`);
    }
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

/** A result that both readers accept as it is. */
function sound(file, password = "") {
  const facts = checkPdf(file.path, password);
  assert.ok(facts.ok, `${file.name}: ${facts.passwordRequired ? "needs a password" : (facts.error ?? JSON.stringify({ qpdf: facts.problems, repairedByMuPDF: facts.repairedByMuPDF }))}`);
  return facts;
}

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

// --------------------------------------------------------------------------- the scenarios

/**
 * `tool` is the tool a scenario uses; every one of the local tools has at least one scenario
 * that runs it from adding files to reading the result. `covers` names what else it shows.
 * `draws` marks a scenario whose task has to see the pages: it runs in the module that draws
 * them, and must not fetch the core as well; every other task must not fetch that module.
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
      await ui.evaluate(() => localStorage.setItem("paperloom.limit", JSON.stringify({ bytes: 40 * 1024 * 1024, date: new Date().toISOString().slice(0, 10) })));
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
        const meter = await ui.evaluate(() => {
          const element = document.querySelector('[data-testid="device-meter"]');
          return { verdict: element?.getAttribute("data-verdict") ?? null, text: element?.textContent ?? "" };
        });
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
        await ui.evaluate(() => localStorage.removeItem("paperloom.limit")).catch(() => undefined);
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
