import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { LogoPosition, LogoSettings, LogoSize, SubtitleSettings } from '../../settings/mediaSettings.ts';

const execFileAsync = promisify(execFile);

export interface PostProcessMarker {
  schemaVersion: 1;
  appliedAt: string;
  inputSha256: string;
  configHash: string;
  outputSha256: string;
  subtitlesBurned: boolean;
  logoApplied: boolean;
}

export interface FinalPostProcessResult {
  ok: boolean;
  outputMp4Path: string;
  subtitlesBurned: boolean;
  logoApplied: boolean;
  skippedDuplicate: boolean;
  degraded: boolean;
  warnings: string[];
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function escapeFfmpegFilterPath(filePath: string): string {
  // Escape characters special to FFmpeg filtergraph option parsing (colon, backslash, single quote, brackets).
  return path
    .resolve(filePath)
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

function logoWidthFraction(size: LogoSize): number {
  if (size === 'large') return 0.16;
  if (size === 'medium') return 0.12;
  return 0.085;
}

function overlayCoords(position: LogoPosition, marginPx: number): string {
  switch (position) {
    case 'top_left':
      return `${marginPx}:${marginPx}`;
    case 'bottom_left':
      return `${marginPx}:H-h-${marginPx}`;
    case 'bottom_right':
      return `W-w-${marginPx}:H-h-${marginPx}`;
    case 'top_right':
    default:
      return `W-w-${marginPx}:${marginPx}`;
  }
}

function computeConfigHash(params: {
  burnSubtitles: boolean;
  assPath: string | null;
  subtitleSettings: SubtitleSettings;
  applyLogo: boolean;
  logoPath: string | null;
  logoSettings: LogoSettings;
}): string {
  const assHash = params.burnSubtitles && params.assPath && fs.existsSync(params.assPath)
    ? sha256File(params.assPath)
    : null;
  const logoHash = params.applyLogo && params.logoPath && fs.existsSync(params.logoPath)
    ? sha256File(params.logoPath)
    : null;
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        burnSubtitles: params.burnSubtitles,
        assHash,
        subtitleStyle: params.subtitleSettings.style,
        subtitleSize: params.subtitleSettings.textSize,
        applyLogo: params.applyLogo,
        logoHash,
        logoPosition: params.logoSettings.position,
        logoSize: params.logoSettings.size,
        logoOpacity: params.logoSettings.opacity,
        logoCircularCrop: Boolean(params.logoSettings.circularCrop),
      }),
    )
    .digest('hex')
    .slice(0, 16);
}

/**
 * Burns animated ASS subtitles and overlays the channel logo ONLY during final assembly.
 * Strictly fail-safe: if anything fails, keeps the clean finished video intact and reports warnings.
 * Strictly idempotent: writes a `.postproc.json` marker so retries NEVER double-burn subtitles or stamp the logo twice.
 */
