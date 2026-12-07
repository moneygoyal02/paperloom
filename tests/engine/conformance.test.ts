/**
 * The WebAssembly build of the engine has to give what the native build gives.
 *
 * Every case of scripts/engine-check-cases.mjs is run through the job code of the browser worker
 * with the WebAssembly files that ship (public/engine), and each result is compared, byte for
 * byte, with what the native engine produced for the same case (tests/engine/reference/manifest.json,
 * committed; `npm run check:reference` makes it again). The native engine in turn passes the
 * existing engine tests.
 *
 * Pictures are the one exception (cases with `pictures`): the native engine rounds some pixels
 * differently, so the expected files are those of the WebAssembly engine at the time the reference
 * was made, and the reference records how far the native pictures are from them.
 *
 * The cases of the tools that convert Office documents (`office`) have no native result: a
 * converter from another author does that work, in a module of its own. What is expected of
 * them is what that module gave when the reference was made, and it has to give it again - here,
 * and in every browser. The same holds for the cases of the tools whose files the worker makes
 * itself (`worker`): Linearize PDF, where qpdf - a helper from other authors - does the work,
 * and PDF to PowerPoint, where the worker puts the pictures of the pages into a presentation.
 *
 * The two helpers from other authors - Tesseract and qpdf - run here as they run in a browser:
 * the same WebAssembly files, read from disk (tests/engine/node-host.ts).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";

import { knownFailure } from "../../src/engine/failures";
import { decodeBase64, mostPixels, runJob, takeInlinePictures } from "../../src/engine/jobs";
import { ocrLanguageNames, ocrLanguages } from "../../src/engine/languages";
import { ENGINE_MANIFEST } from "../../src/engine/generated/manifest";
import { ENGINE_TOOLS, WORKER_TOOLS, engineKindOf, needsPages, usesOfficeModule, type JobRequest, type JobResult } from "../../src/engine/protocol";
import { nodeEngine, PROJECT_ROOT, readCheckManifest, sampleFile, sha256, type CheckCase } from "./node-host";

const manifest = readCheckManifest();
const engine = nodeEngine();

function request(entry: CheckCase, cipher?: "platform" | "engine"): JobRequest {
  return {
    tool: entry.tool,
    files: entry.files.map((file) => sampleFile(file.name, file.password)),
    assets: (entry.assets ?? []).map((asset) => ({ key: asset.key, name: asset.name, blob: sampleFile(asset.name).blob })),
    options: entry.options,
    memoryLimit: 0,
    seed: entry.seed,
    cipher,
    bulkThreshold: manifest.bulkThreshold,
  };
}

async function compare(entry: CheckCase, result: JobResult): Promise<void> {
  const expected = entry.expected;
  assert.deepEqual(
    await Promise.all(result.outputs.map(async (output) => ({ name: output.name, size: output.size, mime: output.mime, sha256: await sha256(output.blob), facts: output.facts }))),
    expected.outputs,
    "the files differ from those of the native engine",
  );
  assert.deepEqual(result.stats, expected.stats);
  assert.deepEqual(result.notes, expected.notes);
  for (const output of result.outputs) {
    assert.equal(output.blob.size, output.size);
  }
}

/** The modules a case fetched: it must end with all it names, and must not have fetched any other. */
function checkModules(entry: CheckCase, loadedBefore: string[]): void {
  if (!entry.modules) {
    return;
  }
  const modules = (names: string[]): string[] => names.filter((name) => !name.startsWith("font:") && !name.startsWith("helper:"));
  const fetched = modules(engine.loaded).filter((name) => !loadedBefore.includes(name));
  assert.deepEqual(
    fetched.filter((name) => !entry.modules?.includes(name)),
    [],
    `the case fetched a module it does not need (it names ${entry.modules.join(", ")})`,
  );
  for (const name of entry.modules) {
    assert.ok(engine.loaded.includes(name), `the case names the module "${name}", which was not fetched`);
  }
}

