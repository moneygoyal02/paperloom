/**
 * The ZIP archive built in the browser for results of several files: read back here by walking
 * its directory, with Node's own CRC-32 as the second opinion on the checksums. The verification
 * of step 2a also opens an archive downloaded from a real browser with Python's zipfile.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32 as nodeCrc32 } from "node:zlib";

import { archiveName, buildPackage, buildZip, crc32 } from "../../src/engine/zip";
import { readArchive } from "./read-archive";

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

test("a package keeps the paths of its parts, stores them as they are, and is the same bytes every time", async () => {
  const picture = new Uint8Array(70_000).map((_, index) => (index * 13 + 5) & 0xff);
  const parts = () => [
    { name: "[Content_Types].xml", data: new TextEncoder().encode("<Types/>") },
    { name: "_rels/.rels", data: new TextEncoder().encode("<Relationships/>") },
    { name: "ppt/media/image1.png", data: new Blob([picture]) },
    { name: "ppt/slides/_rels/slide1.xml.rels", data: new Uint8Array(0) },
  ];
  const archive = await buildPackage(parts(), "application/x-test");
  assert.equal(archive.type, "application/x-test");
  const entries = await readArchive(archive);
  assert.deepEqual(entries.map((entry) => entry.name), ["[Content_Types].xml", "_rels/.rels", "ppt/media/image1.png", "ppt/slides/_rels/slide1.xml.rels"]);
  assert.deepEqual(entries[2].data, picture);
  for (const entry of entries) {
    assert.equal(entry.crc, nodeCrc32(entry.data));
    assert.equal(entry.method, 0, "stored, not compressed");
    assert.equal(entry.flags, 0x0800, "names are marked as UTF-8");
  }
  // No time of day in it: made again a moment later, it is the same archive.
  await new Promise((resolve) => setTimeout(resolve, 2100));
  const again = await buildPackage(parts(), "application/x-test");
  assert.deepEqual(new Uint8Array(await again.arrayBuffer()), new Uint8Array(await archive.arrayBuffer()));
  // The date of every part is the first one the format has: 1 January 1980, midnight.
  const bytes = new DataView(await archive.arrayBuffer());
  assert.equal(bytes.getUint16(10, true), 0);
  assert.equal(bytes.getUint16(12, true), (1 << 5) | 1);
});

test("a package refuses a path that leaves it, and a path it has already", async () => {
  const data = new Uint8Array(1);
  for (const name of ["", "/ppt/a.xml", "ppt\\a.xml", "ppt//a.xml", "../a.xml", "ppt/../../a.xml", "./a.xml"]) {
    await assert.rejects(buildPackage([{ name, data }], "application/x-test"), RangeError, JSON.stringify(name));
  }
  await assert.rejects(buildPackage([{ name: "ppt/a.xml", data }, { name: "PPT/A.xml", data }], "application/x-test"), RangeError);
});
