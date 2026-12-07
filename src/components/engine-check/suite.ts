/**
 * The engine check: what the foundation of the local engine has to show in a real browser before
 * the tools are built on it (docs/09-phase-2-plan.md, section 9).
 *
 * It runs the engine through the same client and worker pool the tools will use and records:
 * that nothing is fetched before it is needed; that every case gives, byte for byte, the file the
 * native engine gives; how the pool behaves when a task is cancelled, fails or waits; what the
 * engine needs in memory and what happens at its limit; that the ways out of the page are closed;
 * and what is left behind in the browser.
 *
 * Nothing here is sent anywhere. The report stays in the page until someone saves it.
 */
import { EngineClient } from "@/engine/client";
import { ENGINE_MANIFEST, type EngineHelperName } from "@/engine/generated/manifest";
import { ocrLanguages } from "@/engine/languages";
import {
  applyLearnedLimit,
  assess,
  classifyDevice,
  estimatePeakBytes,
  forgetLearnedLimit,
  LEARNED_LIMIT_KEY,
  noteTaskStart,
  readDeviceHints,
  readLearnedLimit,
  takeInterruptedTask,
  TASK_NOTE_KEY,
  type DeviceProfile,
  type JobFacts,
} from "@/engine/limits";
import { EngineError, LOCAL_CODES, type EngineModule, type EngineTool, type JobAsset, type JobFile, type JobResult } from "@/engine/protocol";

import { syntheticPdf } from "./big-file";
import { sha256, sha256Plain } from "./sha256";
import type { CheckCase, CheckEntry, CheckManifest, CheckReport, CheckSection, CheckStatus } from "./types";

/**
 * Whether this is the built site (`npm run build`): plain files, with the policy and the
 * lock-down written into every page. The development server (`npm run dev`) serves the same
 * pages without the lock-down and under a wider policy - hot reload needs both -, so what this
 * check says about the page's policy and lock-down only counts on the built site.
 */
export const BUILT_SITE = process.env.NODE_ENV === "production";

const MB = 1024 * 1024;

export interface SuiteSettings {
  /** An address on another origin that the probes try to reach. The verification script listens there; nothing may arrive. */
  sink: string;
  /** Include the jobs that need several hundred megabytes. */
  heavy: boolean;
  /** Run only these sections. */
  only: string[] | null;
  onUpdate: (report: CheckReport) => void;
}

export const SECTIONS: Array<{ id: string; title: string; optional?: boolean }> = [
  { id: "environment", title: "This browser and device" },
  { id: "loading", title: "Nothing is fetched before it is needed" },
  { id: "results", title: "The same files as the native engine" },
  { id: "cipher", title: "Encryption: the browser's own AES and the engine's" },
  { id: "pool", title: "Workers: responsiveness, cancelling, failures, waiting" },
  { id: "memory", title: "Memory: what jobs need, and what happens at the limit" },
  { id: "network", title: "The ways out of the page are closed" },
  { id: "download", title: "Results: several files as one archive" },
  { id: "storage", title: "What is left behind in the browser" },
  // These three change or endanger the page and are run one at a time, on request.
  { id: "ramp", title: "Memory taken until the browser refuses", optional: true },
  { id: "interrupt", title: "A task that ends with the page (step 1: start it)", optional: true },
  { id: "interrupted", title: "A task that ended with the page (step 2: after the reload)", optional: true },
];

/** What the check page keeps for whoever drives it: the report, and the files of the download section. */
export interface CheckOutcome {
  report: CheckReport;
  files: Record<string, Blob>;
}

class Recorder {
  readonly checks: CheckEntry[] = [];

  add(name: string, status: CheckStatus, detail?: string, value?: unknown): void {
    this.checks.push({ name, status, ...(detail === undefined ? {} : { detail }), ...(value === undefined ? {} : { value }) });
  }

  /** A condition that has to hold. */
  expect(name: string, condition: boolean, detail?: string, value?: unknown): boolean {
    this.add(name, condition ? "pass" : "fail", condition ? undefined : detail, value);
    return condition;
  }

  /** A measurement or an observation. */
  note(name: string, value: unknown, detail?: string): void {
    this.add(name, "info", detail, value);
  }

  skip(name: string, why: string): void {
    this.add(name, "skipped", why);
  }
}

function describe(error: unknown): string {
  if (error instanceof EngineError) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function codeOf(error: unknown): string {
  return error instanceof EngineError ? error.code : `not an engine error (${describe(error)})`;
}

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return null;
  } catch (error) {
    return error;
  }
}

