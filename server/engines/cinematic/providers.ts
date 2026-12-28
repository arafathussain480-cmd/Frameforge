import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type {
  CinematicCapabilityReport,
  CinematicCharacterSheet,
  CinematicFailureKind,
  CinematicImplementationStatus,
  CinematicProviderAdapter,
  CinematicProviderAvailability,
  CinematicProviderDownloadResult,
  CinematicProviderId,
  CinematicProviderPollResult,
  CinematicProviderSettings,
  CinematicProviderSubmitInput,
  CinematicProviderSubmitResult,
  CinematicShotPlan,
} from './types.ts';

export const DEFAULT_CINEMATIC_PROVIDER_PRIORITY: CinematicProviderId[] = [
  'runway-api',
  'veo-3.1-fast',
  'luma-api',
];

const SUPPORTED_HYBRID_IDS = new Set<CinematicProviderId>([
  'runway-api',
  'veo-3.1-fast',
  'luma-api',
  'gemini-omni-1.2-flash',
]);

function normalizeEnvValue(raw?: string): string {
  let cleaned = (raw ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  if (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

export function redactProviderSecrets(message: string): string {
  let out = String(message ?? '');
  const secretKeys = [
    process.env.RUNWAY_API_KEY,
    process.env.RUNWAYML_API_SECRET,
    process.env.GEMINI_API_KEY,
    process.env.LUMA_API_KEY,
    process.env.KLING_API_KEY,
    process.env.PIKA_API_KEY,
  ];
  for (const raw of secretKeys) {
    const val = normalizeEnvValue(raw);
    if (val && val.length >= 8) {
      out = out.split(val).join('[REDACTED]');
    }
  }
  out = out.replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, '[REDACTED]');
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._-]{12,}/gi, '$1[REDACTED]');
  return out;
}

function isDisabledByConfig(providerId: CinematicProviderId): boolean {
  const disabledSet = new Set(
    (process.env.CINEMATIC_DISABLED_PROVIDERS ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  if (disabledSet.has(providerId.toLowerCase())) return true;
  if (providerId === 'runway-api' && normalizeEnvValue(process.env.CINEMATIC_DISABLE_RUNWAY) === 'true') {
    return true;
  }
  if (
    (providerId === 'veo-3.1-fast' || providerId === 'gemini-omni-1.2-flash') &&
    normalizeEnvValue(process.env.CINEMATIC_DISABLE_VEO) === 'true'
  ) {
    return true;
  }
  if (providerId === 'luma-api' && normalizeEnvValue(process.env.CINEMATIC_DISABLE_LUMA) === 'true') {
    return true;
  }
  return false;
}

export function getCinematicProviderPriorityOrder(
  preferredPrimary?: CinematicProviderId | null,
): CinematicProviderId[] {
  const raw = normalizeEnvValue(process.env.CINEMATIC_PROVIDER_ORDER);
  const parsed = raw
    ? (raw
        .split(',')
        .map((s) => s.trim())
        .filter((s): s is CinematicProviderId => SUPPORTED_HYBRID_IDS.has(s as CinematicProviderId)) as CinematicProviderId[])
    : [...DEFAULT_CINEMATIC_PROVIDER_PRIORITY];

  const baseOrder: CinematicProviderId[] =
    parsed.length > 0 ? parsed : [...DEFAULT_CINEMATIC_PROVIDER_PRIORITY];

  const merged: CinematicProviderId[] = [];
  const pushUnique = (id: CinematicProviderId | null | undefined) => {
    if (!id || !SUPPORTED_HYBRID_IDS.has(id)) return;
    if (merged.includes(id)) return;
    // Map legacy gemini-omni-1.2-flash alias without duplicating veo-3.1-fast if both appear
    if (id === 'gemini-omni-1.2-flash' && merged.includes('veo-3.1-fast')) return;
    if (id === 'veo-3.1-fast' && merged.includes('gemini-omni-1.2-flash')) return;
    merged.push(id);
  };

  if (preferredPrimary && SUPPORTED_HYBRID_IDS.has(preferredPrimary)) {
    pushUnique(preferredPrimary);
  }
  for (const id of baseOrder) pushUnique(id);
  for (const id of DEFAULT_CINEMATIC_PROVIDER_PRIORITY) pushUnique(id);
  return merged;
}

function resolveEnvKeys(envVars: string[]): { configured: boolean; value: string; missingEnvVars: string[] } {
  for (const k of envVars) {
    const val = normalizeEnvValue(process.env[k]);
    if (val) {
      return { configured: true, value: val, missingEnvVars: [] };
    }
  }
  return { configured: false, value: '', missingEnvVars: [envVars[0]] };
}

function evaluateAvailability(params: {
  supported: boolean;
  disabled: boolean;
  configured: boolean;
  requiresPaidCredits: boolean;
  paidApiCallsEnabled: boolean;
}): {
  availability: CinematicProviderAvailability;
  implementationStatus: CinematicImplementationStatus;
} {
  if (!params.supported) {
    return {
      availability: 'unsupported',
      implementationStatus: 'unavailable_or_unsupported',
    };
  }
  if (params.disabled) {
    return {
      availability: 'disabled_by_config',
      implementationStatus: 'disabled_by_config',
    };
  }
  if (!params.configured) {
    return {
      availability: 'not_configured',
      implementationStatus: 'credentials_missing',
    };
  }
  if (params.requiresPaidCredits && !params.paidApiCallsEnabled) {
    return {
      availability: 'paid_only_blocked',
      implementationStatus: 'implemented_not_live_tested',
    };
  }
  return {
    availability: 'ready_paid_approved',
    implementationStatus: 'implemented_not_live_tested',
  };
}

function classifyHttpFailure(status: number, bodyText: string): CinematicFailureKind {
  const lower = bodyText.toLowerCase();
  if (status === 401 || status === 403 || lower.includes('unauthorized') || lower.includes('invalid api key') || lower.includes('api_key_invalid') || lower.includes('permission_denied')) {
    return 'auth_failed';
  }
  if (status === 404 || lower.includes('deprecated') || lower.includes('not found') || lower.includes('model_not_found') || lower.includes('unsupported')) {
    return 'deprecated_unsupported';
  }
  if (
    status === 429 ||
    lower.includes('rate limit') ||
    lower.includes('quota') ||
    lower.includes('resource_exhausted') ||
    lower.includes('insufficient credits') ||
    lower.includes('billing')
  ) {
    return 'quota_rate_limit';
  }
  if (status >= 500 || status === 408) {
    return 'provider_error';
  }
  return 'provider_error';
}

function parseRetryAfterMs(headers: Headers): number | null {
  const raw = headers.get('retry-after');
  if (!raw) return null;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(30_000, Math.round(secs * 1000));
  }
  const ts = Date.parse(raw);
  if (Number.isFinite(ts)) {
    return Math.min(30_000, Math.max(0, ts - Date.now()));
  }
  return null;
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean || clean === 'localhost' || clean.endsWith('.local') || clean.endsWith('.internal')) {
    return true;
  }
  const ipType = net.isIP(clean);
  if (ipType === 4) {
    const parts = clean.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  }
  if (ipType === 6) {
    if (clean === '::1' || clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('fe80')) {
      return true;
    }
  }
  return false;
}

