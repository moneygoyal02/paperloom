/**
 * A large PDF made on the spot, for measuring what the engine needs for large files.
 *
 * The sample files of the check are small, and joining copies of one file no longer gives a large
 * one: the engine keeps one of several equal objects. So a large file is put together here: every
 * page shows a picture whose data is two megabytes of pseudo-random bytes, different for every
 * page and every seed. The engine never decodes a picture, so it does not matter that these are
 * not pictures; what matters is that the bytes do not compress and are not equal to each other -
 * like a scan or a photo album.
 */

const PICTURE_BYTES = 2 * 1024 * 1024;

function latin(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) {
    bytes[index] = text.charCodeAt(index) & 0xff;
  }
  return bytes;
}

/** Bytes that look random and are the same for the same seed. */
function noise(length: number, seed: number): Uint8Array {
  const words = new Uint32Array(Math.ceil(length / 4));
  let state = (seed * 2654435761) >>> 0 || 0x9e3779b9;
  for (let index = 0; index < words.length; index += 1) {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    words[index] = state;
  }
  const bytes = new Uint8Array(words.buffer, 0, length);
  // The first bytes of a JPEG file, for programs that look.
  bytes.set([0xff, 0xd8, 0xff, 0xe0]);
  return bytes;
}

/** A PDF of about `megabytes` megabytes. Two files with different seeds have nothing in common. */
export function syntheticPdf(megabytes: number, seed = 1): Blob {
  const pages = Math.max(1, Math.round((megabytes * 1024 * 1024) / PICTURE_BYTES));
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let position = 0;
  const put = (bytes: Uint8Array): void => {
    parts.push(bytes);
    position += bytes.length;
  };
  const object = (number: number, body: Uint8Array[]): void => {
    offsets[number] = position;
    put(latin(`${number} 0 obj\n`));
    body.forEach(put);
    put(latin("\nendobj\n"));
  };

  put(latin("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n"));
  // Objects: 1 catalog, 2 page tree, then three for each page - the page, what it draws, its picture.
  const kids = Array.from({ length: pages }, (_, index) => `${3 + index * 3} 0 R`).join(" ");
  object(1, [latin("<< /Type /Catalog /Pages 2 0 R >>")]);
  object(2, [latin(`<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`)]);
  for (let index = 0; index < pages; index += 1) {
    const page = 3 + index * 3;
    const drawing = latin(`q 495 0 0 742 50 50 cm /Im0 Do Q\nBT /F1 10 Tf 50 20 Td (Synthetic page ${index + 1}, seed ${seed}) Tj ET`);
    const picture = noise(PICTURE_BYTES, seed * 100_003 + index + 1);
    object(page, [latin(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 ${page + 2} 0 R >> /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents ${page + 1} 0 R >>`)]);
    object(page + 1, [latin(`<< /Length ${drawing.length} >>\nstream\n`), drawing, latin("\nendstream")]);
    object(page + 2, [
      latin(`<< /Type /XObject /Subtype /Image /Width 1600 /Height 1200 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${picture.length} >>\nstream\n`),
      picture,
      latin("\nendstream"),
    ]);
  }
  const count = 3 + pages * 3;
  const table = position;
  let listing = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let number = 1; number < count; number += 1) {
    listing += `${String(offsets[number]).padStart(10, "0")} 00000 n \n`;
  }
  put(latin(`${listing}trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`));
  return new Blob(parts as BlobPart[], { type: "application/pdf" });
}
