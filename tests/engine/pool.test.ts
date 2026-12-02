/**
 * The worker pool, with workers that are scripted by the test: what is created and when, what
 * waits, what is ended and why (docs/09-phase-2-plan.md, section 5).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { EnginePool, type Clock, type PoolSettings, type TaskPart, type WorkerLike } from "../../src/engine/pool";
import { EngineError, LOCAL_CODES, type WorkerAnswer } from "../../src/engine/protocol";

const MB = 1024 * 1024;

class FakeWorker implements WorkerLike {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message?: string }) => void) | null = null;
  onmessageerror: ((event: unknown) => void) | null = null;
  readonly received: Array<{ id: number; label: string }> = [];
  ended = false;

  postMessage(message: unknown): void {
    this.received.push(message as { id: number; label: string });
  }

  terminate(): void {
    this.ended = true;
  }

  /** The id of the part this worker is busy with. */
  get current(): number {
    return (this.received.at(-1) as { id: number }).id;
  }

  answer(answer: Record<string, unknown>): void {
    this.onmessage?.({ data: { id: this.current, ...answer } as unknown as WorkerAnswer });
  }

  done(value: unknown = "ok", memoryBytes = 0): void {
    this.answer({ type: "diagnosed", value, memoryBytes });
  }
}

class FakeClock implements Clock {
  time = 0;
  private timers: Array<{ at: number; callback: () => void; handle: number }> = [];
  private nextHandle = 1;

  now(): number {
    return this.time;
  }

  setTimeout(callback: () => void, milliseconds: number): unknown {
    const handle = this.nextHandle;
    this.nextHandle += 1;
    this.timers.push({ at: this.time + milliseconds, callback, handle });
    return handle;
  }

  clearTimeout(handle: unknown): void {
    this.timers = this.timers.filter((timer) => timer.handle !== handle);
  }

  advance(milliseconds: number): void {
    const target = this.time + milliseconds;
    for (;;) {
      const due = this.timers.filter((timer) => timer.at <= target).sort((a, b) => a.at - b.at)[0];
      if (!due) {
        break;
      }
      this.timers = this.timers.filter((timer) => timer !== due);
      this.time = due.at;
      due.callback();
    }
    this.time = target;
  }
}

function setup(overrides: Partial<PoolSettings> = {}): { pool: EnginePool; workers: FakeWorker[]; clock: FakeClock } {
  const workers: FakeWorker[] = [];
  const clock = new FakeClock();
  const pool = new EnginePool({
    createWorker: () => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    },
    maxWorkers: 2,
    budgetBytes: 1024 * MB,
    keepWarm: true,
    idleMilliseconds: 30_000,
    retireBytes: 128 * MB,
    watchdogMilliseconds: 40_000,
    clock,
    ...overrides,
  });
  return { pool, workers, clock };
}

const part = (label: string, estimateBytes = 10 * MB): TaskPart => ({ message: (id) => ({ id, label }), estimateBytes });

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof EngineError, `expected an EngineError, got ${String(error)}`);
    return error.code;
  }
  throw new Error("the task did not fail");
}

test("no worker exists before the first task, and one task uses one worker", async () => {
  const { pool, workers } = setup();
  assert.deepEqual(pool.snapshot(), { created: 0, ended: 0, alive: 0, busy: 0, waitingTasks: 0, endings: {} });

  const task = pool.submit({ kind: "task", parts: [part("a")] });
  assert.equal(workers.length, 1);
  assert.equal(pool.snapshot().busy, 1);
  workers[0].done("result-a");
  assert.deepEqual(await task.done, ["result-a"]);
  assert.equal(pool.snapshot().busy, 0);
  assert.equal(pool.snapshot().alive, 1);
});

