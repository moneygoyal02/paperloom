/**
 * One way for a job to end badly, run in its own process by failure.test.ts. Prints one line of
 * JSON: the error as the worker would report it to the pool.
 */
import { knownFailure, unexpectedFailure } from "../../src/engine/failures";
import { runJob } from "../../src/engine/jobs";
import type { JobRequest } from "../../src/engine/protocol";
import { nodeEngine, sampleFile } from "./node-host";

const MB = 1024 * 1024;

async function main(): Promise<void> {
  const name = process.argv[2];
  const engine = nodeEngine();
  const merge = (memoryLimit: number): JobRequest => ({
    tool: "merge-pdf",
    // 19.7 MB of pictures: needs about twice that.
    files: [sampleFile("photos.pdf"), sampleFile("scanned.pdf")],
    options: {},
    memoryLimit,
    seed: "failure",
  });

  let job: Promise<unknown>;
  if (name === "limit") {
    job = runJob(merge(16 * MB), engine.host);
  } else if (name === "limit-large-enough") {
    job = runJob(merge(64 * MB), engine.host);
  } else if (name === "page-too-large") {
    // Three pages of A4 at 300 dots per inch: 35 MB of pixels each. The engine sees that before it draws.
    job = runJob({ tool: "pdf-to-png", files: [sampleFile("report.pdf")], options: { quality: "high" }, memoryLimit: 24 * MB, seed: "failure" }, engine.host);
  } else if (name === "page-fits") {
    job = runJob({ tool: "pdf-to-png", files: [sampleFile("report.pdf")], options: { quality: "high" }, memoryLimit: 64 * MB, seed: "failure" }, engine.host);
  } else if (name === "limit-while-drawing") {
    // 8 MB of photographs need more than 12 MB to be opened at all: no page is reached.
    job = runJob({ tool: "pdf-to-jpg", files: [sampleFile("photos.pdf")], options: { quality: "screen" }, memoryLimit: 12 * MB, seed: "failure" }, engine.host);
  } else if (name === "panic") {
    job = engine.host.engine("core").then(({ bindings }) => bindings.diagnosticFail());
  } else if (name === "unreadable") {
    // What a browser does when a chosen file was deleted before it is read.
    const gone = { size: 100, stream: undefined, arrayBuffer: () => Promise.reject(Object.assign(new Error("The file could not be read"), { name: "NotReadableError" })) } as unknown as Blob;
    job = runJob({ tool: "merge-pdf", files: [sampleFile("report.pdf"), { blob: gone, name: "gone.pdf" }], options: {}, memoryLimit: 0 }, engine.host);
  } else {
    throw new Error(`unknown scenario ${name}`);
  }

  try {
    await job;
    console.log(JSON.stringify({ code: "OK", detail: {}, fatal: false }));
  } catch (thrown) {
    // The same decision as in src/engine/worker.ts.
    const known = engine.reports.outOfMemory || engine.reports.panic ? null : knownFailure(thrown);
    const failure = known ?? unexpectedFailure(thrown, engine.reports);
    let after: string | undefined;
    if (known) {
      // An answer leaves the engine usable.
      after = await runJob({ ...merge(0), files: [sampleFile("report.pdf"), sampleFile("appendix.pdf")] }, engine.host).then(
        () => "OK",
        (error) => `failed: ${String(error)}`,
      );
    }
    console.log(JSON.stringify({ code: failure.code, detail: failure.detail, fatal: !known, after }));
  }
}

void main();
