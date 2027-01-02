import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { constantTimeEqual } from '../auth.ts';
import { ARTIFACTS_DIR } from '../store.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { probeMediaStreams, type FullMediaProbe } from '../worker/artifactProcessor.ts';
import type { EpisodeProgressRecord } from '../engines/cartoon2d/episodeProgress.ts';
import type { EpisodeManifest } from '../engines/cartoon2d/types.ts';
import { defaultQuotaGovernance } from '../engines/images/quotaLedger.ts';
import { defaultMediaSettingsStore, type ChannelMediaSettings } from '../settings/mediaSettings.ts';
import { defaultVoiceStore } from '../engines/voice/voiceStore.ts';

const execFileAsync = promisify(execFile);

const EPISODE_WORKFLOW_FILE = 'render-2d-episode.yml';

const EPHEMERAL_MANIFEST_KEY = crypto.randomBytes(32).toString('hex');

function getManifestSigningKey(): string {
  return (
    (process.env.WORKER_CALLBACK_SECRET ?? '').trim() ||
    (process.env.DASHBOARD_SESSION_SECRET ?? '').trim() ||
    (process.env.CLOUDINARY_API_SECRET ?? '').trim() ||
    EPHEMERAL_MANIFEST_KEY
  );
}

/** Strips query tokens, Bearer credentials, and known secret values from log/error text. */
export function redactSecretsFromText(input: string): string {
  let out = input
    .replace(/([?&](?:token|access_token|api_key|sig|signature)=)[^&\s"'<>]+/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]');
  for (const envName of [
    'WORKER_CALLBACK_SECRET',
    'DASHBOARD_SESSION_SECRET',
    'CLOUDINARY_API_SECRET',
    'GITHUB_TOKEN',
    'PIPELINE_ACCESS_TOKEN',
    'CLOUDFLARE_AI_API_TOKEN',
  ]) {
    const val = (process.env[envName] ?? '').trim();
    if (val && val.length >= 8) {
      out = out.split(val).join('[REDACTED]');
    }
  }
  return out;
}

export function createManifestAccessToken(runId: string, expiresAtMs: number): string {
  const payload = `${runId}.${expiresAtMs}`;
  const sig = crypto.createHmac('sha256', getManifestSigningKey()).update(payload).digest('hex');
  return `${expiresAtMs}.${sig}`;
}

export function verifyManifestAccessToken(runId: string, token: string): boolean {
  const dot = token.indexOf('.');
  if (dot <= 0) return false;
  const expiresAtMs = Number(token.slice(0, dot));
  const providedSig = token.slice(dot + 1);
  if (!Number.isFinite(expiresAtMs) || Date.now() > expiresAtMs) return false;
  const payload = `${runId}.${expiresAtMs}`;
  const expectedSig = crypto.createHmac('sha256', getManifestSigningKey()).update(payload).digest('hex');
  return constantTimeEqual(providedSig, expectedSig);
}

/**
 * Attaches signed HTTPS download URLs for pre-rendered Mithi voice WAVs and current
 * channel subtitle/logo settings onto a cloned EpisodeManifest for GitHub Actions.
 * Never mutates the stored manifest or leaks filesystem paths over HTTP.
 */
export async function buildManifestWithSignedAssets(params: {
  runId: string;
  manifest: EpisodeManifest;
  voiceJobId?: string | null;
  appUrl: string | null;
  signedToken?: string | null;
  mediaSettingsOverride?: ChannelMediaSettings;
  logoFilePathOverride?: string | null;
  voiceStore?: Pick<typeof defaultVoiceStore, 'getJobById'>;
}): Promise<EpisodeManifest> {
  const cloned = structuredClone(params.manifest);
  const baseUrl = (params.appUrl ?? '').trim().replace(/\/+$/, '');
  void params.signedToken;

  // Attach completed voice segment durations & signed HTTPS URLs (works for both Mithi and Speechify).
  if (params.voiceJobId) {
    try {
      const voiceJob = await (params.voiceStore ?? defaultVoiceStore).getJobById(params.voiceJobId);
      if (voiceJob) {
        const byLineId = new Map<string, { segmentId: string; downloadKey: string; durationSeconds: number; exists: boolean }>();
        for (const seg of voiceJob.segments) {
          if (seg.status !== 'completed') continue;
          const mergedPath = voiceJob.mergedLineWavPaths?.[seg.lineId];
          const hasMerged = Boolean(mergedPath && fs.existsSync(mergedPath));
          const exists = hasMerged || Boolean(seg.wavPath && fs.existsSync(seg.wavPath));
          if (!byLineId.has(seg.lineId)) {
            byLineId.set(seg.lineId, {
              segmentId: seg.segmentId,
              downloadKey: hasMerged ? `line:${seg.lineId}` : seg.segmentId,
              durationSeconds: seg.durationSeconds ?? 0,
              exists,
            });
          } else {
            const cur = byLineId.get(seg.lineId)!;
            cur.durationSeconds += seg.durationSeconds ?? 0;
          }
        }
        for (const scene of cloned.scenes) {
          for (const line of scene.dialogue ?? []) {
            const match = byLineId.get(line.id);
            if (!match) continue;
            if (match.durationSeconds > 0) {
              line.actualDurationSeconds = Number(match.durationSeconds.toFixed(3));
            }
            line.voiceSegmentId = match.segmentId;
            if (baseUrl.startsWith('https://') && match.exists) {
              // Authenticated via Authorization: Bearer header (PIPELINE_ACCESS_TOKEN); never embed tokens in URL query strings.
              line.audioUrl = `${baseUrl}/api/pipeline/runs/${encodeURIComponent(params.runId)}/voice/${encodeURIComponent(match.downloadKey)}`;
            }
            // Do not expose server-local disk paths to remote runners.
            delete line.audioFilePath;
          }
        }
      }
    } catch {
      // Non-fatal: keep manifest intact even if voice store lookup fails.
    }
  }

  // Attach channel subtitle & logo settings so GitHub Actions matches app Settings.
  const media = params.mediaSettingsOverride ?? defaultMediaSettingsStore.load();
  const logoFilePath =
    params.logoFilePathOverride !== undefined
      ? params.logoFilePathOverride
      : defaultMediaSettingsStore.getLogoFilePath();
  const hasLogoFile = Boolean(logoFilePath && fs.existsSync(logoFilePath));
  const resolvedCircularCrop =
    typeof media.logo.circularCrop === 'boolean'
      ? media.logo.circularCrop
      : Boolean(params.manifest.mediaSettings?.logo?.circularCrop);
  cloned.mediaSettings = {
    subtitles: {
      enabled: media.subtitles.enabled,
      style: media.subtitles.style,
      textSize: media.subtitles.textSize,
    },
    logo: {
      enabled: media.logo.enabled,
      position: media.logo.position,
      size: media.logo.size,
      opacity: media.logo.opacity,
      circularCrop: resolvedCircularCrop,
      filename: media.logo.logo?.filename ?? null,
      mimeType: media.logo.logo?.mimeType ?? null,
      logoUrl:
        hasLogoFile && baseUrl.startsWith('https://')
          ? `${baseUrl}/api/pipeline/runs/${encodeURIComponent(params.runId)}/logo`
          : null,
    },
  };

  return cloned;
}

export interface RemoteEpisodeRenderConfig {
  configured: boolean;
  missingEnvVars: string[];
  owner: string;
  repo: string;
  branch: string;
  appUrl: string | null;
}

export function getRemoteEpisodeRenderConfig(): RemoteEpisodeRenderConfig {
  const token = (process.env.GITHUB_TOKEN ?? '').trim();
  const owner = (process.env.GITHUB_REPO_OWNER ?? '').trim();
  const repo = (process.env.GITHUB_REPO_NAME ?? '').trim();
  const branch = (process.env.GITHUB_BRANCH ?? 'main').trim() || 'main';
  const rawAppUrl = (process.env.APP_URL ?? '').trim().replace(/\/+$/, '');
  let validHttpsAppUrl: string | null = null;
  if (rawAppUrl) {
    try {
      const parsed = new URL(rawAppUrl);
      if (parsed.protocol === 'https:') {
        validHttpsAppUrl = parsed.toString().replace(/\/+$/, '');
      }
    } catch {
      validHttpsAppUrl = null;
    }
  }

  const missing: string[] = [];
  if (!token) missing.push('GITHUB_TOKEN');
  if (!owner) missing.push('GITHUB_REPO_OWNER');
  if (!repo) missing.push('GITHUB_REPO_NAME');
  if (!validHttpsAppUrl) missing.push('APP_URL (https://...)');

  return {
    configured: missing.length === 0,
    missingEnvVars: missing,
    owner,
    repo,
    branch,
    appUrl: validHttpsAppUrl,
  };
}

export interface RemoteEpisodeRenderOutcome {
  ok: boolean;
  blocked: boolean;
  permanent: boolean;
  externalRunId: string | null;
  externalRunUrl: string | null;
  localVideoPath: string | null;
  probe: FullMediaProbe | null;
  framesRendered: number | null;
  error: string | null;
  report: Record<string, unknown> | null;
  progress?: EpisodeProgressRecord | null;
}

function ghHeaders(token: string): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Frameforge-Pipeline/1.0',
  };
}

