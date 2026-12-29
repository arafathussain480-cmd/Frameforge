import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { EpisodeManifest } from './types.ts';

export type RasterizerTool = 'rsvg-convert' | 'inkscape' | 'magick' | 'convert' | null;

let cachedTool: RasterizerTool | undefined;

export function detectSvgRasterizerTool(): RasterizerTool {
  if (cachedTool !== undefined) return cachedTool;
  const candidates: Array<{ cmd: RasterizerTool; args: string[] }> = [
    { cmd: 'rsvg-convert', args: ['--version'] },
    { cmd: 'inkscape', args: ['--version'] },
    { cmd: 'magick', args: ['-version'] },
    { cmd: 'convert', args: ['-version'] },
  ];
  for (const c of candidates) {
    if (!c.cmd) continue;
    const res = spawnSync(c.cmd, c.args, { encoding: 'utf-8', timeout: 8_000 });
    if (!res.error && res.status === 0) {
      cachedTool = c.cmd;
      return cachedTool;
    }
  }
  cachedTool = null;
  return null;
}

/**
 * If a rasterized sibling PNG already exists for an SVG asset path, return the PNG path
 * so Synfig CLI's bitmap `<layer type="import">` loads it reliably with full transparency.
 * Otherwise return the original path unchanged (preserving unit test expectations when
 * rasterization has not been invoked).
 */
export function resolveImportableAssetPath(assetPath: string): string {
  if (!assetPath || !/\.svg$/i.test(assetPath)) return assetPath;
  const pngPath = assetPath.replace(/\.svg$/i, '.png');
  try {
    if (fs.existsSync(pngPath) && fs.statSync(pngPath).size > 32) {
      return pngPath;
    }
  } catch {
    // Fall back to original path.
  }
  return assetPath;
}

