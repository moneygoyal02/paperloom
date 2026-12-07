/**
 * What an Office document holds, read from its archive before anything is converted.
 *
 * A Word document, a workbook and a presentation are ZIP archives of small files. How much
 * memory a conversion takes depends on what is in them - the cells of the sheets, the slides,
 * the pixels of the pictures - and hardly on the size of the file: a workbook of 64 kB with a
 * thousand rows takes 300 MB (docs/18-phase-4a-verification.md, "Memory"). So the worker looks
 * into the archive first, without the converter, and a document that cannot fit is turned away
 * before the converter is fetched.
 *
 * What is read: the list of files at the end of the archive, the parts that hold the text - to
 * count their cells, and to see whether any of it is in Chinese, Japanese or Korean, for which
 * a font of its own has to be fetched -, and the beginning of every picture, which says how
 * many pixels it has. Nothing is kept.
 *
 * Every part of the document is gone through to its end besides, and compared with the length
 * and the checksum the archive records for it. A part that cannot be unpacked, or is not what
 * the archive says, makes the document a damaged one, and it is refused: the converter itself
 * would give up on some such parts, and print an empty sheet for others without a word.
 */
import { crc32 } from "./zip";

/** The kinds of document the converter reads, by the part every such document has. */
export type PackageKind = "docx" | "xlsx" | "pptx";

export interface PackageFacts {
  kind: PackageKind | null;
  /** The slides of a presentation. */
  slides: number;
  /** The sheets of a workbook, those that are only a chart included. */
  sheets: number;
  /** The shadows, soft edges, glows and reflections on the slides of a presentation: each is drawn as a picture of its own. */
  effects: number;
  /** The cells of the sheets of a workbook, or of the tables of a Word document. */
  cells: number;
  /**
   * Bytes of the parts that hold the text, unpacked: the body of a Word document with its
   * headers and notes, the slides of a presentation, and the texts the cells of a workbook
   * point to (the sheets themselves are counted by their cells).
   */
  textBytes: number;
  /** The pictures whose size could be read, and their pixels together. */
  pictures: number;
  picturePixels: number;
  /**
   * Of those pictures, the bytes of the ones that are no JPEG files (PNG, GIF, BMP), as they
   * are stored: such a picture is unpacked and packed anew for the PDF, and a photograph
   * stored that way is a large file that is held several times over (limits.ts).
   */
  losslessPictureBytes: number;
  /** Bytes of the pictures whose size could not be read, as they are stored. */
  otherPictureBytes: number;
  /** Whether the text holds letters of Chinese, Japanese or Korean. */
  wideText: boolean;
  /**
   * What a Word document places on its pages instead of setting it in the run of the text: its
   * shapes and text boxes, its drawings of several shapes, its frames and its tables that
   * stand where they were put. The converter sets text that runs; what is placed does not
   * always come out where Word puts it (docs/18-phase-4a-verification.md).
   */
  placed: number;
  /**
   * The first part that is not what the archive says of it - it cannot be unpacked, or has
   * another length or checksum -, or a sheet the workbook names and the archive does not hold.
   * Null for a document whose parts are all sound.
   */
  damagedPart: string | null;
}

interface Entry {
  name: string;
  method: number;
  /** The checksum the archive records for the part, unpacked. */
  checksum: number;
  packedBytes: number;
  bytes: number;
  /** Where the entry's own header begins. */
  header: number;
}

const MAIN_PART: Record<PackageKind, string> = { docx: "word/document.xml", xlsx: "xl/workbook.xml", pptx: "ppt/presentation.xml" };

const u16 = (bytes: Uint8Array, at: number): number => bytes[at] | (bytes[at + 1] << 8);
const u32 = (bytes: Uint8Array, at: number): number => (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0;

/** Whether a file begins like a ZIP archive, which is what every document since Office 2007 is. */
export function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05) && (bytes[3] === 0x04 || bytes[3] === 0x06);
}

/** Whether a file begins like the container Office wrote before 2007 - and still writes for a document under a password. */
export function isOldContainer(bytes: Uint8Array): boolean {
  const magic = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  return bytes.length >= magic.length && magic.every((byte, index) => bytes[index] === byte);
}

/**
 * Whether such a container holds a document under a password: it then has a part named
 * "EncryptedPackage", written in two bytes a letter. Anything else in that container is a
 * document in one of the old formats (.doc, .xls, .ppt).
 */