function withTimeout<Value>(promise: Promise<Value>, milliseconds: number, what: string): Promise<Value> {
  return new Promise<Value>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} did not finish within ${Math.round(milliseconds / 1000)} s`)), milliseconds);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

const sleep = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));
const megabytes = (bytes: number): number => Math.round((bytes / 1_000_000) * 10) / 10;

// --------------------------------------------------------------------------- the sample files

class Samples {
  private readonly blobs = new Map<string, Blob>();

  constructor(readonly manifest: CheckManifest) {}

  static async load(): Promise<Samples> {
    const response = await fetch("/check-samples/manifest.json", { cache: "no-store" });
    if (!response.ok) {
      throw new Error("The sample files of the engine check are not part of this build (run `npm run check:prepare`).");
    }
    return new Samples((await response.json()) as CheckManifest);
  }

  async blob(name: string): Promise<Blob> {
    let blob = this.blobs.get(name);
    if (!blob) {
      const response = await fetch(`/check-samples/files/${encodeURIComponent(name)}`);
      if (!response.ok) {
        throw new Error(`The sample file ${name} could not be fetched (${response.status}).`);
      }
      // A File, as the browser hands over a file a visitor chose.
      blob = new File([await response.blob()], name);
      this.blobs.set(name, blob);
    }
    return blob;
  }

  async files(entries: Array<{ name: string; password?: string }>): Promise<JobFile[]> {
    return Promise.all(entries.map(async (entry) => ({ blob: await this.blob(entry.name), name: entry.name, password: entry.password })));
  }

  /** The files a case uses without working on them: the picture of a watermark. */
  async assets(entries: Array<{ key: string; name: string }> = []): Promise<JobAsset[]> {
    return Promise.all(entries.map(async (entry) => ({ key: entry.key, name: entry.name, blob: await this.blob(entry.name) })));
  }

  async repeated(name: string, count: number): Promise<JobFile[]> {
    const blob = await this.blob(name);
    return Array.from({ length: count }, () => ({ blob, name }));
  }

  find(id: string): CheckCase {
    const entry = this.manifest.cases.find((candidate) => candidate.id === id);
    if (!entry) {
      throw new Error(`The check has no case called ${id}.`);
    }
    return entry;
  }
}

/** Compare a result with what the native engine made of the same case. Returns what differs. */
async function differences(entry: CheckCase, result: JobResult): Promise<string[]> {
  const expected = entry.expected;
  const problems: string[] = [];
  const outputs = expected.outputs ?? [];
  if (result.outputs.length !== outputs.length) {
    problems.push(`${result.outputs.length} files instead of ${outputs.length}`);
  }
  for (let index = 0; index < Math.min(result.outputs.length, outputs.length); index += 1) {
    const got = result.outputs[index];
    const want = outputs[index];
    if (got.name !== want.name) {
      problems.push(`file ${index + 1} is called ${got.name} instead of ${want.name}`);
    }
    if (got.blob.size !== want.size) {
      problems.push(`${got.name} has ${got.blob.size} bytes instead of ${want.size}`);
    } else if ((await sha256(got.blob)) !== want.sha256) {
      problems.push(`${got.name} has the right size but different content`);
    }
    if (JSON.stringify(got.facts) !== JSON.stringify(want.facts)) {
      problems.push(`${got.name}: ${JSON.stringify(got.facts)} instead of ${JSON.stringify(want.facts)}`);
    }
  }
  if (JSON.stringify(result.stats) !== JSON.stringify(expected.stats)) {
    problems.push(`statistics ${JSON.stringify(result.stats)} instead of ${JSON.stringify(expected.stats)}`);
  }
  if (JSON.stringify(result.notes) !== JSON.stringify(expected.notes)) {
    problems.push(`notes ${JSON.stringify(result.notes)} instead of ${JSON.stringify(expected.notes)}`);
  }
  return problems;
}

// --------------------------------------------------------------------------- the sections

interface Context {
  settings: SuiteSettings;
  samples: Samples;
  profile: DeviceProfile;
  /** The client the tools would use on this device. */
  client: EngineClient;
  files: Record<string, Blob>;
  /** Violations of the Content-Security-Policy seen by the page since the check started. */
  violations: Array<{ directive: string; blocked: string }>;
  /** The cases whose result came out protected, as the section of the results saw them. */
  protectedCases: Set<string>;
}

type SectionRun = (context: Context, record: Recorder) => Promise<void>;

async function runCase(context: Context, client: EngineClient, entry: CheckCase, cipher?: "platform" | "engine"): Promise<JobResult> {
  const files = await context.samples.files(entry.files);
  const assets = await context.samples.assets(entry.assets);
  return withTimeout(
    client.run(entry.tool, files, entry.options, { assets, seed: entry.seed, cipher, bulkThreshold: context.samples.manifest.bulkThreshold, accepted: true }).done,
    120_000,
    entry.id,
  );
}

const MODULE_NAMES = Object.keys(ENGINE_MANIFEST.modules) as EngineModule[];
const FONT_FILES: string[] = Object.values(ENGINE_MANIFEST.fonts).map((font) => font.file);
const moduleFile = (name: EngineModule): string => ENGINE_MANIFEST.modules[name].file;

/** The modules among the files a job fetched, by name. */
function modulesAmong(files: string[]): EngineModule[] {
  return MODULE_NAMES.filter((name) => files.includes(moduleFile(name)));
}

/**
 * A case that names its modules has to end with all of them there and must not have fetched any
 * other: a JPEG does not bring in the picture decoders, plain text no font, a file without Brotli
 * streams no Brotli decoder, a plain password no password preparation.
 */
function moduleProblems(entry: CheckCase, result: JobResult): string[] {
  if (!entry.modules) {
    return [];
  }
  const problems: string[] = [];
  const needless = modulesAmong(result.metrics.modulesLoaded).filter((name) => !entry.modules?.includes(name));
  if (needless.length) {
    problems.push(`fetched without need: ${needless.join(", ")}`);
  }
  const missing = entry.modules.filter((name) => !result.metrics.modules.includes(moduleFile(name as EngineModule)));
  if (missing.length) {
    problems.push(`ended without the module ${missing.join(", ")}`);
  }
  return problems;
}

const HELPER_NAMES = Object.keys(ENGINE_MANIFEST.helpers) as EngineHelperName[];
const helperFile = (name: EngineHelperName): string => ENGINE_MANIFEST.helpers[name].file;

/**
 * The files of the two helpers from other authors among the files a job fetched, by name. A
 * browser fetches one of the two builds of Tesseract - the one without SIMD instructions only
 * where it cannot run the other -, so the plain build stands for "tesseract" here.
 */
function helpersAmong(files: string[]): string[] {
  return [...new Set([...HELPER_NAMES.filter((name) => files.includes(helperFile(name))).map((name) => (name === "tesseract-plain" ? "tesseract" : name)), ...files.flatMap((file) => OFFICE_FILES[file] ?? [])])];
}

/**
 * The two files of the Office module, under the names the cases give them: the converter and
 * its fonts. Only a task of the three tools that convert Office documents fetches them - a case
 * of any other tool that did would be told so, like one that fetched qpdf without need.
 */
const OFFICE_FILES: Record<string, string[]> = {
  [ENGINE_MANIFEST.office.module.file]: ["office"],
  [ENGINE_MANIFEST.office.fonts.file]: ["office-fonts"],
};

/**
 * The same for the helpers a case names: it has to end with all of them there and must not have
 * fetched any other. A file whose pages all have their text does not bring in the recogniser of
 * text, a file that is only optimized no qpdf.
 */
function helperProblems(entry: CheckCase, result: JobResult): string[] {
  if (!entry.helpers) {
    return [];
  }
  const problems: string[] = [];
  const needless = helpersAmong(result.metrics.modulesLoaded).filter((name) => !entry.helpers?.includes(name));
  if (needless.length) {
    problems.push(`fetched without need: the helper ${needless.join(", ")}`);
  }
  const there = helpersAmong(result.metrics.modules);
  const missing = entry.helpers.filter((name) => !there.includes(name));
  if (missing.length) {
    problems.push(`ended without the helper ${missing.join(", ")}`);
  }
  return problems;
}

const environment: SectionRun = async (context, record) => {
  const scope = globalThis as unknown as Record<string, unknown>;
  record.expect("WebAssembly is available", typeof WebAssembly === "object" && typeof WebAssembly.instantiate === "function");
  record.expect("Background workers are available", typeof Worker === "function");
  record.expect("Files can be read in pieces (streams)", typeof Blob.prototype.stream === "function", "Files are read whole instead, which needs more memory.");
  record.expect("A secure source of random numbers is available", typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function");
  const secure = scope.isSecureContext === true;
  record.note("Secure context (HTTPS or localhost)", secure);
  const subtle = typeof crypto !== "undefined" && typeof crypto.subtle?.encrypt === "function";
  if (secure) {
    record.expect("The browser's own AES is available", subtle, "A secure context without crypto.subtle.");
  } else {
    record.note("The browser's own AES", subtle ? "available" : "missing (this page is not a secure context); the engine encrypts by itself");
  }
  record.note("Device class used for limits", {
    label: context.profile.label,
    budgetMegabytes: Math.round(context.profile.budgetBytes / MB),
    maxWorkers: context.profile.maxWorkers,
    keepsAnIdleWorker: context.profile.keepWarm,
    provisional: context.profile.provisional,
    assumed: context.profile.assumed,
  });
  // A second, independent implementation of SHA-256 has to agree with the browser's.
  const probe = new TextEncoder().encode("The quick brown fox jumps over the lazy dog");
  record.expect("The page's checksum routine is correct", sha256Plain(probe) === "d7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592" && (await sha256(new Blob([probe]))) === sha256Plain(probe));
  const manifest = context.samples.manifest;
  let intact = 0;
  for (const sample of manifest.samples) {
    const blob = await context.samples.blob(sample.name);
    if (blob.size === sample.bytes && (await sha256(blob)) === sample.sha256) {
      intact += 1;
    }
  }
  record.expect(`All ${manifest.samples.length} sample files arrived unchanged`, intact === manifest.samples.length, `${manifest.samples.length - intact} differ from their checksum.`);
  record.note("Reference results", `${manifest.cases.length} cases by ${manifest.nativeEngine}, generated ${manifest.generated}`);
};

const loading: SectionRun = async (context, record) => {
  const engineFile = (address: string): boolean => /\/engine\/|\.wasm(\?|$)/.test(address);
  const early = performance
    .getEntriesByType("resource")
    .map((entry) => entry.name)
    .filter(engineFile);
  record.expect("No engine file was requested while the page loaded", early.length === 0, early.join(", "));
  const hinted = Array.from(document.querySelectorAll("link[rel=preload], link[rel=modulepreload], link[rel=prefetch]"))
    .map((link) => link.getAttribute("href") ?? "")
    .filter(engineFile);
  record.expect("The page asks for no engine file in advance (preload, prefetch)", hinted.length === 0, hinted.join(", "));
  record.expect("No worker exists before the first task", context.client.snapshot().created === 0, JSON.stringify(context.client.snapshot()));

  const core = ENGINE_MANIFEST.modules.core.file;
  const pictures = ENGINE_MANIFEST.modules.images.file;

  const first = await runCase(context, context.client, context.samples.find("jpg-fit"));
  record.expect("The first task fetches the core module, and only that", JSON.stringify(first.metrics.modulesLoaded) === JSON.stringify([core]), JSON.stringify(first.metrics.modulesLoaded));
  record.note("First task: worker start, fetching and compiling the core, and the job itself", {
    totalMilliseconds: Math.round(first.metrics.milliseconds),
    fetchAndCompileMilliseconds: Math.round(first.metrics.loadMilliseconds),
    // What the host really sent for the core: its compression decides this number, not the build.
    bytesOverTheNetwork: first.metrics.modulesLoadedBytes[0] ?? "not reported by this browser",
    bytesOfTheFile: ENGINE_MANIFEST.modules.core.bytes,
    bytesAtTheHighestCompression: ENGINE_MANIFEST.modules.core.brotliBytes,
  });

  const second = await runCase(context, context.client, context.samples.find("jpg-a4-margin"));
  record.expect("A second task fetches nothing", second.metrics.modulesLoaded.length === 0, JSON.stringify(second.metrics.modulesLoaded));
  record.expect("JPEG files do not bring in the picture decoders", JSON.stringify(second.metrics.modules) === JSON.stringify([core]), JSON.stringify(second.metrics.modules));
  record.note("Second task (engine already there)", { totalMilliseconds: Math.round(second.metrics.milliseconds) });

  const third = await runCase(context, context.client, context.samples.find("png-webp-gif-tiff"));
  record.expect("The first PNG, WebP, GIF or TIFF fetches the picture decoders", JSON.stringify(third.metrics.modulesLoaded) === JSON.stringify([pictures]), JSON.stringify(third.metrics.modulesLoaded));
  record.note("Picture decoders: fetching and compiling", {
    fetchAndCompileMilliseconds: Math.round(third.metrics.loadMilliseconds),
    bytesOverTheNetwork: third.metrics.modulesLoadedBytes[0] ?? "not reported by this browser",
    bytesOfTheFile: ENGINE_MANIFEST.modules.images.bytes,
    bytesAtTheHighestCompression: ENGINE_MANIFEST.modules.images.brotliBytes,
  });
  const fourth = await runCase(context, context.client, context.samples.find("pictures-one-pdf-each"));
  record.expect("After that nothing more is fetched", fourth.metrics.modulesLoaded.length === 0, JSON.stringify(fourth.metrics.modulesLoaded));
  let tasks = 4;

  // The three other modules arrive the same way: with the first job that needs them, and once.
  const fetchedBy = async (id: string): Promise<JobResult> => {
    tasks += 1;
    return runCase(context, context.client, context.samples.find(id));
  };
  const what = (result: JobResult): Record<string, unknown> => ({
    files: result.metrics.modulesLoaded,
    fetchMilliseconds: Math.round(result.metrics.loadMilliseconds),
    bytesOverTheNetwork: result.metrics.modulesLoadedBytes.map((bytes) => bytes ?? "not reported by this browser"),
  });

  const latin = await fetchedBy("numbers-template");
  record.expect("Page numbers in Latin letters fetch nothing: every PDF reader has the fonts for them", latin.metrics.modulesLoaded.length === 0, JSON.stringify(latin.metrics.modulesLoaded));
  const otherAlphabets = await fetchedBy("numbers-other-alphabets");
  const firstFonts = otherAlphabets.metrics.modulesLoaded.filter((file) => FONT_FILES.includes(file));
  record.expect(
    "The first text in another alphabet fetches the font module and the fonts it needs, and nothing else",
    JSON.stringify(modulesAmong(otherAlphabets.metrics.modulesLoaded)) === JSON.stringify(["fonts"]) && firstFonts.length >= 1 && firstFonts.length === otherAlphabets.metrics.modulesLoaded.length - 1,
    JSON.stringify(otherAlphabets.metrics.modulesLoaded),
    { ...what(otherAlphabets), bytesOfTheModule: ENGINE_MANIFEST.modules.fonts.bytes, bytesAtTheHighestCompression: ENGINE_MANIFEST.modules.fonts.brotliBytes },
  );
  const boldText = await fetchedBy("watermark-other-alphabets");
  const secondFonts = boldText.metrics.modulesLoaded;
  record.expect(
    "Bold text fetches the bold font only: the module and the fonts that are there are not fetched again",
    secondFonts.length >= 1 && secondFonts.every((file) => FONT_FILES.includes(file) && !firstFonts.includes(file)),
    JSON.stringify(secondFonts),
    what(boldText),
  );
  const sameAlphabets = await fetchedBy("numbers-other-alphabets");
  record.expect("The same text again fetches nothing", sameAlphabets.metrics.modulesLoaded.length === 0, JSON.stringify(sameAlphabets.metrics.modulesLoaded));

  const untouched = await fetchedBy("rotate-brotli-content-untouched");
  record.expect("A file whose Brotli streams the job does not read fetches no decoder", untouched.metrics.modulesLoaded.length === 0, JSON.stringify(untouched.metrics.modulesLoaded));
  const packed = await fetchedBy("rotate-brotli");
  record.expect("The first Brotli stream that has to be read fetches the Brotli decoder, and only that", JSON.stringify(packed.metrics.modulesLoaded) === JSON.stringify([moduleFile("brotli")]), JSON.stringify(packed.metrics.modulesLoaded), {
    ...what(packed),
    bytesOfTheModule: ENGINE_MANIFEST.modules.brotli.bytes,
    bytesAtTheHighestCompression: ENGINE_MANIFEST.modules.brotli.brotliBytes,
  });
  const packedAgain = await fetchedBy("merge-brotli");
  record.expect("The next such file fetches nothing", packedAgain.metrics.modulesLoaded.length === 0, JSON.stringify(packedAgain.metrics.modulesLoaded));

  const plainPassword = await fetchedBy("protect-aes256");
  record.expect("A password of plain letters, digits and signs fetches nothing", plainPassword.metrics.modulesLoaded.length === 0, JSON.stringify(plainPassword.metrics.modulesLoaded));
  const otherPassword = await fetchedBy("protect-unicode-password");
  record.expect("The first password with other characters fetches the password preparation, and only that", JSON.stringify(otherPassword.metrics.modulesLoaded) === JSON.stringify([moduleFile("saslprep")]), JSON.stringify(otherPassword.metrics.modulesLoaded), {
    ...what(otherPassword),
    bytesOfTheModule: ENGINE_MANIFEST.modules.saslprep.bytes,
    bytesAtTheHighestCompression: ENGINE_MANIFEST.modules.saslprep.brotliBytes,
  });
  const otherPasswordAgain = await fetchedBy("unlock-unicode-password");
  record.expect("The next such password fetches nothing", otherPasswordAgain.metrics.modulesLoaded.length === 0, JSON.stringify(otherPasswordAgain.metrics.modulesLoaded));
  const coreAndHelpers = MODULE_NAMES.filter((name) => name !== "render" && name !== "edit" && name !== "sign");
  record.expect(
    "The worker now holds the core and its four helpers, each fetched once, and none of the three larger modules",
    JSON.stringify(otherPasswordAgain.metrics.modules.slice().sort()) === JSON.stringify(coreAndHelpers.map(moduleFile).sort()),
    JSON.stringify(otherPasswordAgain.metrics.modules),
  );

  // The tools that put something on pages - the editor, the form filler, Flatten PDF - have a
  // module of their own, so that the core does not grow by what they need. It holds the core.
  const placed = await fetchedBy("edit-text-shapes-and-a-drawing");
  record.expect("The first task that puts something on pages fetches the module of those tools, and only that", JSON.stringify(placed.metrics.modulesLoaded) === JSON.stringify([moduleFile("edit")]), JSON.stringify(placed.metrics.modulesLoaded), {
    ...what(placed),
    bytesOfTheModule: ENGINE_MANIFEST.modules.edit.bytes,
    bytesAtTheHighestCompression: ENGINE_MANIFEST.modules.edit.brotliBytes,
  });
  const signed = await fetchedBy("signature-drawn-and-dated");
  const filled = await fetchedBy("fill-every-field");
  const baked = await fetchedBy("flatten-annotations");
  const asked = await fetchedBy("fields-of-a-form");
  record.expect(
    "A drawn signature, filling a form, flattening and the question about a form fetch nothing after that",
    signed.metrics.modulesLoaded.length + filled.metrics.modulesLoaded.length + baked.metrics.modulesLoaded.length + asked.metrics.modulesLoaded.length === 0,
    JSON.stringify([signed.metrics.modulesLoaded, filled.metrics.modulesLoaded, baked.metrics.modulesLoaded, asked.metrics.modulesLoaded]),
  );
  record.expect("None of them needed the module that draws pages", !asked.metrics.modules.includes(moduleFile("render")), JSON.stringify(asked.metrics.modules));

  // The module that draws pages and reads their text is five times the size of the core, and
  // holds the core and the tools above: only a task that has to see the pages fetches it.
  const drawn = await fetchedBy("jpg-every-page");
  record.expect("The first task that has to see the pages fetches the module that draws them, and only that", JSON.stringify(drawn.metrics.modulesLoaded) === JSON.stringify([moduleFile("render")]), JSON.stringify(drawn.metrics.modulesLoaded), {
    ...what(drawn),
    bytesOfTheModule: ENGINE_MANIFEST.modules.render.bytes,
    bytesAtTheHighestCompression: ENGINE_MANIFEST.modules.render.brotliBytes,
  });
  const read = await fetchedBy("txt-as-it-stands-on-the-page");
  const trimmed = await fetchedBy("crop-white-margins");
  // Two jobs of the tools that put something on pages have to see them: a mark that follows the
  // lines of the text, and pages that become pictures.
  const marked = await fetchedBy("highlight-every-occurrence");
  const pictured = await fetchedBy("flatten-to-pictures");
  const fixed = await fetchedBy("crop-margins-stays-with-the-core");
  const after = [read, trimmed, marked, pictured, fixed].map((result) => result.metrics.modulesLoaded);
  record.expect(
    "Reading text, finding white margins, marking a phrase, turning pages into pictures and cropping by fixed margins fetch nothing after that",
    after.every((loaded) => loaded.length === 0),
    JSON.stringify(after),
  );
  // The tools of step 3c are part of the modules that are there: making a file smaller, a web
  // page, a comparison, blacking out, the eraser of the editor and the question where a text
  // stands have to see the pages; plain text that becomes pages puts something on them.
  const later3c = [
    await fetchedBy("compress-text-by-its-structure"),
    await fetchedBy("html-as-the-pages-look"),
    await fetchedBy("compare-two-versions-by-their-text"),
    await fetchedBy("redact-what-was-searched-for"),
    await fetchedBy("edit-eraser-on-a-photograph"),
    await fetchedBy("find-words-on-several-pages"),
    await fetchedBy("text-in-the-code-page-of-windows"),
    await fetchedBy("optimize-without-fast-web-view-fetches-no-helper"),
  ].map((result) => result.metrics.modulesLoaded);
  record.expect(
    "Compressing, a web page, a comparison, blacking out, the eraser, the question where a text stands, plain text as pages and optimizing fetch nothing after that - no module, and no helper",
    later3c.every((loaded) => loaded.length === 0),
    JSON.stringify(later3c),
  );
  // The module that signs is the one no task so far had any use for: none of them brought a certificate.
  const allButSigning = MODULE_NAMES.filter((name) => name !== "sign");
  record.expect(
    `The worker ends with ${allButSigning.length} of the ${MODULE_NAMES.length} modules, each fetched once - all but the one that signs`,
    MODULE_NAMES.length === 8 && JSON.stringify(fixed.metrics.modules.slice().sort()) === JSON.stringify(allButSigning.map(moduleFile).sort()),
    JSON.stringify(fixed.metrics.modules),
  );

  const snapshot = context.client.snapshot();
  record.expect(`All ${tasks} tasks ran in one worker`, snapshot.created === 1 && snapshot.alive <= 1, JSON.stringify(snapshot));
  const later = performance
    .getEntriesByType("resource")
    .map((entry) => entry.name)
    .filter(engineFile);
  record.expect("The page itself never fetches an engine module; its worker does", later.length === 0, later.join(", "));

  // In a worker of its own, as on the page of PDF to JPG: the module that draws pages comes without the core.
  const alone = new EngineClient({ profile: context.profile });
  try {
    const firstPages = await runCase(context, alone, context.samples.find("png-annotations-and-a-form"));
    record.expect("A worker whose first task draws pages fetches that module and not the core", JSON.stringify(firstPages.metrics.modules) === JSON.stringify([moduleFile("render")]), JSON.stringify(firstPages.metrics.modules), {
      totalMilliseconds: Math.round(firstPages.metrics.milliseconds),
      fetchAndCompileMilliseconds: Math.round(firstPages.metrics.loadMilliseconds),
      bytesOverTheNetwork: firstPages.metrics.modulesLoadedBytes[0] ?? "not reported by this browser",
      bytesOfTheFile: ENGINE_MANIFEST.modules.render.bytes,
      bytesAtTheHighestCompression: ENGINE_MANIFEST.modules.render.brotliBytes,
    });
    const packedPage = await runCase(context, alone, context.samples.find("png-brotli-content"));
    record.expect(
      "There, a page compressed with Brotli fetches the Brotli decoder, and still not the core",
      JSON.stringify(packedPage.metrics.modulesLoaded) === JSON.stringify([moduleFile("brotli")]) && !packedPage.metrics.modules.includes(moduleFile("core")),
      JSON.stringify(packedPage.metrics.modules),
    );
  } finally {
    alone.dispose();
  }

  // And as on the page of Edit PDF: the module of those tools comes without the core, and the
  // one that draws pages only with the first mark that follows the text.
  const editor = new EngineClient({ profile: context.profile });
  try {
    const firstRemarks = await runCase(context, editor, context.samples.find("remarks-of-a-reviewer"));
    record.expect("A worker whose first task puts something on pages fetches that module and not the core", JSON.stringify(firstRemarks.metrics.modules) === JSON.stringify([moduleFile("edit")]), JSON.stringify(firstRemarks.metrics.modules), {
      totalMilliseconds: Math.round(firstRemarks.metrics.milliseconds),
      fetchAndCompileMilliseconds: Math.round(firstRemarks.metrics.loadMilliseconds),
      bytesOverTheNetwork: firstRemarks.metrics.modulesLoadedBytes[0] ?? "not reported by this browser",
      bytesOfTheFile: ENGINE_MANIFEST.modules.edit.bytes,
      bytesAtTheHighestCompression: ENGINE_MANIFEST.modules.edit.brotliBytes,
    });
    const marks = await runCase(context, editor, context.samples.find("remarks-with-marks-on-the-text"));
    record.expect(
      "There, the first marks that follow the text fetch the module that draws pages, and still not the core",
      JSON.stringify(marks.metrics.modulesLoaded) === JSON.stringify([moduleFile("render")]) && !marks.metrics.modules.includes(moduleFile("core")),
      JSON.stringify(marks.metrics.modules),
    );
  } finally {
    editor.dispose();
  }

  // And as on the page of Sign PDF. A task that brings a certificate is the work of the module
  // that signs, which holds the editor and the core: it comes alone, and a mark that comes with
  // the certificate fetches nothing more. A mark without a certificate is the editor's work,
  // and never fetches the module that signs.
  const signer = new EngineClient({ profile: context.profile });
  try {
    const firstSignature = await runCase(context, signer, context.samples.find("sign-with-a-certificate"));
    record.expect("A worker whose first task brings a certificate fetches the module that signs, and no other", JSON.stringify(firstSignature.metrics.modules) === JSON.stringify([moduleFile("sign")]), JSON.stringify(firstSignature.metrics.modules), {
      totalMilliseconds: Math.round(firstSignature.metrics.milliseconds),
      fetchAndCompileMilliseconds: Math.round(firstSignature.metrics.loadMilliseconds),
      bytesOverTheNetwork: firstSignature.metrics.modulesLoadedBytes[0] ?? "not reported by this browser",
      bytesOfTheFile: ENGINE_MANIFEST.modules.sign.bytes,
      bytesAtTheHighestCompression: ENGINE_MANIFEST.modules.sign.brotliBytes,
    });
    const withMark = await runCase(context, signer, context.samples.find("sign-with-a-text-and-a-certificate"));
    const beside = await runCase(context, signer, context.samples.find("sign-beside-another-signature"));
    record.expect(
      "There, a mark that comes with the certificate and a second signature on a signed file fetch nothing more",
      withMark.metrics.modulesLoaded.length + beside.metrics.modulesLoaded.length === 0 && JSON.stringify(beside.metrics.modules) === JSON.stringify([moduleFile("sign")]),
      JSON.stringify([withMark.metrics.modulesLoaded, beside.metrics.modulesLoaded, beside.metrics.modules]),
    );
  } finally {
    signer.dispose();
  }
  const marker = new EngineClient({ profile: context.profile });
  try {
    const markAlone = await runCase(context, marker, context.samples.find("sign-with-a-text-alone"));
    record.expect(
      "A worker whose first task signs with a mark alone fetches the module of the tools that put something on pages, and not the one that signs",
      JSON.stringify(markAlone.metrics.modules) === JSON.stringify([moduleFile("edit")]),
      JSON.stringify(markAlone.metrics.modules),
    );
  } finally {
    marker.dispose();
  }

  // The two helpers from other authors - qpdf, which arranges a file for fast web view, and
  // Tesseract, which reads the text of scanned pages - are no part of the engine, and each is
  // larger than its core. As on the pages of Optimize PDF and PDF to TXT: a helper arrives with
  // the first job that cannot do without it, and once. (A worker of its own, kept whatever it
  // holds: Tesseract takes more memory than a worker is kept with.)
  const helped = new EngineClient({ profile: context.profile, pool: { retireBytes: Number.MAX_SAFE_INTEGER } });
  try {
    const sizeOf = (name: EngineHelperName): Record<string, number> => ({ bytesOfTheFile: ENGINE_MANIFEST.helpers[name].bytes, bytesAtTheHighestCompression: ENGINE_MANIFEST.helpers[name].brotliBytes });
    const optimized = await runCase(context, helped, context.samples.find("optimize-without-fast-web-view-fetches-no-helper"));
    record.expect("Optimizing a file fetches the module that draws pages, and no helper", JSON.stringify(optimized.metrics.modules) === JSON.stringify([moduleFile("render")]), JSON.stringify(optimized.metrics.modules));
    const arranged = await runCase(context, helped, context.samples.find("optimize-for-fast-web-view"));
    record.expect("The first file that is to be arranged for fast web view fetches qpdf, and only that", JSON.stringify(arranged.metrics.modulesLoaded) === JSON.stringify([helperFile("qpdf")]), JSON.stringify(arranged.metrics.modulesLoaded), {
      ...what(arranged),
      ...sizeOf("qpdf"),
    });
    const arrangedAgain = await runCase(context, helped, context.samples.find("optimize-600-pages-for-fast-web-view"));
    record.expect("The next such file fetches nothing", arrangedAgain.metrics.modulesLoaded.length === 0, JSON.stringify(arrangedAgain.metrics.modulesLoaded));

    const notNeeded = await runCase(context, helped, context.samples.find("txt-recognition-asked-for-and-not-needed"));
    record.expect("Recognising text that is asked for and not needed - every page has its text - fetches nothing", notNeeded.metrics.modulesLoaded.length === 0, JSON.stringify(notNeeded.metrics.modulesLoaded));
    // The case names no language, so it is read in the first of the build (src/engine/languages.ts):
    // one file of language data is fetched, however many the build has.
    const language = ocrLanguages[0];
    const recognised = await runCase(context, helped, context.samples.find("txt-recognised-from-scans"));
    const readerFiles = recognised.metrics.modulesLoaded;
    const program = (["tesseract", "tesseract-plain"] as const).find((name) => readerFiles.includes(helperFile(name)));
    record.expect(
      `The first page without text of its own fetches Tesseract and what it has learned about ${language.name}, and only those`,
      readerFiles.length === 2 && program !== undefined && readerFiles.includes(helperFile(language.helper)),
      JSON.stringify(readerFiles),
      {
        ...what(recognised),
        build: program === "tesseract" ? "with SIMD instructions" : program === "tesseract-plain" ? "without SIMD instructions (this browser cannot run the other)" : "none",
        program: program ? sizeOf(program) : null,
        languageData: sizeOf(language.helper),
        totalMilliseconds: Math.round(recognised.metrics.milliseconds),
      },
    );
    const recognisedAgain = await runCase(context, helped, context.samples.find("txt-recognised-where-there-is-no-text"));
    record.expect("The next scan fetches nothing", recognisedAgain.metrics.modulesLoaded.length === 0, JSON.stringify(recognisedAgain.metrics.modulesLoaded), { totalMilliseconds: Math.round(recognisedAgain.metrics.milliseconds) });
    const expected = [moduleFile("render"), helperFile("qpdf"), helperFile(language.helper), ...(program ? [helperFile(program)] : [])].sort();
    record.expect(
      "That worker ends with the module that draws pages and the files of both helpers, each fetched once",
      JSON.stringify(recognisedAgain.metrics.modules.slice().sort()) === JSON.stringify(expected) && helped.snapshot().created === 1,
      `${JSON.stringify(recognisedAgain.metrics.modules)} ${JSON.stringify(helped.snapshot())}`,
    );
  } finally {
    helped.dispose();
  }
};

/** What a case that gives files has to give. */
const promise = (entry: CheckCase): string =>
  entry.pictures ? "the pictures of the reference" : entry.office ? "the files of the Office module" : entry.worker ? "the files of the reference" : "identical to the native engine";

const results: SectionRun = async (context, record) => {
  const cases = context.samples.manifest.cases;
  let agreed = 0;
  const started = performance.now();
  for (const entry of cases) {
    try {
      if (entry.fails) {
        const error = await failureOf(runCase(context, context.client, entry));
        // The words are part of the answer: a visitor reads them.
        const ok = error instanceof EngineError && error.code === entry.fails && (entry.expected.message === undefined || error.message === entry.expected.message);
        record.expect(`${entry.id}: refused with ${entry.fails}`, ok, error ? describe(error) : "the job gave a result");
        agreed += ok ? 1 : 0;
        continue;
      }
      const result = await runCase(context, context.client, entry);
      const problems = await differences(entry, result);
      problems.push(...moduleProblems(entry, result), ...helperProblems(entry, result));
      if (result.metrics.cipher !== "none") {
        context.protectedCases.add(entry.id);
      }
      record.expect(`${entry.id}: ${promise(entry)}`, problems.length === 0, problems.join("; "), {
        milliseconds: Math.round(result.metrics.milliseconds),
        inputMegabytes: megabytes(result.metrics.inputBytes),
      });
      agreed += problems.length === 0 ? 1 : 0;
    } catch (error) {
      record.expect(`${entry.id}: ${entry.fails ? `refused with ${entry.fails}` : promise(entry)}`, false, describe(error));
    }
  }
  record.note("Cases that agree with the reference", `${agreed} of ${cases.length}`, `${Math.round(performance.now() - started)} ms for all of them`);
  // Pictures are the one kind of result the native engine does not give byte for byte: it rounds
  // some pixels differently. Their reference is this engine as it was built, and how far the
  // native pictures are from it is part of the reference.
  const pictures = cases.filter((entry) => entry.pictures);
  const native = pictures.flatMap((entry) => entry.expected.native ?? []);
  record.note(
    "Cases whose files are pictures",
    {
      cases: pictures.length,
      pictures: native.length,
      sameAsTheNativeEngineByteForByte: native.filter((file) => file.largestDifference === 0).length,
      largestDifferenceOfAPixelOf255: Math.max(0, ...native.map((file) => file.largestDifference)),
      largestMeanDifferenceOf255: Math.max(0, ...native.map((file) => file.meanDifference)),
    },
    "Compared with the pictures this engine gave when the reference was made; the native engine's are compared with those pixel by pixel.",
  );

  // Times: five runs of five jobs, in a worker that already holds the engine.
  const timings: Record<string, { bestMilliseconds: number; medianMilliseconds: number; inputMegabytes: number; outputMegabytes: number }> = {};
  const timed = [
    "merge-600-pages-x4",
    "merge-pictures",
    "protect-pictures-aes256",
    "jpg-a4-margin",
    "png-webp-gif-tiff",
    "split-600-pages-by-50",
    "split-by-size",
    "extract-from-600-pages",
    "numbers-600-pages",
    "numbers-other-alphabets",
    "watermark-picture",
    "metadata-several-files",
    "protect-600-pages",
    "describe-plain",
    // The tools that draw pages and read their text.
    "jpg-every-page",
    "jpg-photographs",
    "png-pictures-of-every-kind",
    "png-scripts",
    "txt-600-pages",
    "crop-white-margins",
    // The tools that put something on pages.
    "edit-text-shapes-and-a-drawing",
    "images-of-four-kinds",
    "remarks-of-a-reviewer",
    "fill-every-kind-of-field",
    "flatten-several-files",
    "fields-of-every-kind",
    "highlight-600-pages",
    "flatten-to-pictures",
    // The tools of step 3c.
    "text-notes-as-pages",
    "html-as-the-pages-look",
    "html-of-scans",
    "compress-photographs",
    "compress-text-by-its-structure",
    "optimize-for-fast-web-view",
    "compare-two-versions-by-their-text",
    "compare-two-versions-by-their-look",
    "redact-what-was-searched-for",
    "redact-scans",
    "redact-a-word-on-600-pages",
    "edit-eraser-on-a-photograph",
    "find-a-name-and-what-looks-like-an-address",
    "txt-recognised-from-scans",
  ];
  for (const id of timed) {
    const entry = context.samples.find(id);
    const times: number[] = [];
    let last: JobResult | null = null;
    for (let round = 0; round < 5; round += 1) {
      last = await runCase(context, context.client, entry);
      times.push(last.metrics.milliseconds);
    }
    times.sort((a, b) => a - b);
    timings[id] = {
      bestMilliseconds: Math.round(times[0] * 10) / 10,
      medianMilliseconds: Math.round(times[2] * 10) / 10,
      inputMegabytes: megabytes(last?.metrics.inputBytes ?? 0),
      outputMegabytes: megabytes(last?.metrics.outputBytes ?? 0),
    };
  }
  record.note("Times of five runs each (reading the files, the engine, and handing back the result)", timings);
  const tools = new Set<EngineTool>(cases.filter((entry) => !entry.fails).map((entry) => entry.tool));
  record.note("Tools and questions with at least one case that gives a result", [...tools].sort(), `${tools.size} in all`);
  const snapshot = context.client.snapshot();
  record.expect("Refused jobs did not cost a worker", (snapshot.endings["engine failure"] ?? 0) === 0 && (snapshot.endings["out of memory"] ?? 0) === 0, JSON.stringify(snapshot));
};

const cipher: SectionRun = async (context, record) => {
  const platform = typeof crypto !== "undefined" && typeof crypto.subtle?.encrypt === "function";
  // Every case that writes a protected file: the two tools that always do, and the cases the
  // section of the results saw doing it (a locked file that is turned, numbered or cut keeps its lock).
  const writesProtected = (candidate: CheckCase): boolean => !candidate.fails && (candidate.tool === "protect-pdf" || candidate.tool === "change-permissions" || context.protectedCases.has(candidate.id));
  for (const entry of context.samples.manifest.cases.filter(writesProtected)) {
    try {
      const byEngine = await runCase(context, context.client, entry, "engine");
      const engineProblems = await differences(entry, byEngine);
      record.expect(`${entry.id}: the engine's own AES gives the file of the native engine`, engineProblems.length === 0 && byEngine.metrics.cipher === "engine" && byEngine.metrics.platformStreams === 0, engineProblems.join("; "), {
        milliseconds: Math.round(byEngine.metrics.milliseconds),
      });
      if (!platform) {
        continue;
      }
      const byPlatform = await runCase(context, context.client, entry, "platform");
      const platformProblems = await differences(entry, byPlatform);
      const used = byPlatform.metrics.cipher === "platform" && (!entry.bulk || byPlatform.metrics.platformStreams > 0);
      record.expect(`${entry.id}: the browser's AES gives the same file`, platformProblems.length === 0 && used, platformProblems.join("; ") || "the platform cipher was not used", {
        milliseconds: Math.round(byPlatform.metrics.milliseconds),
        streamsByTheBrowser: byPlatform.metrics.platformStreams,
        megabytesByTheBrowser: megabytes(byPlatform.metrics.platformBytes),
      });
    } catch (error) {
      record.expect(`${entry.id}: both ciphers give the file of the native engine`, false, describe(error));
    }
  }
  if (!platform) {
    record.skip("The browser's own AES", "This page is not a secure context, so the browser offers no AES. The engine's own was used and compared.");
  }

  // Speed, in megabytes per second.
  interface Timing {
    milliseconds: number | null;
    megabytes: number;
    missing?: boolean;
  }
  const speed = async (name: "platform" | "engine", keyBytes: 16 | 32, megabytesOfData: number, decrypt: boolean): Promise<number | null> => {
    const timing = await withTimeout(context.client.diagnose<Timing>({ command: "aes", megabytes: megabytesOfData, keyBytes, cipher: name, decrypt }).done, 120_000, "the cipher measurement");
    return timing.milliseconds === null || timing.milliseconds <= 0 ? null : Math.round((timing.megabytes / timing.milliseconds) * 1000);
  };
  const speeds: Record<string, number | null> = {};
  speeds["engine, AES-256 encrypt"] = await speed("engine", 32, 24, false);
  speeds["engine, AES-128 encrypt"] = await speed("engine", 16, 24, false);
  speeds["engine, AES-256 decrypt"] = await speed("engine", 32, 24, true);
  if (platform) {
    speeds["browser, AES-256 encrypt"] = await speed("platform", 32, 192, false);
    speeds["browser, AES-128 encrypt"] = await speed("platform", 16, 192, false);
    speeds["browser, AES-256 decrypt"] = await speed("platform", 32, 192, true);
  }
  record.note("Speed in megabytes per second", speeds);
};

