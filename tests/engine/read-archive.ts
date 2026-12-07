/**
 * Reads back an archive the worker built (src/engine/zip.ts) by walking its directory, and holds
 * every entry to what its own header says. For the tests of the archive of results
 * (zip.test.ts) and of the presentation, which is an archive of parts (slides.test.ts).
 */
import assert from "node:assert/strict";

export interface Entry {
  name: string;
  data: Uint8Array;
  crc: number;
  flags: number;
  method: number;
}

export async function readArchive(blob: Blob): Promise<Entry[]> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const end = bytes.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50, "the archive ends with its directory record");
  const count = view.getUint16(end + 10, true);
  assert.equal(view.getUint16(end + 8, true), count);
  const directorySize = view.getUint32(end + 12, true);
  let position = view.getUint32(end + 16, true);
  assert.equal(position + directorySize, end, "nothing sits between the directory and its end record");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const entries: Entry[] = [];
  for (let index = 0; index < count; index += 1) {
    assert.equal(view.getUint32(position, true), 0x02014b50);
    const flags = view.getUint16(position + 8, true);
    const method = view.getUint16(position + 10, true);
    const crc = view.getUint32(position + 16, true);
    const size = view.getUint32(position + 20, true);
    assert.equal(view.getUint32(position + 24, true), size, "stored: both sizes are equal");
    const nameLength = view.getUint16(position + 28, true);
    const local = view.getUint32(position + 42, true);
    const name = decoder.decode(bytes.subarray(position + 46, position + 46 + nameLength));
    // The local header has to say the same as the directory.
    assert.equal(view.getUint32(local, true), 0x04034b50);
    assert.equal(view.getUint32(local + 14, true), crc);
    assert.equal(view.getUint32(local + 18, true), size);
    assert.equal(decoder.decode(bytes.subarray(local + 30, local + 30 + view.getUint16(local + 26, true))), name);
    const start = local + 30 + nameLength + view.getUint16(local + 28, true);
    entries.push({ name, data: bytes.subarray(start, start + size), crc, flags, method });
    position += 46 + nameLength + view.getUint16(position + 30, true) + view.getUint16(position + 32, true);
  }
  return entries;
}