export function holdsEncryptedPackage(bytes: Uint8Array): boolean {
  const name = "EncryptedPackage";
  const limit = Math.min(bytes.length, 4 * 1024 * 1024) - name.length * 2;
  for (let at = 0; at <= limit; at += 1) {
    if (bytes[at] !== 0x45 || bytes[at + 1] !== 0) {
      continue;
    }
    let same = true;
    for (let index = 1; index < name.length && same; index += 1) {
      same = bytes[at + index * 2] === name.charCodeAt(index) && bytes[at + index * 2 + 1] === 0;
    }
    if (same) {
      return true;
    }
  }
  return false;
}

/** The files of an archive, from the list at its end. Null where there is no such list, or one of the large kind. */
function entriesOf(bytes: Uint8Array): Entry[] | null {
  // The list ends the archive, before a comment of at most 65,535 bytes.
  const earliest = Math.max(0, bytes.length - 22 - 0xffff);
  let end = -1;
  for (let at = bytes.length - 22; at >= earliest; at -= 1) {
    if (bytes[at] === 0x50 && bytes[at + 1] === 0x4b && bytes[at + 2] === 0x05 && bytes[at + 3] === 0x06) {
      end = at;
      break;
    }
  }
  if (end < 0) {
    return null;
  }
  const count = u16(bytes, end + 10);
  const size = u32(bytes, end + 12);
  const start = u32(bytes, end + 16);
  // An archive of the large kind (more than 65,535 files or 4 GB) keeps these numbers elsewhere.
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff || start + size > bytes.length) {
    return null;
  }
  const decoder = new TextDecoder();
  const entries: Entry[] = [];
  let at = start;
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > bytes.length || u32(bytes, at) !== 0x02014b50) {
      return null;
    }
    const nameLength = u16(bytes, at + 28);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    entries.push({ name, method: u16(bytes, at + 10), checksum: u32(bytes, at + 16), packedBytes: u32(bytes, at + 20), bytes: u32(bytes, at + 24), header: u32(bytes, at + 42) });
    at += 46 + nameLength + u16(bytes, at + 30) + u16(bytes, at + 32);
  }
  return entries;
}

/** The stored bytes of a file of the archive. Null where the archive does not hold what its list says. */
function stored(bytes: Uint8Array, entry: Entry): Uint8Array | null {
  const at = entry.header;
  if (at + 30 > bytes.length || u32(bytes, at) !== 0x04034b50) {
    return null;
  }
  const start = at + 30 + u16(bytes, at + 26) + u16(bytes, at + 28);
  return start + entry.packedBytes <= bytes.length ? bytes.subarray(start, start + entry.packedBytes) : null;
}

/**
 * Go through a file of the archive to its end, piece by piece: `take` gets every piece.
 *
 * The answer says whether the file is what the list of the archive says of it: true where it
 * has the recorded length and checksum, false where it cannot be unpacked or has another, and
 * null where that cannot be told - a file packed in a way other than the usual one, or a
 * browser that cannot unpack: `take` is never called then.
 */
