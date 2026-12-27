import crypto from 'node:crypto';
import type { ThumbnailStyle } from './types.ts';

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function isSafeImageHref(href: string | null | undefined): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (/^data:image\/(?:png|jpeg|webp);base64,[a-zA-Z0-9+/=]+$/.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

function wrapHeadlineLines(headline: string, maxCharsPerLine = 18, maxLines = 3): string[] {
  const words = headline.trim().replace(/\s+/g, ' ').split(' ').filter(Boolean);
  if (words.length === 0) return ['WATCH NOW'];
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word.slice(0, maxCharsPerLine);
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  return lines.slice(0, maxLines);
}

export interface CompositedThumbnailResult {
  svg: string;
  buffer: Buffer;
  contentType: 'image/svg+xml';
  width: number;
  height: number;
  checksumSha256: string;
}

/**
 * Composes a clean, XSS-safe 16:9 SVG thumbnail layer separately from the generated
 * text-free FLUX background image. Never injects raw HTML or executable script tags.
 */
export function composeThumbnailSvg(input: {
  backgroundHref?: string | null;
  headline: string;
  brandLabel?: string;
  style?: ThumbnailStyle;
  width?: number;
  height?: number;
}): CompositedThumbnailResult {
  const width = Math.max(640, Math.min(1920, Math.round(input.width ?? 1280)));
  const height = Math.max(360, Math.min(1080, Math.round(input.height ?? 720)));
  const safeHref = isSafeImageHref(input.backgroundHref);
  const style: ThumbnailStyle = input.style === '2d_cartoon' ? '2d_cartoon' : 'realistic_cinematic';
  const brand = (input.brandLabel ?? 'FRAMEFORGE').trim().toUpperCase().slice(0, 28) || 'FRAMEFORGE';
  const hasBangla = /[\u0980-\u09FF]/.test(input.headline);
  const displayHeadline = hasBangla ? input.headline.trim() : input.headline.toUpperCase();
  const lines = wrapHeadlineLines(displayHeadline, hasBangla ? 20 : 16, 3);
  const fontFamily = hasBangla
    ? "'Noto Sans Bengali', Inter, Arial, Helvetica, sans-serif"
    : "Inter, 'Noto Sans Bengali', Arial, Helvetica, sans-serif";

  const accentColor = style === '2d_cartoon' ? '#F59E0B' : '#38BDF8';
  const scrimStart = style === '2d_cartoon' ? '#0F172A' : '#020617';
  const fontSize = Math.round(width * (lines.length >= 3 ? 0.064 : 0.074));
  const lineHeight = Math.round(fontSize * (hasBangla ? 1.24 : 1.12));
  const startY = Math.round(height * 0.44 - ((lines.length - 1) * lineHeight) / 2);

  const backgroundNode = safeHref
    ? `<image href="${escapeXml(safeHref)}" x="0" y="0" width="${width}" height="${height}" preserveAspectRatio="xMidYMid slice" />`
    : `<rect x="0" y="0" width="${width}" height="${height}" fill="url(#ff-bg-fallback)" />`;

  const headlineNodes = lines
    .map((line, index) => {
      const y = startY + index * lineHeight;
      return [
        `<text x="${Math.round(width * 0.06)}" y="${y}" font-family="${fontFamily}" font-size="${fontSize}" font-weight="900" letter-spacing="${hasBangla ? '0' : '-1.5'}" fill="#000000" fill-opacity="0.72" transform="translate(3 4)">${escapeXml(line)}</text>`,
        `<text x="${Math.round(width * 0.06)}" y="${y}" font-family="${fontFamily}" font-size="${fontSize}" font-weight="900" letter-spacing="${hasBangla ? '0' : '-1.5'}" fill="${index === lines.length - 1 ? accentColor : '#FFFFFF'}">${escapeXml(line)}</text>`,
      ].join('\n');
    })
    .join('\n');

  const badgeWidth = Math.max(150, Math.round(brand.length * 11 + 42));
  const badgeX = Math.round(width * 0.06);
  const badgeY = Math.round(height * 0.09);

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(input.headline)}">`,
    '<defs>',
    `  <linearGradient id="ff-bg-fallback" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0F172A"/><stop offset="100%" stop-color="#1E293B"/></linearGradient>`,
    `  <linearGradient id="ff-scrim" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="${scrimStart}" stop-opacity="0.88"/><stop offset="48%" stop-color="${scrimStart}" stop-opacity="0.46"/><stop offset="100%" stop-color="${scrimStart}" stop-opacity="0.06"/></linearGradient>`,
    '</defs>',
    backgroundNode,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="url(#ff-scrim)" />`,
    `<rect x="${badgeX}" y="${badgeY}" width="${badgeWidth}" height="38" rx="8" fill="#020617" fill-opacity="0.82" stroke="${accentColor}" stroke-opacity="0.7" stroke-width="1.5" />`,
    `<rect x="${badgeX + 12}" y="${badgeY + 13}" width="10" height="12" rx="2" fill="${accentColor}" />`,
    `<text x="${badgeX + 30}" y="${badgeY + 24}" font-family="Inter, Arial, Helvetica, sans-serif" font-size="14" font-weight="800" letter-spacing="1.4" fill="#F8FAFC">${escapeXml(brand)}</text>`,
    `<rect x="${Math.round(width * 0.06)}" y="${Math.max(badgeY + 56, startY - fontSize - 18)}" width="74" height="5" rx="2.5" fill="${accentColor}" />`,
    headlineNodes,
    `<rect x="0" y="${height - 8}" width="${width}" height="8" fill="${accentColor}" />`,
    '</svg>',
  ].join('\n');

  const buffer = Buffer.from(svg, 'utf-8');
  return {
    svg,
    buffer,
    contentType: 'image/svg+xml',
    width,
    height,
    checksumSha256: crypto.createHash('sha256').update(buffer).digest('hex'),
  };
}