/** The same for the files of the two helpers from other authors. */
function checkHelpers(entry: CheckCase, loadedBefore: string[]): void {
  if (!entry.helpers) {
    return;
  }
  // The build of Tesseract without SIMD instructions stands for the one with them.
  const named = (name: string): string => (name === "helper:tesseract-plain" ? "tesseract" : name.slice("helper:".length));
  const helpers = (names: string[]): string[] => names.filter((name) => name.startsWith("helper:")).map(named);
  assert.deepEqual(
    helpers(engine.loaded.filter((name) => !loadedBefore.includes(name))).filter((name) => !entry.helpers?.includes(name)),
    [],
    `the case fetched a helper it does not need (it names ${entry.helpers.join(", ") || "none"})`,
  );
  for (const name of entry.helpers) {
    assert.ok(helpers(engine.loaded).includes(name), `the case names the helper "${name}", which was not fetched`);
  }
}

for (const entry of manifest.cases) {
  const promise = entry.fails
    ? `fails with ${entry.fails}`
    : entry.pictures
      ? "gives the pictures of the reference"
      : entry.office
        ? "gives the files of the Office module"
        : entry.worker
          ? "gives the files of the reference"
          : "gives the files of the native engine";
  test(`${entry.id}: ${promise}`, async () => {
    const loadedBefore = [...engine.loaded];
    engine.reports.reset();
    if (entry.fails) {
      let thrown: unknown = null;
      try {
        await runJob(request(entry), engine.host);
      } catch (error) {
        thrown = error;
      }
      const failure = knownFailure(thrown);
      assert.ok(failure, `expected an error of the engine, got ${String(thrown)}`);
      assert.equal(failure.code, entry.expected.error);
      // The words are part of the answer: a visitor reads them.
      assert.equal(failure.message, entry.expected.message);
      assert.equal(engine.reports.outOfMemory, null);
      assert.equal(engine.reports.panic, null);
      checkModules(entry, loadedBefore);
      checkHelpers(entry, loadedBefore);
      return;
    }

    const result = await runJob(request(entry), engine.host);
    await compare(entry, result);
    assert.equal(result.metrics.inputBytes, entry.inputBytes);
    checkModules(entry, loadedBefore);
    checkHelpers(entry, loadedBefore);

    if (entry.tool === "protect-pdf" || entry.tool === "change-permissions") {
      assert.equal(result.metrics.cipher, "platform", "the result of this tool is always protected");
    }
    if (entry.bulk) {
      assert.ok(result.metrics.platformStreams > 0, "no stream was large enough to be left to the platform cipher");
    }
    if (result.metrics.cipher !== "none") {
      // Whatever tool wrote a protected file: the platform's AES (here: Node's) and the engine's
      // own AES have to give the same file.
      assert.equal(result.metrics.cipher, "platform");
      const byEngine = await runJob(request(entry, "engine"), engine.host);
      assert.equal(byEngine.metrics.cipher, "engine");
      assert.equal(byEngine.metrics.platformStreams, 0);
      await compare(entry, byEngine);
    }
  });
}

test("every tool of the local engine has a case that gives files and a case that is refused", () => {
  for (const tool of ENGINE_TOOLS) {
    const cases = manifest.cases.filter((entry) => entry.tool === tool);
    assert.ok(cases.some((entry) => !entry.fails), `${tool} has no case that gives a result`);
    // Pictures become pages whatever the options; every other tool has something it must refuse.
    assert.ok(cases.some((entry) => entry.fails), `${tool} has no case that must fail`);
  }
});

test("the modules that only some jobs need are named by the cases that need them", () => {
  for (const name of ["edit", "render", "sign", "images", "fonts", "brotli", "saslprep"]) {
    assert.ok(manifest.cases.some((entry) => entry.modules?.includes(name)), `no case needs the module "${name}"`);
    assert.ok(engine.loaded.includes(name), `the module "${name}" was never fetched`);
  }
});

test("the helpers from other authors are named by the cases that need them, and fetched by no other", () => {
  for (const name of ["tesseract", "tesseract-eng", "qpdf", "office", "office-fonts"]) {
    assert.ok(manifest.cases.some((entry) => entry.helpers?.includes(name)), `no case needs the helper "${name}"`);
    assert.ok(engine.loaded.some((loaded) => loaded === `helper:${name}` || (name === "tesseract" && loaded === "helper:tesseract-plain")), `the helper "${name}" was never fetched`);
  }
  // Cases that say they need none: one that asks for recognition and has text on every page, and one that optimizes without fast web view.
  assert.ok(manifest.cases.filter((entry) => entry.helpers?.length === 0).length >= 2);
});

