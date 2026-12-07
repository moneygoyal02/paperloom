/**
 * Linearize PDF: a PDF arranged for fast web view, as it came.
 *
 * This is not the engine's work but qpdf's, a program from other authors that a task fetches
 * when it needs it (helpers.ts). Nothing else reads or writes the file: it goes in as it came
 * and comes out with everything it had - its protection included -, arranged so that a reader
 * that fetches it from a web server can show the first page before the rest has arrived. The
 * same program does the same on the server of the earlier version.
 *
 * So a task of this tool fetches qpdf and no module of the engine. The page has opened every
 * file for its preview when it was chosen, and asked for its password there, as it does for
 * every tool; here the same questions - does it open, with this password - are answered by what
 * qpdf does with the file, in the words a visitor knows from the other tools:
 *
 * - a protected file without its password, or with a wrong one, is asked for its password;
 * - a file qpdf cannot read is sent to Repair PDF. qpdf as it is built for the browser reads
 *   no file with a fault in its structure - a table of objects that is off, a stream that is
 *   longer than it says -, where the engine reads around the fault; and it does not read
 *   objects that are packed with Brotli. What Repair PDF writes of such a file, qpdf arranges
 *   (measured: docs/19-phase-4b-verification.md).
 *
 * What the result says of itself is read from its first object, which is where an arranged file
 * says that it is one and how many pages it has.
 */
import { arrangeAsItCame, NotArranged } from "./helpers";
import { stemOf, uniqueName } from "./names";
import { EngineError, LOCAL_CODES, type JobFile, type JobMetrics, type JobOutput, type JobRequest, type JobResult } from "./protocol";

/** What a task of this tool needs from its surroundings: qpdf, and nothing of the engine. */
export interface WebViewHost {
  qpdf(): Promise<WebAssembly.Module>;
  progress(fraction: number, message: string): void;
  alive(): void;
  memoryBytes(): number;
  modules(): string[];
  loadLog(): { milliseconds: number; loaded: string[]; transferBytes: Array<number | null> };
}

/** An arranged file says so within its first 1024 bytes (the PDF specification, annex F). */
const HEAD = 1024;

function asText(bytes: Uint8Array): string {
  let text = "";
  for (let index = 0; index < bytes.length; index += 1) {
    text += String.fromCharCode(bytes[index]);
  }
  return text;
}

/**
 * What the first object of a file says about fast web view: nothing (`null`) when the file is
 * not arranged, and the number of pages it names when it is. The rule is the one qpdf applies
 * (`QPDF::isLinearized`): the first object within the first 1024 bytes is a dictionary whose
 * `/Linearized` is 1 and whose `/L` is the length of the file - a file that was arranged once and
 * has been added to since is not arranged any more.
 */
export function arrangedFacts(head: Uint8Array, size: number): { pages: number | null } | null {
  const text = asText(head.subarray(0, HEAD));
  const first = /\d+\s+\d+\s+obj\s*<</.exec(text);
  if (!first) {
    return null;
  }
  const from = first.index + first[0].length;
  const end = text.indexOf("endobj", from);
  const dictionary = text.slice(from, end < 0 ? text.length : end);
  const version = /\/Linearized\s+([0-9.]+)/.exec(dictionary);
  if (!version || Math.floor(Number(version[1])) !== 1) {
    return null;
  }
  const length = /\/L\s+(\d+)(?![\d.])/.exec(dictionary);
  if (length && Number(length[1]) !== size) {
    return null;
  }
  const pages = /\/N\s+(\d+)(?![\d.])/.exec(dictionary);
  return { pages: pages ? Number(pages[1]) : null };
}

async function headOf(file: JobFile): Promise<Uint8Array> {
  try {
    return new Uint8Array(await file.blob.slice(0, HEAD).arrayBuffer());
  } catch (thrown) {
    const name = (thrown as { name?: string } | null)?.name;
    if (name === "NotReadableError" || name === "NotFoundError" || name === "SecurityError") {
      throw new EngineError({
        code: LOCAL_CODES.fileUnreadable,
        message: `“${file.name}” could not be read any more. It may have been moved, changed or deleted since you chose it. Choose it again.`,
        detail: { file: file.name },
      });
    }
    throw thrown;
  }
}

