import crypto from 'node:crypto';
import {
  MAX_FLUX_REFERENCE_IMAGES,
  MAX_GENERATED_IMAGE_BYTES,
  MAX_IMAGE_DIMENSION,
  MAX_REFERENCE_IMAGE_BYTES,
  MIN_IMAGE_DIMENSION,
  type AllowedImageMimeType,
  type FluxReferenceImageInput,
  type ValidatedImageInfo,
} from './types.ts';

function computeSha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function detectImageMimeType(buf: Buffer): {
  mimeType: AllowedImageMimeType;
  extension: 'png' | 'jpg' | 'webp';
} | null {
  if (buf.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { mimeType: 'image/png', extension: 'png' };
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mimeType: 'image/jpeg', extension: 'jpg' };
  }

  // WEBP: "RIFF" ???? "WEBP"
  if (
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return { mimeType: 'image/webp', extension: 'webp' };
  }

  return null;
}

function readPngDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24) return null;
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

function readJpegDimensions(buf: Buffer): { width: number; height: number } | null {
  let offset = 2;
  while (offset + 8 < buf.length) {
    if (buf[offset] !== 0xff) return null;
    while (offset < buf.length && buf[offset] === 0xff) offset += 1;
    if (offset >= buf.length) return null;
    const marker = buf[offset];
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > buf.length) return null;
    const segmentLen = buf.readUInt16BE(offset);
    if (segmentLen < 2 || offset + segmentLen > buf.length) return null;

    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (segmentLen < 7) return null;
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      if (width <= 0 || height <= 0) return null;
      return { width, height };
    }
    offset += segmentLen;
  }
  return null;
}

function readWebpDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 30) return null;
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8X') {
    const width = 1 + buf.readUIntLE(24, 3);
    const height = 1 + buf.readUIntLE(27, 3);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (chunk === 'VP8 ' && buf.length >= 30) {
    // Check start code 9D 01 2A at offset 23
    if (buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      const width = buf.readUInt16LE(26) & 0x3fff;
      const height = buf.readUInt16LE(28) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
  }
  if (chunk === 'VP8L' && buf.length >= 25) {
    if (buf[20] === 0x2f) {
      const b1 = buf[21];
      const b2 = buf[22];
      const b3 = buf[23];
      const b4 = buf[24];
      const width = 1 + (((b2 & 0x3f) << 8) | b1);
      const height = 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6));
      return width > 0 && height > 0 ? { width, height } : null;
    }
  }
  return null;
}

export function parseImageDimensions(
  buf: Buffer,
  mimeType: AllowedImageMimeType,
): { width: number; height: number } | null {
  if (mimeType === 'image/png') return readPngDimensions(buf);
  if (mimeType === 'image/jpeg') return readJpegDimensions(buf);
  return readWebpDimensions(buf);
}

export function validateImageBuffer(
  buf: Buffer,
  options: {
    maxBytes: number;
    declaredMimeType?: string | null;
    requirePositiveDimensions?: boolean;
  },
): ValidatedImageInfo {
  const checksumSha256 = computeSha256(buf);
  if (!buf || buf.length === 0) {
    return {
      ok: false,
      mimeType: null,
      extension: null,
      width: 0,
      height: 0,
      sizeBytes: 0,
      checksumSha256,
      error: 'Image payload is empty.',
    };
  }
  if (buf.length > options.maxBytes) {
    return {
      ok: false,
      mimeType: null,
      extension: null,
      width: 0,
      height: 0,
      sizeBytes: buf.length,
      checksumSha256,
      error: `Image size (${buf.length} bytes) exceeds limit (${options.maxBytes} bytes).`,
    };
  }

  const detected = detectImageMimeType(buf);
  if (!detected) {
    return {
      ok: false,
      mimeType: null,
      extension: null,
      width: 0,
      height: 0,
      sizeBytes: buf.length,
      checksumSha256,
      error: 'Unsupported or corrupted image format. Only valid PNG, JPEG, and WebP images are accepted.',
    };
  }

  if (options.declaredMimeType) {
    const normalized = options.declaredMimeType.trim().toLowerCase().replace('image/jpg', 'image/jpeg');
    if (normalized !== detected.mimeType) {
      return {
        ok: false,
        mimeType: detected.mimeType,
        extension: detected.extension,
        width: 0,
        height: 0,
        sizeBytes: buf.length,
        checksumSha256,
        error: `Image content type mismatch (declared ${normalized}, detected ${detected.mimeType}).`,
      };
    }
  }

  const dims = parseImageDimensions(buf, detected.mimeType);
  if ((options.requirePositiveDimensions ?? true) && !dims) {
    return {
      ok: false,
      mimeType: detected.mimeType,
      extension: detected.extension,
      width: 0,
      height: 0,
      sizeBytes: buf.length,
      checksumSha256,
      error: `Unable to decode valid ${detected.extension.toUpperCase()} dimensions (image may be truncated or corrupt).`,
    };
  }

  return {
    ok: true,
    mimeType: detected.mimeType,
    extension: detected.extension,
    width: dims?.width ?? 0,
    height: dims?.height ?? 0,
    sizeBytes: buf.length,
    checksumSha256,
    error: null,
  };
}