function parseSvgDimensions(svgPath: string, fallbackW: number, fallbackH: number): { width: number; height: number } {
  try {
    const head = fs.readFileSync(svgPath, 'utf-8').slice(0, 2048);
    const svgTag = head.match(/<svg\b[^>]*>/i)?.[0] ?? '';
    const wMatch = svgTag.match(/\bwidth=["']([0-9.]+)/i);
    const hMatch = svgTag.match(/\bheight=["']([0-9.]+)/i);
    if (wMatch && hMatch) {
      const w = Math.max(16, Math.min(2048, Math.round(Number(wMatch[1]))));
      const h = Math.max(16, Math.min(2048, Math.round(Number(hMatch[1]))));
      if (Number.isFinite(w) && Number.isFinite(h)) return { width: w, height: h };
    }
    const vbMatch = svgTag.match(/viewBox=["']\s*[-0-9.]+\s+[-0-9.]+\s+([0-9.]+)\s+([0-9.]+)/i);
    if (vbMatch) {
      const w = Math.max(16, Math.min(2048, Math.round(Number(vbMatch[1]))));
      const h = Math.max(16, Math.min(2048, Math.round(Number(vbMatch[2]))));
      if (Number.isFinite(w) && Number.isFinite(h)) return { width: w, height: h };
    }
  } catch {
    // Use fallback dimensions.
  }
  return { width: fallbackW, height: fallbackH };
}

/**
 * Converts a single SVG file into a sibling PNG with alpha transparency using free local
 * CLI tools (`rsvg-convert` preferred, falling back to `inkscape` / ImageMagick).
 * Reuses cached PNG if it is up-to-date. Returns the original SVG path if no tool exists
 * or conversion fails.
 */
export function rasterizeSvgFileToPng(
  svgPath: string,
  options: { width?: number; height?: number; force?: boolean; tool?: RasterizerTool } = {},
): { outputPath: string; rasterized: boolean; cached: boolean; error: string | null } {
  if (!svgPath || !/\.svg$/i.test(svgPath) || !fs.existsSync(svgPath)) {
    return { outputPath: svgPath, rasterized: false, cached: false, error: null };
  }
  const pngPath = svgPath.replace(/\.svg$/i, '.png');
  if (!options.force && fs.existsSync(pngPath)) {
    try {
      const svgStat = fs.statSync(svgPath);
      const pngStat = fs.statSync(pngPath);
      if (pngStat.size > 32 && pngStat.mtimeMs >= svgStat.mtimeMs) {
        return { outputPath: pngPath, rasterized: true, cached: true, error: null };
      }
    } catch {
      // Proceed to regenerate.
    }
  }

  const tool = options.tool !== undefined ? options.tool : detectSvgRasterizerTool();
  if (!tool) {
    return {
      outputPath: svgPath,
      rasterized: false,
      cached: false,
      error: 'No local SVG rasterizer installed (expected rsvg-convert, inkscape, magick, or convert).',
    };
  }

  const dims =
    options.width && options.height
      ? { width: options.width, height: options.height }
      : parseSvgDimensions(svgPath, 512, 512);

  fs.mkdirSync(path.dirname(pngPath), { recursive: true });
  const tmpPng = `${pngPath}.tmp.${process.pid}.png`;

  let res;
  if (tool === 'rsvg-convert') {
    res = spawnSync(
      'rsvg-convert',
      ['-w', String(dims.width), '-h', String(dims.height), '-o', tmpPng, svgPath],
      { encoding: 'utf-8', timeout: 25_000 },
    );
  } else if (tool === 'inkscape') {
    res = spawnSync(
      'inkscape',
      [svgPath, '--export-type=png', `--export-filename=${tmpPng}`, `-w`, String(dims.width), `-h`, String(dims.height)],
      { encoding: 'utf-8', timeout: 30_000 },
    );
  } else if (tool === 'magick') {
    res = spawnSync(
      'magick',
      ['-background', 'none', svgPath, '-resize', `${dims.width}x${dims.height}!`, `PNG32:${tmpPng}`],
      { encoding: 'utf-8', timeout: 25_000 },
    );
  } else {
    res = spawnSync(
      'convert',
      ['-background', 'none', svgPath, '-resize', `${dims.width}x${dims.height}!`, `PNG32:${tmpPng}`],
      { encoding: 'utf-8', timeout: 25_000 },
    );
  }

  if (!res.error && res.status === 0 && fs.existsSync(tmpPng) && fs.statSync(tmpPng).size > 32) {
    fs.renameSync(tmpPng, pngPath);
    return { outputPath: pngPath, rasterized: true, cached: false, error: null };
  }

  try {
    if (fs.existsSync(tmpPng)) fs.unlinkSync(tmpPng);
  } catch {
    // Ignore cleanup error.
  }
  const errMsg = res.error?.message ?? (res.stderr || res.stdout || `exit ${res.status}`).trim().slice(0, 240);
  return { outputPath: svgPath, rasterized: false, cached: false, error: `${tool} failed: ${errMsg}` };
}

function walkAndRasterize(
  svgPaths: Iterable<string>,
  tool: RasterizerTool,
  targetSizeForPath: (p: string) => { width: number; height: number },
): { converted: number; cached: number; failed: number; errors: string[] } {
  let converted = 0;
  let cached = 0;
  let failed = 0;
  const errors: string[] = [];
  const seen = new Set<string>();

  for (const p of svgPaths) {
    if (!p || !/\.svg$/i.test(p) || seen.has(p)) continue;
    seen.add(p);
    const dims = targetSizeForPath(p);
    const r = rasterizeSvgFileToPng(p, { width: dims.width, height: dims.height, tool });
    if (r.rasterized) {
      if (r.cached) cached += 1;
      else converted += 1;
    } else if (r.error) {
      failed += 1;
      if (errors.length < 10) errors.push(`${path.basename(p)}: ${r.error}`);
      if (/no decode delegate|delegate failed/i.test(r.error)) {
        const remaining = Array.from(svgPaths).filter((q) => q && /\.svg$/i.test(q) && !seen.has(q)).length;
        failed += remaining;
        break;
      }
    }
  }

  return { converted, cached, failed, errors };
}

/**
 * Rasterizes every SVG referenced in a prepared synfig-rig-v2 EpisodeManifest to a sibling PNG
 * (characters, environments, props, and animals) so Synfig CLI's raster `import` layer can
 * reliably load every asset with alpha transparency.
 */
export function rasterizeManifestAssetsToPng(
  manifest: EpisodeManifest,
  options: { envWidth?: number; envHeight?: number; partSize?: number; tool?: RasterizerTool } = {},
): {
  tool: RasterizerTool;
  totalUniqueSvgs: number;
  converted: number;
  cached: number;
  failed: number;
  errors: string[];
} {
  const tool = options.tool !== undefined ? options.tool : detectSvgRasterizerTool();
  const envW = Math.max(320, Math.min(1920, Math.round(options.envWidth ?? manifest.width ?? 1280)));
  const envH = Math.max(180, Math.min(1080, Math.round(options.envHeight ?? manifest.height ?? 720)));
  const partSz = Math.max(128, Math.min(512, Math.round(options.partSize ?? 320)));

  const svgSet = new Set<string>();
  const envSet = new Set<string>();

  const collect = (val: unknown, isEnv = false): void => {
    if (typeof val === 'string' && /\.svg$/i.test(val) && fs.existsSync(val)) {
      svgSet.add(val);
      if (isEnv) envSet.add(val);
    }
  };

  for (const ch of manifest.characters ?? []) {
    if (ch.rigVersion !== 'synfig-rig-v2' || !ch.rigAssetPack) continue;
    for (const viewMap of Object.values(ch.rigAssetPack.views ?? {})) {
      if (!viewMap || typeof viewMap !== 'object') continue;
      for (const p of Object.values(viewMap)) collect(p, false);
    }
    for (const exprMap of Object.values(ch.rigAssetPack.expressions ?? {})) {
      if (!exprMap || typeof exprMap !== 'object') continue;
      for (const p of Object.values(exprMap)) collect(p, false);
    }
    for (const p of Object.values(ch.rigAssetPack.visemes ?? {})) collect(p, false);
  }

  for (const sc of manifest.scenes ?? []) {
    for (const p of Object.values(sc.environmentSpec?.layerAssetUrls ?? {})) collect(p, true);
    for (const prop of sc.environmentSpec?.props ?? []) collect(prop.assetUrl, false);
  }

  for (const an of manifest.animals ?? []) {
    if (!an.rigAssetPack) continue;
    for (const viewMap of Object.values(an.rigAssetPack.views ?? {})) {
      if (!viewMap || typeof viewMap !== 'object') continue;
      for (const p of Object.values(viewMap)) collect(p, false);
    }
    for (const exprMap of Object.values(an.rigAssetPack.expressions ?? {})) {
      if (!exprMap || typeof exprMap !== 'object') continue;
      for (const p of Object.values(exprMap)) collect(p, false);
    }
  }

  if (!tool) {
    return {
      tool: null,
      totalUniqueSvgs: svgSet.size,
      converted: 0,
      cached: 0,
      failed: svgSet.size,
      errors: svgSet.size > 0
        ? ['No local SVG rasterizer installed (install librsvg2-bin for rsvg-convert or imagemagick).']
        : [],
    };
  }

  const stats = walkAndRasterize(svgSet, tool, (p) =>
    envSet.has(p) ? { width: envW, height: envH } : { width: partSz, height: partSz },
  );

  return {
    tool,
    totalUniqueSvgs: svgSet.size,
    ...stats,
  };
}