test("the cases of the Office tools and of EPUB to PDF are those of the module that is published, and only they fetch it", () => {
  const office = manifest.cases.filter((entry) => entry.office);
  assert.ok(office.length >= 30, `only ${office.length} cases of the Office tools`);
  // The reference says which module gave its files: the one this build ships.
  assert.deepEqual(manifest.officeModule, {
    version: ENGINE_MANIFEST.office.version,
    file: ENGINE_MANIFEST.office.module.file,
    sha256: ENGINE_MANIFEST.office.module.sha256,
    fonts: ENGINE_MANIFEST.office.fonts.file,
  });
  for (const entry of manifest.cases) {
    // EPUB to PDF is one of them: its worker writes a Word document, and the same module sets it on pages.
    const ofTheseTools = usesOfficeModule(entry.tool) || entry.tool === "describe-document";
    assert.equal(entry.office === true, ofTheseTools, `${entry.id}: marked wrongly`);
    if (entry.office) {
      // Every such case says what it fetches: the module with its fonts and the decoder that unpacks them, or nothing at all.
      assert.ok(entry.helpers && entry.modules, `${entry.id} does not say what it fetches`);
      const fetches = entry.helpers.length > 0;
      assert.deepEqual(entry.helpers, fetches ? ["office", "office-fonts"] : [], entry.id);
      assert.deepEqual(entry.modules, fetches ? ["brotli"] : [], entry.id);
      // A question, and a file that is turned away, need no module: only a conversion fetches one.
      assert.equal(fetches, !entry.fails && entry.tool !== "describe-document", entry.id);
    } else {
      assert.ok(!entry.helpers?.some((name) => name.startsWith("office")), `${entry.id} names the Office module`);
    }
  }
});

test("the module that signs is fetched by the cases that bring a certificate, and by no other", () => {
  const signing = manifest.cases.filter((entry) => entry.tool === "sign-pdf");
  assert.ok(signing.length >= 50, `only ${signing.length} cases of Sign PDF`);
  for (const entry of manifest.cases) {
    const certificate = entry.tool === "sign-pdf" && (entry.assets ?? []).some((asset) => asset.key === "certificate");
    if (entry.tool === "sign-pdf") {
      // Every case of the tool says what it fetches, and fetches no helper.
      assert.ok(entry.modules && entry.helpers, `${entry.id} does not say what it fetches`);
      assert.deepEqual(entry.helpers, [], entry.id);
      // With a certificate: the module that signs, which holds the editor and the core. Without
      // one: the editor's module - or nothing at all, where there is nothing to do.
      assert.equal(entry.modules.includes("sign"), certificate, entry.id);
      assert.ok(!entry.modules.includes("core") && !entry.modules.includes("render"), entry.id);
      assert.equal(entry.modules.includes("edit"), !certificate && entry.expected.error !== "NOTHING_TO_DO", entry.id);
    } else {
      assert.ok(!entry.modules?.includes("sign"), `${entry.id} names the module that signs`);
    }
  }
  // What Sign PDF promises is in the reference: a second signature, a file that stays protected, every kind of key.
  const signed = signing.filter((entry) => !entry.fails && entry.modules?.includes("sign"));
  for (const entry of signed) {
    const signature = entry.expected.stats?.digitalSignature as { subject?: string; field?: string } | undefined;
    assert.match(String(signature?.subject), /^Common Name: Paperloom /, entry.id);
    assert.match(String(signature?.field), /^Signature[12]$/, entry.id);
    assert.equal(entry.expected.outputs?.[0].mime, "application/pdf", entry.id);
  }
  for (const entry of signing.filter((candidate) => !candidate.fails && !candidate.modules?.includes("sign"))) {
    assert.equal(entry.expected.stats?.digitalSignature, null, entry.id);
    assert.equal(entry.expected.notes?.[0], "This is an electronic signature (a visible mark). Add a certificate to also apply a cryptographic digital signature.", entry.id);
  }
});