async function extractEpisodeZip(zipBuffer: Buffer, runId: string): Promise<{
  ok: boolean;
  localVideoPath: string | null;
  probe: FullMediaProbe | null;
  report: Record<string, unknown> | null;
  progress: EpisodeProgressRecord | null;
  error: string | null;
}> {
  const safeId = runId.replace(/[^a-zA-Z0-9_-]/g, '');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-ep-'));
  const zipPath = path.join(tmpDir, 'artifact.zip');
  const extractDir = path.join(tmpDir, 'out');
  fs.mkdirSync(extractDir, { recursive: true });

  try {
    fs.writeFileSync(zipPath, zipBuffer);
    const pyScript = `
import os, stat, sys, zipfile
zip_path, extract_dir = sys.argv[1], sys.argv[2]
allowed = {"episode.mp4", "episode.srt", "test-animation.mp4", "episode-report.json", "test-report.json", "progress.json"}
with zipfile.ZipFile(zip_path, "r") as zf:
    for info in zf.infolist():
        if info.is_dir(): continue
        mode = (info.external_attr >> 16) & 0o170000
        if mode == stat.S_IFLNK: continue
        norm = info.filename.replace("\\\\", "/")
        if norm.startswith("/") or ".." in norm.split("/"): continue
        base = os.path.basename(norm)
        if base not in allowed: continue
        dest = os.path.realpath(os.path.join(extract_dir, base))
        if not dest.startswith(os.path.realpath(extract_dir) + os.sep): continue
        with zf.open(info, "r") as src, open(dest, "wb") as out:
            while True:
                chunk = src.read(65536)
                if not chunk: break
                out.write(chunk)
`;
    await execFileAsync('python3', ['-c', pyScript, zipPath, extractDir], { timeout: 20_000 });

    const reportPath = fs.existsSync(path.join(extractDir, 'episode-report.json'))
      ? path.join(extractDir, 'episode-report.json')
      : path.join(extractDir, 'test-report.json');
    let report: Record<string, unknown> | null = null;
    if (fs.existsSync(reportPath)) {
      report = JSON.parse(fs.readFileSync(reportPath, 'utf-8')) as Record<string, unknown>;
    }

    let progress: EpisodeProgressRecord | null = null;
    const progressPath = path.join(extractDir, 'progress.json');
    if (fs.existsSync(progressPath)) {
      try {
        progress = JSON.parse(fs.readFileSync(progressPath, 'utf-8')) as EpisodeProgressRecord;
      } catch {
        progress = null;
      }
    }

    const mp4Source = fs.existsSync(path.join(extractDir, 'episode.mp4'))
      ? path.join(extractDir, 'episode.mp4')
      : path.join(extractDir, 'test-animation.mp4');
    if (!fs.existsSync(mp4Source)) {
      return { ok: false, localVideoPath: null, probe: null, report, progress, error: 'Episode artifact archive did not include episode.mp4.' };
    }

    fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
    const finalPath = path.resolve(ARTIFACTS_DIR, `${safeId}.mp4`);
    if (!finalPath.startsWith(ARTIFACTS_DIR + path.sep)) {
      return { ok: false, localVideoPath: null, probe: null, report, progress, error: 'Unsafe destination path.' };
    }
    fs.copyFileSync(mp4Source, finalPath);
    const srtSource = path.join(extractDir, 'episode.srt');
    if (fs.existsSync(srtSource)) {
      const srtTarget = path.resolve(ARTIFACTS_DIR, `${safeId}.srt`);
      if (srtTarget.startsWith(ARTIFACTS_DIR + path.sep)) {
        try {
          fs.copyFileSync(srtSource, srtTarget);
        } catch {
          // Non-fatal sidecar copy failure.
        }
      }
    }
    const probe = await probeMediaStreams(finalPath);
    if (!probe.valid) {
      return { ok: false, localVideoPath: finalPath, probe, report, progress, error: probe.error ?? 'FFprobe validation failed.' };
    }
    return { ok: true, localVideoPath: finalPath, probe, report, progress, error: null };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function dispatchAndAwaitRemote2dEpisodeRender(params: {
  runId: string;
  requireTts: boolean;
  shouldAbort?: () => boolean;
  onProgress?: (msg: string, externalRunId?: string | null, externalRunUrl?: string | null) => Promise<void>;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
  maxPollCycles?: number;
}): Promise<RemoteEpisodeRenderOutcome> {
  const cfg = getRemoteEpisodeRenderConfig();
  const token = (process.env.GITHUB_TOKEN ?? '').trim();
  const fetchImpl = params.fetchImpl ?? fetch;

  if (!cfg.configured || !cfg.appUrl) {
    return {
      ok: false,
      blocked: true,
      permanent: true,
      externalRunId: null,
      externalRunUrl: null,
      localVideoPath: null,
      probe: null,
      framesRendered: null,
      error: `Remote 2D Synfig worker requires: ${cfg.missingEnvVars.join(', ')}.`,
      report: null,
    };
  }

  // Never embed signed tokens inside GitHub Actions workflow_dispatch inputs (persisted in run history).
  // Runners must authenticate using the PIPELINE_ACCESS_TOKEN GitHub Secret sent via Authorization: Bearer.
  const manifestUrl = `${cfg.appUrl}/api/pipeline/runs/${encodeURIComponent(params.runId)}/manifest`;
  const progressUrl = `${cfg.appUrl}/api/pipeline/runs/${encodeURIComponent(params.runId)}/progress`;
  const rigVersion = process.env.FRAMEFORGE_ENABLE_RIG_V2 === 'true' ? 'synfig-rig-v2' : 'synfig-rig-v1';

  // Record estimated GitHub Actions minutes for quota visibility (never blocks unverified default setup).
  try {
    await defaultQuotaGovernance.checkAndRecordUsage({
      category: 'github_actions_minutes',
      provider: 'github-actions',
      units: 12,
      usageSource: 'estimated_unreported',
      idempotencyKey: `gh-dispatch:${params.runId}:${Math.floor(Date.now() / 60_000)}`,
      productionRunId: params.runId,
      enforceLimit: false,
    });
  } catch {
    // Non-fatal quota telemetry failure.
  }

  const dispatchUrl = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/workflows/${EPISODE_WORKFLOW_FILE}/dispatches`;
  const dispatchRes = await fetchImpl(dispatchUrl, {
    method: 'POST',
    headers: {
      ...ghHeaders(token),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      ref: cfg.branch,
      inputs: {
        job_id: params.runId,
        manifest_url: manifestUrl,
        progress_url: progressUrl,
        rig_version: rigVersion,
        require_ai_raster_artwork: process.env.REQUIRE_AI_RASTER_ARTWORK === 'false' ? 'false' : 'true',
        require_tts: params.requireTts ? 'true' : 'false',
        allow_gemini_tts_fallback: 'false',
      },
    }),
    signal: AbortSignal.timeout(15_000),
  });

  if (dispatchRes.status !== 204) {
    const permanent = dispatchRes.status === 401 || dispatchRes.status === 403 || dispatchRes.status === 404;
    return {
      ok: false,
      blocked: permanent,
      permanent,
      externalRunId: null,
      externalRunUrl: null,
      localVideoPath: null,
      probe: null,
      framesRendered: null,
      error: `GitHub Actions episode dispatch failed (HTTP ${dispatchRes.status}). Check ${EPISODE_WORKFLOW_FILE} and GITHUB_TOKEN permissions.`,
      report: null,
    };
  }

  await params.onProgress?.(`Dispatched ${EPISODE_WORKFLOW_FILE} to GitHub Actions (${cfg.owner}/${cfg.repo}). Waiting for runner...`);

  const pollIntervalMs = params.pollIntervalMs ?? 8000;
  const maxPollCycles = params.maxPollCycles ?? 360;
  const runsUrl = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/workflows/${EPISODE_WORKFLOW_FILE}/runs?event=workflow_dispatch&branch=${encodeURIComponent(cfg.branch)}&per_page=20`;

  let runId: string | null = null;
  let runUrl: string | null = null;

  for (let cycle = 0; cycle < maxPollCycles; cycle += 1) {
    if (params.shouldAbort?.()) {
      return {
        ok: false,
        blocked: false,
        permanent: false,
        externalRunId: runId,
        externalRunUrl: runUrl,
        localVideoPath: null,
        probe: null,
        framesRendered: null,
        error: 'Render polling paused or cancelled by user.',
        report: null,
      };
    }

    await new Promise((r) => setTimeout(r, cycle === 0 ? 2500 : pollIntervalMs));
    const listRes = await fetchImpl(runsUrl, { headers: ghHeaders(token), signal: AbortSignal.timeout(15_000) });
    if (!listRes.ok) continue;
    const data = (await listRes.json()) as {
      workflow_runs?: Array<{
        id: number;
        display_title?: string;
        name?: string;
        status?: string;
        conclusion?: string | null;
        html_url?: string;
      }>;
    };
    const match = (data.workflow_runs ?? []).find((r) => {
      const text = `${r.display_title ?? ''} ${r.name ?? ''}`;
      return text.includes(params.runId);
    });
    if (!match) continue;

    runId = String(match.id);
    runUrl = match.html_url ?? null;

    if (match.status !== 'completed') {
      await params.onProgress?.(`GitHub Actions run #${runId} is ${match.status ?? 'in_progress'}...`, runId, runUrl);
      continue;
    }

    if (match.conclusion !== 'success') {
      return {
        ok: false,
        blocked: false,
        permanent: false,
        externalRunId: runId,
        externalRunUrl: runUrl,
        localVideoPath: null,
        probe: null,
        framesRendered: null,
        error: `GitHub Actions render #${runId} ended with conclusion "${match.conclusion ?? 'failure'}".`,
        report: null,
      };
    }

    const artRes = await fetchImpl(
      `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/runs/${encodeURIComponent(runId)}/artifacts`,
      { headers: ghHeaders(token), signal: AbortSignal.timeout(15_000) },
    );
    if (!artRes.ok) {
      return {
        ok: false,
        blocked: false,
        permanent: false,
        externalRunId: runId,
        externalRunUrl: runUrl,
        localVideoPath: null,
        probe: null,
        framesRendered: null,
        error: `Failed to list artifacts for GitHub Actions run #${runId} (HTTP ${artRes.status}).`,
        report: null,
      };
    }
    const artData = (await artRes.json()) as {
      artifacts?: Array<{ id: number; name: string; archive_download_url?: string }>;
    };
    const artifact = (artData.artifacts ?? []).find((a) => a.name.startsWith(`episode-${params.runId}-`));
    if (!artifact) {
      return {
        ok: false,
        blocked: false,
        permanent: false,
        externalRunId: runId,
        externalRunUrl: runUrl,
        localVideoPath: null,
        probe: null,
        framesRendered: null,
        error: `GitHub Actions run #${runId} finished without an episode-${params.runId}-* artifact.`,
        report: null,
      };
    }

    const zipRes = await fetchImpl(
      `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/artifacts/${artifact.id}/zip`,
      { headers: ghHeaders(token), signal: AbortSignal.timeout(120_000) },
    );
    if (!zipRes.ok) {
      return {
        ok: false,
        blocked: false,
        permanent: false,
        externalRunId: runId,
        externalRunUrl: runUrl,
        localVideoPath: null,
        probe: null,
        framesRendered: null,
        error: `Failed to download episode artifact ZIP (HTTP ${zipRes.status}).`,
        report: null,
      };
    }
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    const extracted = await extractEpisodeZip(zipBuf, params.runId);
    const totalFrames = typeof extracted.report?.totalFrames === 'number' ? extracted.report.totalFrames : null;
    return {
      ok: extracted.ok,
      blocked: false,
      permanent: false,
      externalRunId: runId,
      externalRunUrl: runUrl,
      localVideoPath: extracted.localVideoPath,
      probe: extracted.probe,
      framesRendered: totalFrames,
      error: extracted.error,
      report: extracted.report,
      progress: extracted.progress,
    };
  }

  return {
    ok: false,
    blocked: false,
    permanent: false,
    externalRunId: runId,
    externalRunUrl: runUrl,
    localVideoPath: null,
    probe: null,
    framesRendered: null,
    error: `Timed out waiting for GitHub Actions run${runId ? ` #${runId}` : ''}.`,
    report: null,
  };
}