async function through(bytes: Uint8Array, entry: Entry, take: (piece: Uint8Array) => void): Promise<boolean | null> {
  const packed = stored(bytes, entry);
  if (!packed) {
    return false;
  }
  if (entry.method === 0) {
    take(packed);
    return packed.length === entry.bytes && crc32(packed) === entry.checksum;
  }
  if (entry.method !== 8 || typeof DecompressionStream !== "function") {
    return null;
  }
  const reader = new Blob([packed as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  let length = 0;
  let checksum = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      length += value.length;
      checksum = crc32(value, checksum);
      take(value);
    }
  } catch {
    // What is packed there does not unpack.
    return false;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return length === entry.bytes && checksum === entry.checksum;
}

/** A file of an archive, unpacked: its bytes, and whether they are what the archive says of them. */
export interface ArchiveFile {
  data: Uint8Array;
  sound: boolean;
}

/** An archive that was opened: the names of its files in the order of its list, and each file when it is asked for. */
export interface OpenArchive {
  names: string[];
  /** The size the archive records for a file, unpacked; null for a name it does not hold. */
  sizeOf(name: string): number | null;
  /** A file, unpacked. Null for a name the archive does not hold, and for a file that is packed in a way that is not read. */
  read(name: string): Promise<ArchiveFile | null>;
}

/**
 * Open an archive to read files from it by name - an e-book is one (book.ts). Null for what is
 * no archive, or one of the large kind. Of two files of the same name the first counts.
 */
export function openArchive(bytes: Uint8Array): OpenArchive | null {
  const entries = isZip(bytes) ? entriesOf(bytes) : null;
  if (!entries) {
    return null;
  }
  const byName = new Map<string, Entry>();
  for (const entry of entries) {
    if (!byName.has(entry.name)) {
      byName.set(entry.name, entry);
    }
  }
  return {
    names: entries.map((entry) => entry.name),
    sizeOf: (name) => byName.get(name)?.bytes ?? null,
    async read(name) {
      const entry = byName.get(name);
      if (!entry) {
        return null;
      }
      // No more is kept than the archive says the file has: one that unpacks to more is not what it says, however much more it is.
      const data = new Uint8Array(entry.bytes);
      let length = 0;
      const sound = await through(bytes, entry, (piece) => {
        const room = data.length - length;
        if (room > 0) {
          data.set(piece.length > room ? piece.subarray(0, room) : piece, length);
        }
        length += piece.length;
      });
      return sound === null ? null : { data, sound };
    },
  };
}

/**
 * How the parts of a Word document begin what is placed on a page: a shape or a text box, a
 * drawing of several shapes, a canvas, a table that stands where it was put, a paragraph in a
 * frame.
 */
const PLACED = ["<wps:wsp>", "<wps:wsp ", "<wpg:wgp>", "<wpg:wgp ", "<wpc:wpc>", "<wpc:wpc ", "<w:tblpPr", "<w:framePr"];
/** The same in the drawings of Word before 2010. */
const PLACED_BEFORE_2010 = ["<v:shape ", "<v:rect ", "<v:roundrect ", "<v:oval ", "<v:line ", "<w:tblpPr", "<w:framePr"];

/** Counts how often a word occurs in a text that arrives in pieces. */
function counter(words: string[]): { take(piece: Uint8Array): void; count(): number } {
  const patterns = words.map((word) => Array.from(word, (letter) => letter.charCodeAt(0)));
  const longest = Math.max(...patterns.map((pattern) => pattern.length));
  let carried = new Uint8Array(0);
  let found = 0;
  return {
    take(piece) {
      // A word can lie across two pieces: the end of the last one is looked at again.
      const text = new Uint8Array(carried.length + piece.length);
      text.set(carried);
      text.set(piece, carried.length);
      const from = 0;
      const last = text.length - longest;
      for (let at = from; at <= last; at += 1) {
        for (const pattern of patterns) {
          let same = text[at] === pattern[0];
          for (let index = 1; same && index < pattern.length; index += 1) {
            same = text[at + index] === pattern[index];
          }
          if (same) {
            found += 1;
            break;
          }
        }
      }
      carried = text.slice(Math.max(0, last + 1));
    },
    count: () => found,
  };
}

/**
 * Whether the text of a part holds letters of Chinese, Japanese or Korean, by the bytes such
 * letters are written in: U+2E80 to U+9FFF, and the syllables of Korean from U+AC00 to U+D7A3.
 * Only what stands between the tags counts: the name of a font inside a tag is no text.
 */
function wideLetters(): { take(piece: Uint8Array): void; found(): boolean } {
  let inTag = false;
  let lead = 0;
  let found = false;
  return {
    take(piece) {
      if (found) {
        return;
      }
      for (let at = 0; at < piece.length; at += 1) {
        const byte = piece[at];
        if (byte === 0x3c) {
          inTag = true;
          lead = 0;
        } else if (byte === 0x3e) {
          inTag = false;
          lead = 0;
        } else if (!inTag) {
          if (lead !== 0) {
            if ((lead === 0xe2 && byte >= 0xba) || (lead >= 0xe3 && lead <= 0xe9) || (lead === 0xea && byte >= 0xb0) || lead === 0xeb || lead === 0xec || (lead === 0xed && byte <= 0x9f)) {
              found = true;
              return;
            }
            lead = 0;
          } else if (byte >= 0xe2 && byte <= 0xed) {
            lead = byte;
          }
        }
      }
    },
    found: () => found,
  };
}

/** The same for text that is at hand as text. */
export function holdsWideLetters(text: string): boolean {
  return /[\u2E80-\u9FFF\uAC00-\uD7A3]/.test(text);
}

/** The pixels of a picture, from the beginning of its file. Null where the beginning does not say, or not yet. */
export function pixelsOf(head: Uint8Array): number | null {
  if (head.length >= 24 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) {
    const wide = ((head[16] << 24) | (head[17] << 16) | (head[18] << 8) | head[19]) >>> 0;
    const high = ((head[20] << 24) | (head[21] << 16) | (head[22] << 8) | head[23]) >>> 0;
    return wide * high;
  }
  if (head.length >= 10 && head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46) {
    return u16(head, 6) * u16(head, 8);
  }
  if (head.length >= 26 && head[0] === 0x42 && head[1] === 0x4d) {
    return Math.abs(u32(head, 18) | 0) * Math.abs(u32(head, 22) | 0);
  }
  if (head.length >= 4 && head[0] === 0xff && head[1] === 0xd8) {
    // A JPEG file: its parts are gone through up to the one that says how large the picture is.
    let at = 2;
    while (at + 4 <= head.length) {
      if (head[at] !== 0xff) {
        return null;
      }
      const marker = head[at + 1];
      if (marker === 0xff) {
        at += 1;
        continue;
      }
      const length = (head[at + 2] << 8) | head[at + 3];
      const says = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (says) {
        return at + 9 <= head.length ? ((head[at + 5] << 8) | head[at + 6]) * ((head[at + 7] << 8) | head[at + 8]) : null;
      }
      if (marker === 0xda || length < 2) {
        return null;
      }
      at += 2 + length;
    }
  }
  return null;
}

/** No more than this much of a picture is looked at to find its size: what stands before it in a photograph is seldom larger. */
const PICTURE_HEAD = 256 * 1024;

/** Finds the pixels of a picture in its beginning, from the pieces it arrives in. */
function pictureSize(): { take(piece: Uint8Array): void; pixels(): number | null; jpeg(): boolean } {
  let head = new Uint8Array(0);
  let pixels: number | null = null;
  return {
    jpeg: () => head.length >= 2 && head[0] === 0xff && head[1] === 0xd8,
    take(piece) {
      if (pixels !== null || head.length >= PICTURE_HEAD) {
        return;
      }
      const longer = new Uint8Array(Math.min(PICTURE_HEAD, head.length + piece.length));
      longer.set(head);
      longer.set(piece.subarray(0, longer.length - head.length), head.length);
      head = longer;
      pixels = pixelsOf(head);
    },
    pixels: () => pixels,
  };
}

/**
 * The parts of a document whose text is printed, besides those that are read for their cells:
 * what is drawn on the slides and behind them, the texts of a workbook - which its cells only
 * point to -, and what charts and drawings are labelled with. The parts that only name fonts and
 * styles are left out: every document of Office names a font for these scripts, used or not.
 */
const TEXT_PARTS: Record<PackageKind, RegExp> = {
  docx: /^word\/(charts|diagrams)\/[^/]+\.xml$/,
  xlsx: /^xl\/(sharedStrings\.xml$|(charts|drawings|diagrams)\/[^/]+\.xml$)/,
  pptx: /^ppt\/((slideLayouts|slideMasters|charts|diagrams)\/[^/]+\.xml$)/,
};

/** The sheets a workbook names, as paths in the archive: from the part that says which part is which sheet. */
function namedSheets(relationships: string): string[] {
  const sheets: string[] = [];
  for (const [tag] of relationships.matchAll(/<Relationship\b[^>]*>/g)) {
    const target = /\bTarget="([^"]*)"/.exec(tag)?.[1];
    if (!target || !/\bType="[^"]*\/(worksheet|chartsheet)"/.test(tag) || /\bTargetMode="External"/.test(tag)) {
      continue;
    }
    // A target is given from the folder of the workbook, or from the top of the archive.
    const path = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
    const folders: string[] = [];
    for (const step of path.split("/")) {
      if (step === "..") {
        folders.pop();
      } else if (step !== "." && step !== "") {
        folders.push(step);
      }
    }
    sheets.push(folders.join("/"));
  }
  return sheets;
}

