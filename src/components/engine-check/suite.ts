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
import { ENGINE_MANIFEST } from "@/engine/generated/manifest";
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
} from "@/engine/limits";
import { EngineError, LOCAL_CODES, type JobFile, type JobResult } from "@/engine/protocol";
import { STATIC_BUILD } from "@/lib/build-target";

import { sha256, sha256Plain } from "./sha256";
import type { CheckCase, CheckEntry, CheckManifest, CheckReport, CheckSection, CheckStatus } from "./types";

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
}

type SectionRun = (context: Context, record: Recorder) => Promise<void>;

function runCase(context: Context, client: EngineClient, entry: CheckCase, cipher?: "platform" | "engine"): Promise<JobResult> {
  return context.samples.files(entry.files).then((files) =>
    withTimeout(
      client.run(entry.tool, files, entry.options, { seed: entry.seed, cipher, bulkThreshold: context.samples.manifest.bulkThreshold, accepted: true }).done,
      120_000,
      entry.id,
    ),
  );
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

  const snapshot = context.client.snapshot();
  record.expect("All four tasks ran in one worker", snapshot.created === 1 && snapshot.alive <= 1, JSON.stringify(snapshot));
  const later = performance
    .getEntriesByType("resource")
    .map((entry) => entry.name)
    .filter(engineFile);
  record.expect("The page itself never fetches an engine module; its worker does", later.length === 0, later.join(", "));
};

