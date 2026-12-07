/**
 * Sign PDF, as the worker sees it.
 *
 * A signature can be a mark on a page, a digital signature made with a certificate, or both:
 *
 * - **A mark alone** is the work of the editor: the job is the one of Add signatures, run by the
 *   module of the tools that put something on pages. Nothing else is fetched. What this file
 *   adds is what Sign PDF says of such a result (`runMarkJob`).
 * - **With a certificate** the job goes to the module that signs
 *   (local-engine/crates/sign) - which holds the editor as well, for a mark that comes with the
 *   certificate. That module is fetched by such a task and by no other. The certificate is
 *   handed to it as the file it is; it is no picture, and nothing unpacks it on the way
 *   (jobs.ts).
 *
 * The native program does both in one tool. That the two give the same result for a mark alone
 * is part of the engine check: the expected files and words of those cases are the native
 * program's.
 */
import { EngineError, type JobRequest, type JobResult } from "./protocol";

/** The name a certificate is handed in under (`CERTIFICATE` in local-engine/crates/sign/src/lib.rs). */
export const CERTIFICATE = "certificate";

/** Said of a signature that is a mark on a page and nothing more (`ONLY_A_MARK` in the same file). */
export const ONLY_A_MARK = "This is an electronic signature (a visible mark). Add a certificate to also apply a cryptographic digital signature.";

/** The note for a signed file that is written anew (`earlier_signature_note`). */
export function earlierSignatureNote(name: string): string {
  return `“${name}” carried a digital signature. This task wrote the file anew, so a PDF reader will report that signature as invalid. To add a digital signature of your own beside it, sign with a certificate and place nothing on the pages.`;
}

/** Whether a job of Sign PDF brings a certificate, and with it asks for a digital signature. */
export function bringsCertificate(job: Pick<JobRequest, "tool" | "assets">): boolean {
  return job.tool === "sign-pdf" && (job.assets ?? []).some((asset) => asset.key === CERTIFICATE);
}

const MARK = [0x2f, 0x42, 0x79, 0x74, 0x65, 0x52, 0x61, 0x6e, 0x67, 0x65]; // "/ByteRange"

/**
 * Whether a file carries a digital signature, as far as its bytes say it without being read:
 * the dictionary of a signature names the range of bytes it covers, and it is never packed
 * away or encrypted (`carries_signature`). The file is read piece by piece and never held whole.
 */
export async function carriesSignature(blob: Blob, alive: () => void = () => undefined): Promise<boolean> {
  const PIECE = 4 * 1024 * 1024;
  // What a piece ends with is looked at again together with the beginning of the next one.
  let tail = new Uint8Array(0);
  for (let offset = 0; offset < blob.size; offset += PIECE) {
    const piece = new Uint8Array(await blob.slice(offset, offset + PIECE).arrayBuffer());
    const joined = new Uint8Array(tail.length + piece.length);
    joined.set(tail);
    joined.set(piece, tail.length);
    let from = 0;
    for (;;) {
      const at = joined.indexOf(MARK[0], from);
      if (at < 0 || at + MARK.length > joined.length) {
        break;
      }
      if (MARK.every((byte, index) => joined[at + index] === byte)) {
        return true;
      }
      from = at + 1;
    }
    tail = joined.subarray(Math.max(0, joined.length - (MARK.length - 1)));
    alive();
  }
  return false;
}

/** Whether a job names something to put on the pages - or names it in a way only the engine can turn away. */
function placesSomething(options: Record<string, unknown>): boolean {
  const elements = options.elements;
  return Array.isArray(elements) ? elements.length > 0 : elements !== undefined && elements !== null && elements !== false && elements !== "" && elements !== 0;
}

/**
 * A job of Sign PDF without a certificate. `run` runs a job of another tool like any job.
 *
 * The result is that of Add signatures, said in the words of Sign PDF: there is no digital
 * signature in it, and the visitor is told so - and told, too, when the file carried one that
 * writing it anew has made invalid.
 */
export async function runMarkJob(job: JobRequest, alive: () => void, run: (inner: JobRequest) => Promise<JobResult>): Promise<JobResult> {
  if (job.files.length > 0 && !placesSomething(job.options)) {
    throw new EngineError({ code: "NOTHING_TO_DO", message: "Place your signature on a page, or add a digital certificate, before signing.", detail: {} });
  }
  const result = await run({ ...job, tool: "add-signatures" });
  const first = job.files[0];
  const notes = [ONLY_A_MARK];
  if (first && (await carriesSignature(first.blob, alive))) {
    notes.push(earlierSignatureNote(first.name));
  }
  return {
    ...result,
    stats: { pages: result.stats.pages, elements: result.stats.elements ?? {}, digitalSignature: null },
    notes: [...notes, ...result.notes.filter((note) => !notes.includes(note))],
  };
}
