/**
 * What a file really is, judged by its first bytes - for the tools that work in the browser,
 * where no server looks at an upload. The rules are those of the server (src/server/sniff.ts)
 * for the kinds of file the local tools take: PDF files, pictures, plain text - with one
 * difference for text, which is said where it is made -, web pages, certificates with their keys
 * (by what such a file begins with, where the server also went by its name), and Office documents and e-books,
 * of which the first bytes say only that the file is packed the way such files are; what is in the
 * package is asked of the engine right after (src/engine/office.ts, src/engine/book.ts).
 */
import type { FileKind } from "./file-kinds";

const text = (bytes: Uint8Array, from: number, to: number): string => String.fromCharCode(...bytes.subarray(from, to));

function containsPdfHeader(head: Uint8Array): boolean {
  const limit = Math.min(head.length, 1024) - 4;
  for (let index = 0; index < limit; index += 1) {
    if (head[index] === 0x25 && head[index + 1] === 0x50 && head[index + 2] === 0x44 && head[index + 3] === 0x46 && head[index + 4] === 0x2d) {
      return true;
    }
  }
  return false;
}

/** The kind of the file these first bytes belong to, or null when it is none of the candidates. */
export function sniffHead(head: Uint8Array, candidates: FileKind[]): FileKind | null {
  const allows = (kind: FileKind): boolean => candidates.includes(kind);
  const startsWith = (...bytes: number[]): boolean => head.length >= bytes.length && bytes.every((byte, index) => head[index] === byte);

  // A certificate with its key (PKCS#12, .p12 or .pfx) is a sequence that begins with the
  // number 3 - whether its length is written out or left open.
  if (startsWith(0x30) && head.length > 8 && (head[1] & 0x80) === 0x80) {
    const first = 2 + (head[1] & 0x7f);
    if (head[first] === 0x02 && head[first + 1] === 0x01 && head[first + 2] === 0x03) {
      return allows("certificate") ? "certificate" : null;
    }
  }
  if (containsPdfHeader(head)) {
    return allows("pdf") ? "pdf" : null;
  }
  const isImage =
    startsWith(0xff, 0xd8, 0xff) ||
    startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) ||
    text(head, 0, 6) === "GIF87a" ||
    text(head, 0, 6) === "GIF89a" ||
    (text(head, 0, 4) === "RIFF" && text(head, 8, 12) === "WEBP") ||
    startsWith(0x42, 0x4d) ||
    startsWith(0x49, 0x49, 0x2a, 0x00) ||
    startsWith(0x4d, 0x4d, 0x00, 0x2a);
  if (isImage) {
    return allows("image") ? "image" : null;
  }
  // An Office document is a ZIP archive - or, written before 2007 or under a password, a file
  // in the older container. Which of them it is, and whether the tool can read it, the first
  // bytes do not say: the file is let through here, and the engine looks into it and answers
  // in the words the visitor needs (an older format, a password, another kind of document).
  const office = candidates.find((kind) => kind === "word" || kind === "excel" || kind === "powerpoint");
  if (office && (startsWith(0x50, 0x4b, 0x03, 0x04) || startsWith(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1))) {
    return office;
  }
  // An e-book is a ZIP archive too. Whether the archive is a book, whether it can be read and
  // whether it is protected against copying, the engine says when it looks into it (src/engine/book.ts).
  if (allows("epub") && startsWith(0x50, 0x4b, 0x03, 0x04)) {
    return "epub";
  }
  // A document of an office program is not plain text, whatever its name says: those that are
  // packed (ZIP, the older container) hold bytes no text has; the one that is written out as
  // text announces itself.
  if (text(head, 0, 5) === "{\\rtf") {
    return null;
  }
  // A table written as text (.csv) is what Excel to PDF takes besides workbooks.
  if (office === "excel" && looksLikeText(head)) {
    return "excel";
  }
  // A web page is text, and text is a web page - one without tags: HTML to PDF takes whatever
  // is text, and a browser shows it the way it shows any page.
  if (allows("html") && looksLikeText(head)) {
    return "html";
  }
  // Text that holds the tags of a web page is still text here: TXT to PDF prints it as it
  // stands. (The server turns such a file away, because there it could have been meant for the
  // tool that converts web pages.)
  return allows("text") && looksLikeText(head) ? "text" : null;
}

/** Text has no byte that is zero and next to no control characters - unless it is UTF-16, which says so with its first two bytes. */
function looksLikeText(head: Uint8Array): boolean {
  if (head.length === 0) {
    return false;
  }
  if ((head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff)) {
    return true;
  }
  let control = 0;
  for (const byte of head) {
    if (byte === 0) {
      return false;
    }
    if (byte < 9 || (byte > 13 && byte < 32)) {
      control += 1;
    }
  }
  return control <= head.length * 0.02;
}

/** The same for a file of the browser: only its first bytes are read. */
export async function sniffBlob(blob: Blob, candidates: FileKind[]): Promise<FileKind | null> {
  return sniffHead(new Uint8Array(await blob.slice(0, 4096).arrayBuffer()), candidates);
}