const pool: SectionRun = async (context, record) => {
  const client = context.client;

  // 1. The page stays responsive while the worker computes.
  let longest = 0;
  let last = performance.now();
  const ticker = setInterval(() => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  }, 10);
  const busy = performance.now();
  await withTimeout(client.diagnose({ command: "aes", megabytes: 48, keyBytes: 32, cipher: "engine" }).done, 120_000, "the long computation");
  const computed = performance.now() - busy;
  clearInterval(ticker);
  record.expect("The page stays responsive while a worker computes", longest < 250, `the page's timer stood still for ${Math.round(longest)} ms`, {
    workerBusyMilliseconds: Math.round(computed),
    longestPauseOfThePageMilliseconds: Math.round(longest),
  });

  // 2. Cancelling really stops the work.
  const before = client.snapshot();
  const endless = client.diagnose({ command: "aes", megabytes: 1_000_000, keyBytes: 32, cipher: "engine" });
  await sleep(400);
  const cancelStarted = performance.now();
  endless.cancel();
  const cancelError = await failureOf(endless.done);
  const cancelMilliseconds = performance.now() - cancelStarted;
  const afterCancel = client.snapshot();
  record.expect("A running task can be cancelled", codeOf(cancelError) === LOCAL_CODES.cancelled, describe(cancelError), { millisecondsUntilThePageKnows: Math.round(cancelMilliseconds * 10) / 10 });
  record.expect("Cancelling ends the worker", afterCancel.ended === before.ended + 1 && (afterCancel.endings.cancelled ?? 0) === (before.endings.cancelled ?? 0) + 1 && afterCancel.busy === 0, JSON.stringify(afterCancel));
  const restart = performance.now();
  const afterwards = await failureOf(runCase(context, client, context.samples.find("merge-two")).then(async (result) => {
    const problems = await differences(context.samples.find("merge-two"), result);
    if (problems.length) {
      throw new Error(problems.join("; "));
    }
  }));
  record.expect("The next task runs in a new worker and gives the right file", afterwards === null && client.snapshot().created === afterCancel.created + 1, afterwards ? describe(afterwards) : JSON.stringify(client.snapshot()), {
    millisecondsForANewWorkerAndTheTask: Math.round(performance.now() - restart),
  });

  // 3. An engine that stops is reported and replaced.
  const beforeFailure = client.snapshot();
  const failure = await failureOf(withTimeout(client.diagnose({ command: "fail" }).done, 60_000, "the failure made on purpose"));
  const panic = failure instanceof EngineError ? String(failure.detail.panic ?? "") : "";
  record.expect("A defect in the engine is reported as such, with its message", codeOf(failure) === LOCAL_CODES.engineFailure && /made on purpose/.test(panic), describe(failure), { panic });
  const afterFailure = client.snapshot();
  record.expect("The worker of a stopped engine is ended", afterFailure.ended === beforeFailure.ended + 1 && (afterFailure.endings["engine failure"] ?? 0) === (beforeFailure.endings["engine failure"] ?? 0) + 1, JSON.stringify(afterFailure));
  const recovered = await failureOf(runCase(context, client, context.samples.find("merge-bookmarks")).then(async (result) => {
    const problems = await differences(context.samples.find("merge-bookmarks"), result);
    if (problems.length) {
      throw new Error(problems.join("; "));
    }
  }));
  record.expect("The page goes on with a new worker", recovered === null, recovered ? describe(recovered) : undefined);

  // 3b. A worker that disappears without a word - ended by something outside the page - is noticed by its silence.
  const impatient = new EngineClient({ profile: context.profile, pool: { watchdogMilliseconds: 3000 } });
  const vanishStarted = performance.now();
  const vanished = await failureOf(withTimeout(impatient.diagnose({ command: "vanish" }).done, 60_000, "the worker that vanishes"));
  const noticed = performance.now() - vanishStarted;
  record.expect("A worker that vanishes is noticed by its silence, and the task ends with a clear error", codeOf(vanished) === LOCAL_CODES.timeout && (impatient.snapshot().endings["no sign of life"] ?? 0) === 1, `${describe(vanished)} ${JSON.stringify(impatient.snapshot())}`, {
    silenceAllowedMilliseconds: 3000,
    noticedAfterMilliseconds: Math.round(noticed),
    inTheApplicationTheSilenceAllowedIsMilliseconds: 45_000,
  });
  const afterVanish = await failureOf(runCase(context, impatient, context.samples.find("merge-two")));
  record.expect("The next task gets a new worker", afterVanish === null && impatient.snapshot().created === 2, afterVanish ? describe(afterVanish) : JSON.stringify(impatient.snapshot()));
  impatient.dispose();

  // 4. An answer of the engine is not a failure of the worker.
  const beforeAnswer = client.snapshot();
  const wrong = await failureOf(runCase(context, client, context.samples.find("merge-wrong-password")));
  const afterAnswer = client.snapshot();
  record.expect("A wrong password is an answer, and the worker stays", codeOf(wrong) === "WRONG_PASSWORD" && afterAnswer.ended === beforeAnswer.ended && afterAnswer.created === beforeAnswer.created, `${describe(wrong)} ${JSON.stringify(afterAnswer)}`);

  // 5. One task at a time; questions of the interface go first.
  const order: string[] = [];
  const beforeQueue = client.snapshot();
  const long = client.diagnose({ command: "aes", megabytes: 16, keyBytes: 32, cipher: "engine" }).done.then(() => order.push("running task"));
  const waiting = runCase(context, client, context.samples.find("merge-two")).then(() => order.push("waiting task"));
  const question = context.samples
    .files([{ name: "large-600-pages.pdf" }])
    .then((files) => client.describe(files[0]).done)
    .then((facts) => {
      order.push("question");
      return facts;
    });
  // The sample file of the question is already in the page, so the three are submitted in this order.
  const facts = await withTimeout(Promise.all([long, waiting, question]), 120_000, "the three queued tasks").then((values) => values[2]);
  record.expect("Tasks run one at a time, and a question goes before a waiting task", order.join(" > ") === "running task > question > waiting task", order.join(" > "));
  record.expect("The question is answered correctly", (facts as { pages?: number }).pages === 600, JSON.stringify(facts));
  const afterQueue = client.snapshot();
  record.expect("Three queued tasks needed no further worker", afterQueue.created === beforeQueue.created, JSON.stringify(afterQueue));
  record.expect("Never more workers than this device is allowed", afterQueue.alive <= context.profile.maxWorkers, JSON.stringify(afterQueue));
  record.note("Workers so far", afterQueue);
};

