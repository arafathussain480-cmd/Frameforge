import { inflateSync } from 'node:zlib';

/**
 * Returns true only when a supported, non-interlaced 8-bit PNG contains at
 * least one pixel whose alpha is below 255. Unknown PNG encodings fail closed.
 * This deliberately does not mistake an RGBA color type for actual transparency.
 */
export function hasTransparentPngPixels(data: Buffer): boolean {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!Buffer.isBuffer(data) || data.length < 33 || !data.subarray(0, 8).equals(signature)) return false;

  let width = 0;
  let height = 0;
  let bitDepth = -1;
  let colorType = -1;
  let interlace = -1;
  const idat: Buffer[] = [];
  let offset = 8;

  while (offset + 12 <= data.length) {
    const length = data.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (length > data.length || end > data.length) return false;
    const type = data.toString('ascii', offset + 4, offset + 8);
    const chunk = data.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      if (length !== 13) return false;
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      bitDepth = chunk[8];
      colorType = chunk[9];
      interlace = chunk[12];
    } else if (type === 'IDAT') {
      idat.push(chunk);
    } else if (type === 'IEND') {
      break;
    }
    offset = end;
  }

  // RGBA (6) and grayscale+alpha (4), 8-bit, non-interlaced only.
  if (!width || !height || bitDepth !== 8 || (colorType !== 6 && colorType !== 4) || interlace !== 0 || !idat.length) return false;
  const bytesPerPixel = colorType === 6 ? 4 : 2;
  const rowBytes = width * bytesPerPixel;
  if (!Number.isSafeInteger(rowBytes) || rowBytes <= 0 || rowBytes * height > 100_000_000) return false;

  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(idat));
  } catch {
    return false;
  }
  if (raw.length !== height * (rowBytes + 1)) return false;

  let previous = Buffer.alloc(rowBytes);
  let cursor = 0;
  let foundTransparency = false;
  for (let y = 0; y < height; y++) {
    const filter = raw[cursor++];
    const row = Buffer.from(raw.subarray(cursor, cursor + rowBytes));
    cursor += rowBytes;

    for (let x = 0; x < rowBytes; x++) {
      const left = x >= bytesPerPixel ? row[x - bytesPerPixel] : 0;
      const up = previous[x];
      const upperLeft = x >= bytesPerPixel ? previous[x - bytesPerPixel] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = Math.floor((left + up) / 2);
      else if (filter === 4) {
        const p = left + up - upperLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upperLeft);
        predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upperLeft;
      } else if (filter !== 0) {
        return false;
      }
      row[x] = (row[x] + predictor) & 0xff;
    }

    const alphaOffset = colorType === 6 ? 3 : 1;
    for (let x = alphaOffset; x < rowBytes; x += bytesPerPixel) {
      if (row[x] < 255) foundTransparency = true;
    }
    previous = row;
  }
  return foundTransparency;
}