export async function applyFinalSubtitlesAndLogo(params: {
  inputMp4Path: string;
  outputMp4Path: string;
  width: number;
  height: number;
  assPath?: string | null;
  subtitleSettings: SubtitleSettings;
  logoPath?: string | null;
  logoSettings: LogoSettings;
  fontsDir?: string | null;
}): Promise<FinalPostProcessResult> {
  const warnings: string[] = [];
  const inputAbs = path.resolve(params.inputMp4Path);
  const outputAbs = path.resolve(params.outputMp4Path);
  const markerPath = `${outputAbs}.postproc.json`;

  if (!fs.existsSync(inputAbs)) {
    return {
      ok: false,
      outputMp4Path: outputAbs,
      subtitlesBurned: false,
      logoApplied: false,
      skippedDuplicate: false,
      degraded: true,
      warnings: [`Input video missing for final post-processing: ${inputAbs}`],
    };
  }

  const wantSubtitles = Boolean(
    params.subtitleSettings.enabled && params.assPath && fs.existsSync(params.assPath) && fs.statSync(params.assPath).size > 0,
  );
  const wantLogo = Boolean(
    params.logoSettings.enabled && params.logoPath && fs.existsSync(params.logoPath) && fs.statSync(params.logoPath).size > 0,
  );

  if (params.subtitleSettings.enabled && params.assPath && !fs.existsSync(params.assPath)) {
    warnings.push('Subtitle file not found; kept finished video without burned-in subtitles.');
  }
  if (params.logoSettings.enabled && params.logoPath && !fs.existsSync(params.logoPath)) {
    warnings.push('Channel logo file not found; kept finished video without watermark.');
  }

  if (!wantSubtitles && !wantLogo) {
    if (inputAbs !== outputAbs) {
      fs.mkdirSync(path.dirname(outputAbs), { recursive: true });
      fs.copyFileSync(inputAbs, outputAbs);
    }
    return {
      ok: true,
      outputMp4Path: outputAbs,
      subtitlesBurned: false,
      logoApplied: false,
      skippedDuplicate: false,
      degraded: warnings.length > 0,
      warnings,
    };
  }

  const inputSha = sha256File(inputAbs);
  const configHash = computeConfigHash({
    burnSubtitles: wantSubtitles,
    assPath: params.assPath ?? null,
    subtitleSettings: params.subtitleSettings,
    applyLogo: wantLogo,
    logoPath: params.logoPath ?? null,
    logoSettings: params.logoSettings,
  });

  // Prevent double-burning subtitles or double-stamping logo on retry.
  if (fs.existsSync(markerPath) && fs.existsSync(outputAbs)) {
    try {
      const marker = JSON.parse(fs.readFileSync(markerPath, 'utf-8')) as Partial<PostProcessMarker>;
      const currentOutSha = sha256File(outputAbs);
      if (
        (marker.inputSha256 === inputSha && marker.configHash === configHash && marker.outputSha256 === currentOutSha) ||
        (inputAbs === outputAbs && marker.outputSha256 === inputSha && marker.configHash === configHash)
      ) {
        return {
          ok: true,
          outputMp4Path: outputAbs,
          subtitlesBurned: Boolean(marker.subtitlesBurned),
          logoApplied: Boolean(marker.logoApplied),
          skippedDuplicate: true,
          degraded: false,
          warnings,
        };
      }
    } catch {
      // Ignore corrupt marker and proceed cleanly.
    }
  }

  const tmpOut = `${outputAbs}.pp.${crypto.randomBytes(3).toString('hex')}.mp4`;
  fs.mkdirSync(path.dirname(outputAbs), { recursive: true });

  const args: string[] = ['-y', '-i', inputAbs];
  let filterComplex = '';
  let lastVideoLabel = '[0:v]';

  if (wantSubtitles && params.assPath) {
    const assEsc = escapeFfmpegFilterPath(params.assPath);
    const fontsOpt = params.fontsDir && fs.existsSync(params.fontsDir)
      ? `:fontsdir='${escapeFfmpegFilterPath(params.fontsDir)}'`
      : '';
    filterComplex += `${lastVideoLabel}ass=filename='${assEsc}'${fontsOpt}[vsub]`;
    lastVideoLabel = '[vsub]';
  }

  if (wantLogo && params.logoPath) {
    args.push('-i', path.resolve(params.logoPath));
    const targetLogoW = Math.max(28, Math.round(params.width * logoWidthFraction(params.logoSettings.size)));
    const marginPx = Math.max(12, Math.round(Math.min(params.width, params.height) * 0.03));
    const opacity = Math.max(0.15, Math.min(1.0, params.logoSettings.opacity));
    const coords = overlayCoords(params.logoSettings.position, marginPx);
    const sep = filterComplex ? ';' : '';
    const logoChain = params.logoSettings.circularCrop
      ? `scale=${targetLogoW}:${targetLogoW}:force_original_aspect_ratio=increase,crop=${targetLogoW}:${targetLogoW},format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lte(hypot(X-W/2,Y-H/2),min(W,H)/2),alpha(X,Y),0)',colorchannelmixer=aa=${opacity.toFixed(2)}`
      : `scale=${targetLogoW}:-1,format=rgba,colorchannelmixer=aa=${opacity.toFixed(2)}`;
    filterComplex += `${sep}[1:v]${logoChain}[logo];${lastVideoLabel}[logo]overlay=${coords}:format=auto[vout]`;
    lastVideoLabel = '[vout]';
  }

  args.push(
    '-filter_complex',
    filterComplex,
    '-map',
    lastVideoLabel,
    '-map',
    '0:a?',
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '22',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'copy',
    '-movflags',
    '+faststart',
    tmpOut,
  );

  try {
    await execFileAsync('ffmpeg', args, { timeout: 300_000, maxBuffer: 4 * 1024 * 1024 });
    if (!fs.existsSync(tmpOut) || fs.statSync(tmpOut).size < 2048) {
      throw new Error('Post-processed MP4 output was empty or too small.');
    }
    fs.renameSync(tmpOut, outputAbs);
    const outputSha = sha256File(outputAbs);
    const marker: PostProcessMarker = {
      schemaVersion: 1,
      appliedAt: new Date().toISOString(),
      inputSha256: inputSha,
      configHash,
      outputSha256: outputSha,
      subtitlesBurned: wantSubtitles,
      logoApplied: wantLogo,
    };
    try {
      fs.writeFileSync(markerPath, JSON.stringify(marker, null, 2), 'utf-8');
    } catch {
      // Non-fatal marker write error.
    }
    return {
      ok: true,
      outputMp4Path: outputAbs,
      subtitlesBurned: wantSubtitles,
      logoApplied: wantLogo,
      skippedDuplicate: false,
      degraded: false,
      warnings,
    };
  } catch (err) {
    try {
      if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
    } catch {
      // Ignore cleanup failure.
    }
    // Fail safe: keep the clean original video intact so finished work is never lost.
    if (inputAbs !== outputAbs && !fs.existsSync(outputAbs)) {
      fs.copyFileSync(inputAbs, outputAbs);
    }
    const msg = err instanceof Error ? err.message : String(err);
    warnings.push(`Final subtitle/logo pass failed (kept clean video intact): ${msg.slice(0, 300)}`);
    return {
      ok: true,
      outputMp4Path: outputAbs,
      subtitlesBurned: false,
      logoApplied: false,
      skippedDuplicate: false,
      degraded: true,
      warnings,
    };
  }
}
