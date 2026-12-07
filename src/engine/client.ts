/**
 * The engine as the interface uses it: run a tool on files, ask about a file, pack results, cancel.
 *
 * Its callers are the places of the interface that have something to ask of it - what a chosen
 * document holds (use-chosen-files), the task itself (use-job), the fields of a form, what a text
 * search finds, what a file says about itself - and the check page.
 */
import { applyLearnedLimit, assess, classifyDevice, estimatePeakBytes, noteTaskEnd, noteTaskStart, readDeviceHints, readLearnedLimit, type DeviceProfile, type JobFacts, type Verdict } from "./limits";
import { EnginePool, type PoolSettings, type PoolSnapshot, type TaskHandle, type WorkerLike } from "./pool";
import { EngineError, LOCAL_CODES, isEngineQuestion, type DiagnosticCommand, type EngineQuestion, type EngineTool, type JobAsset, type JobFile, type JobRequest, type JobResult, type WorkerRequest } from "./protocol";

export interface RunSettings {
  onProgress?: (fraction: number, message: string) => void;
  /** Files that are used, not worked on: the picture of a watermark, a picture that is placed on a page. */
  assets?: JobAsset[];
  /** What the page knows about the task besides the sizes of its files: for the estimate only. */
  facts?: JobFacts;
  /** The visitor has seen the warning for a task between half and the whole of the device budget. */
  accepted?: boolean;
  /** Tests and the check page only. */
  seed?: string;
  cipher?: "platform" | "engine";
  bulkThreshold?: number;
  /** Tests and the check page only: another memory limit for the engine than the device budget. Zero removes it. */
  memoryLimit?: number;
}

export interface Admission {
  verdict: Verdict;
  estimateBytes: number;
  budgetBytes: number;
}

export interface Running<Result> {
  done: Promise<Result>;
  cancel(): void;
}

function startEngineWorker(): WorkerLike {
  // The bundler turns this into a script of its own that is fetched when the first worker starts.
  return new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "paperloom-engine" }) as unknown as WorkerLike;
}

export class EngineClient {
  readonly profile: DeviceProfile;
  private readonly poolSettings: Partial<PoolSettings>;
  private current: EnginePool | null = null;
  /** What the pools of this client have done so far, the ended ones included. */
  private readonly past: PoolSnapshot = { created: 0, ended: 0, alive: 0, busy: 0, waitingTasks: 0, endings: {} };
  private readonly onLeave = (): void => this.leave();

  constructor(settings: { profile?: DeviceProfile; pool?: Partial<PoolSettings> } = {}) {
    this.profile = settings.profile ?? applyLearnedLimit(classifyDevice(readDeviceHints()), readLearnedLimit());
    this.poolSettings = settings.pool ?? {};
    if (typeof window !== "undefined") {
      // Leaving the page cancels what is running. A page that is merely put aside by the browser
      // and comes back later starts again with fresh workers.
      window.addEventListener("pagehide", this.onLeave);
    }
  }

  /** The pool exists from the first task on, so that a page that never runs one creates nothing. */
  private get pool(): EnginePool {
    this.current ??= new EnginePool({
      createWorker: startEngineWorker,
      maxWorkers: this.profile.maxWorkers,
      budgetBytes: this.profile.budgetBytes,
      keepWarm: this.profile.keepWarm,
      // A worker that grew beyond an eighth of the budget gives its memory back by ending.
      retireBytes: Math.floor(this.profile.budgetBytes / 8),
      ...this.poolSettings,
    });
    return this.current;
  }

  /**
   * The visitor leaves the page on purpose: workers end, and the note of a running task goes with
   * them. Only a page that is ended from outside - by the browser or the system, without this
   * event - leaves its note behind (src/engine/limits.ts).
   */
  private leave(): void {
    if (this.current) {
      const done = this.current.snapshot();
      this.current.dispose();
      const after = this.current.snapshot();
      this.past.created += after.created;
      this.past.ended += after.ended;
      for (const [why, count] of Object.entries(after.endings)) {
        this.past.endings[why] = (this.past.endings[why] ?? 0) + count;
      }
      this.current = null;
      if (done.busy > 0 || done.waitingTasks > 0) {
        noteTaskEnd();
      }
    }
  }

  /** Whether a task fits this device: run it, warn first, or refuse. */
  admit(tool: EngineTool, files: Array<{ blob: Blob }>, options: Record<string, unknown> = {}, facts: JobFacts = {}): Admission {
    const estimateBytes = estimatePeakBytes(
      tool,
      files.map((file) => file.blob.size),
      options,
      facts,
    );
    return { verdict: assess(estimateBytes, this.profile.budgetBytes), estimateBytes, budgetBytes: this.profile.budgetBytes };
  }

