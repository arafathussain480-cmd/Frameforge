import { GoogleGenAI } from '@google/genai';
import { inspectWavBuffer, synthesizeDialogueLine, type WavQualityMetrics } from './cartoon2d/audioEngine.ts';

export function normalizeGeminiApiKey(raw?: string): string {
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

export function redactGeminiSecrets(message: string): string {
  const key = normalizeGeminiApiKey(process.env.GEMINI_API_KEY);
  let out = message;
  if (key && key.length >= 8) {
    out = out.split(key).join('[REDACTED]');
  }
  return out.replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, '[REDACTED]');
}

export type GeminiErrorCategory =
  | 'missing_credentials'
  | 'invalid_or_denied_key'
  | 'quota_or_rate_limit'
  | 'model_or_endpoint_not_found'
  | 'upstream_error';

export function classifyGeminiApiError(err: unknown): {
  category: GeminiErrorCategory;
  httpStatus: number | null;
  message: string;
} {
  const rawMsg = err instanceof Error ? err.message : String(err);
  const safeMsg = redactGeminiSecrets(rawMsg).slice(0, 400);
  const statusMatch = /\b(400|401|403|404|429|500|502|503|504)\b/.exec(safeMsg);
  const explicitStatus =
    err && typeof err === 'object' && 'status' in err && typeof (err as { status?: unknown }).status === 'number'
      ? (err as { status: number }).status
      : statusMatch
        ? Number(statusMatch[1])
        : null;

  if (/\b(429)\b|RESOURCE_EXHAUSTED|quota|rate limit/i.test(safeMsg) || explicitStatus === 429) {
    return { category: 'quota_or_rate_limit', httpStatus: explicitStatus ?? 429, message: safeMsg };
  }
  if (
    /\b(401|403)\b|API_KEY_INVALID|PERMISSION_DENIED|unauthorized|forbidden/i.test(safeMsg) ||
    explicitStatus === 400 ||
    explicitStatus === 401 ||
    explicitStatus === 403
  ) {
    return { category: 'invalid_or_denied_key', httpStatus: explicitStatus, message: safeMsg };
  }
  if (/\b(404)\b|NOT_FOUND|not found/i.test(safeMsg) || explicitStatus === 404) {
    return { category: 'model_or_endpoint_not_found', httpStatus: 404, message: safeMsg };
  }
  return { category: 'upstream_error', httpStatus: explicitStatus, message: safeMsg };
}

export interface GeminiDiagnosticsSummary {
  envVarName: 'GEMINI_API_KEY';
  configured: boolean;
  lengthValid: boolean;
  models: {
    storyGeneration: 'gemini-helium';
    scenePlanning: 'gemini-helium';
    dialogueGeneration: 'gemini-helium';
    cinematicShotPlanning: 'gemini-helium';
    ttsDefault: 'gemini-3.8-flash-lite-tts';
    ttsExpressive: 'gemini-3.8-flash-tts';
    cinematicVideoPaidOnly: 'gemini-omni-1.2-flash';
  };
  apiVersions: {
    textPlanning: 'default (v1beta via @google/genai 2.x)';
    ttsAudio: 'v1beta';
  };
  executionMap: {
    renderBackend: {
      usesGemini: true;
      envVar: 'GEMINI_API_KEY';
      operations: string[];
    };
    githubActions: {
      usesGemini: true;
      secretName: 'GEMINI_API_KEY';
      workflowFile: '.github/workflows/render-2d-episode.yml';
      operations: string[];
    };
    cloudflareWorker: {
      usesGemini: false;
      note: string;
    };
  };
}

export function getGeminiDiagnostics(): GeminiDiagnosticsSummary {
  const key = normalizeGeminiApiKey(process.env.GEMINI_API_KEY);
  return {
    envVarName: 'GEMINI_API_KEY',
    configured: Boolean(key),
    lengthValid: key.length >= 20,
    models: {
      storyGeneration: 'gemini-helium',
      scenePlanning: 'gemini-helium',
      dialogueGeneration: 'gemini-helium',
      cinematicShotPlanning: 'gemini-helium',
      ttsDefault: 'gemini-3.8-flash-lite-tts',
      ttsExpressive: 'gemini-3.8-flash-tts',
      cinematicVideoPaidOnly: 'gemini-omni-1.2-flash',
    },
    apiVersions: {
      textPlanning: 'default (v1beta via @google/genai 2.x)',
      ttsAudio: 'v1beta',
    },
    executionMap: {
      renderBackend: {
        usesGemini: true,
        envVar: 'GEMINI_API_KEY',
        operations: [
          'POST /api/engines/2d/plan (story, scenes, dialogue JSON via gemini-helium)',
          'POST /api/engines/cinematic/plan (shot planning JSON via gemini-helium)',
        ],
      },
      githubActions: {
        usesGemini: true,
        secretName: 'GEMINI_API_KEY',
        workflowFile: '.github/workflows/render-2d-episode.yml',
        operations: [
          'worker/render_episode.sh -> prepareEpisodeAudioAssets() (dialogue WAV synthesis via gemini-3.8-flash-lite-tts with disk caching & retry/backoff)',
        ],
      },
      cloudflareWorker: {
        usesGemini: false,
        note: 'Cloudflare Worker is a stateless GitHub Actions dispatcher and artifact proxy only; it does not call Gemini API.',
      },
    },
  };
}

