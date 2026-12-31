import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { hasTransparentPngPixels } from '../server/engines/cartoon2d/artwork/pngTransparency.ts';

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, payload: Buffer): Buffer {
  const name = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4); length.writeUInt32BE(payload.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([name, payload])));
  return Buffer.concat([length, name, payload, crc]);
}

function png(width: number, height: number, colorType: number, rows: Buffer, interlace = 0): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  ihdr[12] = interlace;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function main() {
  // One RGBA pixel with alpha 0 must be detected.
  assert.equal(hasTransparentPngPixels(png(1, 1, 6, Buffer.from([0, 20, 40, 60, 0]))), true);
  // An RGBA image with alpha 255 is not actually transparent.
  assert.equal(hasTransparentPngPixels(png(1, 1, 6, Buffer.from([0, 20, 40, 60, 255]))), false);
  // Grayscale+alpha is supported and must inspect the second byte.
  assert.equal(hasTransparentPngPixels(png(1, 1, 4, Buffer.from([0, 128, 12]))), true);
  assert.equal(hasTransparentPngPixels(png(1, 1, 4, Buffer.from([0, 128, 255]))), false);
  // Unsupported palette and interlaced encodings fail closed.
  assert.equal(hasTransparentPngPixels(png(1, 1, 3, Buffer.from([0, 0]))), false);
  assert.equal(hasTransparentPngPixels(png(1, 1, 6, Buffer.from([0, 20, 40, 60, 0]), 1)), false);
  // Truncated and non-PNG input must never be accepted as transparent.
  assert.equal(hasTransparentPngPixels(Buffer.from([137, 80, 78, 71])), false);
  assert.equal(hasTransparentPngPixels(Buffer.from('not a png')), false);
  console.log('PASS: PNG alpha validation detects real transparency and fails closed for opaque, unsupported, interlaced, truncated, and invalid inputs.');
}

main();
