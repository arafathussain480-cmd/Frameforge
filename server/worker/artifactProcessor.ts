import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ARTIFACTS_DIR } from '../store.ts';

const execFileAsync = promisify(execFile);

export interface ExtractedArtifactResult {
  ok: boolean;
  mp4StoredFilename: string | null;
  mp4SizeBytes: number;
  checksumSha256?: string | null;
  mp4Probe: {
    valid: boolean;
    codec: string | null;
    width: number | null;
    height: number | null;
    durationSeconds: number | null;
    error: string | null;
  } | null;
  report: Record<string, unknown> | null;
  logTail: string;
  message: string;
}

const ALLOWED_BASENAMES = new Set(['test-animation.mp4', 'episode.mp4', 'test-report.json', 'episode-report.json', 'worker.log']);
/**
 * Configurable zip-entry decompression safety cap (protects container disk from zip bombs).
 * Defaults to 250 MB so full 10-minute 720p/1080p episodes pass while blocking runaway archives.
 */
const DEFAULT_MAX_SINGLE_FILE_BYTES = 250 * 1024 * 1024;
const rawMaxCap = Number(process.env.MAX_ARTIFACT_FILE_BYTES ?? DEFAULT_MAX_SINGLE_FILE_BYTES);
export const MAX_SINGLE_FILE_BYTES =
  Number.isFinite(rawMaxCap) && rawMaxCap >= 1024 * 1024
    ? Math.floor(rawMaxCap)
    : DEFAULT_MAX_SINGLE_FILE_BYTES;
export const MIN_VALID_MP4_DURATION_SECONDS = 0.5;

export function parseAndValidateMp4Duration(
  rawDuration: unknown,
): { valid: true; durationSeconds: number } | { valid: false; durationSeconds: number | null; error: string } {
  if (rawDuration === undefined || rawDuration === null) {
    return {
      valid: false,
      durationSeconds: null,
      error: 'ffprobe could not determine video duration (missing or null).',
    };
  }
  if (typeof rawDuration === 'string' && rawDuration.trim() === '') {
    return {
      valid: false,
      durationSeconds: null,
      error: 'ffprobe returned an empty video duration.',
    };
  }
  const parsed = Number(rawDuration);
  if (!Number.isFinite(parsed)) {
    return {
      valid: false,
      durationSeconds: null,
      error: `ffprobe returned an invalid or non-finite video duration (${String(rawDuration)}).`,
    };
  }
  if (parsed <= MIN_VALID_MP4_DURATION_SECONDS) {
    return {
      valid: false,
      durationSeconds: parsed,
      error: `Video duration must be greater than ${MIN_VALID_MP4_DURATION_SECONDS}s (got ${parsed}s).`,
    };
  }
  return { valid: true, durationSeconds: parsed };
}

export async function validateMp4WithFfprobe(filePath: string): Promise<NonNullable<ExtractedArtifactResult['mp4Probe']>> {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    return {
      valid: false,
      codec: null,
      width: null,
      height: null,
      durationSeconds: null,
      error: 'MP4 file does not exist.',
    };
  }
  const sizeBytes = fs.statSync(resolved).size;
  if (sizeBytes < 1024) {
    return {
      valid: false,
      codec: null,
      width: null,
      height: null,
      durationSeconds: null,
      error: `MP4 file is too small to be playable (${sizeBytes} bytes).`,
    };
  }

  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=codec_name,width,height,duration',
        '-of',
        'json',
        resolved,
      ],
      { timeout: 15000, maxBuffer: 512 * 1024 },
    );

    const parsed = JSON.parse(stdout) as {
      streams?: Array<{
        codec_name?: string;
        width?: number;
        height?: number;
        duration?: string;
      }>;
    };
    const stream = parsed.streams?.[0];
    if (!stream || !stream.codec_name || !stream.width || !stream.height) {
      return {
        valid: false,
        codec: stream?.codec_name ?? null,
        width: stream?.width ?? null,
        height: stream?.height ?? null,
        durationSeconds: null,
        error: 'No valid video stream found by ffprobe.',
      };
    }

    const durationCheck = parseAndValidateMp4Duration(stream.duration);
    if (!durationCheck.valid) {
      return {
        valid: false,
        codec: stream.codec_name,
        width: stream.width,
        height: stream.height,
        durationSeconds: durationCheck.durationSeconds,
        error: durationCheck.error,
      };
    }

    return {
      valid: true,
      codec: stream.codec_name,
      width: stream.width,
      height: stream.height,
      durationSeconds: durationCheck.durationSeconds,
      error: null,
    };
  } catch (error) {
    return {
      valid: false,
      codec: null,
      width: null,
      height: null,
      durationSeconds: null,
      error: error instanceof Error ? `ffprobe failed: ${error.message}` : 'ffprobe execution failed.',
    };
  }
}