const memory: SectionRun = async (context, record) => {
  // A WebAssembly memory never shrinks, so every measurement gets a worker of its own.
  const fresh = new EngineClient({ profile: context.profile, pool: { retireBytes: 0 } });
  const samples = context.samples;
  interface Measurement {
    job: string;
    inputMegabytes: number;
    largestFileMegabytes: number;
    memoryMegabytes: number;
    countedPeakMegabytes: number;
    factor: number;
    estimateMegabytes: number;
    milliseconds: number;
  }
  const measurements: Measurement[] = [];
  /**
   * Run one job in a fresh worker. `covered` says whether the estimate of the page has to hold
   * for it. `beside` is what a job is given besides its files - the pictures it places - and
   * what the page knows of the job besides the sizes of its files, which its estimate counts.
   */
  const measure = async (job: string, tool: EngineTool, files: JobFile[], options: Record<string, unknown>, covered: boolean, beside: { assets?: JobAsset[]; facts?: JobFacts } = {}): Promise<Measurement | null> => {
    try {
      const sizes = files.map((file) => file.blob.size);
      const estimate = estimatePeakBytes(tool, sizes, options, beside.facts);
      if (assess(estimate, context.profile.budgetBytes) === "refuse") {
        record.skip(job, `Estimated at ${megabytes(estimate)} MB, which is more than this device class is given (${megabytes(context.profile.budgetBytes)} MB).`);
        return null;
      }
      const result = await withTimeout(fresh.run(tool, files, options, { accepted: true, seed: "memory", memoryLimit: 0, assets: beside.assets, facts: beside.facts }).done, 180_000, job);
      const measurement: Measurement = {
        job,
        inputMegabytes: megabytes(result.metrics.inputBytes),
        largestFileMegabytes: megabytes(Math.max(...sizes)),
        memoryMegabytes: megabytes(result.metrics.memoryBytes),
        countedPeakMegabytes: megabytes(result.metrics.enginePeakBytes),
        factor: Math.round((result.metrics.memoryBytes / result.metrics.inputBytes) * 100) / 100,
        estimateMegabytes: megabytes(estimate),
        milliseconds: Math.round(result.metrics.milliseconds),
      };
      measurements.push(measurement);
      if (covered) {
        record.expect(`${job}: the memory taken is within the estimate`, result.metrics.memoryBytes <= estimate, `${measurement.memoryMegabytes} MB taken, ${measurement.estimateMegabytes} MB estimated`, measurement);
      } else {
        record.note(`${job}: not covered by the estimate (text and structure, no pictures)`, measurement, "Guarded by the engine's own limit instead.");
      }
      return measurement;
    } catch (error) {
      record.expect(`${job}: runs`, false, describe(error));
      return null;
    }
  };
  /** Large files that have nothing in common: copies of one file would be stored once. */
  let made = 0;
  const large = (megabytesEach: number, count = 1): JobFile[] =>
    Array.from({ length: count }, () => {
      made += 1;
      return { blob: syntheticPdf(megabytesEach, made), name: `large-${megabytesEach}-${made}.pdf` };
    });
  const password = { password: "check" };

  // Several files into one result: all of them are held, and the one being read a second time.
  await measure("merge 2 picture files (16 MB)", "merge-pdf", await samples.repeated("photos.pdf", 2), {}, true);
  await measure("merge 8 picture files (64 MB)", "merge-pdf", await samples.repeated("photos.pdf", 8), {}, true);
  await measure("merge 8 scans (93 MB)", "merge-pdf", await samples.repeated("scanned.pdf", 8), {}, true);
  await measure("merge 4 different files of 16 MB", "merge-pdf", large(16, 4), {}, true);
  await measure("organize: pages of a picture file and a scan (20 MB)", "organize-pdf", await samples.files([{ name: "photos.pdf" }, { name: "scanned.pdf" }]), { pages: [{ source: 1, page: 1 }, { source: 0, page: 2 }, { blank: true }, { source: 0, page: 1 }] }, true);
  await measure("merge 8 text files of 600 pages (4 MB)", "merge-pdf", await samples.repeated("large-600-pages.pdf", 8), {}, false);

  // One file at a time: what the largest file needs, however many files there are.
  const single = await measure("protect a picture file (8 MB)", "protect-pdf", await samples.repeated("photos.pdf", 1), password, true);
  await measure("protect a scan (12 MB)", "protect-pdf", await samples.repeated("scanned.pdf", 1), password, true);
  const eight = await measure("protect 8 picture files in one task (64 MB)", "protect-pdf", await samples.repeated("photos.pdf", 8), password, true);
  const sixteen = await measure("protect 16 picture files in one task (129 MB)", "protect-pdf", await samples.repeated("photos.pdf", 16), password, true);
  // Small and large in turn: a job that kept something small from every file would leave holes of every size.
  const mixedSizes = [4, 16, 6, 14, 8, 12, 16];
  const mixed = await measure(`protect ${mixedSizes.length} different files of ${mixedSizes.join(", ")} MB in one task`, "protect-pdf", mixedSizes.flatMap((megabytesEach) => large(megabytesEach)), password, true);
  const largestAlone = await measure("protect one file of 16 MB", "protect-pdf", large(16), password, true);
  await measure("split a picture file into its pages (8 MB)", "split-pdf", await samples.repeated("photos.pdf", 1), { mode: "each" }, true);
  await measure("page numbers in other alphabets on a picture file (8 MB)", "add-page-numbers", await samples.repeated("photos.pdf", 1), { template: "Страница {n} / 頁" }, true);
  await measure("a watermark on a scan (12 MB)", "add-watermark", await samples.repeated("scanned.pdf", 1), { type: "text", text: "DRAFT", rotation: 45 }, true);
  await measure("repair a scan (12 MB)", "repair-pdf", await samples.repeated("scanned.pdf", 1), {}, true);
  await measure("rotate 600 pages of text (0.5 MB)", "rotate-pdf", await samples.repeated("large-600-pages.pdf", 1), { angle: 90 }, false);
  const oneLarge: Array<Measurement | null> = [
    await measure("protect one file of 64 MB", "protect-pdf", large(64), password, true),
    await measure("rotate one file of 64 MB", "rotate-pdf", large(64), { angle: 90 }, true),
    await measure("split one file of 64 MB into its pages", "split-pdf", large(64), { mode: "each" }, true),
    await measure("page numbers on one file of 64 MB", "add-page-numbers", large(64), {}, true),
    // A tool that puts something on pages reads the file, changes it and writes it, like these.
    await measure("text typed on a page of one file of 64 MB", "add-text", large(64), { elements: [{ type: "text", page: 1, x: 0.1, y: 0.05, text: "Checked" }] }, true),
  ];

  // Pictures.
  await measure("20 JPEG pictures into one PDF (0.4 MB)", "jpg-to-pdf", await samples.repeated("landscape.jpg", 20), {}, true);
  await measure("100 JPEG pictures into one PDF (1.8 MB)", "jpg-to-pdf", await samples.repeated("landscape.jpg", 100), {}, true);
  await measure("400 JPEG pictures into one PDF (7.4 MB)", "jpg-to-pdf", await samples.repeated("landscape.jpg", 400), {}, true);
  await measure("a fax TIFF of 3 pages into a PDF (1.4 MB)", "png-to-pdf", await samples.repeated("fax.tiff", 1), {}, true);
  await measure("8 fax TIFF files into one PDF (11.5 MB)", "png-to-pdf", await samples.repeated("fax.tiff", 8), {}, true);

  // The tools that draw pages: what a page costs comes on top of the file.
  const report = await samples.repeated("report.pdf", 1);
  const photos = await samples.repeated("photos.pdf", 1);
  await measure("three pages of text as JPEG pictures at 150 dots per inch", "pdf-to-jpg", report, { quality: "normal" }, true);
  await measure("three pages of text as PNG pictures at 300 dots per inch", "pdf-to-png", report, { quality: "high" }, true);
  await measure("a picture file (8 MB) as JPEG pictures at 300 dots per inch", "pdf-to-jpg", photos, { quality: "high" }, true);
  await measure("a picture file (8 MB) as PNG pictures at 300 dots per inch", "pdf-to-png", photos, { quality: "high" }, true);
  await measure("a scan (12 MB) as JPEG pictures at 300 dots per inch", "pdf-to-jpg", await samples.repeated("scanned.pdf", 1), { quality: "high" }, true);
  await measure("the photographs out of a picture file (8 MB)", "pdf-to-jpg", photos, { mode: "extract" }, true);
  await measure("600 pages of text as JPEG pictures at 96 dots per inch (0.5 MB)", "pdf-to-jpg", await samples.repeated("large-600-pages.pdf", 1), { quality: "screen" }, true);
  await measure("the text of 600 pages (0.5 MB)", "pdf-to-txt", await samples.repeated("large-600-pages.pdf", 1), {}, true);
  await measure("the white margins of a picture file (8 MB)", "crop-pdf", photos, { mode: "auto" }, true);

  // The tools that put something on pages. What they hold besides the file - a picture that is
  // placed, pages that become pictures - is counted by the estimate where the page knows it.
  const scan = await samples.repeated("scanned.pdf", 1);
  const logo = await samples.assets([{ key: "logo", name: "logo.png" }]);
  const onEveryPage = (pages: number, element: Record<string, unknown>): Array<Record<string, unknown>> => Array.from({ length: pages }, (_, index) => ({ ...element, page: index + 1 }));
  await measure("text, a rectangle and a drawing on a picture file (8 MB)", "edit-pdf", photos, { elements: [{ type: "text", page: 1, x: 0.2, y: 0.4, text: "Checked" }, { type: "rect", page: 2, x: 0.1, y: 0.6, w: 0.2, h: 0.1 }, { type: "ink", page: 3, strokes: [[[0.2, 0.2], [0.4, 0.3], [0.6, 0.2]]] }] }, true);
  await measure("a PNG picture on each page of a scan (12 MB)", "add-images", scan, { elements: onEveryPage(3, { type: "image", x: 0.6, y: 0.05, w: 0.3, h: 0.2, asset: "logo" }) }, true, { assets: logo, facts: { pictures: [{ bytes: logo[0].blob.size, kind: "png", pixels: 500 * 500 }] } });
  await measure("a note and a typed comment on each page of a picture file (8 MB)", "add-annotations", photos, { elements: [...onEveryPage(4, { type: "note", x: 0.85, y: 0.1, text: "Looked at" }), ...onEveryPage(4, { type: "comment", x: 0.1, y: 0.5, w: 0.4, h: 0.06, text: "A typed comment" })] }, true);
  await measure("a phrase highlighted wherever it stands in 600 pages of text (0.5 MB)", "highlight-text", await samples.repeated("large-600-pages.pdf", 1), { searches: ["stayed flat"] }, false);
  await measure("a line of text underlined in a file of three pages", "highlight-text", report, { elements: [{ type: "underline", page: 1, x: 0.12, y: 0.147, w: 0.5, h: 0.012 }] }, true);
  await measure("a form with every kind of field filled in and locked", "fill-pdf-forms", await samples.repeated("form-kinds.pdf", 1), { values: { "person.first": "Ada", remarks: "A remark that is long enough to be broken into lines.", agree: true, size: "L", city: "Reykjavík" }, flatten: true }, true);
  await measure("the remarks of one file and the form of another made part of their pages", "flatten-pdf", await samples.files([{ name: "annotated.pdf" }, { name: "form-kinds.pdf" }]), {}, true);
  await measure("a picture file (8 MB) flattened to pictures at 200 dots per inch", "flatten-pdf", photos, { rasterize: true }, true, { facts: { pages: 4 } });
  await measure("600 pages of text flattened to pictures at 96 dots per inch (0.5 MB)", "flatten-pdf", await samples.repeated("large-600-pages.pdf", 1), { rasterize: true, dpi: 96 }, true, { facts: { pages: 600 } });

  // The tools of step 3c. Each has a model of its own (src/engine/limits.ts): a file that is made
  // smaller or blacked out is open twice and gets new pictures, a web page holds the pictures of
  // the file written out as text, a comparison holds two files, and the two helpers from other
  // authors take memory of their own next to the engine's.
  const manyPages = await samples.repeated("large-600-pages.pdf", 1);
  const lines = Array.from({ length: 16_000 }, (_, index) => `Line ${index + 1}: the quick brown fox jumps over the lazy dog, and the dog does not mind.`).join("\n");
  const plainText: JobFile[] = [{ blob: new File([lines], "notes-1-mb.txt", { type: "text/plain" }), name: "notes-1-mb.txt" }];
  await measure(`plain text (${megabytes(plainText[0].blob.size)} MB) as pages`, "txt-to-pdf", plainText, {}, true);
  await measure("a picture file (8 MB) as a web page", "pdf-to-html", photos, { mode: "layout" }, true);
  await measure("a scan (12 MB) as a web page", "pdf-to-html", scan, { mode: "layout" }, true);
  await measure("600 pages of text as a web page (0.5 MB)", "pdf-to-html", manyPages, { mode: "flow" }, false);
  await measure("a picture file (8 MB) made smaller", "compress-pdf", photos, { level: "recommended" }, true);
  await measure("a scan (12 MB) made smaller as far as it goes", "compress-pdf", scan, { level: "extreme" }, true);
  await measure("a picture file (8 MB), a report and a scan (12 MB) made smaller in one task", "compress-pdf", [...photos, ...report, ...scan], { level: "recommended" }, true);
  await measure("a picture file (8 MB) optimized", "optimize-pdf", photos, {}, true);
  await measure("a picture file (8 MB) optimized and arranged for fast web view", "optimize-pdf", photos, { linearize: true }, true);
  await measure("a picture file (8 MB) and a scan (12 MB) compared by their look", "compare-pdf", [...photos, ...scan], { mode: "overlay" }, true);
  await measure("two versions of a report compared by their text", "compare-pdf", await samples.files([{ name: "report.pdf" }, { name: "report-v2.pdf" }]), { mode: "text" }, true);
  await measure("a box blacked out on each page of a picture file (8 MB)", "redact-pdf", photos, { elements: onEveryPage(4, { type: "redact", x: 0.3, y: 0.3, w: 0.3, h: 0.2 }) }, true);
  await measure("a box blacked out on each page of a scan (12 MB)", "redact-pdf", scan, { elements: onEveryPage(3, { type: "redact", x: 0.1, y: 0.1, w: 0.6, h: 0.1 }) }, true);
  await measure("a word blacked out wherever it stands in 600 pages of text (0.5 MB)", "redact-pdf", manyPages, { terms: ["committee"] }, true);
  await measure("a part of each page of a picture file (8 MB) erased in the editor", "edit-pdf", photos, { elements: onEveryPage(4, { type: "erase", x: 0.2, y: 0.2, w: 0.2, h: 0.1 }) }, true);
  await measure("the places of a word in 600 pages of text (0.5 MB)", "find-text", manyPages, { terms: ["committee"] }, true);
  await measure("the text of a scan (12 MB) recognised", "pdf-to-txt", scan, { ocr: true }, true);

  // The tools of step 4b. Fast web view as a tool of its own is the work of qpdf alone, on the
  // file as it came; the slides of a presentation are the pictures of the pages, kept until the
  // presentation is written; and a signature is added to the file as it came - or, when a mark
  // comes with the certificate, to the file written anew, which is then read once more.
  await measure("a picture file (8 MB) arranged for fast web view", "linearize-pdf", photos, {}, true);
  await measure("a scan (12 MB) arranged for fast web view", "linearize-pdf", scan, {}, true);
  await measure("a picture file (8 MB) as a presentation", "pdf-to-powerpoint", photos, {}, true, { facts: { pages: 4 } });
  await measure("600 pages of text as a presentation (0.5 MB)", "pdf-to-powerpoint", manyPages, {}, true, { facts: { pages: 600 } });
  const certificate = await samples.assets([{ key: "certificate", name: "signer.p12" }]);
  const signer = { certificatePassword: "p12-PASSWORD-7f3a" };
  await measure("a scan (12 MB) signed with a certificate", "sign-pdf", scan, signer, true, { assets: certificate });
  await measure("600 pages of text signed with a certificate (0.5 MB)", "sign-pdf", manyPages, signer, false, { assets: certificate });
  await measure("one file of 64 MB signed with a certificate", "sign-pdf", large(64), signer, true, { assets: certificate });
  await measure("a text placed on one file of 64 MB, which is then signed", "sign-pdf", large(64), { ...signer, elements: [{ type: "text", page: 1, x: 0.1, y: 0.05, text: "Signed" }] }, true, { assets: certificate });

  if (context.settings.heavy) {
    oneLarge.push(await measure("protect one file of 128 MB", "protect-pdf", large(128), password, true));
    await measure("protect 3 different files of 64 MB in one task", "protect-pdf", large(64, 3), password, true);
    await measure("merge 2 different files of 64 MB", "merge-pdf", large(64, 2), {}, true);
    await measure("merge 8 different files of 32 MB", "merge-pdf", large(32, 8), {}, true);
    await measure("merge a file of 8 MB with one of 120 MB", "merge-pdf", [...large(8), ...large(120)], {}, true);
    await measure("merge 24 picture files (193 MB)", "merge-pdf", await samples.repeated("photos.pdf", 24), {}, true);
    await measure("merge 48 picture files (386 MB)", "merge-pdf", await samples.repeated("photos.pdf", 48), {}, true);
    await measure("merge 32 text files of 600 pages (16 MB)", "merge-pdf", await samples.repeated("large-600-pages.pdf", 32), {}, false);
  } else {
    record.skip("Jobs of several hundred megabytes", "Left out on this run (add ?heavy=1 to include them).");
  }

  if (single && eight && sixteen) {
    record.expect(
      "A task with many files needs what its largest file needs: eight and sixteen files take no more than one",
      eight.memoryMegabytes <= single.memoryMegabytes * 1.1 + 1 && sixteen.memoryMegabytes <= single.memoryMegabytes * 1.1 + 1,
      `${sixteen.memoryMegabytes} MB for sixteen, ${eight.memoryMegabytes} MB for eight, ${single.memoryMegabytes} MB for one`,
      { oneFile: single.memoryMegabytes, eightFiles: eight.memoryMegabytes, sixteenFiles: sixteen.memoryMegabytes },
    );
  }
  if (mixed && largestAlone) {
    record.expect(
      "Files of different sizes, small and large in turn, need what the largest of them needs alone",
      mixed.memoryMegabytes <= largestAlone.memoryMegabytes * 1.1 + 1,
      `${mixed.memoryMegabytes} MB for the seven files, ${largestAlone.memoryMegabytes} MB for the largest alone`,
      { sevenFiles: mixed.memoryMegabytes, largestAlone: largestAlone.memoryMegabytes },
    );
  }
  // The design goal for a tool that works on one document: twice the file and a fixed part.
  const goals = oneLarge.filter((entry): entry is Measurement => entry !== null);
  if (goals.length) {
    const beyond = goals.filter((entry) => entry.memoryMegabytes > 2 * entry.largestFileMegabytes + 16);
    record.expect(
      "A large file needs no more than twice its size and a fixed 16 MB",
      beyond.length === 0,
      beyond.map((entry) => `${entry.job}: ${entry.memoryMegabytes} MB for ${entry.largestFileMegabytes} MB`).join("; "),
      goals.map((entry) => ({ job: entry.job, fileMegabytes: entry.largestFileMegabytes, memoryMegabytes: entry.memoryMegabytes, timesTheFile: Math.round((entry.memoryMegabytes / entry.largestFileMegabytes) * 100) / 100 })),
    );
  }
  record.note("Workers used for the measurements", fresh.snapshot());

  // The engine's own limit: a task that needs more than it was given stops by itself.
  const limited = await failureOf(withTimeout(fresh.run("merge-pdf", await samples.repeated("photos.pdf", 8), {}, { accepted: true, memoryLimit: 64 * MB }).done, 120_000, "the job with a limit"));
  const detail = limited instanceof EngineError ? limited.detail : {};
  record.expect(
    "A job that needs more than its limit ends as “out of memory”, refused by the engine",
    codeOf(limited) === LOCAL_CODES.outOfMemory && detail.refusedBy === "engine limit" && Number(detail.used) <= 64 * MB,
    describe(limited),
    detail,
  );
  // The same limit approached step by step: how far a merge gets with 96 MB, and what happens then.
  const steps: Array<{ files: number; inputMegabytes: number; outcome: string }> = [];
  for (const count of [4, 8, 12, 16]) {
    const input = await samples.repeated("photos.pdf", count);
    const outcome = await failureOf(withTimeout(fresh.run("merge-pdf", input, {}, { accepted: true, memoryLimit: 96 * MB }).done, 120_000, `the merge of ${count} files`));
    steps.push({ files: count, inputMegabytes: megabytes(count * input[0].blob.size), outcome: outcome === null ? "done" : codeOf(outcome) });
  }
  const lastDone = steps.filter((entry) => entry.outcome === "done").at(-1);
  const firstRefused = steps.find((entry) => entry.outcome !== "done");
  record.expect(
    "With a limit of 96 MB, merges work up to a size and are refused cleanly beyond it - none ends in between",
    Boolean(lastDone) && Boolean(firstRefused) && steps.every((entry) => entry.outcome === "done" || entry.outcome === LOCAL_CODES.outOfMemory) && steps.findIndex((entry) => entry.outcome !== "done") === steps.filter((entry) => entry.outcome === "done").length,
    JSON.stringify(steps),
    { lastThatWorked: lastDone, firstRefused, steps },
  );
  // A tool of step 2b at its limit: the engine refuses, the worker is replaced, nothing is half done.
  const numbered = await failureOf(withTimeout(fresh.run("add-page-numbers", await samples.repeated("photos.pdf", 1), {}, { accepted: true, memoryLimit: 12 * MB }).done, 120_000, "page numbers with a limit"));
  record.expect("Page numbers on a file that needs more than the limit end the same way", codeOf(numbered) === LOCAL_CODES.outOfMemory, describe(numbered), numbered instanceof EngineError ? numbered.detail : undefined);

  const afterLimit = await failureOf(
    fresh.run("merge-pdf", await samples.files(samples.find("merge-two").files), {}, { seed: samples.find("merge-two").seed }).done.then(async (result) => {
      const problems = await differences(samples.find("merge-two"), result);
      if (problems.length) {
        throw new Error(problems.join("; "));
      }
    }),
  );
  record.expect("After that the page works on, with a new worker", afterLimit === null && (fresh.snapshot().endings["out of memory"] ?? 0) >= 2, afterLimit ? describe(afterLimit) : JSON.stringify(fresh.snapshot()));
  fresh.dispose();

  // Admission before a task starts, on the smallest device class. Only the sizes of the files count.
  const phone = classifyDevice({ mobile: true });
  const small = new EngineClient({ profile: phone });
  const ofSize = (megabytesEach: number, count = 1): JobFile[] => Array.from({ length: count }, (_, index) => ({ blob: { size: megabytesEach * MB } as Blob, name: `file-${index + 1}.pdf` }));
  const budget = { budgetMegabytes: Math.round(phone.budgetBytes / MB), provisional: phone.provisional };
  const sixteenPhotos = await samples.repeated("photos.pdf", 16);
  const fortyPhotos = await samples.repeated("photos.pdf", 40);
  const calm = small.admit("merge-pdf", await samples.repeated("photos.pdf", 8));
  const warned = small.admit("merge-pdf", sixteenPhotos);
  const refused = small.admit("merge-pdf", fortyPhotos);
  record.expect(
    "On the smallest phone class a merge of 64 MB runs, one of 129 MB asks first and one of 322 MB is refused",
    calm.verdict === "run" && warned.verdict === "warn" && refused.verdict === "refuse" && assess(warned.estimateBytes, phone.budgetBytes) === "warn",
    `${calm.verdict} / ${warned.verdict} / ${refused.verdict}`,
    { ...budget, estimatesMegabytes: [megabytes(calm.estimateBytes), megabytes(warned.estimateBytes), megabytes(refused.estimateBytes)] },
  );
  const manySmall = small.admit("protect-pdf", ofSize(8, 20));
  const oneLarger = small.admit("protect-pdf", ofSize(64));
  const oneTooLarge = small.admit("protect-pdf", ofSize(128));
  record.expect(
    "There, a tool that works on one file at a time takes twenty files of 8 MB, asks first for one of 64 MB and refuses one of 128 MB",
    manySmall.verdict === "run" && oneLarger.verdict === "warn" && oneTooLarge.verdict === "refuse",
    `${manySmall.verdict} / ${oneLarger.verdict} / ${oneTooLarge.verdict}`,
    { ...budget, estimatesMegabytes: [megabytes(manySmall.estimateBytes), megabytes(oneLarger.estimateBytes), megabytes(oneTooLarge.estimateBytes)] },
  );
  const unasked = await failureOf(small.run("merge-pdf", sixteenPhotos, {}).done);
  const tooLarge = await failureOf(small.run("merge-pdf", fortyPhotos, {}, { accepted: true }).done);
  record.expect(
    "Neither starts a worker: the first needs the visitor's consent, the second is refused whatever the visitor says",
    codeOf(unasked) === LOCAL_CODES.tooLarge && (unasked as EngineError).detail.needsConfirmation === true && codeOf(tooLarge) === LOCAL_CODES.tooLarge && (tooLarge as EngineError).detail.needsConfirmation === false && small.snapshot().created === 0,
    `${describe(unasked)} | ${describe(tooLarge)} | ${JSON.stringify(small.snapshot())}`,
  );
  small.dispose();
  record.expect("No note of a running task is left in the page's storage", safeStorage("sessionStorage")?.getItem(TASK_NOTE_KEY) == null);
};

