import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { resolveGeminiFallbackModel, runFreeTierChain } from '../fallback/freeTierChain.ts';
import { getCinematicProvider } from './providers.ts';
import {
  DEFAULT_CINEMATIC_LANGUAGE,
  buildScriptLanguageInstruction,
  normalizeVoiceLanguage,
  type SupportedVoiceLanguage,
} from '../voiceLanguage.ts';
import type {
  CinematicCharacterSheet,
  CinematicProjectManifest,
  CinematicProviderId,
  CinematicShotPlan,
} from './types.ts';

function normalizeGeminiKey(raw?: string): string {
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

function redactKey(message: string, apiKey: string): string {
  let out = message;
  if (apiKey && apiKey.length >= 8) {
    out = out.split(apiKey).join('[REDACTED]');
  }
  return out.replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, '[REDACTED]');
}

let cachedAiKey = normalizeGeminiKey(process.env.GEMINI_API_KEY);
// Shared server-side Gemini client for free-tier-eligible cinematic shot planning (text only).
let ai = new GoogleGenAI({
  apiKey: cachedAiKey || undefined,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

function getAiClient(): GoogleGenAI {
  const currentKey = normalizeGeminiKey(process.env.GEMINI_API_KEY);
  if (currentKey !== cachedAiKey) {
    cachedAiKey = currentKey;
    ai = new GoogleGenAI({
      apiKey: currentKey || undefined,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return ai;
}

const CINEMATIC_PLAN_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    logline: { type: 'string' },
    lightingBible: { type: 'string' },
    colorPalette: { type: 'string' },
    characters: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          wardrobe: { type: 'string' },
          appearanceAnchor: { type: 'string' },
          lightingStyle: { type: 'string' },
          voiceId: { type: 'string' },
        },
        required: ['id', 'name', 'wardrobe', 'appearanceAnchor', 'lightingStyle', 'voiceId'],
      },
    },
    shots: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          durationSeconds: { type: 'number' },
          location: { type: 'string' },
          cameraLens: { type: 'string' },
          cameraMovement: { type: 'string' },
          lighting: { type: 'string' },
          subjectAction: { type: 'string' },
          characterIds: { type: 'array', items: { type: 'string' } },
          visualPrompt: { type: 'string' },
          negativePrompt: { type: 'string' },
          dialogueText: { type: 'string' },
          speakerId: { type: 'string' },
        },
        required: ['durationSeconds', 'location', 'cameraLens', 'cameraMovement', 'lighting', 'subjectAction', 'visualPrompt'],
      },
    },
  },
  required: ['title', 'logline', 'characters', 'shots'],
};

/**
 * Plans a separate photorealistic live-action-style cinematic video project (text shot list +
 * character continuity sheets + lighting bible). Strictly separated from the 2D Synfig pipeline
 * and never triggers paid video generation calls without explicit admin approval.
 */