export interface GeminiSmokeTestResult {
  ok: boolean;
  checkedAt: string;
  diagnostics: GeminiDiagnosticsSummary;
  textTest: {
    attempted: boolean;
    ok: boolean;
    model: 'gemini-helium';
    latencyMs: number | null;
    outputPreview: string | null;
    errorCategory: GeminiErrorCategory | null;
    httpStatus: number | null;
    message: string;
  };
  ttsTest: {
    attempted: boolean;
    ok: boolean;
    model: 'gemini-3.8-flash-lite-tts';
    voiceId: 'Kore';
    latencyMs: number | null;
    bytes: number;
    wavMetrics: WavQualityMetrics | null;
    errorCategory: GeminiErrorCategory | null;
    httpStatus: number | null;
    message: string;
  };
}

export interface GeminiSmokeTestOverrides {
  textCaller?: (apiKey: string) => Promise<{ outputText: string }>;
  ttsCaller?: typeof synthesizeDialogueLine;
}

export async function runGeminiSmokeTest(
  overrides: GeminiSmokeTestOverrides = {},
): Promise<GeminiSmokeTestResult> {
  const checkedAt = new Date().toISOString();
  const diagnostics = getGeminiDiagnostics();
  const apiKey = normalizeGeminiApiKey(process.env.GEMINI_API_KEY);

  if (!diagnostics.configured || !diagnostics.lengthValid) {
    return {
      ok: false,
      checkedAt,
      diagnostics,
      textTest: {
        attempted: false,
        ok: false,
        model: 'gemini-helium',
        latencyMs: null,
        outputPreview: null,
        errorCategory: 'missing_credentials',
        httpStatus: null,
        message: 'GEMINI_API_KEY is missing or malformed on this server.',
      },
      ttsTest: {
        attempted: false,
        ok: false,
        model: 'gemini-3.8-flash-lite-tts',
        voiceId: 'Kore',
        latencyMs: null,
        bytes: 0,
        wavMetrics: null,
        errorCategory: 'missing_credentials',
        httpStatus: null,
        message: 'Skipped because GEMINI_API_KEY is missing or malformed on this server.',
      },
    };
  }

  let textTest: GeminiSmokeTestResult['textTest'];
  const textStart = Date.now();
  try {
    let outputText = '';
    if (overrides.textCaller) {
      const res = await overrides.textCaller(apiKey);
      outputText = (res.outputText ?? '').trim();
    } else {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
      const res = await ai.interactions.create({
        model: 'gemini-helium',
        input: 'Reply with exactly one word: READY',
        store: false,
      });
      outputText = (res.output_text ?? '').trim();
    }
    const ok = Boolean(outputText);
    textTest = {
      attempted: true,
      ok,
      model: 'gemini-helium',
      latencyMs: Date.now() - textStart,
      outputPreview: outputText ? outputText.slice(0, 40) : null,
      errorCategory: ok ? null : 'upstream_error',
      httpStatus: ok ? 200 : null,
      message: ok ? 'Live text interaction succeeded.' : 'Gemini text interaction returned empty output.',
    };
  } catch (err) {
    const classified = classifyGeminiApiError(err);
    textTest = {
      attempted: true,
      ok: false,
      model: 'gemini-helium',
      latencyMs: Date.now() - textStart,
      outputPreview: null,
      errorCategory: classified.category,
      httpStatus: classified.httpStatus,
      message: classified.message,
    };
  }

  let ttsTest: GeminiSmokeTestResult['ttsTest'];
  const ttsStart = Date.now();
  try {
    const ttsFn = overrides.ttsCaller ?? synthesizeDialogueLine;
    const res = await ttsFn(
      {
        id: 'gemini_smoke_1',
        speakerId: 'mira',
        text: 'FrameForge audio check ready.',
        startOffsetSeconds: 0,
        estimatedDurationSeconds: 2.0,
        emotion: 'happy',
      },
      {
        id: 'mira',
        name: 'Mira',
        role: 'lead',
        description: 'Verification character',
        personality: 'Clear',
        voiceId: 'Kore',
        voiceStyle: 'Clear animated narrator',
        heightScale: 1,
        buildScale: 1,
        palette: {
          skinHex: '#F1C7A3',
          hairHex: '#1F2937',
          shirtHex: '#3B82F6',
          pantsHex: '#1E293B',
          accentHex: '#F59E0B',
        },
        rigVersion: 'synfig-rig-v1',
      },
      { expressive: false, maxRetries: 1 },
    );
    const wavMetrics = inspectWavBuffer(res.wavBuffer);
    const validWav = wavMetrics.durationSeconds > 0 && wavMetrics.sampleRate > 0 && res.wavBuffer.length > 44;
    ttsTest = {
      attempted: true,
      ok: validWav,
      model: 'gemini-3.8-flash-lite-tts',
      voiceId: 'Kore',
      latencyMs: Date.now() - ttsStart,
      bytes: res.wavBuffer.length,
      wavMetrics,
      errorCategory: validWav ? null : 'upstream_error',
      httpStatus: validWav ? 200 : null,
      message: validWav
        ? `Synthesized valid WAV (${wavMetrics.durationSeconds}s @ ${wavMetrics.sampleRate} Hz, ${res.wavBuffer.length} bytes).`
        : 'TTS returned invalid or empty WAV audio.',
    };
  } catch (err) {
    const classified = classifyGeminiApiError(err);
    ttsTest = {
      attempted: true,
      ok: false,
      model: 'gemini-3.8-flash-lite-tts',
      voiceId: 'Kore',
      latencyMs: Date.now() - ttsStart,
      bytes: 0,
      wavMetrics: null,
      errorCategory: classified.category,
      httpStatus: classified.httpStatus,
      message: classified.message,
    };
  }

  return {
    ok: textTest.ok && ttsTest.ok,
    checkedAt,
    diagnostics,
    textTest,
    ttsTest,
  };
}