function safeStorage(kind: "sessionStorage" | "localStorage"): Storage | null {
  try {
    return window[kind];
  } catch {
    return null;
  }
}

/** Tries what must not work, from the page. Nothing here carries a visitor's data. */
async function probePage(sink: string): Promise<Record<string, string>> {
  const attempts: Record<string, string> = {};
  const attempt = async (name: string, action: () => unknown): Promise<void> => {
    try {
      await action();
      attempts[name] = "went through";
    } catch (error) {
      attempts[name] = `refused: ${error instanceof Error ? error.message : String(error)}`.slice(0, 200);
    }
  };
  const names = window as unknown as Record<string, unknown>;
  await attempt("fetch to another site", () => fetch(`${sink}/probe/page-fetch`, { mode: "no-cors" }));
  await attempt("fetch with a body", () => fetch("/probe/page-post", { method: "POST", body: "probe" }));
  await attempt("XMLHttpRequest with a body", () => {
    const request = new XMLHttpRequest();
    request.open("POST", "/probe/page-xhr");
    request.send("probe");
  });
  await attempt("XMLHttpRequest to another site", () => {
    const request = new XMLHttpRequest();
    request.open("GET", `${sink}/probe/page-xhr`);
    request.send();
  });
  await attempt("WebSocket", () => {
    const Socket = names.WebSocket as (new (address: string) => unknown) | undefined;
    if (!Socket) {
      throw new Error("WebSocket does not exist");
    }
    return new Socket(`${sink.replace(/^http/, "ws")}/probe/page-socket`);
  });
  await attempt("EventSource", () => {
    const Source = names.EventSource as (new (address: string) => unknown) | undefined;
    if (!Source) {
      throw new Error("EventSource does not exist");
    }
    return new Source(`${sink}/probe/page-events`);
  });
  await attempt("WebRTC connection", () => {
    const Connection = names.RTCPeerConnection as (new () => unknown) | undefined;
    if (!Connection) {
      throw new Error("RTCPeerConnection does not exist");
    }
    return new Connection();
  });
  await attempt("beacon", () => {
    if (navigator.sendBeacon(`${sink}/probe/page-beacon`, "probe")) {
      return;
    }
    throw new Error("sendBeacon answered false");
  });
  await attempt(
    "picture from another site (a request that could carry data in its address)",
    () =>
      new Promise<void>((resolve, reject) => {
        const picture = new Image();
        picture.onload = () => resolve();
        picture.onerror = () => reject(new Error("the picture was not loaded"));
        picture.src = `${sink}/probe/page-image?data=probe`;
        setTimeout(() => reject(new Error("no answer")), 3000);
      }),
  );
  await attempt(
    "script from another site",
    () =>
      new Promise<void>((resolve, reject) => {
        const script = document.createElement("script");
        script.onload = () => resolve();
        script.onerror = () => reject(new Error("the script was not loaded"));
        script.src = `${sink}/probe/page-script.js`;
        document.head.appendChild(script);
        setTimeout(() => reject(new Error("no answer")), 3000);
      }).finally(() => document.querySelectorAll(`script[src^="${sink}"]`).forEach((element) => element.remove())),
  );
  await attempt("inline script", () => {
    const marker = "__paperloomInlineProbe";
    const script = document.createElement("script");
    script.textContent = `window.${marker} = true;`;
    document.head.appendChild(script);
    script.remove();
    const ran = (window as unknown as Record<string, unknown>)[marker] === true;
    delete (window as unknown as Record<string, unknown>)[marker];
    if (!ran) {
      throw new Error("the script did not run");
    }
  });
  await attempt("code from text (eval)", () => {
    // The policy allows WebAssembly, not JavaScript made from text.
    return new Function("return 1")();
  });
  return attempts;
}

