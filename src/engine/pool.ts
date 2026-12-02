/**
 * A small pool of engine workers.
 *
 * It is sized for a page that stays responsive and a device that stays cool, not for using every
 * processor (docs/09-phase-2-plan.md, section 5):
 *
 * - No worker exists until a task needs one, and never more than the device class allows.
 * - One task runs per tab; further tasks wait in line, short questions of the interface first.
 * - A part of a task starts only if its estimated memory fits the budget beside what is running.
 * - Cancelling ends the worker. Running WebAssembly cannot be interrupted by a message, so nothing
 *   weaker really stops the work. The next task gets a new worker.
 * - A worker is never used again after its engine stopped unexpectedly, ran out of memory, went
 *   silent, or was cancelled. An answer the engine gives on purpose - a wrong password, a damaged
 *   file - leaves it in a defined state, and the worker stays.
 * - WebAssembly memory grows and never shrinks. A worker that grew beyond a threshold is ended
 *   after its task, and an idle worker is ended after a short time (at once on phones).
 *
 * The pool knows nothing about PDF files: it moves messages. That keeps it testable without a
 * browser (tests/engine/pool.test.ts).
 */
import { EngineError, LOCAL_CODES, type WorkerAnswer } from "./protocol";

/** The part of a `Worker` the pool uses. */
export interface WorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
  onmessageerror?: ((event: unknown) => void) | null;
}

export interface Clock {
  now(): number;
  setTimeout(callback: () => void, milliseconds: number): unknown;
  clearTimeout(handle: unknown): void;
}

const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (callback, milliseconds) => setTimeout(callback, milliseconds),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface PoolSettings {
  createWorker: () => WorkerLike;
  /** The most workers alive at the same time. */
  maxWorkers: number;
  /** Everything the running parts may need together, in bytes (their estimates are added up). */
  budgetBytes: number;
  /** Keep an idle worker for `idleMilliseconds`. False on phones: a worker ends with its task. */
  keepWarm: boolean;
  idleMilliseconds?: number;
  /** A worker whose WebAssembly memory is larger than this after a task is ended instead of kept. */
  retireBytes?: number;
  /** A busy worker that gives no sign of life for this long is ended and its task fails. */
  watchdogMilliseconds?: number;
  clock?: Clock;
}

export type TaskKind = "question" | "task";

export interface TaskPart {
  /** Builds the message for the worker; `id` identifies the part in the answers. */
  message: (id: number) => unknown;
  /** Estimated peak memory of this part, in bytes. */
  estimateBytes: number;
}

export interface TaskRequest {
  kind: TaskKind;
  parts: TaskPart[];
  /** How many workers this task may use at once (the pool's cap still applies). Default 1. */
  maxWorkers?: number;
  /** Progress of the whole task, 0 to 1. */
  onProgress?: (fraction: number, message: string) => void;
}

export interface TaskHandle<Result> {
  /** The answers of the parts, in the order of the parts. */
  done: Promise<Result[]>;
  cancel(): void;
}

export interface PoolSnapshot {
  created: number;
  ended: number;
  alive: number;
  busy: number;
  waitingTasks: number;
  /** Why workers were ended, counted. */
  endings: Record<string, number>;
}

interface Slot {
  worker: WorkerLike;
  busy: { task: Task; part: number; id: number; lastSign: number } | null;
  idleTimer: unknown;
}

interface Task {
  request: TaskRequest;
  results: unknown[];
  fractions: number[];
  next: number;
  running: number;
  finished: number;
  settled: boolean;
  resolve: (results: unknown[]) => void;
  reject: (error: Error) => void;
}

function failure(code: string, message: string, detail: Record<string, unknown> = {}): EngineError {
  return new EngineError({ code, message, detail });
}

export class EnginePool {
  private readonly settings: Required<Omit<PoolSettings, "clock">> & { clock: Clock };
  private readonly slots: Slot[] = [];
  private readonly waiting: Task[] = [];
  private current: Task | null = null;
  private nextId = 1;
  private watchdog: unknown = null;
  private created = 0;
  private ended = 0;
  private readonly endings: Record<string, number> = {};
  private disposed = false;

  constructor(settings: PoolSettings) {
    this.settings = {
      idleMilliseconds: 30_000,
      retireBytes: 256 * 1024 * 1024,
      watchdogMilliseconds: 45_000,
      clock: systemClock,
      ...settings,
      maxWorkers: Math.max(1, Math.floor(settings.maxWorkers)),
    };
  }