test("the cases of the tools whose files the worker makes itself say so, and name what they fetch", () => {
  const made = manifest.cases.filter((entry) => entry.worker);
  assert.ok(made.length >= 30, `only ${made.length} such cases`);
  // The reference says which helper gave their files: the one this build ships.
  assert.deepEqual(manifest.workerHelpers, { qpdf: { file: ENGINE_MANIFEST.helpers.qpdf.file, sha256: ENGINE_MANIFEST.helpers.qpdf.sha256 } });
  for (const entry of manifest.cases) {
    assert.equal(entry.worker === true, (WORKER_TOOLS as readonly string[]).includes(entry.tool), `${entry.id}: marked wrongly`);
    if (entry.worker) {
      assert.ok(entry.helpers && entry.modules, `${entry.id} does not say what it fetches`);
      assert.ok(!entry.office && !entry.pictures, `${entry.id} is marked as two kinds of case`);
    }
    if (entry.tool === "linearize-pdf") {
      // qpdf and nothing of the engine - and not even qpdf for a task without a file.
      assert.deepEqual(entry.modules, [], entry.id);
      assert.deepEqual(entry.helpers, entry.files.length > 0 ? ["qpdf"] : [], entry.id);
    }
    if (entry.tool === "pdf-to-powerpoint") {
      // The module that draws pages and no helper - and nothing at all for a task without a file.
      assert.deepEqual(entry.modules, entry.files.length > 0 ? ["render"] : [], entry.id);
      assert.deepEqual(entry.helpers, [], entry.id);
    }
  }
});

test("recognition in a language this build has no data for is refused before anything is fetched or read", async () => {
  const fresh = nodeEngine();
  const scan = manifest.cases.find((entry) => !entry.fails && entry.helpers?.includes("tesseract"));
  assert.ok(scan, "the reference has a case that reads scanned pages");
  // "zzz" is no language Tesseract has data for, and never will be.
  await assert.rejects(
    runJob({ ...request(scan), options: { ...scan.options, ocrLanguage: "zzz" } }, fresh.host),
    (error: unknown) => knownFailure(error)?.code === "INVALID_OPTIONS" && (knownFailure(error)?.message ?? "").includes(`reads ${ocrLanguageNames()} in this application`),
  );
  assert.deepEqual(fresh.loaded, [], "no module and no helper was fetched for it");
  // The first language of the build, named, is the language a job gets that names none: the same text.
  const named = await runJob({ ...request(scan), options: { ...scan.options, ocrLanguage: ocrLanguages[0].code } }, engine.host);
  await compare(scan, named);
});

test("the build of Tesseract for browsers without SIMD instructions reads what the other build reads", () => {
  // Every browser of the verification and every version of Node this runs on has those
  // instructions, so nothing else ever starts this file. A process has one reader of scanned
  // pages, and this one already has the other build: the case is read in a process of its own.
  const scans = manifest.cases.filter((entry) => !entry.fails && entry.helpers?.includes("tesseract"));
  assert.ok(scans.length >= 1, "the reference has a case that reads scanned pages");
  for (const entry of scans) {
    const completed = spawnSync(process.execPath, ["--import", "tsx", join(PROJECT_ROOT, "tests", "engine", "plain-reader-scenario.ts"), entry.id], { cwd: PROJECT_ROOT, encoding: "utf8" });
    const line = completed.stdout.trim().split("\n").pop() ?? "";
    assert.ok(line.startsWith("{"), `reading "${entry.id}" with that build printed no result: ${completed.stdout}\n${completed.stderr}`);
    const read = JSON.parse(line) as { outputs: unknown; stats: unknown; helpers: string[] };
    assert.deepEqual(read.outputs, entry.expected.outputs, "the text differs from what the build with SIMD instructions reads");
    assert.deepEqual(read.stats, entry.expected.stats);
    assert.deepEqual(read.helpers, ["helper:tesseract-plain", "helper:tesseract-eng"], "the build without SIMD instructions was started, and not the other");
  }
});