  /** Run a tool. The result holds `Blob`s that exist in this tab only. */
  run(tool: EngineTool, files: JobFile[], options: Record<string, unknown>, settings: RunSettings = {}): Running<JobResult> {
    const admission = this.admit(tool, files, options, settings.facts);
    if (admission.verdict === "refuse" || (admission.verdict === "warn" && !settings.accepted)) {
      const refused = admission.verdict === "refuse";
      return {
        done: Promise.reject(
          new EngineError({
            code: LOCAL_CODES.tooLarge,
            message: refused
              ? "This task is too large to be processed safely on this device."
              : "This task is large for this device. Processing may fail or slow the device down; confirm to try anyway.",
            detail: { ...admission, needsConfirmation: !refused },
          }),
        ),
        cancel: () => undefined,
      };
    }
    const job: JobRequest = {
      tool,
      files,
      assets: settings.assets,
      options,
      // The engine itself refuses to take more than the device budget, whatever the estimate said.
      memoryLimit: settings.memoryLimit ?? this.profile.budgetBytes,
      seed: settings.seed,
      cipher: settings.cipher,
      bulkThreshold: settings.bulkThreshold,
    };
    const question = isEngineQuestion(tool);
    if (!question) {
      noteTaskStart(tool, admission.estimateBytes);
    }
    const handle: TaskHandle<JobResult> = this.pool.submit<JobResult>({
      kind: question ? "question" : "task",
      parts: [{ message: (id): WorkerRequest => ({ type: "run", id, job }), estimateBytes: Math.min(admission.estimateBytes, this.profile.budgetBytes) }],
      onProgress: settings.onProgress,
    });
    const done = handle.done.then((results) => results[0]);
    if (!question) {
      // Whatever way the task ends that the page can see, the note goes. Only the end of the page leaves it.
      done.then(
        () => noteTaskEnd(),
        () => noteTaskEnd(),
      );
    }
    return { done, cancel: handle.cancel };
  }

  /**
   * A question about one file, which goes before waiting tasks: "describe-pdf" - can it be opened,
   * with this password, and how many pages has it -, "document-info" - what does it say about
   * itself -, "form-fields", or "find-text" - where on its pages does a text stand, which comes
   * with what is looked for (`options`).
   */
  ask(question: EngineQuestion, file: JobFile, options: Record<string, unknown> = {}): Running<Record<string, unknown>> {
    // A question is not asked twice: where the task itself would ask the visitor first, the
    // question goes ahead - the engine's own limit stops it if the device cannot take it.
    const running = this.run(question, [file], options, { accepted: true });
    return { done: running.done.then((result) => result.stats), cancel: running.cancel };
  }

  describe(file: JobFile): Running<Record<string, unknown>> {
    return this.ask("describe-pdf", file);
  }

  /** Several results as one ZIP archive, put together in a worker without copying the files. */
  zip(files: Array<{ name: string; blob: Blob }>): Running<Blob> {
    const handle = this.pool.submit<{ blob: Blob }>({ kind: "task", parts: [{ message: (id): WorkerRequest => ({ type: "zip", id, files }), estimateBytes: 0 }] });
    return { done: handle.done.then((results) => results[0].blob), cancel: handle.cancel };
  }

  /** A measurement for the check page. */
  diagnose<Value = unknown>(diagnostic: DiagnosticCommand, estimateBytes = 0): Running<Value> {
    const handle = this.pool.submit<Value>({ kind: "task", parts: [{ message: (id): WorkerRequest => ({ type: "diagnostic", id, diagnostic }), estimateBytes }] });
    return { done: handle.done.then((results) => results[0]), cancel: handle.cancel };
  }

  snapshot(): PoolSnapshot {
    const now = this.current?.snapshot() ?? { created: 0, ended: 0, alive: 0, busy: 0, waitingTasks: 0, endings: {} };
    const endings = { ...this.past.endings };
    for (const [why, count] of Object.entries(now.endings)) {
      endings[why] = (endings[why] ?? 0) + count;
    }
    return { created: this.past.created + now.created, ended: this.past.ended + now.ended, alive: now.alive, busy: now.busy, waitingTasks: now.waitingTasks, endings };
  }

  /** End every worker and stop listening. For a client that is no longer needed. */
  dispose(): void {
    this.leave();
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", this.onLeave);
    }
  }
}