export interface FullMediaProbe {
  valid: boolean;
  videoCodec: string | null;
  audioCodec: string | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  durationSeconds: number | null;
  sizeBytes: number;
  error: string | null;
}

function parseFrameRate(raw?: string): number | null {
  if (!raw) return null;
  if (raw.includes('/')) {
    const [num, den] = raw.split('/').map(Number);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Number((num / den).toFixed(2));
    }
  }
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Number(n.toFixed(2)) : null;
}

export async function probeMediaStreams(filePath: string): Promise<FullMediaProbe> {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    return {
      valid: false,
      videoCodec: null,
      audioCodec: null,
      width: null,
      height: null,
      fps: null,
      durationSeconds: null,
      sizeBytes: 0,
      error: 'MP4 file does not exist.',
    };
  }
  const sizeBytes = fs.statSync(resolved).size;
  if (sizeBytes < 1024) {
    return {
      valid: false,
      videoCodec: null,
      audioCodec: null,
      width: null,
      height: null,
      fps: null,
      durationSeconds: null,
      sizeBytes,
      error: `MP4 file is too small to be playable (${sizeBytes} bytes).`,
    };
  }

  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_type,codec_name,width,height,r_frame_rate,duration',
        '-of',
        'json',
        resolved,
      ],
      { timeout: 15000, maxBuffer: 512 * 1024 },
    );
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        width?: number;
        height?: number;
        r_frame_rate?: string;
        duration?: string;
      }>;
    };
    const vStream = parsed.streams?.find((s) => s.codec_type === 'video');
    const aStream = parsed.streams?.find((s) => s.codec_type === 'audio');
    if (!vStream || !vStream.codec_name || !vStream.width || !vStream.height) {
      return {
        valid: false,
        videoCodec: vStream?.codec_name ?? null,
        audioCodec: aStream?.codec_name ?? null,
        width: vStream?.width ?? null,
        height: vStream?.height ?? null,
        fps: parseFrameRate(vStream?.r_frame_rate),
        durationSeconds: null,
        sizeBytes,
        error: 'No valid video stream found by ffprobe.',
      };
    }
    const durationCheck = parseAndValidateMp4Duration(vStream.duration);
    return {
      valid: durationCheck.valid,
      videoCodec: vStream.codec_name,
      audioCodec: aStream?.codec_name ?? null,
      width: vStream.width,
      height: vStream.height,
      fps: parseFrameRate(vStream.r_frame_rate),
      durationSeconds: durationCheck.durationSeconds,
      sizeBytes,
      error: durationCheck.valid ? null : durationCheck.error,
    };
  } catch (error) {
    return {
      valid: false,
      videoCodec: null,
      audioCodec: null,
      width: null,
      height: null,
      fps: null,
      durationSeconds: null,
      sizeBytes,
      error: error instanceof Error ? `ffprobe failed: ${error.message}` : 'ffprobe execution failed.',
    };
  }
}