const network: SectionRun = async (context, record) => {
  const policy = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content") ?? null;
  const closed = (window as unknown as { __paperloomClosed?: string[] }).__paperloomClosed ?? null;
  const worker = await withTimeout(context.client.diagnose<{ closed: string[]; policyViolations: number }>({ command: "state" }).done, 60_000, "the worker's state");

  record.expect("Normal use caused no violation of the policy in the page", context.violations.length === 0, JSON.stringify(context.violations.slice(0, 5)));
  record.expect("Normal use caused no violation of the policy in the worker", worker.policyViolations === 0, String(worker.policyViolations));
  record.expect(
    "The worker has closed what it does not use, before its other code ran",
    ["fetch", "XMLHttpRequest", "WebSocket"].every((name) => worker.closed.includes(name)),
    `closed in the worker: ${worker.closed.join(", ")}`,
    worker.closed,
  );

  if (BUILT_SITE) {
    const scripts =
      (policy ?? "")
        .split(";")
        .map((part) => part.trim())
        .find((part) => part.startsWith("script-src ")) ?? "";
    record.expect(
      "The page carries a strict Content-Security-Policy of its own: nothing by default, no inline script, no code from text",
      policy !== null && /default-src 'none'/.test(policy) && scripts !== "" && !scripts.includes("'unsafe-inline'") && !scripts.includes("'unsafe-eval'"),
      policy ?? "no policy in the page",
      policy,
    );
    record.expect("The page has closed what it does not use, before any other script ran", closed !== null && ["WebSocket", "EventSource", "fetch", "XMLHttpRequest", "sendBeacon"].every((name) => closed.includes(name)), `closed in the page: ${(closed ?? []).join(", ")}`, closed);
  } else {
    record.skip("Policy and lock-down of the page", "This is the development server: its pages are not locked down, and their policy is wider than that of the built site. The built site is the one to check here (npm run build, npm run serve).");
  }

  const attempts = await probePage(context.settings.sink);
  await sleep(300);
  const mustBeRefused = BUILT_SITE ? Object.keys(attempts) : [];
  for (const [name, outcome] of Object.entries(attempts)) {
    if (mustBeRefused.includes(name)) {
      record.expect(`From the page: ${name} is refused`, outcome.startsWith("refused"), outcome, outcome);
    } else {
      record.note(`From the page: ${name}`, outcome);
    }
  }

  const fromWorker = await withTimeout(context.client.diagnose<{ attempts: Record<string, string>; policyViolations: number }>({ command: "network", foreign: context.settings.sink }).done, 60_000, "the probes in the worker");
  for (const [name, outcome] of Object.entries(fromWorker.attempts)) {
    record.expect(`From the worker: ${name} is refused`, outcome.startsWith("refused"), outcome, outcome);
  }
  record.note("Violations the policy reported for these attempts", { page: context.violations.length, worker: fromWorker.policyViolations, directives: [...new Set(context.violations.map((violation) => violation.directive))] });
  if (BUILT_SITE) {
    record.expect("The policy itself stopped attempts (it is not only the lock-down that holds)", context.violations.length > 0, "no violation was reported for any attempt");
  }
  // The probes are over: what follows counts as normal use again.
  context.violations.length = 0;
};

