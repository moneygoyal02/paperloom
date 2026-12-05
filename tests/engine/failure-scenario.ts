/**
 * One way for a job to end badly, run in its own process by failure.test.ts. Prints one line of
 * JSON: the error as the worker would report it to the pool.
 */
import { storedArchive } from "../../src/engine/csv";
import { failureOf } from "../../src/engine/failures";
import { runJob, type JobHost } from "../../src/engine/jobs";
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
  } else if (name === "office-limit" || name === "office-limit-large-enough") {
    // The Office module is told to hold no more than 12 MB - its fonts alone are 7 MB - or
    // 64 MB, whatever the task says: the limit a small device would set for a document the
    // estimate has let through.
    const megabytes = name === "office-limit" ? 12 : 64;
    const limited: JobHost = {
      ...engine.host,
      office: async () => {
        const converter = await engine.host.office();
        return { ...converter, setMemoryLimit: () => converter.setMemoryLimit(megabytes * MB) };
      },
    };
    job = runJob({ tool: "word-to-pdf", files: [sampleFile("word-fonts.docx")], options: {}, memoryLimit: 0 }, limited);
  } else if (name === "office-defect") {
    // A workbook whose list of sheets is no XML: the reader of workbooks stops the program on
    // it instead of answering. The archive itself is sound, so nothing turns it away before.
    const broken = storedArchive([
      { name: "[Content_Types].xml", text: "<Types/>" },
      { name: "xl/workbook.xml", text: "<<<< this is no list of sheets" },
    ]);
    job = runJob({ tool: "excel-to-pdf", files: [{ blob: new Blob([broken as BlobPart]), name: "broken.xlsx" }], options: {}, memoryLimit: 0 }, engine.host);
  } else if (name === "office-damaged") {
    // A document of which a part is damaged is an answer, given before the module is fetched.
    job = runJob({ tool: "word-to-pdf", files: [sampleFile("damaged.docx")], options: {}, memoryLimit: 0 }, engine.host);
  } else if (name === "unreadable") {
    // What a browser does when a chosen file was deleted before it is read.
    const gone = { size: 100, stream: undefined, arrayBuffer: () => Promise.reject(Object.assign(new Error("The file could not be read"), { name: "NotReadableError" })) } as unknown as Blob;
    job = runJob({ tool: "merge-pdf", files: [sampleFile("report.pdf"), { blob: gone, name: "gone.pdf" }], options: {}, memoryLimit: 0 }, engine.host);
  } else {
    throw new Error(`unknown scenario ${name}`);
  }

  try {
    await job;
    console.log(JSON.stringify({ code: "OK", detail: {}, fatal: false, loaded: engine.loaded }));
  } catch (thrown) {
    // The same decision as in src/engine/worker.ts.
    const { error: failure, fatal } = failureOf(thrown, engine.reports);
    let after: string | undefined;
    if (!fatal) {
      // An answer leaves the engine usable - and the Office module, where the answer was about a document.
      const next: JobRequest = name.startsWith("office-")
        ? { tool: "word-to-pdf", files: [sampleFile("word-footnotes.docx")], options: {}, memoryLimit: 0 }
        : { ...merge(0), files: [sampleFile("report.pdf"), sampleFile("appendix.pdf")] };
      after = await runJob(next, engine.host).then(
        () => "OK",
        (error) => `failed: ${String(error)}`,
      );
    }
    console.log(JSON.stringify({ code: failure.code, message: failure.message, detail: failure.detail, fatal, after, loaded: engine.loaded }));
  }
}

void main();