  /** Run a task. It starts at once when nothing else runs, and waits in line otherwise. */
  submit<Result = unknown>(request: TaskRequest): TaskHandle<Result> {
    let task: Task | null = null;
    const done = new Promise<unknown[]>((resolve, reject) => {
      if (this.disposed) {
        reject(failure(LOCAL_CODES.cancelled, "The page is closing."));
        return;
      }
      if (request.parts.length === 0) {
        resolve([]);
        return;
      }
      const tooLarge = request.parts.find((part) => part.estimateBytes > this.settings.budgetBytes);
      if (tooLarge) {
        // A part that can never fit beside nothing else would wait for ever.
        reject(
          failure(LOCAL_CODES.tooLarge, "This task needs more memory than this device can safely give to it.", {
            estimateBytes: tooLarge.estimateBytes,
            budgetBytes: this.settings.budgetBytes,
          }),
        );
        return;
      }
      task = { request, results: new Array(request.parts.length), fractions: new Array(request.parts.length).fill(0), next: 0, running: 0, finished: 0, settled: false, resolve, reject };
      if (request.kind === "question") {
        // Questions of the interface go before waiting tasks, behind other questions.
        const position = this.waiting.findIndex((other) => other.request.kind !== "question");
        this.waiting.splice(position < 0 ? this.waiting.length : position, 0, task);
      } else {
        this.waiting.push(task);
      }
      this.schedule();
    });
    return {
      done: done as Promise<Result[]>,
      cancel: () => {
        if (task && !task.settled) {
          this.fail(task, failure(LOCAL_CODES.cancelled, "The task was cancelled."), "cancelled");
        }
      },
    };
  }

  /** End every worker and refuse what is waiting. Called when the page goes away. */
  dispose(): void {
    this.disposed = true;
    for (const task of [...this.waiting, ...(this.current ? [this.current] : [])]) {
      this.fail(task, failure(LOCAL_CODES.cancelled, "The page is closing."), "page closed");
    }
    for (const slot of [...this.slots]) {
      this.end(slot, "page closed");
    }
  }

  snapshot(): PoolSnapshot {
    return {
      created: this.created,
      ended: this.ended,
      alive: this.slots.length,
      busy: this.slots.filter((slot) => slot.busy).length,
      waitingTasks: this.waiting.length,
      endings: { ...this.endings },
    };
  }

  // ------------------------------------------------------------------------- scheduling

  private schedule(): void {
    if (!this.current) {
      this.current = this.waiting.shift() ?? null;
    }
    const task = this.current;
    if (!task) {
      return;
    }
    const allowed = Math.min(this.settings.maxWorkers, Math.max(1, task.request.maxWorkers ?? 1));
    while (task.next < task.request.parts.length && task.running < allowed) {
      const part = task.request.parts[task.next];
      // Memory decides before speed: a further part starts only if it fits beside what is running.
      if (task.running > 0 && this.runningEstimate() + part.estimateBytes > this.settings.budgetBytes) {
        break;
      }
      const slot = this.idleSlot() ?? this.createSlot();
      if (!slot) {
        break;
      }
      this.start(slot, task, task.next);
      task.next += 1;
    }
  }

  private runningEstimate(): number {
    let total = 0;
    for (const slot of this.slots) {
      if (slot.busy) {
        total += slot.busy.task.request.parts[slot.busy.part].estimateBytes;
      }
    }
    return total;
  }

  private idleSlot(): Slot | null {
    return this.slots.find((slot) => !slot.busy) ?? null;
  }

  private createSlot(): Slot | null {
    if (this.slots.length >= this.settings.maxWorkers) {
      return null;
    }
    let worker: WorkerLike;
    try {
      worker = this.settings.createWorker();
    } catch (error) {
      const task = this.current;
      if (task) {
        this.fail(task, failure(LOCAL_CODES.engineUnavailable, "This browser could not start a background worker for the processing engine.", { reason: error instanceof Error ? error.message : String(error) }), "could not start");
      }
      return null;
    }
    const slot: Slot = { worker, busy: null, idleTimer: null };
    worker.onmessage = (event) => this.receive(slot, event.data as WorkerAnswer);
    worker.onerror = (event) => this.broken(slot, event?.message || "The worker stopped with an error.");
    worker.onmessageerror = () => this.broken(slot, "A message from the worker could not be read.");
    this.slots.push(slot);
    this.created += 1;
    return slot;
  }

  private start(slot: Slot, task: Task, part: number): void {
    if (slot.idleTimer !== null) {
      this.settings.clock.clearTimeout(slot.idleTimer);
      slot.idleTimer = null;
    }
    const id = this.nextId;
    this.nextId += 1;
    slot.busy = { task, part, id, lastSign: this.settings.clock.now() };
    task.running += 1;
    try {
      slot.worker.postMessage(task.request.parts[part].message(id));
    } catch (error) {
      this.broken(slot, error instanceof Error ? error.message : "The task could not be handed to the worker.");
      return;
    }
    this.watch();
  }

  // ------------------------------------------------------------------------- answers