test("one task runs at a time; the next one waits and reuses the worker", async () => {
  const { pool, workers } = setup();
  const first = pool.submit({ kind: "task", parts: [part("first")] });
  const second = pool.submit({ kind: "task", parts: [part("second")] });
  assert.equal(workers.length, 1, "the second task must not get a worker while the first runs");
  assert.equal(pool.snapshot().waitingTasks, 1);
  workers[0].done("1");
  await first.done;
  assert.equal(workers.length, 1);
  assert.equal(workers[0].received.at(-1)?.label, "second");
  workers[0].done("2");
  assert.deepEqual(await second.done, ["2"]);
});

test("questions of the interface go before waiting tasks, but do not interrupt the running one", async () => {
  const { pool, workers } = setup();
  const running = pool.submit({ kind: "task", parts: [part("running")] });
  const waiting = pool.submit({ kind: "task", parts: [part("waiting")] });
  const question = pool.submit({ kind: "question", parts: [part("question")] });
  const second = pool.submit({ kind: "question", parts: [part("second question")] });
  workers[0].done();
  await running.done;
  assert.equal(workers[0].received.at(-1)?.label, "question");
  workers[0].done();
  await question.done;
  assert.equal(workers[0].received.at(-1)?.label, "second question");
  workers[0].done();
  await second.done;
  assert.equal(workers[0].received.at(-1)?.label, "waiting");
  workers[0].done();
  await waiting.done;
});

test("the number of workers is capped, by the pool and by the task", async () => {
  const { pool, workers } = setup({ maxWorkers: 2 });
  const wide = pool.submit({ kind: "task", parts: [part("a"), part("b"), part("c"), part("d")], maxWorkers: 8 });
  assert.equal(workers.length, 2, "never more workers than the device allows");
  workers[0].done("a");
  assert.equal(workers[0].received.at(-1)?.label, "c");
  workers[1].done("b");
  workers[0].done("c");
  workers[1].done("d");
  assert.deepEqual(await wide.done, ["a", "b", "c", "d"], "results come back in the order of the parts");
  assert.equal(workers.length, 2);

  const narrow = pool.submit({ kind: "task", parts: [part("e"), part("f")] });
  assert.equal(pool.snapshot().busy, 1, "a task uses one worker unless it asks for more");
  workers.find((worker) => worker.received.at(-1)?.label === "e")?.done("e");
  workers.find((worker) => worker.received.at(-1)?.label === "f")?.done("f");
  assert.deepEqual(await narrow.done, ["e", "f"]);
});

test("a part starts only if its memory fits beside what is running", async () => {
  const { pool, workers } = setup({ maxWorkers: 4, budgetBytes: 100 * MB });
  const task = pool.submit({ kind: "task", parts: [part("a", 60 * MB), part("b", 60 * MB), part("c", 30 * MB)], maxWorkers: 4 });
  assert.equal(pool.snapshot().busy, 1, "60 MB + 60 MB does not fit into 100 MB");
  workers[0].done("a");
  // b (60) starts; c (30) fits beside it.
  assert.equal(pool.snapshot().busy, 2);
  for (const worker of workers.filter((candidate) => !candidate.ended)) {
    if (worker.received.at(-1)?.label === "b") {
      worker.done("b");
    }
  }
  for (const worker of workers.filter((candidate) => !candidate.ended)) {
    if (worker.received.at(-1)?.label === "c") {
      worker.done("c");
    }
  }
  assert.deepEqual(await task.done, ["a", "b", "c"]);
});

test("a part that can never fit is refused before anything starts", async () => {
  const { pool, workers } = setup({ budgetBytes: 100 * MB });
  const task = pool.submit({ kind: "task", parts: [part("small"), part("huge", 101 * MB)] });
  assert.equal(await codeOf(task.done), LOCAL_CODES.tooLarge);
  assert.equal(workers.length, 0);
});