test("the pictures of the native engine show what the expected ones show", () => {
  const cases = manifest.cases.filter((entry) => entry.pictures);
  assert.ok(cases.length >= 30, `only ${cases.length} cases give pictures`);
  /** The tools whose cases may say of themselves that their files hold pictures the engine made (scripts/engine-check-cases.mjs). */
  const mayHoldPictures = ["compress-pdf", "optimize-pdf", "compare-pdf", "redact-pdf", "edit-pdf", "pdf-to-html", "pdf-to-txt"];
  for (const entry of manifest.cases) {
    // The pictures of pages - as files of their own, or as the pages of a PDF that was flattened to pictures.
    const makesPictures = !entry.fails && (entry.tool === "pdf-to-jpg" || entry.tool === "pdf-to-png" || (entry.tool === "flatten-pdf" && entry.options.rasterize === true));
    if (makesPictures) {
      assert.equal(entry.pictures, true, `${entry.id}: its files are pictures, and it does not say so`);
    } else if (entry.pictures) {
      assert.ok(!entry.fails && mayHoldPictures.includes(entry.tool), `${entry.id}: marked wrongly`);
    }
  }
  let identical = 0;
  let files = 0;
  for (const entry of cases) {
    const expected = entry.expected.outputs ?? [];
    const native = entry.expected.native ?? [];
    assert.equal(native.length, expected.length, `${entry.id}: the native engine gave another number of files`);
    for (const [index, file] of native.entries()) {
      files += 1;
      if (file.sha256 === expected[index].sha256) {
        identical += 1;
        assert.equal(file.largestDifference, 0);
        continue;
      }
      if (expected[index].mime === "image/png") {
        // PNG keeps the pixels as they were drawn.
        assert.ok(file.largestDifference <= 3, `${entry.id}: a pixel of file ${index + 1} differs by ${file.largestDifference} of 255`);
      } else {
        // JPEG spreads a difference of one level over the neighbours of a pixel. (The pages of a
        // PDF that was flattened to pictures are JPEG files inside it; a PDF that holds pictures
        // the engine made is compared as a reader draws its pages.)
        assert.ok(file.meanDifference <= 0.5, `${entry.id}: file ${index + 1} differs by ${file.meanDifference} of 255 on average`);
      }
    }
  }
  // Pages of plain text and line art mostly come out the same to the byte.
  assert.ok(identical >= files / 4, `only ${identical} of ${files} pictures are those of the native engine byte for byte`);
});

test("a job that has to see the pages is refused by the core and done by the module that draws", async () => {
  const onlyCore = { ...engine.host, engine: () => engine.host.engine("core") };
  // The core knows how to crop, but not by looking; the tools of the other module it does not know at all.
  const refusals = { "crop-white-margins": "UNSUPPORTED_ON_DEVICE", "jpg-every-page": "INVALID_OPTIONS", "txt-as-it-stands-on-the-page": "INVALID_OPTIONS" };
  for (const [id, code] of Object.entries(refusals)) {
    const entry = manifest.cases.find((candidate) => candidate.id === id) as CheckCase;
    let thrown: unknown = null;
    try {
      await runJob(request(entry), onlyCore);
    } catch (error) {
      thrown = error;
    }
    assert.equal(knownFailure(thrown)?.code, code, `${id}: the core answered ${JSON.stringify(thrown)}`);
    await compare(entry, await runJob(request(entry), engine.host));
  }
});

test("the tools that put something on pages are in a module of their own, and their jobs that see pages in the one that draws", async () => {
  const only = (kind: "core" | "edit") => ({ ...engine.host, engine: () => engine.host.engine(kind) });
  const refused = async (id: string, kind: "core" | "edit"): Promise<string | undefined> => {
    const entry = manifest.cases.find((candidate) => candidate.id === id) as CheckCase;
    let thrown: unknown = null;
    try {
      await runJob(request(entry), only(kind));
    } catch (error) {
      thrown = error;
    }
    return knownFailure(thrown)?.code;
  };
  // The core does not know these tools at all.
  for (const id of ["edit-text-shapes-and-a-drawing", "fill-every-field", "flatten-annotations", "fields-of-a-form"]) {
    const entry = manifest.cases.find((candidate) => candidate.id === id) as CheckCase;
    assert.equal(engineKindOf(entry.tool, entry.options), "edit", id);
    if (entry.tool !== "form-fields") {
      assert.equal(await refused(id, "core"), "INVALID_OPTIONS", id);
    }
    await compare(entry, await runJob(request(entry), engine.host));
  }
  // Their own module knows them, but cannot read or draw a page: such a job belongs to the module that can.
  for (const id of ["highlight-every-occurrence", "remarks-with-marks-on-the-text", "flatten-to-pictures"]) {
    const entry = manifest.cases.find((candidate) => candidate.id === id) as CheckCase;
    assert.equal(engineKindOf(entry.tool, entry.options), "render", id);
    assert.equal(await refused(id, "edit"), "UNSUPPORTED_ON_DEVICE", id);
    await compare(entry, await runJob(request(entry), engine.host));
  }
  // Every job of these tools that the reference holds is sent to a module that does it.
  for (const entry of manifest.cases) {
    const kind = engineKindOf(entry.tool, entry.options);
    if (kind === "edit") {
      assert.equal(needsPages(entry.tool, entry.options), false, entry.id);
    }
  }
});

