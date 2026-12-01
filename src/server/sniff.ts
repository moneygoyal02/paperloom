/**
 * Decides what a file really is by looking at its content.
 * Extensions and browser-supplied MIME types are never trusted on their own.
 */
import { open } from "node:fs/promises";

import type { FileKind } from "@/lib/file-kinds";

const OOXML_MARKERS: Array<{ entry: string; kind: FileKind }> = [
  { entry: "word/document.xml", kind: "word" },
  { entry: "xl/workbook.xml", kind: "excel" },
  { entry: "ppt/presentation.xml", kind: "powerpoint" },
];

const ODF_TYPES: Record<string, FileKind> = {
  "application/vnd.oasis.opendocument.text": "word",
  "application/vnd.oasis.opendocument.spreadsheet": "excel",
  "application/vnd.oasis.opendocument.presentation": "powerpoint",
  "application/epub+zip": "epub",
};

async function readRange(path: string, position: number, length: number): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, Math.max(0, position));
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** Entry names from a ZIP file's central directory (no decompression needed). */
async function zipEntries(path: string, size: number): Promise<string[]> {
  const tailLength = Math.min(size, 66_000);
  const tail = await readRange(path, size - tailLength, tailLength);
  const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0 || end + 22 > tail.length) {
    return [];
  }
  const total = tail.readUInt16LE(end + 10);
  const directorySize = tail.readUInt32LE(end + 12);
  const directoryOffset = tail.readUInt32LE(end + 16);
  if (directorySize > 8 * 1024 * 1024 || directoryOffset + directorySize > size) {
    return [];
  }
  const directory = await readRange(path, directoryOffset, directorySize);
  const names: string[] = [];
  let cursor = 0;
  for (let index = 0; index < total && cursor + 46 <= directory.length; index += 1) {
    if (directory.readUInt32LE(cursor) !== 0x02014b50) {
      break;
    }
    const nameLength = directory.readUInt16LE(cursor + 28);
    const extraLength = directory.readUInt16LE(cursor + 30);
    const commentLength = directory.readUInt16LE(cursor + 32);
    names.push(directory.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8"));
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return names;
}

function looksLikeText(head: Buffer): boolean {
  if (head.length === 0) {
    return false;
  }
  if (head.subarray(0, 2).equals(Buffer.from([0xff, 0xfe])) || head.subarray(0, 2).equals(Buffer.from([0xfe, 0xff]))) {
    return true; // UTF-16 with a byte order mark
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

/**
 * Returns the detected kind, or null when the content matches none of the candidates.
 * ``extension`` only breaks ties between formats that share a container (DOC / XLS / PPT).
 */
export async function sniffFile(path: string, size: number, extension: string, candidates: FileKind[]): Promise<FileKind | null> {
  const head = await readRange(path, 0, 4096);
  const allows = (kind: FileKind) => candidates.includes(kind);
  const startsWith = (...bytes: number[]) => head.length >= bytes.length && bytes.every((byte, index) => head[index] === byte);

  if (head.subarray(0, 1024).includes("%PDF-")) {
    return allows("pdf") ? "pdf" : null;
  }
  const isImage =
    startsWith(0xff, 0xd8, 0xff) ||
    startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) ||
    head.subarray(0, 6).toString("latin1") === "GIF87a" ||
    head.subarray(0, 6).toString("latin1") === "GIF89a" ||
    (head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP") ||
    startsWith(0x42, 0x4d) ||
    startsWith(0x49, 0x49, 0x2a, 0x00) ||
    startsWith(0x4d, 0x4d, 0x00, 0x2a);
  if (isImage) {
    return allows("image") ? "image" : null;
  }
  if (startsWith(0x50, 0x4b, 0x03, 0x04)) {
    // The "mimetype" entry of EPUB and OpenDocument files is stored first and uncompressed.
    if (head.subarray(30, 38).toString("latin1") === "mimetype") {
      const declared = head.subarray(38, 120).toString("latin1");
      for (const [mime, kind] of Object.entries(ODF_TYPES)) {
        if (declared.startsWith(mime)) {
          return allows(kind) ? kind : null;
        }
      }
    }
    const entries = await zipEntries(path, size);
    for (const marker of OOXML_MARKERS) {
      if (entries.includes(marker.entry)) {
        return allows(marker.kind) ? marker.kind : null;
      }
    }
    if (entries.includes("META-INF/container.xml")) {
      return allows("epub") ? "epub" : null;
    }
    return null;
  }
  if (startsWith(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)) {
    // Legacy Office container: Word, Excel and PowerPoint share it, so the extension decides.
    const legacy: Record<string, FileKind> = { doc: "word", dot: "word", xls: "excel", ppt: "powerpoint", pps: "powerpoint" };
    const kind = legacy[extension];
    return kind && allows(kind) ? kind : null;
  }
  if (head.subarray(0, 5).toString("latin1") === "{\\rtf") {
    return allows("word") ? "word" : null;
  }
  if (startsWith(0x30) && head.length > 4 && (head[1] & 0x80) === 0x80 && allows("certificate") && ["p12", "pfx"].includes(extension)) {
    return "certificate"; // DER-encoded PKCS#12 container
  }
  if (looksLikeText(head)) {
    const text = head.toString("utf8").toLowerCase();
    const isHtml = /<!doctype html|<html[\s>]|<head[\s>]|<body[\s>]|<div[\s>]|<p[\s>]|<h[1-6][\s>]|<table[\s>]/.test(text);
    if (allows("html") && (isHtml || ["html", "htm"].includes(extension))) {
      return "html";
    }
    if (allows("excel") && extension === "csv") {
      return "excel";
    }
    if (allows("text") && !isHtml) {
      return "text";
    }
  }
  return null;
}
