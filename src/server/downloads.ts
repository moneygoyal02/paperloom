/** Streaming file responses for results. Nothing is buffered in memory. */
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";

import yazl from "yazl";

import { ApiError } from "./http";

function contentDisposition(name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]+/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

const DOWNLOAD_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  // Results are user content: never let a browser run them in this site's origin.
  "Content-Security-Policy": "sandbox; default-src 'none'",
};

export async function fileResponse(path: string, name: string, mime: string): Promise<Response> {
  let size: number;
  try {
    size = (await stat(path)).size;
  } catch {
    throw new ApiError(410, "FILE_EXPIRED", "This file has expired and was deleted.");
  }
  const stream = Readable.toWeb(createReadStream(path)) as unknown as ReadableStream<Uint8Array>;
  return new Response(stream, {
    headers: { ...DOWNLOAD_HEADERS, "Content-Type": mime, "Content-Length": String(size), "Content-Disposition": contentDisposition(name) },
  });
}

export async function zipResponse(files: Array<{ path: string; name: string }>, archiveName: string): Promise<Response> {
  const zip = new yazl.ZipFile();
  const used = new Set<string>();
  for (const file of files) {
    try {
      await stat(file.path);
    } catch {
      throw new ApiError(410, "FILE_EXPIRED", "These files have expired and were deleted.");
    }
    let name = file.name;
    let counter = 2;
    while (used.has(name.toLowerCase())) {
      const dot = file.name.lastIndexOf(".");
      name = dot > 0 ? `${file.name.slice(0, dot)}-${counter}${file.name.slice(dot)}` : `${file.name}-${counter}`;
      counter += 1;
    }
    used.add(name.toLowerCase());
    // Images and Office files are already compressed; storing them keeps the stream fast.
    zip.addFile(file.path, name, { compress: /\.(pdf|txt|html)$/i.test(name) });
  }
  zip.end();
  const stream = Readable.toWeb(zip.outputStream as unknown as Readable) as unknown as ReadableStream<Uint8Array>;
  return new Response(stream, {
    headers: { ...DOWNLOAD_HEADERS, "Content-Type": "application/zip", "Content-Disposition": contentDisposition(archiveName) },
  });
}
