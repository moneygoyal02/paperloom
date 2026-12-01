/**
 * A small PNG decoder for the tests, so that results can be checked by looking at
 * rendered pixels ("is the rectangle really red?") instead of trusting a status code.
 * Supports what the PDF renderer writes: 8-bit greyscale, RGB and RGBA, not interlaced.
 */
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";

export interface Bitmap {
  width: number;
  height: number;
  channels: number;
  data: Buffer;
}

export type Rgb = [number, number, number];

export function decodePng(file: Buffer): Bitmap {
  assert.ok(file.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "not a PNG file");
  let position = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const chunks: Buffer[] = [];
  while (position < file.length) {
    const length = file.readUInt32BE(position);
    const type = file.subarray(position + 4, position + 8).toString("latin1");
    const body = file.subarray(position + 8, position + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      colorType = body[9];
      assert.equal(body[8], 8, "only 8-bit PNG files are supported by the test decoder");
      assert.equal(body[12], 0, "interlaced PNG files are not supported by the test decoder");
    } else if (type === "IDAT") {
      chunks.push(body);
    } else if (type === "IEND") {
      break;
    }
    position += 12 + length;
  }
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  assert.ok(channels > 0, `unsupported PNG colour type ${colorType}`);
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = width * channels;
  const data = Buffer.alloc(stride * height);
  for (let row = 0; row < height; row += 1) {
    const filter = raw[row * (stride + 1)];
    const source = row * (stride + 1) + 1;
    const target = row * stride;
    for (let column = 0; column < stride; column += 1) {
      const left = column >= channels ? data[target + column - channels] : 0;
      const up = row > 0 ? data[target - stride + column] : 0;
      const upLeft = row > 0 && column >= channels ? data[target - stride + column - channels] : 0;
      let predicted = 0;
      if (filter === 1) {
        predicted = left;
      } else if (filter === 2) {
        predicted = up;
      } else if (filter === 3) {
        predicted = (left + up) >> 1;
      } else if (filter === 4) {
        const estimate = left + up - upLeft;
        const distanceLeft = Math.abs(estimate - left);
        const distanceUp = Math.abs(estimate - up);
        const distanceUpLeft = Math.abs(estimate - upLeft);
        predicted = distanceLeft <= distanceUp && distanceLeft <= distanceUpLeft ? left : distanceUp <= distanceUpLeft ? up : upLeft;
      }
      data[target + column] = (raw[source + column] + predicted) & 0xff;
    }
  }
  return { width, height, channels, data };
}

/** Colour of the pixel at a position given as fractions of the width and height. */
export function pixelAt(image: Bitmap, fractionX: number, fractionY: number): Rgb {
  const x = Math.min(image.width - 1, Math.max(0, Math.round(fractionX * (image.width - 1))));
  const y = Math.min(image.height - 1, Math.max(0, Math.round(fractionY * (image.height - 1))));
  const offset = (y * image.width + x) * image.channels;
  if (image.channels <= 2) {
    return [image.data[offset], image.data[offset], image.data[offset]];
  }
  return [image.data[offset], image.data[offset + 1], image.data[offset + 2]];
}

/** How many pixels inside a region (fractions of the page) satisfy a test. */
export function countPixels(image: Bitmap, region: { x: number; y: number; w: number; h: number }, test: (color: Rgb) => boolean): number {
  const left = Math.max(0, Math.floor(region.x * image.width));
  const right = Math.min(image.width, Math.ceil((region.x + region.w) * image.width));
  const top = Math.max(0, Math.floor(region.y * image.height));
  const bottom = Math.min(image.height, Math.ceil((region.y + region.h) * image.height));
  let total = 0;
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const offset = (y * image.width + x) * image.channels;
      const color: Rgb = image.channels <= 2 ? [image.data[offset], image.data[offset], image.data[offset]] : [image.data[offset], image.data[offset + 1], image.data[offset + 2]];
      if (test(color)) {
        total += 1;
      }
    }
  }
  return total;
}

export const isWhite = ([red, green, blue]: Rgb): boolean => red > 245 && green > 245 && blue > 245;
export const isBlack = ([red, green, blue]: Rgb): boolean => red < 40 && green < 40 && blue < 40;
export const isRed = ([red, green, blue]: Rgb): boolean => red > 190 && green < 90 && blue < 90;
export const isBlue = ([red, green, blue]: Rgb): boolean => blue > 150 && red < 110 && green < 140;
/** Dark blue pen strokes, including their anti-aliased edges. */
export const isInk = ([red, green, blue]: Rgb): boolean => blue - red > 40 && blue - green > 40;
export const isOrange = ([red, green, blue]: Rgb): boolean => red > 220 && green > 100 && green < 180 && blue < 70;
export const isYellowish = ([red, green, blue]: Rgb): boolean => red > 200 && green > 190 && blue < 170;