test("cancelling ends the worker; the next task gets a new one", async () => {
  const { pool, workers } = setup();
  const task = pool.submit({ kind: "task", parts: [part("long")] });
  task.cancel();
  assert.equal(await codeOf(task.done), LOCAL_CODES.cancelled);
  assert.equal(workers[0].ended, true);
  assert.deepEqual(pool.snapshot().endings, { cancelled: 1 });

  // A late answer of the ended worker is ignored.
  workers[0].onmessage?.({ data: { type: "diagnosed", id: 1, value: "late", memoryBytes: 0 } });

  const next = pool.submit({ kind: "task", parts: [part("next")] });
  assert.equal(workers.length, 2);
  workers[1].done("fresh");
  assert.deepEqual(await next.done, ["fresh"]);
});

test("cancelling a waiting task does not touch the running one", async () => {
  const { pool, workers } = setup();
  const running = pool.submit({ kind: "task", parts: [part("running")] });
  const waiting = pool.submit({ kind: "task", parts: [part("waiting")] });
  waiting.cancel();
  assert.equal(await codeOf(waiting.done), LOCAL_CODES.cancelled);
  assert.equal(workers[0].ended, false);
  workers[0].done("still here");
  assert.deepEqual(await running.done, ["still here"]);
  assert.equal(workers[0].received.length, 1, "the cancelled task never reached a worker");
});

test("an answer of the engine keeps the worker; a stopped engine does not", async () => {
  const { pool, workers } = setup();
  const wrong = pool.submit({ kind: "task", parts: [part("wrong password")] });
  workers[0].answer({ type: "failed", fatal: false, error: { code: "WRONG_PASSWORD", message: "no", detail: {} } });
  assert.equal(await codeOf(wrong.done), "WRONG_PASSWORD");
  assert.equal(workers[0].ended, false, "the engine answered on purpose and is in a defined state");

  const stopped = pool.submit({ kind: "task", parts: [part("stops")] });
  assert.equal(workers.length, 1);
  workers[0].answer({ type: "failed", fatal: true, error: { code: LOCAL_CODES.engineFailure, message: "stopped", detail: {} } });
  assert.equal(await codeOf(stopped.done), LOCAL_CODES.engineFailure);
  assert.equal(workers[0].ended, true);

  const memory = pool.submit({ kind: "task", parts: [part("too much")] });
  assert.equal(workers.length, 2);
  workers[1].answer({ type: "failed", fatal: true, error: { code: LOCAL_CODES.outOfMemory, message: "full", detail: {} } });
  assert.equal(await codeOf(memory.done), LOCAL_CODES.outOfMemory);
  assert.equal(workers[1].ended, true);
  assert.deepEqual(pool.snapshot().endings, { "engine failure": 1, "out of memory": 1 });

  const after = pool.submit({ kind: "task", parts: [part("after")] });
  assert.equal(workers.length, 3);
  workers[2].done("fine");
  assert.deepEqual(await after.done, ["fine"]);
});

test("a worker whose script fails is replaced", async () => {
  const { pool, workers } = setup();
  const task = pool.submit({ kind: "task", parts: [part("a")] });
  workers[0].onerror?.({ message: "Uncaught SyntaxError" });
  assert.equal(await codeOf(task.done), LOCAL_CODES.engineFailure);
  assert.equal(workers[0].ended, true);
  assert.equal(pool.snapshot().alive, 0);
});

test("when one part fails, the other parts of the task are stopped", async () => {
  const { pool, workers } = setup({ maxWorkers: 2 });
  const task = pool.submit({ kind: "task", parts: [part("a"), part("b"), part("c")], maxWorkers: 2 });
  workers[0].answer({ type: "failed", fatal: false, error: { code: "CORRUPT_FILE", message: "damaged", detail: { file: "a.pdf" } } });
  assert.equal(await codeOf(task.done), "CORRUPT_FILE");
  assert.equal(workers[0].ended, false);
  assert.equal(workers[1].ended, true, "the worker of the other running part is ended");
  assert.equal(workers.every((worker) => worker.received.every((message) => message.label !== "c")), true, "the part that had not started never does");
});