const results: SectionRun = async (context, record) => {
  const cases = context.samples.manifest.cases;
  let agreed = 0;
  const started = performance.now();
  for (const entry of cases) {
    try {
      if (entry.fails) {
        const error = await failureOf(runCase(context, context.client, entry));
        const ok = error instanceof EngineError && error.code === entry.fails;
        record.expect(`${entry.id}: refused with ${entry.fails}`, ok, error ? describe(error) : "the job gave a result");
        agreed += ok ? 1 : 0;
        continue;
      }
      const result = await runCase(context, context.client, entry);
      const problems = await differences(entry, result);
      if (entry.modules && !entry.modules.includes("images") && result.metrics.modulesLoaded.includes(ENGINE_MANIFEST.modules.images.file)) {
        problems.push("the picture decoders were fetched for a JPEG");
      }
      record.expect(`${entry.id}: identical to the native engine`, problems.length === 0, problems.join("; "), {
        milliseconds: Math.round(result.metrics.milliseconds),
        inputMegabytes: megabytes(result.metrics.inputBytes),
      });
      agreed += problems.length === 0 ? 1 : 0;
    } catch (error) {
      record.expect(`${entry.id}: ${entry.fails ? `refused with ${entry.fails}` : "identical to the native engine"}`, false, describe(error));
    }
  }
  record.note("Cases that agree with the native engine", `${agreed} of ${cases.length}`, `${Math.round(performance.now() - started)} ms for all of them`);

  // Times: five runs of five jobs, in a worker that already holds the engine.
  const timings: Record<string, { bestMilliseconds: number; medianMilliseconds: number; inputMegabytes: number; outputMegabytes: number }> = {};
  for (const id of ["merge-600-pages-x4", "merge-pictures", "protect-pictures-aes256", "jpg-a4-margin", "png-webp-gif-tiff"]) {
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
  const snapshot = context.client.snapshot();
  record.expect("Refused jobs did not cost a worker", (snapshot.endings["engine failure"] ?? 0) === 0 && (snapshot.endings["out of memory"] ?? 0) === 0, JSON.stringify(snapshot));
};

const cipher: SectionRun = async (context, record) => {
  const platform = typeof crypto !== "undefined" && typeof crypto.subtle?.encrypt === "function";
  for (const entry of context.samples.manifest.cases.filter((candidate) => candidate.tool === "protect-pdf" && !candidate.fails)) {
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
    memoryMegabytes: number;
    countedPeakMegabytes: number;
    factor: number;
    estimateMegabytes: number;
    milliseconds: number;
  }
  const measurements: Measurement[] = [];
  const measure = async (job: string, tool: "merge-pdf" | "protect-pdf" | "jpg-to-pdf" | "png-to-pdf", files: JobFile[], covered: boolean): Promise<JobResult | null> => {
    try {
      const result = await withTimeout(fresh.run(tool, files, tool === "protect-pdf" ? { password: "check" } : {}, { accepted: true, seed: "memory", memoryLimit: 0 }).done, 180_000, job);
      const estimate = estimatePeakBytes(
        tool,
        files.map((file) => file.blob.size),
      );
      const measurement: Measurement = {
        job,
        inputMegabytes: megabytes(result.metrics.inputBytes),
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
      return result;
    } catch (error) {
      record.expect(`${job}: runs`, false, describe(error));
      return null;
    }
  };
  await measure("merge 2 picture files (16 MB)", "merge-pdf", await samples.repeated("photos.pdf", 2), true);
  await measure("merge 8 picture files (64 MB)", "merge-pdf", await samples.repeated("photos.pdf", 8), true);
  await measure("merge 8 scans (93 MB)", "merge-pdf", await samples.repeated("scanned.pdf", 8), true);
  await measure("protect a picture file (8 MB)", "protect-pdf", await samples.repeated("photos.pdf", 1), true);
  await measure("protect a scan (12 MB)", "protect-pdf", await samples.repeated("scanned.pdf", 1), true);
  await measure("protect 8 picture files in one task (64 MB)", "protect-pdf", await samples.repeated("photos.pdf", 8), true);
  await measure("merge 8 text files of 600 pages (4 MB)", "merge-pdf", await samples.repeated("large-600-pages.pdf", 8), false);
  await measure("20 JPEG pictures into one PDF (0.4 MB)", "jpg-to-pdf", await samples.repeated("landscape.jpg", 20), true);
  await measure("100 JPEG pictures into one PDF (1.8 MB)", "jpg-to-pdf", await samples.repeated("landscape.jpg", 100), true);
  await measure("400 JPEG pictures into one PDF (7.4 MB)", "jpg-to-pdf", await samples.repeated("landscape.jpg", 400), true);
  await measure("a fax TIFF of 2 pages into a PDF (1.4 MB)", "png-to-pdf", await samples.repeated("fax.tiff", 1), true);
  await measure("8 fax TIFF files into one PDF (11.5 MB)", "png-to-pdf", await samples.repeated("fax.tiff", 8), true);
  if (context.settings.heavy) {
    // One large file for Protect: the result of a merge, used as the next job's input.
    const merged = await measure("merge 8 picture files again, to get one file of 64 MB", "merge-pdf", await samples.repeated("photos.pdf", 8), true);
    if (merged) {
      await measure("protect one picture file of 64 MB", "protect-pdf", [{ blob: merged.outputs[0].blob, name: "merged.pdf" }], true);
    }
    await measure("merge 24 picture files (193 MB)", "merge-pdf", await samples.repeated("photos.pdf", 24), true);
    await measure("merge 48 picture files (386 MB)", "merge-pdf", await samples.repeated("photos.pdf", 48), true);
    await measure("merge 32 text files of 600 pages (16 MB)", "merge-pdf", await samples.repeated("large-600-pages.pdf", 32), false);
  } else {
    record.skip("Jobs of several hundred megabytes", "Left out on this run (add ?heavy=1 to include them).");
  }
  const several = measurements.find((entry) => entry.job.startsWith("protect 8"));
  const single = measurements.find((entry) => entry.job.startsWith("protect a picture file"));
  if (several && single) {
    record.expect("Eight files in one task need no more than one file", several.memoryMegabytes <= single.memoryMegabytes * 1.25 + 2, `${several.memoryMegabytes} MB for eight, ${single.memoryMegabytes} MB for one`);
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
  // The same limit approached step by step: how far a merge gets with 256 MB, and what happens then.
  const steps: Array<{ files: number; inputMegabytes: number; outcome: string }> = [];
  for (const count of [8, 12, 16, 20, 24]) {
    const input = await samples.repeated("photos.pdf", count);
    const outcome = await failureOf(withTimeout(fresh.run("merge-pdf", input, {}, { accepted: true, memoryLimit: 256 * MB }).done, 120_000, `the merge of ${count} files`));
    steps.push({ files: count, inputMegabytes: megabytes(count * input[0].blob.size), outcome: outcome === null ? "done" : codeOf(outcome) });
  }
  const lastDone = steps.filter((entry) => entry.outcome === "done").at(-1);
  const firstRefused = steps.find((entry) => entry.outcome !== "done");
  record.expect(
    "With a limit of 256 MB, merges work up to a size and are refused cleanly beyond it - none ends in between",
    Boolean(lastDone) && Boolean(firstRefused) && steps.every((entry) => entry.outcome === "done" || entry.outcome === LOCAL_CODES.outOfMemory) && steps.findIndex((entry) => entry.outcome !== "done") === steps.filter((entry) => entry.outcome === "done").length,
    JSON.stringify(steps),
    { lastThatWorked: lastDone, firstRefused, steps },
  );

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

  // Admission before a task starts, on the smallest device class.
  const phone = classifyDevice({ mobile: true });
  const small = new EngineClient({ profile: phone });
  const eight = await samples.repeated("photos.pdf", 8);
  const forty = await samples.repeated("photos.pdf", 40);
  const warned = small.admit("merge-pdf", eight);
  const refused = small.admit("merge-pdf", forty);
  record.expect(
    "On the smallest phone class a 64 MB merge asks first and a 322 MB merge is refused",
    warned.verdict === "warn" && refused.verdict === "refuse" && assess(warned.estimateBytes, phone.budgetBytes) === "warn",
    `${warned.verdict} / ${refused.verdict}`,
    { budgetMegabytes: Math.round(phone.budgetBytes / MB), estimatesMegabytes: [megabytes(warned.estimateBytes), megabytes(refused.estimateBytes)], provisional: phone.provisional },
  );
  const unasked = await failureOf(small.run("merge-pdf", eight, {}).done);
  const tooLarge = await failureOf(small.run("merge-pdf", forty, {}, { accepted: true }).done);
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

  if (STATIC_BUILD) {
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
    record.skip("Policy and lock-down of the page", "This is a build with a server: its pages upload files and are not locked down. The static build is the one to check here.");
  }

  const attempts = await probePage(context.settings.sink);
  await sleep(300);
  const mustBeRefused = STATIC_BUILD ? Object.keys(attempts) : [];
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
  if (STATIC_BUILD) {
    record.expect("The policy itself stopped attempts (it is not only the lock-down that holds)", context.violations.length > 0, "no violation was reported for any attempt");
  }
  // The probes are over: what follows counts as normal use again.
  context.violations.length = 0;
};

const download: SectionRun = async (context, record) => {
  const entry = context.samples.find("protect-several");
  const result = await runCase(context, context.client, entry);
  const zipped = await withTimeout(context.client.diagnose<{ blob: Blob; size: number }>({ command: "zip", files: result.outputs.map((output) => ({ name: output.name, blob: output.blob })) }).done, 60_000, "the archive");
  const bytes = new Uint8Array(await zipped.blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const end = bytes.length - 22;
  const count = end >= 0 && view.getUint32(end, true) === 0x06054b50 ? view.getUint16(end + 10, true) : -1;
  const payload = result.outputs.reduce((sum, output) => sum + output.size, 0);
  record.expect("Several results become one ZIP archive, built in the worker", count === result.outputs.length && zipped.blob.type === "application/zip", `${count} entries for ${result.outputs.length} files`, {
    files: result.outputs.map((output) => output.name),
    archiveBytes: zipped.blob.size,
    bookkeepingBytes: zipped.blob.size - payload,
  });
  // A result is offered through an address that only this tab knows, and that can be withdrawn.
  const address = URL.createObjectURL(zipped.blob);
  const fetched = await fetch(address).then((response) => response.blob());
  record.expect("A result can be read back through its address in this tab", fetched.size === zipped.blob.size && (await sha256(fetched)) === (await sha256(zipped.blob)));
  URL.revokeObjectURL(address);
  const gone = await failureOf(fetch(address));
  record.expect("Once withdrawn, the address gives nothing", gone !== null, "the address still works");
  context.files["results.zip"] = zipped.blob;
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
  if (STATIC_BUILD) {
    record.expect("The site sets no cookie", document.cookie === "", document.cookie);
  } else {
    record.note("Cookies visible to the page", document.cookie || "none");
  }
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
    buildTarget: STATIC_BUILD ? "static" : "server",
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
  const context: Context = { settings, samples, profile, client, files, violations };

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