export function validateGeneratedImageBuffer(buf: Buffer): ValidatedImageInfo {
  return validateImageBuffer(buf, {
    maxBytes: MAX_GENERATED_IMAGE_BYTES,
    requirePositiveDimensions: true,
  });
}

export function validateReferenceImages(
  refs: FluxReferenceImageInput[] | undefined,
): { ok: boolean; error: string | null; validated: Array<{ input: FluxReferenceImageInput; info: ValidatedImageInfo }> } {
  const list = refs ?? [];
  if (list.length > MAX_FLUX_REFERENCE_IMAGES) {
    return {
      ok: false,
      error: `FLUX 2 Klein 4B supports at most ${MAX_FLUX_REFERENCE_IMAGES} reference images per request (received ${list.length}).`,
      validated: [],
    };
  }

  const validated: Array<{ input: FluxReferenceImageInput; info: ValidatedImageInfo }> = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    const info = validateImageBuffer(item.data, {
      maxBytes: MAX_REFERENCE_IMAGE_BYTES,
      declaredMimeType: item.contentType,
      requirePositiveDimensions: true,
    });
    if (!info.ok) {
      return {
        ok: false,
        error: `Reference image ${i} (${item.id}) invalid: ${info.error}`,
        validated: [],
      };
    }
    validated.push({ input: item, info });
  }
  return { ok: true, error: null, validated };
}

export function normalizeFluxDimensions(width?: number, height?: number): {
  width: number;
  height: number;
} {
  const clamp = (value: number | undefined, fallback: number): number => {
    const raw = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback;
    const bounded = Math.min(MAX_IMAGE_DIMENSION, Math.max(MIN_IMAGE_DIMENSION, raw));
    // Align to multiple of 16 for diffusion latent compatibility.
    return Math.max(MIN_IMAGE_DIMENSION, Math.round(bounded / 16) * 16);
  };
  return {
    width: clamp(width, 1024),
    height: clamp(height, 576),
  };
}

export function decodeBase64Image(rawBase64: string): Buffer | null {
  if (typeof rawBase64 !== 'string') return null;
  let cleaned = rawBase64.trim();
  if (!cleaned) return null;
  const dataUriPrefix = /^data:image\/(?:png|jpeg|jpg|webp);base64,/i;
  if (dataUriPrefix.test(cleaned)) {
    cleaned = cleaned.replace(dataUriPrefix, '');
  }
  // Reject non-base64 junk characters early.
  const compact = cleaned.replace(/\s+/g, '');
  if (!compact || !/^[A-Za-z0-9+/=_-]+$/.test(compact)) return null;
  const normalized = compact.replace(/-/g, '+').replace(/_/g, '/');
  try {
    const buf = Buffer.from(normalized, 'base64');
    return buf.length > 0 ? buf : null;
  } catch {
    return null;
  }
}