export function validateRemoteVideoUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; error: string } {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') {
      return { ok: false, error: `Refusing non-HTTPS video URL protocol: ${parsed.protocol}` };
    }
    if (isPrivateOrLoopbackHost(parsed.hostname)) {
      return { ok: false, error: `Refusing private/loopback video download host: ${parsed.hostname}` };
    }
    return { ok: true, url: parsed };
  } catch {
    return { ok: false, error: 'Malformed remote video download URL.' };
  }
}

async function fetchJsonWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs = 30_000,
): Promise<{ ok: boolean; status: number; headers: Headers; json: Record<string, unknown> | null; text: string; error: string | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...init, signal: controller.signal });
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    if (text.trim()) {
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        json = null;
      }
    }
    return {
      ok: res.ok,
      status: res.status,
      headers: res.headers,
      json,
      text: redactProviderSecrets(text),
      error: res.ok ? null : redactProviderSecrets(`HTTP ${res.status}: ${text.slice(0, 320)}`),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      status: 0,
      headers: new Headers(),
      json: null,
      text: '',
      error: redactProviderSecrets(msg),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function downloadVideoSecurely(
  fetchImpl: typeof fetch,
  videoUrl: string,
  destPath: string,
  extraHeaders?: Record<string, string>,
): Promise<CinematicProviderDownloadResult> {
  const check = validateRemoteVideoUrl(videoUrl);
  if (!check.ok) {
    return {
      ok: false,
      filePath: null,
      sizeBytes: 0,
      checksumSha256: null,
      failureKind: 'invalid_output',
      httpStatus: null,
      error: check.error,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  const tmpPath = `${destPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    const res = await fetchImpl(check.url.toString(), {
      method: 'GET',
      headers: extraHeaders,
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = redactProviderSecrets(await res.text().catch(() => ''));
      return {
        ok: false,
        filePath: null,
        sizeBytes: 0,
        checksumSha256: null,
        failureKind: classifyHttpFailure(res.status, body),
        httpStatus: res.status,
        error: `Failed to download video (${res.status}): ${body.slice(0, 240)}`,
      };
    }

    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 1024) {
      return {
        ok: false,
        filePath: null,
        sizeBytes: buf.length,
        checksumSha256: null,
        failureKind: 'invalid_output',
        httpStatus: res.status,
        error: `Downloaded video payload too small (${buf.length} bytes).`,
      };
    }

    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.writeFileSync(tmpPath, buf);
    fs.renameSync(tmpPath, destPath);
    const checksumSha256 = crypto.createHash('sha256').update(buf).digest('hex');
    return {
      ok: true,
      filePath: destPath,
      sizeBytes: buf.length,
      checksumSha256,
      failureKind: null,
      httpStatus: res.status,
      error: null,
    };
  } catch (err) {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup failure
      }
    }
    return {
      ok: false,
      filePath: null,
      sizeBytes: 0,
      checksumSha256: null,
      failureKind: 'timeout_network',
      httpStatus: null,
      error: redactProviderSecrets(err instanceof Error ? err.message : String(err)),
    };
  } finally {
    clearTimeout(timer);
  }
}

export function writeBase64VideoFile(base64Data: string, destPath: string): CinematicProviderDownloadResult {
  try {
    const clean = base64Data.replace(/^data:video\/mp4;base64,/, '').trim();
    const buf = Buffer.from(clean, 'base64');
    if (buf.length < 1024) {
      return {
        ok: false,
        filePath: null,
        sizeBytes: buf.length,
        checksumSha256: null,
        failureKind: 'invalid_output',
        httpStatus: 200,
        error: `Decoded base64 video payload too small (${buf.length} bytes).`,
      };
    }
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const tmpPath = `${destPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, buf);
    fs.renameSync(tmpPath, destPath);
    return {
      ok: true,
      filePath: destPath,
      sizeBytes: buf.length,
      checksumSha256: crypto.createHash('sha256').update(buf).digest('hex'),
      failureKind: null,
      httpStatus: 200,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      filePath: null,
      sizeBytes: 0,
      checksumSha256: null,
      failureKind: 'invalid_output',
      httpStatus: 200,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function buildPhotorealisticMotionPrompt(input: CinematicProviderSubmitInput): string {
  const shot = input.shot;
  const charAnchors = input.characters
    .filter((c) => shot.characterIds.includes(c.id))
    .map((c) => {
      const traits = c.immutableTraits
        ? [
            c.immutableTraits.canonicalAppearance,
            c.immutableTraits.facialStructure,
            c.immutableTraits.hairstyle,
            c.immutableTraits.fixedClothing,
          ]
            .filter(Boolean)
            .join(', ')
        : `${c.appearanceAnchor}, ${c.wardrobe}`;
      return `${c.name}: ${traits}`;
    })
    .join('; ');

  const parts = [
    shot.visualPrompt,
    shot.subjectAction ? `Action: ${shot.subjectAction}` : '',
    shot.cameraLens || shot.cameraMovement
      ? `Camera: ${[shot.cameraLens, shot.cameraMovement].filter(Boolean).join(', ')}`
      : '',
    shot.lighting ? `Lighting: ${shot.lighting}` : '',
    input.lightingBible ? `Continuity: ${input.lightingBible}` : '',
    charAnchors ? `Cast continuity: ${charAnchors}` : '',
    'Photorealistic live-action 35mm cinema, natural human skin texture and motion, no cartoon or 3D CGI style.',
  ].filter(Boolean);

  return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 950);
}

function resolveKeyframeUrlOrDataUri(input: CinematicProviderSubmitInput): string | null {
  if (input.keyframeImageUrl && /^https:\/\//i.test(input.keyframeImageUrl)) {
    return input.keyframeImageUrl;
  }
  if (input.keyframeBytes && input.keyframeBytes.length > 0) {
    const mime = input.keyframeMimeType || 'image/png';
    return `data:${mime};base64,${input.keyframeBytes.toString('base64')}`;
  }
  return null;
}

function createRunwayAdapter(fetchImpl: typeof fetch): CinematicProviderAdapter {
  const envVars = ['RUNWAY_API_KEY', 'RUNWAYML_API_SECRET'];
  const baseUrl = (normalizeEnvValue(process.env.RUNWAY_API_BASE_URL) || 'https://api.dev.runwayml.com').replace(/\/$/, '');
  const modelName = 'gen4_turbo';
  const costPerSec = 0.05;

  return {
    providerId: 'runway-api',
    getCapability(settings) {
      const env = resolveEnvKeys(envVars);
      const disabled = isDisabledByConfig('runway-api');
      const state = evaluateAvailability({
        supported: true,
        disabled,
        configured: env.configured,
        requiresPaidCredits: true,
        paidApiCallsEnabled: settings.paidApiCallsEnabled,
      });
      return {
        providerId: 'runway-api',
        displayName: 'Runway Gen-4 Turbo',
        modelName,
        configured: env.configured,
        requiresPaidCredits: true,
        freeTierClaimed: false,
        freeQuotaNote: 'Commercial API billing required (~5 credits/s = $0.05/s); failed Runway tasks are not charged.',
        maxClipDurationSeconds: 10,
        supportedResolutions: ['720p', '1080p'],
        supportsCharacterReference: true,
        supportsImageToVideo: true,
        supportsEndKeyframe: false,
        supportsAudio: false,
        availability: state.availability,
        implementationStatus: state.implementationStatus,
        priorityRank: 1,
        missingEnvVars: env.missingEnvVars,
        estimatedCostPerSecondUsd: costPerSec,
        costBasisNote: 'Runway gen4_turbo image-to-video rate (~5 credits/s @ $0.01/credit).',
      };
    },
    async submitShot(input, settings) {
      const cap = this.getCapability(settings);
      if (cap.availability === 'disabled_by_config') {
        return {
          ok: false, externalJobId: null, status: 'failed', estimatedCostUsd: null, costKnown: false,
          failureKind: 'disabled_by_config', httpStatus: null,
          error: 'Runway Gen-4 Turbo is disabled by configuration.',
        };
      }
      if (cap.availability === 'paid_only_blocked') {
        return {
          ok: false, externalJobId: null, status: 'failed', estimatedCostUsd: null, costKnown: false,
          failureKind: 'paid_approval_required', httpStatus: null,
          error: 'Runway Gen-4 Turbo requires paid API credits and explicit administrator approval.',
        };
      }
      const env = resolveEnvKeys(envVars);
      if (!env.configured) {
        return {
          ok: false, externalJobId: null, status: 'failed', estimatedCostUsd: null, costKnown: false,
          failureKind: 'missing_credentials', httpStatus: null,
          error: `Runway API is not configured. Missing ${env.missingEnvVars.join(', ')}.`,
        };
      }
      const promptImage = resolveKeyframeUrlOrDataUri(input);
      if (!promptImage) {
        return {
          ok: false, externalJobId: null, status: 'failed', estimatedCostUsd: null, costKnown: false,
          failureKind: 'missing_keyframe', httpStatus: null,
          error: `Runway Gen-4 Turbo image-to-video requires a photorealistic keyframe image for ${input.shot.id}.`,
        };
      }
      const duration = input.shot.durationSeconds >= 8 ? 10 : 5;
      const ratio = input.aspectRatio === '9:16' ? '720:1280' : '1280:720';
      const estimatedCostUsd = Number((duration * costPerSec).toFixed(4));
      const res = await fetchJsonWithTimeout(fetchImpl, `${baseUrl}/v1/image_to_video`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.value}`,
          'Content-Type': 'application/json',
          'X-Runway-Version': '2024-11-06',
        },
        body: JSON.stringify({
          model: modelName,
          promptImage,
          promptText: buildPhotorealisticMotionPrompt(input),
          duration,
          ratio,
        }),
      });
      if (!res.ok) {
        return {
          ok: false,
          externalJobId: null,
          status: 'failed',
          estimatedCostUsd: null,
          costKnown: false,
          failureKind: res.status === 0 ? 'timeout_network' : classifyHttpFailure(res.status, res.text),
          httpStatus: res.status || null,
          retryAfterMs: parseRetryAfterMs(res.headers),
          error: res.error ?? 'Runway submit failed.',
        };
      }
      const id = typeof res.json?.id === 'string' ? res.json.id.trim() : '';
      if (!id) {
        return {
          ok: false, externalJobId: null, status: 'failed', estimatedCostUsd: null, costKnown: false,
          failureKind: 'invalid_output', httpStatus: res.status,
          error: 'Runway API did not return a valid task id.',
        };
      }
      return {
        ok: true,
        externalJobId: id,
        status: 'queued',
        estimatedCostUsd,
        costKnown: true,
        failureKind: null,
        httpStatus: res.status,
        error: null,
        rawStatus: 'PENDING',
      };
    },
    async pollShot(externalJobId, settings) {
      if (settings.paidApiCallsEnabled === false) {
        return {
          ok: false, externalJobId, status: 'failed', outputVideoUrl: null, actualCostUsd: null, costKnown: false,
          failureKind: 'paid_approval_required', httpStatus: null,
          error: 'Paid API calls disabled.',
        };
      }
      const env = resolveEnvKeys(envVars);
      if (!env.configured) {
        return {
          ok: false, externalJobId, status: 'failed', outputVideoUrl: null, actualCostUsd: null, costKnown: false,
          failureKind: 'missing_credentials', httpStatus: null,
          error: 'Missing RUNWAY_API_KEY.',
        };
      }
      const res = await fetchJsonWithTimeout(fetchImpl, `${baseUrl}/v1/tasks/${encodeURIComponent(externalJobId)}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${env.value}`,
          'X-Runway-Version': '2024-11-06',
        },
      });
      if (!res.ok) {
        return {
          ok: false,
          externalJobId,
          status: 'failed',
          outputVideoUrl: null,
          actualCostUsd: null,
          costKnown: false,
          failureKind: res.status === 0 ? 'timeout_network' : classifyHttpFailure(res.status, res.text),
          httpStatus: res.status || null,
          retryAfterMs: parseRetryAfterMs(res.headers),
          error: res.error ?? 'Runway poll failed.',
        };
      }
      const rawStatus = String(res.json?.status ?? '').toUpperCase();
      const progress = typeof res.json?.progress === 'number' ? Math.round(res.json.progress * 100) : null;
      if (rawStatus === 'SUCCEEDED') {
        const outputs = Array.isArray(res.json?.output) ? (res.json?.output as unknown[]) : [];
        const videoUrl = typeof outputs[0] === 'string' ? outputs[0] : null;
        if (!videoUrl) {
          return {
            ok: false, externalJobId, status: 'failed', outputVideoUrl: null, actualCostUsd: null, costKnown: false,
            failureKind: 'invalid_output', httpStatus: res.status,
            error: 'Runway task succeeded without an output video URL.', rawStatus,
          };
        }
        return {
          ok: true,
          externalJobId,
          status: 'completed',
          progressPercent: 100,
          outputVideoUrl: videoUrl,
          actualCostUsd: null,
          costKnown: false,
          failureKind: null,
          httpStatus: res.status,
          error: null,
          rawStatus,
        };
      }
      if (rawStatus === 'FAILED' || rawStatus === 'CANCELLED') {
        const failureMsg = typeof res.json?.failure === 'string' ? res.json.failure : `Runway task ${rawStatus.toLowerCase()}.`;
        return {
          ok: false,
          externalJobId,
          status: rawStatus === 'CANCELLED' ? 'cancelled' : 'failed',
          outputVideoUrl: null,
          actualCostUsd: 0,
          costKnown: true,
          failureKind: 'provider_error',
          httpStatus: res.status,
          error: redactProviderSecrets(failureMsg),
          rawStatus,
        };
      }
      return {
        ok: true,
        externalJobId,
        status: rawStatus === 'RUNNING' ? 'running' : 'queued',
        progressPercent: progress,
        outputVideoUrl: null,
        actualCostUsd: null,
        costKnown: false,
        failureKind: null,
        httpStatus: res.status,
        error: null,
        rawStatus,
      };
    },
    async downloadShot(videoUrl, destPath) {
      // Signed CloudFront URLs must NOT receive Authorization Bearer headers.
      return downloadVideoSecurely(fetchImpl, videoUrl, destPath);
    },
    async generateShot(shot, characters, settings) {
      return runSingleShotDirect(this, shot, characters, settings);
    },
  };
}

function createVeoAdapter(
  providerId: 'veo-3.1-fast' | 'gemini-omni-1.2-flash',
  fetchImpl: typeof fetch,
): CinematicProviderAdapter {
  const envVars = ['GEMINI_API_KEY'];
  const baseUrl = 'https://generativelanguage.googleapis.com/v1beta';
  const modelName = providerId === 'gemini-omni-1.2-flash' ? 'veo-3.1-fast-generate-001 (alias gemini-omni-1.2-flash)' : 'veo-3.1-fast-generate-001';
  const apiModelId = 'veo-3.1-fast-generate-001';
  const costPerSec = 0.1;

  return {
    providerId,
    getCapability(settings) {
      const env = resolveEnvKeys(envVars);
      const disabled = isDisabledByConfig(providerId);
      const state = evaluateAvailability({
        supported: true,
        disabled,
        configured: env.configured,
        requiresPaidCredits: true,
        paidApiCallsEnabled: settings.paidApiCallsEnabled,
      });
      return {
        providerId,
        displayName: providerId === 'gemini-omni-1.2-flash' ? 'Google Veo 3.1 Fast (Omni Alias)' : 'Google Veo 3.1 Fast',
        modelName: providerId === 'gemini-omni-1.2-flash' ? 'gemini-omni-1.2-flash' : apiModelId,
        configured: env.configured,
        requiresPaidCredits: true,
        freeTierClaimed: false,
        freeQuotaNote: 'Requires a billing-enabled paid Gemini API key (~$0.10/s video-only via veo-3.1-fast-generate-001).',
        maxClipDurationSeconds: 8,
        supportedResolutions: ['720p', '1080p'],
        supportsCharacterReference: true,
        supportsImageToVideo: true,
        supportsEndKeyframe: false,
        supportsAudio: true,
        availability: state.availability,
        implementationStatus: state.implementationStatus,
        priorityRank: providerId === 'veo-3.1-fast' ? 2 : 9,
        missingEnvVars: env.missingEnvVars,
        estimatedCostPerSecondUsd: costPerSec,
        costBasisNote: 'Google Gemini API paid billing (~$0.10/s silent for veo-3.1-fast-generate-001).',
      };
    },
    async submitShot(input, settings) {
      const cap = this.getCapability(settings);
      if (cap.availability === 'disabled_by_config') {
        return {
          ok: false, externalJobId: null, status: 'failed', estimatedCostUsd: null, costKnown: false,
          failureKind: 'disabled_by_config', httpStatus: null,
          error: `${cap.displayName} is disabled by configuration.`,
        };
      }
      if (cap.availability === 'paid_only_blocked') {
        return {
          ok: false, externalJobId: null, status: 'failed', estimatedCostUsd: null, costKnown: false,
          failureKind: 'paid_approval_required', httpStatus: null,
          error: `${cap.displayName} requires paid API credits and explicit administrator approval ("APPROVE PAID SERVICES"). No paid call was executed.`,
        };
      }
      const env = resolveEnvKeys(envVars);
      if (!env.configured) {
        return {
          ok: false, externalJobId: null, status: 'failed', estimatedCostUsd: null, costKnown: false,
          failureKind: 'missing_credentials', httpStatus: null,
          error: `${cap.displayName} is not configured. Missing server env vars: ${env.missingEnvVars.join(', ')}.`,
        };
      }

      const rawDur = input.shot.durationSeconds;
      const durationSeconds = rawDur <= 4 ? 4 : rawDur <= 6 ? 6 : 8;
      const resolution = input.resolution === '1080p' ? '1080p' : '720p';
      const instance: Record<string, unknown> = {
        prompt: buildPhotorealisticMotionPrompt(input),
      };
      if (input.keyframeBytes && input.keyframeBytes.length > 0) {
        instance.image = {
          bytesBase64Encoded: input.keyframeBytes.toString('base64'),
          mimeType: input.keyframeMimeType || 'image/png',
        };
      }

      const res = await fetchJsonWithTimeout(
        fetchImpl,
        `${baseUrl}/models/${apiModelId}:predictLongRunning`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': env.value,
          },
          body: JSON.stringify({
            instances: [instance],
            parameters: {
              aspectRatio: input.aspectRatio,
              resolution,
              durationSeconds,
              sampleCount: 1,
            },
          }),
        },
      );

      if (!res.ok) {
        return {
          ok: false,
          externalJobId: null,
          status: 'failed',
          estimatedCostUsd: null,
          costKnown: false,
          failureKind: res.status === 0 ? 'timeout_network' : classifyHttpFailure(res.status, res.text),
          httpStatus: res.status || null,
          retryAfterMs: parseRetryAfterMs(res.headers),
          error: res.error ?? `Veo ${modelName} submission failed.`,
        };
      }

      const operationName = typeof res.json?.name === 'string' ? res.json.name.trim() : '';
      if (!operationName) {
        return {
          ok: false, externalJobId: null, status: 'failed', estimatedCostUsd: null, costKnown: false,
          failureKind: 'invalid_output', httpStatus: res.status,
          error: 'Google Veo did not return a valid long-running operation name.',
        };
      }

      return {
        ok: true,
        externalJobId: operationName,
        status: 'queued',
        estimatedCostUsd: Number((durationSeconds * costPerSec).toFixed(4)),
        costKnown: true,
        failureKind: null,
        httpStatus: res.status,
        error: null,
        rawStatus: 'RUNNING',
      };
    },
    async pollShot(externalJobId, settings) {
      if (settings.paidApiCallsEnabled === false) {
        return {
          ok: false, externalJobId, status: 'failed', outputVideoUrl: null, actualCostUsd: null, costKnown: false,
          failureKind: 'paid_approval_required', httpStatus: null,
          error: 'Paid API calls disabled.',
        };
      }
      const env = resolveEnvKeys(envVars);
      if (!env.configured) {
        return {
          ok: false, externalJobId, status: 'failed', outputVideoUrl: null, actualCostUsd: null, costKnown: false,
          failureKind: 'missing_credentials', httpStatus: null,
          error: 'Missing GEMINI_API_KEY.',
        };
      }
      const cleanOp = externalJobId.replace(/^\/+/, '');
      const res = await fetchJsonWithTimeout(fetchImpl, `${baseUrl}/${cleanOp}`, {
        method: 'GET',
        headers: {
          'x-goog-api-key': env.value,
        },
      });
      if (!res.ok) {
        return {
          ok: false,
          externalJobId,
          status: 'failed',
          outputVideoUrl: null,
          actualCostUsd: null,
          costKnown: false,
          failureKind: res.status === 0 ? 'timeout_network' : classifyHttpFailure(res.status, res.text),
          httpStatus: res.status || null,
          retryAfterMs: parseRetryAfterMs(res.headers),
          error: res.error ?? 'Veo operation poll failed.',
        };
      }

      if (res.json?.error && typeof res.json.error === 'object') {
        const errObj = res.json.error as { code?: number; message?: string };
        return {
          ok: false,
          externalJobId,
          status: 'failed',
          outputVideoUrl: null,
          actualCostUsd: null,
          costKnown: false,
          failureKind: classifyHttpFailure(errObj.code ?? 500, String(errObj.message ?? '')),
          httpStatus: errObj.code ?? res.status,
          error: redactProviderSecrets(String(errObj.message ?? 'Google Veo operation failed.')),
          rawStatus: 'FAILED',
        };
      }

      if (res.json?.done !== true) {
        return {
          ok: true,
          externalJobId,
          status: 'running',
          progressPercent: null,
          outputVideoUrl: null,
          actualCostUsd: null,
          costKnown: false,
          failureKind: null,
          httpStatus: res.status,
          error: null,
          rawStatus: 'RUNNING',
        };
      }

      const resp = (res.json.response ?? {}) as Record<string, unknown>;
      const genResp = (resp.generateVideoResponse ?? resp) as Record<string, unknown>;
      const samples = Array.isArray(genResp.generatedSamples)
        ? (genResp.generatedSamples as Array<{ video?: { uri?: string; bytesBase64Encoded?: string } }>)
        : [];
      const firstVideo = samples[0]?.video;
      const uri = typeof firstVideo?.uri === 'string' ? firstVideo.uri : null;
      const b64 = typeof firstVideo?.bytesBase64Encoded === 'string' ? firstVideo.bytesBase64Encoded : null;

      if (!uri && !b64) {
        return {
          ok: false,
          externalJobId,
          status: 'failed',
          outputVideoUrl: null,
          actualCostUsd: null,
          costKnown: false,
          failureKind: 'invalid_output',
          httpStatus: res.status,
          error: 'Google Veo operation completed without a video URI or base64 payload.',
          rawStatus: 'DONE',
        };
      }

      return {
        ok: true,
        externalJobId,
        status: 'completed',
        progressPercent: 100,
        outputVideoUrl: uri,
        outputVideoBase64: b64,
        actualCostUsd: null,
        costKnown: false,
        failureKind: null,
        httpStatus: res.status,
        error: null,
        rawStatus: 'DONE',
      };
    },
    async downloadShot(videoUrl, destPath) {
      const env = resolveEnvKeys(envVars);
      let extraHeaders: Record<string, string> | undefined;
      try {
        const parsed = new URL(videoUrl);
        if (parsed.hostname === 'generativelanguage.googleapis.com' && env.configured) {
          extraHeaders = { 'x-goog-api-key': env.value };
        }
      } catch {
        // validation inside downloadVideoSecurely will reject malformed URLs
      }
      return downloadVideoSecurely(fetchImpl, videoUrl, destPath, extraHeaders);
    },
    async generateShot(shot, characters, settings) {
      return runSingleShotDirect(this, shot, characters, settings);
    },
  };
}

function createLumaAdapter(fetchImpl: typeof fetch): CinematicProviderAdapter {
  const envVars = ['LUMA_API_KEY'];
  const baseUrl = (normalizeEnvValue(process.env.LUMA_API_BASE_URL) || 'https://api.lumalabs.ai/dream-machine/v1').replace(/\/$/, '');
  const modelName = 'ray-2';
  const costPerSec = 0.04;

  return {
    providerId: 'luma-api',
    getCapability(settings) {
      const env = resolveEnvKeys(envVars);
      const disabled = isDisabledByConfig('luma-api');
      const state = evaluateAvailability({
        supported: true,
        disabled,
        configured: env.configured,
        requiresPaidCredits: true,
        paidApiCallsEnabled: settings.paidApiCallsEnabled,
      });
      return {
        providerId: 'luma-api',
        displayName: 'Luma Dream Machine Ray-2',
        modelName,
        configured: env.configured,
        requiresPaidCredits: true,
        freeTierClaimed: false,
        freeQuotaNote: 'Commercial API credits required (~$0.20 per 5s 720p clip / ~$0.04/s).',
        maxClipDurationSeconds: 9,
        supportedResolutions: ['720p', '1080p'],
        supportsCharacterReference: true,
        supportsImageToVideo: true,
        supportsEndKeyframe: true,
        supportsAudio: false,
        availability: state.availability,
        implementationStatus: state.implementationStatus,
        priorityRank: 3,
        missingEnvVars: env.missingEnvVars,
        estimatedCostPerSecondUsd: costPerSec,
        costBasisNote: 'Luma Ray-2 720p clip estimate (~$0.20 per 5s).',
      };
    },
    async submitShot(input, settings) {
      const cap = this.getCapability(settings);
      if (cap.availability === 'disabled_by_config') {
        return {
          ok: false, externalJobId: null, status: 'failed', estimatedCostUsd: null, costKnown: false,
          failureKind: 'disabled_by_config', httpStatus: null,
          error: 'Luma Ray-2 is disabled by configuration.',
        };
      }
      if (cap.availability === 'paid_only_blocked') {
        return {
          ok: false, externalJobId: null, status: 'failed', estimatedCostUsd: null, costKnown: false,
          failureKind: 'paid_approval_required', httpStatus: null,
          error: 'Luma Dream Machine Ray-2 requires paid API credits and explicit administrator approval.',
        };
      }
      const env = resolveEnvKeys(envVars);
      if (!env.configured) {
        return {
          ok: false, externalJobId: null, status: 'failed', estimatedCostUsd: null, costKnown: false,
          failureKind: 'missing_credentials', httpStatus: null,
          error: `Luma API is not configured. Missing ${env.missingEnvVars.join(', ')}.`,
        };
      }

      const durationSec = input.shot.durationSeconds >= 7 ? 9 : 5;
      const payload: Record<string, unknown> = {
        prompt: buildPhotorealisticMotionPrompt(input),
        model: modelName,
        aspect_ratio: input.aspectRatio,
        resolution: input.resolution === '1080p' ? '1080p' : '720p',
        duration: `${durationSec}s`,
      };
      const keyframes: Record<string, unknown> = {};
      if (input.keyframeImageUrl && /^https:\/\//i.test(input.keyframeImageUrl)) {
        keyframes.frame0 = { type: 'image', url: input.keyframeImageUrl };
      }
      if (input.endKeyframeImageUrl && /^https:\/\//i.test(input.endKeyframeImageUrl)) {
        keyframes.frame1 = { type: 'image', url: input.endKeyframeImageUrl };
      }
      if (Object.keys(keyframes).length > 0) {
        payload.keyframes = keyframes;
      }

      const res = await fetchJsonWithTimeout(fetchImpl, `${baseUrl}/generations`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.value}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        return {
          ok: false,
          externalJobId: null,
          status: 'failed',
          estimatedCostUsd: null,
          costKnown: false,
          failureKind: res.status === 0 ? 'timeout_network' : classifyHttpFailure(res.status, res.text),
          httpStatus: res.status || null,
          retryAfterMs: parseRetryAfterMs(res.headers),
          error: res.error ?? 'Luma generation submit failed.',
        };
      }

      const id = typeof res.json?.id === 'string' ? res.json.id.trim() : '';
      if (!id) {
        return {
          ok: false, externalJobId: null, status: 'failed', estimatedCostUsd: null, costKnown: false,
          failureKind: 'invalid_output', httpStatus: res.status,
          error: 'Luma API did not return a generation id.',
        };
      }

      return {
        ok: true,
        externalJobId: id,
        status: 'queued',
        estimatedCostUsd: Number((durationSec * costPerSec).toFixed(4)),
        costKnown: true,
        failureKind: null,
        httpStatus: res.status,
        error: null,
        rawStatus: String(res.json?.state ?? 'queued'),
      };
    },
    async pollShot(externalJobId, settings) {
      if (settings.paidApiCallsEnabled === false) {
        return {
          ok: false, externalJobId, status: 'failed', outputVideoUrl: null, actualCostUsd: null, costKnown: false,
          failureKind: 'paid_approval_required', httpStatus: null,
          error: 'Paid API calls disabled.',
        };
      }
      const env = resolveEnvKeys(envVars);
      if (!env.configured) {
        return {
          ok: false, externalJobId, status: 'failed', outputVideoUrl: null, actualCostUsd: null, costKnown: false,
          failureKind: 'missing_credentials', httpStatus: null,
          error: 'Missing LUMA_API_KEY.',
        };
      }
      const res = await fetchJsonWithTimeout(fetchImpl, `${baseUrl}/generations/${encodeURIComponent(externalJobId)}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${env.value}`,
        },
      });
      if (!res.ok) {
        return {
          ok: false,
          externalJobId,
          status: 'failed',
          outputVideoUrl: null,
          actualCostUsd: null,
          costKnown: false,
          failureKind: res.status === 0 ? 'timeout_network' : classifyHttpFailure(res.status, res.text),
          httpStatus: res.status || null,
          retryAfterMs: parseRetryAfterMs(res.headers),
          error: res.error ?? 'Luma poll failed.',
        };
      }

      const rawState = String(res.json?.state ?? '').toLowerCase();
      if (rawState === 'completed') {
        const assets = (res.json?.assets ?? {}) as { video?: string };
        const videoUrl = typeof assets.video === 'string' ? assets.video : null;
        if (!videoUrl) {
          return {
            ok: false, externalJobId, status: 'failed', outputVideoUrl: null, actualCostUsd: null, costKnown: false,
            failureKind: 'invalid_output', httpStatus: res.status,
            error: 'Luma generation completed without assets.video URL.', rawStatus: rawState,
          };
        }
        return {
          ok: true,
          externalJobId,
          status: 'completed',
          progressPercent: 100,
          outputVideoUrl: videoUrl,
          actualCostUsd: null,
          costKnown: false,
          failureKind: null,
          httpStatus: res.status,
          error: null,
          rawStatus: rawState,
        };
      }
      if (rawState === 'failed') {
        const reason = typeof res.json?.failure_reason === 'string' ? res.json.failure_reason : 'Luma generation failed.';
        return {
          ok: false,
          externalJobId,
          status: 'failed',
          outputVideoUrl: null,
          actualCostUsd: null,
          costKnown: false,
          failureKind: 'provider_error',
          httpStatus: res.status,
          error: redactProviderSecrets(reason),
          rawStatus: rawState,
        };
      }
      return {
        ok: true,
        externalJobId,
        status: rawState === 'dreaming' ? 'running' : 'queued',
        progressPercent: null,
        outputVideoUrl: null,
        actualCostUsd: null,
        costKnown: false,
        failureKind: null,
        httpStatus: res.status,
        error: null,
        rawStatus: rawState || 'queued',
      };
    },
    async downloadShot(videoUrl, destPath) {
      return downloadVideoSecurely(fetchImpl, videoUrl, destPath);
    },
    async generateShot(shot, characters, settings) {
      return runSingleShotDirect(this, shot, characters, settings);
    },
  };
}

function createUnsupportedLegacyAdapter(meta: {
  providerId: CinematicProviderId;
  displayName: string;
  modelName: string;
  envVars: string[];
  maxClipDurationSeconds: number;
  freeQuotaNote: string;
}): CinematicProviderAdapter {
  return {
    providerId: meta.providerId,
    getCapability(settings) {
      const env = resolveEnvKeys(meta.envVars);
      const state = evaluateAvailability({
        supported: false,
        disabled: false,
        configured: env.configured,
        requiresPaidCredits: true,
        paidApiCallsEnabled: settings.paidApiCallsEnabled,
      });
      return {
        providerId: meta.providerId,
        displayName: meta.displayName,
        modelName: meta.modelName,
        configured: env.configured,
        requiresPaidCredits: true,
        freeTierClaimed: false,
        freeQuotaNote: meta.freeQuotaNote,
        maxClipDurationSeconds: meta.maxClipDurationSeconds,
        supportedResolutions: ['720p', '1080p'],
        supportsCharacterReference: meta.providerId === 'kling-api',
        supportsImageToVideo: meta.providerId === 'kling-api',
        supportsEndKeyframe: false,
        supportsAudio: false,
        availability: state.availability,
        implementationStatus: state.implementationStatus,
        priorityRank: null,
        missingEnvVars: env.missingEnvVars,
        estimatedCostPerSecondUsd: null,
        costBasisNote: 'Requires enterprise prepaid contract or partner API; not enabled in hybrid dispatcher.',
      };
    },
    async generateShot(_shot, _characters, settings) {
      const cap = this.getCapability(settings);
      if (!settings.paidApiCallsEnabled) {
        return {
          ok: false,
          status: 'blocked_paid_required',
          clipPath: null,
          error: `${meta.displayName} requires paid API credits and explicit administrator approval ("APPROVE PAID SERVICES"). No paid call was executed.`,
        };
      }
      if (!cap.configured) {
        return {
          ok: false,
          status: 'blocked_not_configured',
          clipPath: null,
          error: `${meta.displayName} is unavailable or unconfigured (${cap.missingEnvVars.join(', ')}).`,
        };
      }
      return {
        ok: false,
        status: 'failed',
        clipPath: null,
        error: `${meta.displayName} (${meta.modelName}) is currently unsupported in direct self-serve mode (requires enterprise prepaid package or partner contract).`,
      };
    },
  };
}

async function runSingleShotDirect(
  adapter: CinematicProviderAdapter,
  shot: CinematicShotPlan,
  characters: CinematicCharacterSheet[],
  settings: CinematicProviderSettings,
): Promise<{ ok: boolean; status: CinematicShotPlan['status']; clipPath: string | null; error: string | null }> {
  const cap = adapter.getCapability(settings);
  if (cap.availability === 'paid_only_blocked') {
    return {
      ok: false,
      status: 'blocked_paid_required',
      clipPath: null,
      error: `${cap.displayName} requires paid API credits and explicit administrator approval ("APPROVE PAID SERVICES"). No paid call was executed.`,
    };
  }
  if (cap.availability === 'not_configured' || cap.availability === 'disabled_by_config') {
    return {
      ok: false,
      status: 'blocked_not_configured',
      clipPath: null,
      error:
        cap.availability === 'disabled_by_config'
          ? `${cap.displayName} is disabled by configuration.`
          : `${cap.displayName} is not configured. Missing server env vars: ${cap.missingEnvVars.join(', ')}.`,
    };
  }
  if (!adapter.submitShot || !adapter.pollShot || !adapter.downloadShot) {
    return {
      ok: false,
      status: 'failed',
      clipPath: null,
      error: `${cap.displayName} does not support automated submit/poll execution.`,
    };
  }

  const submitted = await adapter.submitShot(
    {
      shot,
      characters,
      aspectRatio: '16:9',
      resolution: '720p',
      keyframeImageUrl: shot.generatedImage?.secureUrl ?? null,
    },
    settings,
  );
  if (!submitted.ok || !submitted.externalJobId) {
    return {
      ok: false,
      status:
        submitted.failureKind === 'paid_approval_required'
          ? 'blocked_paid_required'
          : submitted.failureKind === 'missing_credentials'
            ? 'blocked_not_configured'
            : submitted.failureKind === 'quota_rate_limit'
              ? 'blocked_quota'
              : 'failed',
      clipPath: null,
      error: submitted.error ?? `${cap.displayName} submission failed.`,
    };
  }

  const outPath = path.resolve(process.cwd(), 'data', 'artifacts', `shot_${shot.id}.mp4`);
  for (let i = 0; i < 60; i += 1) {
    await new Promise((r) => setTimeout(r, 3000));
    const poll = await adapter.pollShot(submitted.externalJobId, settings);
    if (!poll.ok) {
      return {
        ok: false,
        status: poll.failureKind === 'quota_rate_limit' ? 'blocked_quota' : 'failed',
        clipPath: null,
        error: poll.error ?? `${cap.displayName} polling failed.`,
      };
    }
    if (poll.status === 'completed') {
      if (poll.outputVideoBase64) {
        const dl = writeBase64VideoFile(poll.outputVideoBase64, outPath);
        return dl.ok && dl.filePath
          ? { ok: true, status: 'generated', clipPath: dl.filePath, error: null }
          : { ok: false, status: 'failed', clipPath: null, error: dl.error };
      }
      if (poll.outputVideoUrl) {
        const dl = await adapter.downloadShot(poll.outputVideoUrl, outPath, settings);
        return dl.ok && dl.filePath
          ? { ok: true, status: 'generated', clipPath: dl.filePath, error: null }
          : { ok: false, status: 'failed', clipPath: null, error: dl.error };
      }
      return { ok: false, status: 'failed', clipPath: null, error: `${cap.displayName} completed with empty output.` };
    }
  }
  return {
    ok: false,
    status: 'failed',
    clipPath: null,
    error: `${cap.displayName} job ${submitted.externalJobId} timed out waiting for completion.`,
  };
}

export function createCinematicProviders(fetchImpl: typeof fetch = fetch): CinematicProviderAdapter[] {
  return [
    createRunwayAdapter(fetchImpl),
    createVeoAdapter('veo-3.1-fast', fetchImpl),
    createLumaAdapter(fetchImpl),
    createVeoAdapter('gemini-omni-1.2-flash', fetchImpl),
    createUnsupportedLegacyAdapter({
      providerId: 'kling-api',
      displayName: 'Kling AI API (Enterprise Only)',
      modelName: 'kling-video',
      envVars: ['KLING_API_KEY'],
      maxClipDurationSeconds: 10,
      freeQuotaNote: 'Requires enterprise prepaid API bundle (~$2,940+ starter package); web trial credits do not apply to API.',
    }),
    createUnsupportedLegacyAdapter({
      providerId: 'pika-api',
      displayName: 'Pika API (Partner Only)',
      modelName: 'pika-v2',
      envVars: ['PIKA_API_KEY'],
      maxClipDurationSeconds: 5,
      freeQuotaNote: 'No self-serve public API; partner contract required.',
    }),
  ];
}

export const CINEMATIC_PROVIDERS: CinematicProviderAdapter[] = createCinematicProviders();

export function getCinematicProvider(
  providerId: CinematicProviderId,
  fetchImpl?: typeof fetch,
): CinematicProviderAdapter | undefined {
  const list = fetchImpl ? createCinematicProviders(fetchImpl) : CINEMATIC_PROVIDERS;
  return list.find((p) => p.providerId === providerId);
}

export function listCinematicCapabilities(settings: {
  paidApiCallsEnabled: boolean;
  freeFirstOnly: boolean;
}): CinematicCapabilityReport[] {
  const priority = getCinematicProviderPriorityOrder();
  return CINEMATIC_PROVIDERS.map((p) => {
    const cap = p.getCapability(settings);
    const rank = priority.indexOf(p.providerId);
    return {
      ...cap,
      priorityRank: rank >= 0 ? rank + 1 : cap.priorityRank ?? null,
    };
  });
}
