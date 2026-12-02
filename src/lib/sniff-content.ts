/**
 * What a file really is, judged by its first bytes - for the tools that work in the browser,
 * where no server looks at an upload. The rules are those of the server (src/server/sniff.ts)
 * for the two kinds of file the local tools take: PDF files and pictures.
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
  return null;
}

/** The same for a file of the browser: only its first bytes are read. */
export async function sniffBlob(blob: Blob, candidates: FileKind[]): Promise<FileKind | null> {
  return sniffHead(new Uint8Array(await blob.slice(0, 4096).arrayBuffer()), candidates);
}