test("a picture that comes inside a job is taken out of it and handed in beside it", () => {
  const signature = "data:image/png;base64,SGVsbG8=";
  const image = (more: Record<string, unknown>): Record<string, unknown> => ({ type: "image", page: 1, ...more });
  const { options, pictures } = takeInlinePictures({
    author: "kept",
    elements: [
      image({ dataUrl: signature }),
      image({ asset: "inline-1" }),
      image({ dataUrl: signature }),
      image({ dataUrl: "data:image/jpeg;base64,AAAAA" }),
      image({ dataUrl: "data:text/plain;base64,SGVsbG8=" }),
      { type: "text", dataUrl: signature },
    ],
  });
  // The first name is in use already; the same picture is taken once.
  assert.deepEqual(
    pictures.map((picture) => picture.key),
    ["inline-2", "inline-3"],
  );
  assert.equal(new TextDecoder().decode(pictures[0].bytes as Uint8Array), "Hello");
  assert.equal(pictures[1].bytes, null);
  assert.equal(pictures[1].failure?.message, "An image element contains invalid image data.");
  const elements = options.elements as Array<Record<string, unknown>>;
  assert.deepEqual(
    elements.map((element) => element.asset),
    ["inline-2", "inline-1", "inline-2", "inline-3", undefined, undefined],
  );
  // What is not a picture stays where it is, for the tool to answer; so does everything else of the job.
  assert.equal(elements[4].dataUrl, "data:text/plain;base64,SGVsbG8=");
  assert.equal(elements[0].dataUrl, undefined);
  assert.equal(options.author, "kept");
  // A job without such pictures is passed on as it is.
  const plain = { elements: [image({ asset: "a" })] };
  assert.equal(takeInlinePictures(plain).options, plain);

  // Written out as text the way the native program reads it (local-engine/crates/edit/src/inline.rs).
  const read = (text: string): string | null => {
    const bytes = decodeBase64(text);
    return bytes ? new TextDecoder("latin1").decode(bytes) : null;
  };
  assert.equal(read("SGVsbG8="), "Hello");
  assert.equal(read("SGVsbG8"), "Hello", "the padding may be missing");
  assert.equal(read("SGVs\nbG8h"), "Hello!");
  assert.equal(read("AAAA"), "\0\0\0");
  assert.equal(read("+/8="), "\u00fb\u00ff");
  assert.equal(read(""), "");
  assert.equal(read("SGVsb"), null);
  const large = `data:image/png;base64,${"A".repeat(Math.floor((8 * 1024 * 1024 * 4) / 3) + 20)}`;
  assert.equal(takeInlinePictures({ elements: [image({ dataUrl: large })] }).pictures[0].failure?.code, "LIMIT_EXCEEDED");
});

test("text in five fonts gets all five: a job is asked which font it wants until it wants none", async () => {
  // One line in each of the four styles of a face, in Cyrillic, and one in Chinese: four files of
  // Noto Sans and the fallback font. The worker used to ask four times, which page numbers and
  // watermarks never exceeded; the fifth file would not have been fetched.
  const lines = [
    { text: "Обычный", bold: false, italic: false },
    { text: "Жирный", bold: true, italic: false },
    { text: "Курсив", bold: false, italic: true },
    { text: "Жирный курсив", bold: true, italic: true },
    { text: "確認済み", bold: false, italic: false },
  ];
  const asked: string[] = [];
  const host = {
    ...engine.host,
    fontFile: async (name: string) => {
      asked.push(name);
      return engine.host.fontFile(name);
    },
  };
  const result = await runJob(
    {
      tool: "add-text",
      files: [sampleFile("report.pdf")],
      options: { elements: lines.map((line, index) => ({ type: "text", page: 1, x: 0.1, y: 0.3 + index * 0.05, fontSize: 14, ...line })) },
      memoryLimit: 0,
      seed: "check:five-fonts",
    },
    host,
  );
  assert.deepEqual([...asked].sort(), ["DroidSansFallback", "NotoSans-Bold", "NotoSans-BoldItalic", "NotoSans-Italic", "NotoSans-Regular"]);
  assert.equal(result.stats.applied, lines.length);
  // A character that no font was fetched for would be left out, and the result would say so.
  assert.deepEqual(result.notes, []);
});

