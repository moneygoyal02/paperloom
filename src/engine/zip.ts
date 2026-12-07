/**
 * Builds a ZIP archive in the browser, for results that consist of several files.
 *
 * The files are stored, not compressed: PDF files and pictures are compressed already, and storing
 * means the archive is put together from the existing `Blob`s without copying their content. Only
 * the checksum of each file has to be computed, which reads the file once in pieces.
 *
 * Limits of this format version (no ZIP64): 65,535 files, and 4 GB for each file and for the
 * archive. The budgets of the local engine are far below that; beyond it this function refuses.
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

/** CRC-32 of a piece of data, continuing from the checksum of what came before it. */
export function crc32(bytes: Uint8Array, previous = 0): number {
  let value = (previous ^ 0xffffffff) >>> 0;
  for (let index = 0; index < bytes.length; index += 1) {
    value = CRC_TABLE[(value ^ bytes[index]) & 0xff] ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

async function blobChecksum(blob: Blob): Promise<number> {
  let checksum = 0;
  if (typeof blob.stream === "function") {
    const reader = blob.stream().getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      checksum = crc32(value, checksum);
    }
    return checksum;
  }
  return crc32(new Uint8Array(await blob.arrayBuffer()));
}

/** Date and time in the format of ZIP archives (local time, two-second steps). */
function dosDateTime(date: Date): { time: number; day: number } {
  const year = Math.min(Math.max(date.getFullYear(), 1980), 2107);
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    day: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

/** A name that is safe inside an archive: no folders, no drive letters, nothing that climbs out. */
export function archiveName(name: string): string {
  const flat = name.replace(/[\\/]+/g, "_").replace(/^\.+/, "_");
  // Characters that Windows cannot store, and control characters.
  const cleaned = Array.from(flat, (character) => (/[<>:"|?*]/.test(character) || character.charCodeAt(0) < 32 ? "_" : character)).join("");
  return cleaned.trim() || "file";
}

export interface ZipEntry {
  name: string;
  blob: Blob;
}

export async function buildZip(entries: ZipEntry[], when: Date = new Date()): Promise<Blob> {
  if (entries.length > 0xffff) {
    throw new RangeError("Too many files for one archive.");
  }
  const encoder = new TextEncoder();
  const { time, day } = dosDateTime(when);
  const parts: BlobPart[] = [];
  const directory: Uint8Array[] = [];
  const taken = new Set<string>();
  let offset = 0;

  for (const entry of entries) {
    // Two files of the same name must not replace each other when the archive is unpacked.
    const wanted = archiveName(entry.name);
    let unique = wanted;
    for (let counter = 2; taken.has(unique.toLowerCase()); counter += 1) {
      const dot = wanted.lastIndexOf(".");
      unique = dot > 0 ? `${wanted.slice(0, dot)} (${counter})${wanted.slice(dot)}` : `${wanted} (${counter})`;
    }
    taken.add(unique.toLowerCase());

    const name = encoder.encode(unique);
    const size = entry.blob.size;
    if (size > 0xffffffff || offset + size > 0xffffffff || name.length > 0xffff) {
      throw new RangeError("The files are too large for one archive.");
    }
    const checksum = await blobChecksum(entry.blob);

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true); // version needed
    local.setUint16(6, 0x0800, true); // names are UTF-8
    local.setUint16(8, 0, true); // stored
    local.setUint16(10, time, true);
    local.setUint16(12, day, true);
    local.setUint32(14, checksum, true);
    local.setUint32(18, size, true);
    local.setUint32(22, size, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    parts.push(local.buffer, name as BlobPart, entry.blob);

    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true); // made by
    central.setUint16(6, 20, true); // version needed
    central.setUint16(8, 0x0800, true);
    central.setUint16(10, 0, true);
    central.setUint16(12, time, true);
    central.setUint16(14, day, true);
    central.setUint32(16, checksum, true);
    central.setUint32(20, size, true);
    central.setUint32(24, size, true);
    central.setUint16(28, name.length, true);
    central.setUint32(42, offset, true);
    directory.push(new Uint8Array(central.buffer), name);

    offset += 30 + name.length + size;
  }

  const directorySize = directory.reduce((sum, piece) => sum + piece.length, 0);
  if (offset + directorySize > 0xffffffff) {
    throw new RangeError("The files are too large for one archive.");
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);

  return new Blob([...parts, ...(directory as BlobPart[]), end.buffer], { type: "application/zip" });
}

/** A part of a package: its path inside the archive, and what it holds. */
export interface PackagePart {
  name: string;
  data: Uint8Array | Blob;
}

/**
 * An archive whose files keep the paths they are given - a presentation is one: an archive of
 * parts in folders (slides.ts). Like `buildZip`, the parts are stored as they are and the archive
 * is put together from the `Blob`s without copying them; unlike it, nothing is renamed, and the
 * archive carries no time of day: the same parts give the same bytes, wherever and whenever it
 * is made. (The date every part gets is the first one the format can name, 1 January 1980.)
 */
export async function buildPackage(parts: PackagePart[], mime: string): Promise<Blob> {
  if (parts.length > 0xffff) {
    throw new RangeError("Too many files for one archive.");
  }
  const encoder = new TextEncoder();
  const day = (1 << 5) | 1;
  const pieces: BlobPart[] = [];
  const directory: Uint8Array[] = [];
  const taken = new Set<string>();
  let offset = 0;

  for (const part of parts) {
    if (part.name === "" || part.name.startsWith("/") || part.name.includes("\\") || part.name.split("/").some((step) => step === "" || step === "." || step === "..") || taken.has(part.name.toLowerCase())) {
      throw new RangeError(`“${part.name}” cannot be the path of a part of this archive.`);
    }
    taken.add(part.name.toLowerCase());
    const name = encoder.encode(part.name);
    const size = part.data instanceof Blob ? part.data.size : part.data.length;
    if (size > 0xffffffff || offset + size > 0xffffffff || name.length > 0xffff) {
      throw new RangeError("The files are too large for one archive.");
    }
    const checksum = part.data instanceof Blob ? await blobChecksum(part.data) : crc32(part.data);

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true); // version needed
    local.setUint16(6, 0x0800, true); // names are UTF-8
    local.setUint16(8, 0, true); // stored
    local.setUint16(12, day, true);
    local.setUint32(14, checksum, true);
    local.setUint32(18, size, true);
    local.setUint32(22, size, true);
    local.setUint16(26, name.length, true);
    pieces.push(local.buffer, name as BlobPart, part.data as BlobPart);

    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true); // made by
    central.setUint16(6, 20, true); // version needed
    central.setUint16(8, 0x0800, true);
    central.setUint16(14, day, true);
    central.setUint32(16, checksum, true);
    central.setUint32(20, size, true);
    central.setUint32(24, size, true);
    central.setUint16(28, name.length, true);
    central.setUint32(42, offset, true);
    directory.push(new Uint8Array(central.buffer), name);

    offset += 30 + name.length + size;
  }

  const directorySize = directory.reduce((sum, piece) => sum + piece.length, 0);
  if (offset + directorySize > 0xffffffff) {
    throw new RangeError("The files are too large for one archive.");
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, parts.length, true);
  end.setUint16(10, parts.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);

  return new Blob([...pieces, ...(directory as BlobPart[]), end.buffer], { type: mime });
}