test("a silent worker is ended by the watchdog; signs of life keep it", async () => {
  const { pool, workers, clock } = setup({ watchdogMilliseconds: 40_000 });
  const task = pool.submit({ kind: "task", parts: [part("slow")] });
  clock.advance(30_000);
  workers[0].answer({ type: "alive" });
  clock.advance(30_000);
  workers[0].answer({ type: "progress", fraction: 0.5, message: "half" });
  clock.advance(30_000);
  assert.equal(workers[0].ended, false, "it gave signs of life");
  clock.advance(45_000);
  assert.equal(await codeOf(task.done), LOCAL_CODES.timeout);
  assert.equal(workers[0].ended, true);
  assert.deepEqual(pool.snapshot().endings, { "no sign of life": 1 });
});

test("an idle worker goes away after a while, and at once on a device that keeps none", async () => {
  const warm = setup({ idleMilliseconds: 30_000 });
  const first = warm.pool.submit({ kind: "task", parts: [part("a")] });
  warm.workers[0].done();
  await first.done;
  warm.clock.advance(29_000);
  assert.equal(warm.workers[0].ended, false);
  const again = warm.pool.submit({ kind: "task", parts: [part("b")] });
  warm.workers[0].done();
  await again.done;
  warm.clock.advance(29_000);
  assert.equal(warm.workers[0].ended, false, "using the worker starts its idle time anew");
  warm.clock.advance(2_000);
  assert.equal(warm.workers[0].ended, true);
  assert.deepEqual(warm.pool.snapshot().endings, { idle: 1 });

  const phone = setup({ keepWarm: false, maxWorkers: 1 });
  const task = phone.pool.submit({ kind: "task", parts: [part("a")] });
  phone.workers[0].done();
  await task.done;
  assert.equal(phone.workers[0].ended, true);
  assert.equal(phone.pool.snapshot().alive, 0);
});

test("a worker that grew beyond the threshold gives its memory back by ending", async () => {
  const { pool, workers } = setup({ retireBytes: 128 * MB });
  const small = pool.submit({ kind: "task", parts: [part("small")] });
  workers[0].done("ok", 64 * MB);
  await small.done;
  assert.equal(workers[0].ended, false);
  const large = pool.submit({ kind: "task", parts: [part("large")] });
  workers[0].done("ok", 400 * MB);
  await large.done;
  assert.equal(workers[0].ended, true);
  assert.deepEqual(pool.snapshot().endings, { "memory given back": 1 });
});

test("progress of a task is the mean of its parts", async () => {
  const { pool, workers } = setup({ maxWorkers: 2 });
  const seen: number[] = [];
  const task = pool.submit({ kind: "task", parts: [part("a"), part("b")], maxWorkers: 2, onProgress: (fraction) => seen.push(fraction) });
  workers[0].answer({ type: "progress", fraction: 0.5, message: "a" });
  workers[1].answer({ type: "progress", fraction: 1, message: "b" });
  workers[0].done();
  workers[1].done();
  await task.done;
  assert.deepEqual(seen, [0.25, 0.75]);
});

test("a browser that cannot start a worker gives a clear error", async () => {
  const pool = new EnginePool({
    createWorker: () => {
      throw new Error("Workers are disabled");
    },
    maxWorkers: 1,
    budgetBytes: 100 * MB,
    keepWarm: true,
  });
  assert.equal(await codeOf(pool.submit({ kind: "task", parts: [part("a")] }).done), LOCAL_CODES.engineUnavailable);
});

test("leaving the page ends everything", async () => {
  const { pool, workers } = setup();
  const running = pool.submit({ kind: "task", parts: [part("running")] });
  const waiting = pool.submit({ kind: "task", parts: [part("waiting")] });
  pool.dispose();
  assert.equal(await codeOf(running.done), LOCAL_CODES.cancelled);
  assert.equal(await codeOf(waiting.done), LOCAL_CODES.cancelled);
  assert.equal(workers.every((worker) => worker.ended), true);
  assert.equal(await codeOf(pool.submit({ kind: "task", parts: [part("late")] }).done), LOCAL_CODES.cancelled);
});