test("a picture with more pixels than the device can unpack is refused before it is unpacked", async () => {
  // A device is given a budget; a picture that is not a JPEG may have one pixel for every eight bytes of it.
  assert.equal(mostPixels(0), 0, "a job without a limit leaves the limit of the decoders alone");
  assert.equal(mostPixels(256 * 1024 * 1024), 33_554_432);
  assert.equal(mostPixels(1024 * 1024 * 1024), 134_217_728);
  const refused = async (job: JobRequest): Promise<{ code?: string; message?: string }> => {
    try {
      await runJob(job, engine.host);
      return {};
    } catch (thrown) {
      const failure = knownFailure(thrown);
      return { code: failure?.code, message: failure?.message };
    }
  };
  // logo.png is 500 x 500 pixels. With 3 MB a picture may have 393,216 pixels; with 1.5 MB, 196,608.
  const placed = manifest.cases.find((candidate) => candidate.id === "images-of-four-kinds") as CheckCase;
  const onAPage: JobRequest = { ...request(placed), assets: [{ key: "logo", name: "logo.png", blob: sampleFile("logo.png").blob }], options: { elements: [{ type: "image", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.2, asset: "logo" }] } };
  assert.deepEqual(await refused({ ...onAPage, memoryLimit: 3 * 1024 * 1024 }), {}, "a picture within the limit is placed");
  assert.deepEqual(await refused({ ...onAPage, memoryLimit: 1.5 * 1024 * 1024 }), { code: "LIMIT_EXCEEDED", message: "“logo.png” has too many pixels to convert safely." });
  // The same for a watermark, and for a picture that is the file of the task.
  const watermark = manifest.cases.find((candidate) => candidate.id === "watermark-picture") as CheckCase;
  assert.equal((await refused({ ...request(watermark), memoryLimit: 1.5 * 1024 * 1024 })).code, "LIMIT_EXCEEDED");
  const converted: JobRequest = { tool: "png-to-pdf", files: [sampleFile("logo.png")], options: {}, memoryLimit: 1.5 * 1024 * 1024, seed: "pixels" };
  assert.deepEqual(await refused(converted), { code: "LIMIT_EXCEEDED", message: "“logo.png” has too many pixels to convert safely." });
  assert.deepEqual(await refused({ ...converted, memoryLimit: 0 }), {});
  // A JPEG is never unpacked, so its pixels do not count: 1200 x 800 of them go in with the same limit.
  const photograph: JobRequest = { ...onAPage, assets: [{ key: "logo", name: "landscape.jpg", blob: sampleFile("landscape.jpg").blob }], memoryLimit: 1.5 * 1024 * 1024 };
  assert.deepEqual(await refused(photograph), {});
  // The engine is as usable as before.
  await compare(placed, await runJob(request(placed), engine.host));
});