export async function processArtifactZip(
  zipBuffer: Buffer,
  artifactId: string,
): Promise<ExtractedArtifactResult> {
  const safeArtifactId = artifactId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeArtifactId) {
    return {
      ok: false,
      mp4StoredFilename: null,
      mp4SizeBytes: 0,
      mp4Probe: null,
      report: null,
      logTail: '',
      message: 'Invalid artifact identifier.',
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frameforge-art-'));
  const zipPath = path.join(tmpDir, 'artifact.zip');
  const extractDir = path.join(tmpDir, 'extracted');
  fs.mkdirSync(extractDir, { recursive: true });

  try {
    fs.writeFileSync(zipPath, zipBuffer);

    const pyScript = `
import json, os, stat, sys, zipfile
zip_path, extract_dir = sys.argv[1], sys.argv[2]
allowed = {"test-animation.mp4", "episode.mp4", "test-report.json", "episode-report.json", "worker.log"}
max_bytes = ${MAX_SINGLE_FILE_BYTES}
extracted = []
with zipfile.ZipFile(zip_path, "r") as zf:
    for info in zf.infolist():
        if info.is_dir():
            continue
        # Reject symlinks
        mode = (info.external_attr >> 16) & 0o170000
        if mode == stat.S_IFLNK:
            continue
        # Reject traversal or absolute paths
        norm = info.filename.replace("\\\\", "/")
        if norm.startswith("/") or ".." in norm.split("/"):
            continue
        base = os.path.basename(norm)
        if base not in allowed:
            continue
        if info.file_size > max_bytes:
            raise ValueError(f"Entry {base} exceeds size cap ({info.file_size} bytes)")
        dest = os.path.realpath(os.path.join(extract_dir, base))
        if not dest.startswith(os.path.realpath(extract_dir) + os.sep):
            continue
        with zf.open(info, "r") as src, open(dest, "wb") as out:
            written = 0
            while True:
                chunk = src.read(65536)
                if not chunk:
                    break
                written += len(chunk)
                if written > max_bytes:
                    raise ValueError(f"Entry {base} exceeded uncompressed size cap")
                out.write(chunk)
        extracted.append(base)
print(json.dumps({"extracted": extracted}))
`;

    await execFileAsync('python3', ['-c', pyScript, zipPath, extractDir], {
      timeout: 20000,
      maxBuffer: 512 * 1024,
    });

    let report: Record<string, unknown> | null = null;
    const reportPath = fs.existsSync(path.join(extractDir, 'episode-report.json'))
      ? path.join(extractDir, 'episode-report.json')
      : path.join(extractDir, 'test-report.json');
    if (fs.existsSync(reportPath)) {
      try {
        report = JSON.parse(fs.readFileSync(reportPath, 'utf-8')) as Record<string, unknown>;
      } catch {
        report = null;
      }
    }

    let logTail = '';
    const logPath = path.join(extractDir, 'worker.log');
    if (fs.existsSync(logPath)) {
      logTail = fs.readFileSync(logPath, 'utf-8').slice(-12000);
    }

    const mp4Source = fs.existsSync(path.join(extractDir, 'episode.mp4'))
      ? path.join(extractDir, 'episode.mp4')
      : path.join(extractDir, 'test-animation.mp4');
    if (!fs.existsSync(mp4Source)) {
      return {
        ok: Boolean(report || logTail),
        mp4StoredFilename: null,
        mp4SizeBytes: 0,
        mp4Probe: null,
        report,
        logTail,
        message: 'Artifact archive contained report/logs only (no test-animation.mp4 found).',
      };
    }

    const probe = await validateMp4WithFfprobe(mp4Source);
    if (!probe.valid) {
      return {
        ok: false,
        mp4StoredFilename: null,
        mp4SizeBytes: fs.statSync(mp4Source).size,
        mp4Probe: probe,
        report,
        logTail,
        message: `MP4 validation failed: ${probe.error ?? 'invalid video file'}`,
      };
    }

    fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
    const storedFilename = `${safeArtifactId}.mp4`;
    const finalDest = path.resolve(ARTIFACTS_DIR, storedFilename);
    if (!finalDest.startsWith(ARTIFACTS_DIR + path.sep)) {
      return {
        ok: false,
        mp4StoredFilename: null,
        mp4SizeBytes: 0,
        mp4Probe: probe,
        report,
        logTail,
        message: 'Refused to write artifact outside artifacts directory.',
      };
    }

    fs.copyFileSync(mp4Source, finalDest);
    const finalSize = fs.statSync(finalDest).size;
    const checksumSha256 = crypto.createHash('sha256').update(fs.readFileSync(finalDest)).digest('hex');

    return {
      ok: true,
      mp4StoredFilename: storedFilename,
      mp4SizeBytes: finalSize,
      checksumSha256,
      mp4Probe: probe,
      report,
      logTail,
      message: `Validated MP4 (${probe.codec} ${probe.width}x${probe.height} ${probe.durationSeconds?.toFixed(2) ?? '?'}s, ${finalSize} bytes).`,
    };
  } catch (error) {
    return {
      ok: false,
      mp4StoredFilename: null,
      mp4SizeBytes: 0,
      mp4Probe: null,
      report: null,
      logTail: '',
      message: `Failed to process artifact archive: ${error instanceof Error ? error.message : 'unknown error'}.`,
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors.
    }
  }
}

export { ALLOWED_BASENAMES };