/** The answers of the engine to a file it cannot open (local-engine/crates/core/src/pdf.rs), for a file qpdf could not open. */
function refusal(file: JobFile, index: number, head: Uint8Array, problem: NotArranged): EngineError {
  const detail = { file: file.name, index };
  if (problem.why === "password") {
    return typeof file.password === "string" && file.password !== ""
      ? new EngineError({ code: "WRONG_PASSWORD", message: `The password for “${file.name}” is not correct.`, detail })
      : new EngineError({ code: "PASSWORD_REQUIRED", message: `“${file.name}” is password protected. Enter its password to continue.`, detail });
  }
  // A file that does not even begin like a PDF gets the answer of every other tool. One that does
  // is damaged, or is written in a way qpdf does not read - and Repair PDF writes a file it can arrange.
  const looksLikePdf = asText(head).includes("%PDF-");
  return new EngineError({
    code: "CORRUPT_FILE",
    message: looksLikePdf
      ? `“${file.name}” cannot be linearized as it is: its structure could not be read. Repair PDF writes a clean copy of it, which can be linearized.`
      : `“${file.name}” could not be opened. The file is damaged or is not a real PDF. Try the Repair PDF tool.`,
    detail: { ...detail, reason: problem.message },
  });
}

export async function runLinearizeJob(job: JobRequest, host: WebViewHost): Promise<JobResult> {
  const started = performance.now();
  const count = job.files.length;
  if (count === 0) {
    throw new EngineError({ code: "INVALID_OPTIONS", message: "Add at least one PDF file.", detail: {} });
  }
  const outputs: JobOutput[] = [];
  const names: string[] = [];
  const notes: string[] = [];
  let already = 0;
  let compiled: WebAssembly.Module | null = null;

  for (let index = 0; index < count; index += 1) {
    const file = job.files[index];
    host.progress((0.98 * index) / count, count > 1 ? `Linearizing file ${index + 1} of ${count}` : "Linearizing");
    const head = await headOf(file);
    const before = arrangedFacts(head, file.blob.size);
    compiled ??= await host.qpdf();
    host.alive();
    // A moment for the message to leave: qpdf works on a file in one call that cannot be interrupted.
    await new Promise((resolve) => setTimeout(resolve, 0));

    let arranged: Awaited<ReturnType<typeof arrangeAsItCame>>;
    try {
      arranged = await arrangeAsItCame(compiled, file.blob, file.password);
    } catch (thrown) {
      throw thrown instanceof NotArranged ? refusal(file, index, head, thrown) : thrown;
    }
    host.alive();

    // The file says of itself that it is arranged, and for how many pages - or it is not a result.
    const after = arrangedFacts(new Uint8Array(await arranged.blob.slice(0, HEAD).arrayBuffer()), arranged.blob.size);
    if (!after || after.pages === null) {
      throw new EngineError({ code: "CONVERSION_FAILED", message: `“${file.name}” could not be linearized.`, detail: { file: file.name, index } });
    }
    if (before) {
      already += 1;
    }
    if (arranged.remarked) {
      notes.push(`“${file.name}” had small faults in its structure. They were put right while it was linearized.`);
    }
    outputs.push({
      name: uniqueName(`${stemOf(file.name)}-web.pdf`, names),
      mime: "application/pdf",
      size: arranged.blob.size,
      blob: arranged.blob,
      facts: { pages: after.pages, wasLinearized: before !== null },
    });
  }
  if (already === count) {
    notes.push(count === 1 ? "The file was already linearized; it has been written and linearized again." : "The files were already linearized; they have been written and linearized again.");
  }
  host.progress(1, "Done");

  const log = host.loadLog();
  const metrics: JobMetrics = {
    milliseconds: performance.now() - started,
    loadMilliseconds: log.milliseconds,
    inputBytes: job.files.reduce((sum, file) => sum + file.blob.size, 0),
    outputBytes: outputs.reduce((sum, output) => sum + output.size, 0),
    // No module of the engine took part.
    enginePeakBytes: 0,
    memoryBytes: host.memoryBytes(),
    modulesLoaded: log.loaded,
    modulesLoadedBytes: log.transferBytes,
    modules: host.modules(),
    cipher: "none",
    platformStreams: 0,
    platformBytes: 0,
  };
  return { outputs, stats: { files: count, linearized: true }, notes, metrics };
}