  private receive(slot: Slot, answer: WorkerAnswer): void {
    const busy = slot.busy;
    if (!busy || !answer || answer.id !== busy.id) {
      // An answer for a part that is no longer of interest.
      return;
    }
    busy.lastSign = this.settings.clock.now();
    const task = busy.task;
    if (answer.type === "alive") {
      return;
    }
    if (answer.type === "progress") {
      task.fractions[busy.part] = Math.max(0, Math.min(1, answer.fraction));
      const total = task.fractions.reduce((sum, fraction) => sum + fraction, 0) / task.fractions.length;
      task.request.onProgress?.(total, answer.message);
      return;
    }
    if (answer.type === "failed") {
      slot.busy = null;
      task.running -= 1;
      if (answer.fatal) {
        this.end(slot, answer.error.code === LOCAL_CODES.outOfMemory ? "out of memory" : "engine failure");
      } else {
        this.rest(slot, 0);
      }
      this.fail(task, new EngineError(answer.error), "task failed");
      return;
    }
    // done, or the answer to a diagnostic
    slot.busy = null;
    task.running -= 1;
    task.finished += 1;
    task.fractions[busy.part] = 1;
    task.results[busy.part] = answer.type === "done" ? answer.result : answer.value;
    this.rest(slot, answer.type === "done" ? answer.result.metrics.memoryBytes : answer.memoryBytes);
    if (task.finished === task.request.parts.length) {
      this.settle(task);
      task.resolve(task.results);
    }
    this.schedule();
  }

  /** The worker itself is broken: a script error, or a message that could not be delivered. */
  private broken(slot: Slot, reason: string): void {
    const task = slot.busy?.task ?? null;
    if (task) {
      task.running -= 1;
    }
    slot.busy = null;
    this.end(slot, "engine failure");
    if (task) {
      this.fail(task, failure(LOCAL_CODES.engineFailure, "The processing engine stopped unexpectedly. Nothing was changed; please try again.", { reason }), "task failed");
    }
  }

  /** What happens to a worker after a part: kept warm, or ended because it grew or the device is small. */
  private rest(slot: Slot, memoryBytes: number): void {
    if (!this.settings.keepWarm) {
      this.end(slot, "not kept on this device");
      return;
    }
    if (memoryBytes > this.settings.retireBytes) {
      this.end(slot, "memory given back");
      return;
    }
    slot.idleTimer = this.settings.clock.setTimeout(() => {
      slot.idleTimer = null;
      if (!slot.busy) {
        this.end(slot, "idle");
      }
    }, this.settings.idleMilliseconds);
  }

  private end(slot: Slot, why: string): void {
    const position = this.slots.indexOf(slot);
    if (position < 0) {
      return;
    }
    this.slots.splice(position, 1);
    if (slot.idleTimer !== null) {
      this.settings.clock.clearTimeout(slot.idleTimer);
      slot.idleTimer = null;
    }
    slot.worker.onmessage = null;
    slot.worker.onerror = null;
    slot.worker.onmessageerror = null;
    try {
      slot.worker.terminate();
    } catch {
      // A worker that is already gone.
    }
    this.ended += 1;
    this.endings[why] = (this.endings[why] ?? 0) + 1;
  }

  /** A task ends without a result: its running parts are stopped by ending their workers. */
  private fail(task: Task, error: Error, why: string): void {
    if (task.settled) {
      return;
    }
    for (const slot of [...this.slots]) {
      if (slot.busy?.task === task) {
        slot.busy = null;
        this.end(slot, why === "task failed" ? "another part failed" : why);
      }
    }
    const position = this.waiting.indexOf(task);
    if (position >= 0) {
      this.waiting.splice(position, 1);
    }
    this.settle(task);
    task.reject(error);
    this.schedule();
  }

  private settle(task: Task): void {
    task.settled = true;
    if (this.current === task) {
      this.current = null;
    }
  }

  // ------------------------------------------------------------------------- watchdog

  private watch(): void {
    if (this.watchdog !== null) {
      return;
    }
    const interval = Math.max(250, Math.floor(this.settings.watchdogMilliseconds / 4));
    const check = (): void => {
      this.watchdog = null;
      const now = this.settings.clock.now();
      for (const slot of [...this.slots]) {
        if (slot.busy && now - slot.busy.lastSign > this.settings.watchdogMilliseconds) {
          const task = slot.busy.task;
          slot.busy = null;
          task.running -= 1;
          this.end(slot, "no sign of life");
          this.fail(task, failure(LOCAL_CODES.timeout, "The processing engine stopped answering and was restarted. Please try again.", { silentMilliseconds: this.settings.watchdogMilliseconds }), "task failed");
        }
      }
      if (this.slots.some((slot) => slot.busy)) {
        this.watchdog = this.settings.clock.setTimeout(check, interval);
      }
    };
    this.watchdog = this.settings.clock.setTimeout(check, interval);
  }
}