/** How many files a ZIP archive lists, or -1 if it does not end as an archive does. */
async function archiveEntries(archive: Blob): Promise<number> {
  const bytes = new Uint8Array(await archive.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const end = bytes.length - 22;
  return end >= 0 && view.getUint32(end, true) === 0x06054b50 ? view.getUint16(end + 10, true) : -1;
}

const download: SectionRun = async (context, record) => {
  // The way the tools do it: the results of one task go to a worker, which hands back one archive.
  const entry = context.samples.find("protect-several");
  const result = await runCase(context, context.client, entry);
  const zipped = await withTimeout(context.client.zip(result.outputs.map((output) => ({ name: output.name, blob: output.blob }))).done, 60_000, "the archive");
  const count = await archiveEntries(zipped);
  const payload = result.outputs.reduce((sum, output) => sum + output.size, 0);
  record.expect("Several results become one ZIP archive, built in the worker", count === result.outputs.length && zipped.type === "application/zip", `${count} entries for ${result.outputs.length} files`, {
    files: result.outputs.map((output) => output.name),
    archiveBytes: zipped.size,
    bookkeepingBytes: zipped.size - payload,
  });
  // A file cut into its pages: many small results.
  const pages = await runCase(context, context.client, context.samples.find("split-600-pages-by-50"));
  const pagesArchive = await withTimeout(context.client.zip(pages.outputs.map((output) => ({ name: output.name, blob: output.blob }))).done, 60_000, "the archive of the parts");
  record.expect("The parts of a split file become one archive too", (await archiveEntries(pagesArchive)) === pages.outputs.length && pages.outputs.length > 1, `${await archiveEntries(pagesArchive)} entries for ${pages.outputs.length} files`, {
    files: pages.outputs.length,
    archiveBytes: pagesArchive.size,
  });
  // A result is offered through an address that only this tab knows, and that can be withdrawn.
  const address = URL.createObjectURL(zipped);
  const fetched = await fetch(address).then((response) => response.blob());
  record.expect("A result can be read back through its address in this tab", fetched.size === zipped.size && (await sha256(fetched)) === (await sha256(zipped)));
  URL.revokeObjectURL(address);
  const gone = await failureOf(fetch(address));
  record.expect("Once withdrawn, the address gives nothing", gone !== null, "the address still works");
  context.files["results.zip"] = zipped;
  context.files[result.outputs[0].name] = result.outputs[0].blob;
};

const storage: SectionRun = async (context, record) => {
  const allowed = new Set([TASK_NOTE_KEY, LEARNED_LIMIT_KEY]);
  const keys = (store: Storage | null): string[] => (store ? Array.from({ length: store.length }, (_, index) => store.key(index) ?? "") : []);
  const local = keys(safeStorage("localStorage"));
  const session = keys(safeStorage("sessionStorage"));
  // Development builds of Next.js keep notes of their own; only what this application writes is judged.
  const ours = (key: string): boolean => key.startsWith("paperloom");
  const foreign = [...local, ...session].filter((key) => !ours(key));
  record.expect("Only the two documented notes can exist in the browser's storage", [...local, ...session].filter(ours).every((key) => allowed.has(key)), [...local, ...session].join(", "), { localStorage: local, sessionStorage: session });
  record.expect("No note of a running task is left", !session.includes(TASK_NOTE_KEY));
  record.expect("No limit was learned on this run (no task ended with the page)", !local.includes(LEARNED_LIMIT_KEY), safeStorage("localStorage")?.getItem(LEARNED_LIMIT_KEY) ?? "");
  if (foreign.length > 0) {
    record.note("Keys that are not this application's", foreign);
  }
  record.expect("The site sets no cookie", document.cookie === "", document.cookie);
  const databases = typeof indexedDB !== "undefined" && typeof indexedDB.databases === "function" ? (await indexedDB.databases()).map((database) => database.name ?? "") : null;
  if (databases) {
    record.expect("No database was created", databases.length === 0, databases.join(", "));
  } else {
    record.skip("Databases", "This browser cannot list them.");
  }
  if (typeof caches !== "undefined") {
    const names = await caches.keys().catch(() => null);
    if (names) {
      record.expect("No cache was created", names.length === 0, names.join(", "));
    }
  }
  if (navigator.serviceWorker && typeof navigator.serviceWorker.getRegistrations === "function") {
    const registrations = await navigator.serviceWorker.getRegistrations().catch(() => null);
    if (registrations) {
      record.expect("No service worker is registered", registrations.length === 0, String(registrations.length));
    }
  }
  const leftover = [...local, ...session].filter(ours).flatMap((key) => [safeStorage("localStorage")?.getItem(key), safeStorage("sessionStorage")?.getItem(key)]);
  const names = context.samples.manifest.samples.map((sample) => sample.name);
  record.expect("No file name is kept anywhere", !leftover.some((value) => value && names.some((name) => value.includes(name))));
  record.note("Workers at the end", context.client.snapshot());
};

/** Takes memory in steps, without a limit of the engine, until the browser gives no more. */
const ramp: SectionRun = async (context, record) => {
  // One worker for all steps: its memory has to add up.
  const client = new EngineClient({ profile: context.profile, pool: { retireBytes: Number.MAX_SAFE_INTEGER, keepWarm: true, watchdogMilliseconds: 120_000 } });
  const step = 256;
  let held = 0;
  let failure: unknown = null;
  const started = performance.now();
  for (let round = 0; round < 64 && failure === null; round += 1) {
    try {
      const answer = await withTimeout(client.diagnose<{ heldMegabytes: number }>({ command: "allocate", megabytes: step, limitBytes: 0 }).done, 120_000, "taking memory");
      held = answer.heldMegabytes;
    } catch (error) {
      failure = error;
    }
  }
  const detail = failure instanceof EngineError ? failure.detail : {};
  record.note("Memory held when the browser gave no more", { megabytes: held, milliseconds: Math.round(performance.now() - started) });
  record.expect("The end of memory arrives as “out of memory”, refused by the browser, and not as a wrong result", codeOf(failure) === LOCAL_CODES.outOfMemory && detail.refusedBy === "browser", failure ? describe(failure) : "64 steps were taken without a refusal", detail);
  const entry = context.samples.find("merge-two");
  const after = await failureOf(
    runCase(context, client, entry).then(async (result) => {
      const problems = await differences(entry, result);
      if (problems.length) {
        throw new Error(problems.join("; "));
      }
    }),
  );
  record.expect("The page is still there and the next task gives the right file", after === null, after ? describe(after) : undefined);
  record.note("Workers", client.snapshot());
  client.dispose();
};

/** Step 1 of the interruption check: a task is running when the page is ended from outside. */
const interrupt: SectionRun = async (context, record) => {
  forgetLearnedLimit();
  const estimate = 700 * MB;
  noteTaskStart("merge-pdf", estimate);
  record.expect("A running task has left its note", safeStorage("sessionStorage")?.getItem(TASK_NOTE_KEY) != null);
  record.note("What the note says", JSON.parse(safeStorage("sessionStorage")?.getItem(TASK_NOTE_KEY) ?? "null"));
  // The worker is busy from here on; whoever runs the check now ends the page (crash, kill or reload).
  void context.client.diagnose({ command: "aes", megabytes: 1_000_000, keyBytes: 32, cipher: "engine" }).done.catch(() => undefined);
  record.note("Now end this page from outside, then open it again with ?only=interrupted", "waiting");
};

/** Step 2: the page is back. */
const interrupted: SectionRun = async (context, record) => {
  const note = takeInterruptedTask();
  record.expect("The page notices that its last task ended with the page", note !== null && note.tool === "merge-pdf", JSON.stringify(note), note);
  const learned = readLearnedLimit();
  record.expect("What is kept is a size and a date, nothing else", learned !== null && Object.keys(learned).sort().join(",") === "bytes,date" && /^\d{4}-\d{2}-\d{2}$/.test(learned.date), JSON.stringify(learned), learned);
  const lowered = applyLearnedLimit(classifyDevice(readDeviceHints()), learned);
  record.expect("The device is offered a lower limit from now on", learned !== null && lowered.budgetBytes <= Math.floor(learned.bytes * 0.9) && assess(learned.bytes, lowered.budgetBytes) === "refuse", lowered.label, { budgetMegabytes: Math.round(lowered.budgetBytes / MB), label: lowered.label });
  record.expect("The note is taken once", takeInterruptedTask() === null);
  forgetLearnedLimit();
  record.expect("The learned limit can be forgotten again", readLearnedLimit() === null && context.profile.budgetBytes > 0);
};

const RUNS: Record<string, SectionRun> = { environment, loading, results, cipher, pool, memory, network, download, storage, ramp, interrupt, interrupted };

// --------------------------------------------------------------------------- the run

function browserFacts(profile: DeviceProfile): Record<string, unknown> {
  const hints = readDeviceHints();
  const data = (navigator as unknown as { userAgentData?: { brands?: Array<{ brand: string; version: string }>; mobile?: boolean; platform?: string } }).userAgentData;
  return {
    userAgent: navigator.userAgent,
    brands: data?.brands ?? null,
    platform: data?.platform ?? navigator.platform,
    language: navigator.language,
    deviceMemory: hints.deviceMemory ?? null,
    hardwareConcurrency: hints.hardwareConcurrency ?? null,
    mobile: hints.mobile,
    secureContext: window.isSecureContext,
    crossOriginIsolated: window.crossOriginIsolated,
    screen: `${window.screen.width} x ${window.screen.height} @ ${window.devicePixelRatio}`,
    deviceClass: profile.label,
  };
}

function emptyReport(): CheckReport {
  return {
    format: 1,
    started: new Date().toISOString(),
    finished: null,
    address: window.location.href,
    buildTarget: BUILT_SITE ? "static" : "development",
    browser: {},
    engine: {},
    sections: [],
    totals: { pass: 0, fail: 0, skipped: 0, info: 0 },
  };
}

function totals(sections: CheckSection[]): CheckReport["totals"] {
  const count = { pass: 0, fail: 0, skipped: 0, info: 0 };
  for (const section of sections) {
    for (const check of section.checks) {
      count[check.status] += 1;
    }
  }
  return count;
}

export async function runEngineCheck(settings: SuiteSettings): Promise<CheckOutcome> {
  // An earlier run of the interruption check may have left a learned limit; it must not shape this one.
  const profile = classifyDevice(readDeviceHints());
  const report: CheckReport = { ...emptyReport(), browser: browserFacts(profile), engine: { version: ENGINE_MANIFEST.engine, built: ENGINE_MANIFEST.built, modules: ENGINE_MANIFEST.modules } };
  const files: Record<string, Blob> = {};
  const violations: Context["violations"] = [];
  const onViolation = (event: SecurityPolicyViolationEvent): void => {
    violations.push({ directive: event.effectiveDirective || event.violatedDirective, blocked: event.blockedURI });
  };
  document.addEventListener("securitypolicyviolation", onViolation);

  const publish = (): void => {
    report.totals = totals(report.sections);
    settings.onUpdate({ ...report, sections: report.sections.map((section) => ({ ...section, checks: [...section.checks] })) });
  };

  const client = new EngineClient({ profile });
  let samples: Samples;
  try {
    samples = await Samples.load();
  } catch (error) {
    report.sections.push({ id: "samples", title: "Sample files", checks: [{ name: "The sample files are part of this build", status: "fail", detail: describe(error) }], milliseconds: 0 });
    report.finished = new Date().toISOString();
    publish();
    document.removeEventListener("securitypolicyviolation", onViolation);
    return { report, files };
  }
  const context: Context = { settings, samples, profile, client, files, violations, protectedCases: new Set() };

  const chosen = SECTIONS.filter((section) => (settings.only ? settings.only.includes(section.id) : !section.optional));
  for (const section of chosen) {
    const record = new Recorder();
    const entry: CheckSection = { id: section.id, title: section.title, checks: record.checks, milliseconds: 0 };
    report.sections.push(entry);
    publish();
    const started = performance.now();
    try {
      await RUNS[section.id](context, record);
    } catch (error) {
      record.add("The section ran to its end", "fail", describe(error));
    }
    entry.milliseconds = Math.round(performance.now() - started);
    publish();
  }

  // The interruption check leaves its worker busy on purpose.
  if (!chosen.some((section) => section.id === "interrupt")) {
    client.dispose();
  }
  document.removeEventListener("securitypolicyviolation", onViolation);
  report.finished = new Date().toISOString();
  publish();
  return { report, files };
}