export async function planCinematicProject(input: {
  prompt: string;
  providerId?: CinematicProviderId;
  aspectRatio?: '16:9' | '9:16';
  language?: SupportedVoiceLanguage;
  targetDurationSeconds?: number;
  settings: { paidApiCallsEnabled: boolean; freeFirstOnly: boolean };
}): Promise<CinematicProjectManifest> {
  const apiKey = normalizeGeminiKey(process.env.GEMINI_API_KEY);
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }

  const providerId: CinematicProviderId = input.providerId ?? 'runway-api';
  const provider = getCinematicProvider(providerId);
  if (!provider) {
    throw new Error(`Unknown cinematic provider: ${providerId}`);
  }
  const capability = provider.getCapability(input.settings);
  const targetSec = Math.max(5, Math.min(180, Math.round(input.targetDurationSeconds ?? 30)));
  const maxShotSec = capability.maxClipDurationSeconds;
  const shotCount = Math.max(1, Math.min(20, Math.ceil(targetSec / Math.max(3, maxShotSec))));
  const language = normalizeVoiceLanguage(
    input.language ?? DEFAULT_CINEMATIC_LANGUAGE,
    'realistic_cinematic',
  );
  const languageInstruction = buildScriptLanguageInstruction(language, 'realistic_cinematic');

  const primaryModel = 'gemini-helium';
  const secondaryModel = resolveGeminiFallbackModel();
  const sysInstr = [
    'You are a live-action cinematographer and continuity supervisor planning a photorealistic video sequence (NOT cartoon, NOT anime, NOT 3D animation, NOT Blender).',
    'Return structured JSON with a film-wide lightingBible, colorPalette, realistic human character continuity anchors (exact wardrobe, age, hair, distinctive traits, lighting), camera lens specifications (e.g., 35mm, 50mm anamorphic), natural camera movement, and concise shot prompts.',
    languageInstruction,
    `Keep every shot durationSeconds <= ${maxShotSec} to respect provider clip limits.`,
  ].join(' ');
  const userInput = [
    `Concept: ${input.prompt.trim().slice(0, 1200)}`,
    `Selected voice & dialogue language: ${language === 'en-US' ? 'English (en-US)' : 'Bangla (bn-BD / বাংলা)'}`,
    `Aspect ratio: ${input.aspectRatio ?? '16:9'}`,
    `Target duration: ${targetSec}s across ~${shotCount} shots.`,
  ].join('\n');

  const parseAndValidate = (outputText: string | undefined): Record<string, unknown> => {
    const text = outputText?.trim();
    if (!text) {
      throw new Error('Cinematic planner returned an empty response.');
    }
    const obj = JSON.parse(text) as unknown;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      throw new Error('Cinematic planner returned malformed JSON object.');
    }
    return obj as Record<string, unknown>;
  };

  const chainRes = await runFreeTierChain<Record<string, unknown>>({
    job: 'story_script',
    candidates: [
      {
        id: 'gemini-primary',
        label: `Primary Gemini (${primaryModel})`,
        provider: 'google-gemini-api',
        model: primaryModel,
        requiresPaidCredits: false,
        quotaCategory: 'gemini_planning',
        available: Boolean(apiKey),
        unavailableReason: apiKey ? undefined : 'GEMINI_API_KEY not configured.',
        execute: async () => {
          const resp = await getAiClient().interactions.create({
            model: primaryModel,
            system_instruction: sysInstr,
            input: userInput,
            response_format: { type: 'text', mime_type: 'application/json', schema: CINEMATIC_PLAN_SCHEMA },
            store: false,
          });
          return parseAndValidate(resp.output_text);
        },
      },
      ...(secondaryModel
        ? [
            {
              id: 'gemini-secondary',
              label: `Secondary Gemini (${secondaryModel})`,
              provider: 'google-gemini-api',
              model: secondaryModel,
              requiresPaidCredits: false,
              quotaCategory: 'gemini_planning' as const,
              available: Boolean(apiKey),
              unavailableReason: apiKey ? undefined : 'GEMINI_API_KEY not configured.',
              execute: async () => {
                const resp = await getAiClient().interactions.create({
                  model: secondaryModel,
                  system_instruction: sysInstr,
                  input: userInput,
                  response_format: { type: 'text', mime_type: 'application/json', schema: CINEMATIC_PLAN_SCHEMA },
                  store: false,
                });
                return parseAndValidate(resp.output_text);
              },
            },
          ]
        : []),
    ],
    enforceQuota: true,
  });

  if (!chainRes.ok || !chainRes.value) {
    throw new Error(redactKey(chainRes.error ?? 'Cinematic planner failed across all free models.', apiKey));
  }

  const parsed = chainRes.value;
  const lightingBible = String(parsed.lightingBible ?? '').trim().slice(0, 260) || null;
  const colorPalette = String(parsed.colorPalette ?? '').trim().slice(0, 180) || null;
  const rawChars = Array.isArray(parsed.characters) ? parsed.characters : [];
  const validVoices = ['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr'] as const;

  const characters: CinematicCharacterSheet[] = rawChars.slice(0, 6).map((c, idx) => {
    const o = (c ?? {}) as Record<string, unknown>;
    const v = String(o.voiceId ?? 'Kore');
    return {
      id: String(o.id ?? `lead_${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || `lead_${idx + 1}`,
      name: String(o.name ?? `Actor ${idx + 1}`).slice(0, 60),
      wardrobe: String(o.wardrobe ?? '').slice(0, 240),
      appearanceAnchor: String(o.appearanceAnchor ?? '').slice(0, 300),
      lightingStyle: String(o.lightingStyle ?? 'Natural cinematic key light').slice(0, 140),
      voiceId: (validVoices as readonly string[]).includes(v) ? (v as CinematicCharacterSheet['voiceId']) : validVoices[idx % validVoices.length],
    };
  });

  const blockedReason =
    capability.availability === 'paid_only_blocked'
      ? `Video generation blocked: ${capability.displayName} requires paid API credits and administrator approval.`
      : capability.availability === 'not_configured'
        ? `Video generation blocked: missing server env vars (${capability.missingEnvVars.join(', ')}).`
        : capability.availability === 'disabled_by_config'
          ? `Video generation disabled by configuration for ${capability.displayName}.`
          : null;

  const shotStatus: CinematicShotPlan['status'] =
    capability.availability === 'paid_only_blocked' || capability.availability === 'disabled_by_config'
      ? 'blocked_paid_required'
      : capability.availability === 'not_configured'
        ? 'blocked_not_configured'
        : 'planned';

  const validCharIds = new Set(characters.map((c) => c.id));
  const charById = new Map(characters.map((c) => [c.id, c]));
  const rawShots = Array.isArray(parsed.shots) ? parsed.shots : [];
  const continuityTail = [
    lightingBible ? `Lighting: ${lightingBible}` : '',
    colorPalette ? `Color palette: ${colorPalette}` : '',
  ].filter(Boolean).join('; ');

  const shots: CinematicShotPlan[] = rawShots.slice(0, 24).map((s, idx) => {
    const o = (s ?? {}) as Record<string, unknown>;
    const rawIds = Array.isArray(o.characterIds) ? o.characterIds.map(String) : [];
    const validatedCharIds = rawIds.filter((id) => validCharIds.has(id)).slice(0, 4);
    const basePrompt = String(o.visualPrompt ?? '').slice(0, 600);
    const identityAnchors = validatedCharIds
      .map((id) => charById.get(id))
      .filter((c): c is CinematicCharacterSheet => Boolean(c))
      .map((c) => `${c.name} (${c.appearanceAnchor}; wearing ${c.wardrobe})`)
      .join(' | ');
    const anchorParts = [
      identityAnchors && !basePrompt.includes(identityAnchors.slice(0, 24))
        ? `Identity continuity: ${identityAnchors}`
        : '',
      continuityTail ? continuityTail : '',
    ].filter(Boolean);
    const enrichedPrompt = anchorParts.length > 0
      ? `${basePrompt} [${anchorParts.join(' | ')}]`.slice(0, 950)
      : basePrompt;
    return {
      id: `shot_${String(idx + 1).padStart(2, '0')}`,
      index: idx + 1,
      durationSeconds: Math.max(2, Math.min(maxShotSec, Number(o.durationSeconds ?? 5) || 5)),
      location: String(o.location ?? '').slice(0, 140),
      cameraLens: String(o.cameraLens ?? '35mm').slice(0, 60),
      cameraMovement: String(o.cameraMovement ?? 'Slow dolly in').slice(0, 100),
      lighting: String(o.lighting ?? (lightingBible || 'Soft natural golden hour')).slice(0, 140),
      subjectAction: String(o.subjectAction ?? '').slice(0, 220),
      characterIds: validatedCharIds,
      visualPrompt: enrichedPrompt,
      negativePrompt: String(o.negativePrompt ?? 'cartoon, anime, 3d render, blender, cgi plastic skin, watermark, distorted hands').slice(0, 260),
      dialogueText: String(o.dialogueText ?? '').slice(0, 300),
      speakerId: o.speakerId && validCharIds.has(String(o.speakerId)) ? String(o.speakerId).slice(0, 32) : null,
      status: shotStatus,
      outputClipPath: null,
      generatedImage: null,
      errorMessage: blockedReason,
      costUsd: null,
      costKnown: false,
    };
  });

  const totalDur = shots.reduce((a, s) => a + s.durationSeconds, 0);
  const estimatedTotalCostUsd =
    capability.estimatedCostPerSecondUsd !== null
      ? Number((totalDur * capability.estimatedCostPerSecondUsd).toFixed(4))
      : null;

  return {
    schemaVersion: 1,
    id: `cin_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    pipeline: 'realistic_cinematic',
    title: String(parsed.title ?? 'Untitled Cinematic Sequence').slice(0, 120),
    logline: String(parsed.logline ?? '').slice(0, 500),
    aspectRatio: input.aspectRatio === '9:16' ? '9:16' : '16:9',
    language,
    targetDurationSeconds: targetSec,
    providerId,
    lightingBible,
    colorPalette,
    selectedPlannerModel: chainRes.selectedModel,
    characters,
    shots,
    estimatedTotalCostUsd,
    blockedReason,
    createdAt: new Date().toISOString(),
  };
}