/**
 * What the archive of a document holds. Null where the file is no archive this function can
 * read; the kind is null where it is an archive of something else.
 */
export async function readPackageFacts(bytes: Uint8Array): Promise<PackageFacts | null> {
  if (!isZip(bytes)) {
    return null;
  }
  const entries = entriesOf(bytes);
  if (!entries) {
    return null;
  }
  const names = new Set(entries.map((entry) => entry.name));
  const kind = (Object.keys(MAIN_PART) as PackageKind[]).find((candidate) => names.has(MAIN_PART[candidate])) ?? null;
  const facts: PackageFacts = { kind, slides: 0, sheets: 0, effects: 0, cells: 0, textBytes: 0, pictures: 0, picturePixels: 0, losslessPictureBytes: 0, otherPictureBytes: 0, wideText: false, placed: 0, damagedPart: null };
  if (!kind) {
    return facts;
  }
  const folder = { docx: "word/", xlsx: "xl/", pptx: "ppt/" }[kind];
  const wide = wideLetters();
  const decoder = new TextDecoder();
  /** Go through a part to its end, and note it where it is not what the archive says of it. */
  const checked = async (entry: Entry, take: (piece: Uint8Array) => void): Promise<void> => {
    if ((await through(bytes, entry, take)) === false) {
      facts.damagedPart ??= entry.name;
    }
  };
  for (const entry of entries) {
    // A folder has no content, and what lies outside the document's own folder and the two
    // parts that say what is what is not read by the converter.
    const belongs = entry.name.startsWith(folder) || entry.name === "[Content_Types].xml" || entry.name.startsWith("_rels/");
    if (!belongs || entry.name.endsWith("/")) {
      continue;
    }
    if (entry.name.startsWith(`${folder}media/`)) {
      const size = pictureSize();
      await checked(entry, size.take);
      const pixels = size.pixels();
      if (pixels === null) {
        facts.otherPictureBytes += entry.bytes;
      } else {
        facts.pictures += 1;
        facts.picturePixels += pixels;
        if (!size.jpeg()) {
          facts.losslessPictureBytes += entry.bytes;
        }
      }
    } else if (kind === "pptx" && /^ppt\/slides\/[^/]+\.xml$/.test(entry.name)) {
      facts.slides += 1;
      facts.textBytes += entry.bytes;
      const effects = counter(["<a:outerShdw", "<a:innerShdw", "<a:softEdge", "<a:glow", "<a:reflection", "<a:blur"]);
      await checked(entry, (piece) => {
        effects.take(piece);
        wide.take(piece);
      });
      facts.effects += effects.count();
    } else if (kind === "xlsx" && /^xl\/chartsheets\/[^/]+\.xml$/.test(entry.name)) {
      facts.sheets += 1;
      await checked(entry, () => undefined);
    } else if (kind === "xlsx" && /^xl\/worksheets\/[^/]+\.xml$/.test(entry.name)) {
      facts.sheets += 1;
      const cells = counter(["<c ", "<c>"]);
      await checked(entry, (piece) => {
        cells.take(piece);
        wide.take(piece);
      });
      facts.cells += cells.count();
    } else if (kind === "docx" && /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(entry.name)) {
      facts.textBytes += entry.bytes;
      const cells = counter(["<w:tc>", "<w:tc "]);
      // A shape of today stands in the document twice: as a drawing, and as the drawing of an
      // older Word for a program that does not know the first. The older ones count only in
      // a document that has no others.
      const placed = counter(PLACED);
      const placedOnce = counter(PLACED_BEFORE_2010);
      await checked(entry, (piece) => {
        cells.take(piece);
        placed.take(piece);
        placedOnce.take(piece);
        wide.take(piece);
      });
      facts.cells += cells.count();
      facts.placed += placed.count() > 0 ? placed.count() : placedOnce.count();
    } else if (TEXT_PARTS[kind].test(entry.name)) {
      if (entry.name === "xl/sharedStrings.xml") {
        facts.textBytes += entry.bytes;
      }
      await checked(entry, wide.take);
    } else if (kind === "xlsx" && entry.name === "xl/_rels/workbook.xml.rels") {
      // A sheet the workbook names and the archive does not hold would be printed as an empty one.
      const pieces: string[] = [];
      await checked(entry, (piece) => pieces.push(decoder.decode(piece, { stream: true })));
      const missing = namedSheets(pieces.join("")).find((sheet) => !names.has(sheet));
      if (missing) {
        facts.damagedPart ??= missing;
      }
    } else {
      await checked(entry, () => undefined);
    }
  }
  facts.wideText = wide.found();
  return facts;
}
