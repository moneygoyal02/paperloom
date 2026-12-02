/**
 * The ZIP archive built in the browser for results of several files: read back here by walking
 * its directory, with Node's own CRC-32 as the second opinion on the checksums. The verification
 * of step 2a also opens an archive downloaded from a real browser with Python's zipfile.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32 as nodeCrc32 } from "node:zlib";

import { archiveName, buildZip, crc32 } from "../../src/engine/zip";

interface Entry {
  name: string;
  data: Uint8Array;
  crc: number;
  flags: number;
  method: number;
}

async function readArchive(blob: Blob): Promise<Entry[]> {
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

test("CRC-32 agrees with Node's, also when computed in pieces", () => {
  const data = new Uint8Array(100_000).map((_, index) => (index * 31 + 7) & 0xff);
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  assert.equal(crc32(data), nodeCrc32(data));
  assert.equal(crc32(data.subarray(40_000), crc32(data.subarray(0, 40_000))), nodeCrc32(data));
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test("an archive holds every file unchanged, under its own name", async () => {
  const first = new Uint8Array(300_000).map((_, index) => (index * 7) & 0xff);
  const second = new TextEncoder().encode("%PDF-1.7 second");
  const archive = await buildZip(
    [
      { name: "report-protected.pdf", blob: new Blob([first]) },
      { name: "Übersicht – größer.pdf", blob: new Blob([second]) },
      { name: "empty.pdf", blob: new Blob([]) },
    ],
    new Date(2026, 11, 2, 10, 30, 12),
  );
  assert.equal(archive.type, "application/zip");
  const entries = await readArchive(archive);
  assert.deepEqual(
    entries.map((entry) => entry.name),
    ["report-protected.pdf", "Übersicht – größer.pdf", "empty.pdf"],
  );
  assert.deepEqual(entries[0].data, first);
  assert.deepEqual(entries[1].data, second);
  assert.equal(entries[2].data.length, 0);
  for (const entry of entries) {
    assert.equal(entry.crc, nodeCrc32(entry.data));
    assert.equal(entry.method, 0, "stored, not compressed");
    assert.equal(entry.flags, 0x0800, "names are marked as UTF-8");
  }
  // Stored: the archive is the files plus a little book-keeping.
  assert.ok(archive.size < first.length + second.length + 600);
});

test("equal names do not replace each other, and no name can leave the folder", async () => {
  const blob = new Blob(["x"]);
  const entries = await readArchive(
    await buildZip([
      { name: "a.pdf", blob },
      { name: "A.pdf", blob },
      { name: "a.pdf", blob },
      { name: "../../evil.pdf", blob },
      { name: "C:\\Users\\x\\secret.pdf", blob },
      { name: "", blob },
      { name: "no-extension", blob },
      { name: "no-extension", blob },
    ]),
  );
  assert.deepEqual(
    entries.map((entry) => entry.name),
    ["a.pdf", "A (2).pdf", "a (3).pdf", "__.._evil.pdf", "C__Users_x_secret.pdf", "file", "no-extension", "no-extension (2)"],
  );
  for (const entry of entries) {
    assert.doesNotMatch(entry.name, /[\\/]|^\./, "no folder separators and no leading dot");
  }
  assert.equal(archiveName("..\\..\\x"), "__.._x");
  assert.equal(archiveName("a<b>c:d|e?f*g\u0001h"), "a_b_c_d_e_f_g_h");
});

test("an empty archive is still an archive", async () => {
  const archive = await buildZip([]);
  assert.equal(archive.size, 22);
  assert.deepEqual(await readArchive(archive), []);
});