test("a sheet with more pixels than the engine draws is drawn smaller, and the result says so", async () => {
  // One empty sheet of A0, written here: at 300 dots per inch it would have 139 million pixels.
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 2384 3370] >>"];
  let file = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = file.length;
    file += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const table = file.length;
  file += `xref\n0 4\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  const sheet = { blob: new Blob([file]), name: "poster.pdf" };
  const result = await runJob({ tool: "pdf-to-jpg", files: [sheet], options: { quality: "high" }, memoryLimit: 0, seed: "sheet" }, engine.host);
  assert.equal(result.outputs.length, 1);
  const { width, height } = result.outputs[0].facts as { width: number; height: number };
  assert.ok(width * height <= 40_040_000 && width * height > 39_600_000, `${width} x ${height}`);
  assert.deepEqual(result.notes, ["Page 1 of “poster.pdf” is very large and was drawn at 161 dpi instead of 300."]);
  // With a limit that leaves no room for its 160 MB of pixels, the answer comes before anything is drawn.
  let thrown: unknown = null;
  try {
    await runJob({ tool: "pdf-to-jpg", files: [sheet], options: { quality: "high" }, memoryLimit: 100 * 1024 * 1024, seed: "sheet" }, engine.host);
  } catch (error) {
    thrown = error;
  }
  assert.equal(knownFailure(thrown)?.code, "TOO_LARGE_FOR_DEVICE", JSON.stringify(thrown));
});

test("the engine reports its progress and ends at 1", async () => {
  engine.progress.length = 0;
  const entry = manifest.cases.find((candidate) => candidate.id === "merge-bookmarks") as CheckCase;
  await runJob(request(entry), engine.host);
  const fractions = engine.progress.map((step) => step.fraction);
  assert.ok(fractions.length >= 3);
  assert.deepEqual(
    fractions,
    [...fractions].sort((a, b) => a - b),
  );
  assert.equal(fractions.at(-1), 1);
});

test("a job that fails leaves the engine usable and takes no memory with it", async () => {
  const { bindings } = await engine.host.engine("core");
  const entry = manifest.cases.find((candidate) => candidate.id === "merge-wrong-password") as CheckCase;
  const before = bindings.memoryUsed();
  for (let round = 0; round < 20; round += 1) {
    await assert.rejects(runJob(request(entry), engine.host));
  }
  assert.ok(bindings.memoryUsed() - before < 4096, `memory in use grew by ${bindings.memoryUsed() - before} bytes over 20 failed jobs`);
  const good = manifest.cases.find((candidate) => candidate.id === "merge-two") as CheckCase;
  await compare(good, await runJob(request(good), engine.host));
});

test("results do not stay in the engine's memory", async () => {
  const { bindings } = await engine.host.engine("core");
  const entry = manifest.cases.find((candidate) => candidate.id === "merge-pictures") as CheckCase;
  const before = bindings.memoryUsed();
  const result = await runJob(request(entry), engine.host);
  assert.ok(result.outputs[0].size > 5_000_000);
  assert.ok(bindings.memoryUsed() - before < 65_536, `${bindings.memoryUsed() - before} bytes are still held after the job`);
});

test("the module that draws pages gives back what a job used", async () => {
  const { bindings } = await engine.host.engine("render");
  const entry = manifest.cases.find((candidate) => candidate.id === "png-pictures-of-every-kind") as CheckCase;
  await runJob(request(entry), engine.host);
  const before = bindings.memoryUsed();
  for (let round = 0; round < 3; round += 1) {
    await compare(entry, await runJob(request(entry), engine.host));
  }
  assert.ok(bindings.memoryUsed() - before < 65_536, `${bindings.memoryUsed() - before} bytes more are held after three more jobs`);
});

test("pictures stored without compression come out compressed, and no larger than today's engine makes them", async () => {
  // scanned.pdf holds three page pictures as raw pixels: 11.6 MB that compress to a few kilobytes.
  const scan = manifest.samples.find((sample) => sample.name === "scanned.pdf");
  assert.ok(scan && scan.bytes > 11_000_000);
  const protectedScan = manifest.cases.find((candidate) => candidate.id === "protect-uncompressed-scan") as CheckCase;
  const size = protectedScan.expected.outputs?.[0].size ?? 0;
  // The engine of the server of the first version (MuPDF) wrote 73,777 bytes for this file (measured on 2 December 2026).
  assert.ok(size > 10_000 && size < 80_000, `the protected scan has ${size} bytes`);
  const merged = manifest.cases.find((candidate) => candidate.id === "merge-pictures") as CheckCase;
  const photos = manifest.samples.find((sample) => sample.name === "photos.pdf");
  // The photos are JPEG and stay as they are; the scan shrinks.
  const mergedSize = merged.expected.outputs?.[0].size ?? 0;
  assert.ok(mergedSize > (photos?.bytes ?? 0) && mergedSize < (photos?.bytes ?? 0) + 100_000, `the merged file has ${mergedSize} bytes`);
});
