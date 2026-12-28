import { GoogleGenAI } from '@google/genai';
import { resolveGeminiFallbackModel, runFreeTierChain } from '../fallback/freeTierChain.ts';
import {
  callOpenRouterChatJson,
  normalizeOpenRouterKey,
  parseAndValidateJsonObject,
  redactOpenRouterSecrets,
  resolveOpenRouterModelChain,
} from '../fallback/openRouterClient.ts';
import type { ThumbnailConcept, ThumbnailStyle } from './types.ts';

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

let cachedAiKey = normalizeGeminiKey(process.env.GEMINI_API_KEY);
let ai = new GoogleGenAI({
  apiKey: cachedAiKey || undefined,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

function getAiClient(): GoogleGenAI {
  const currentKey = normalizeGeminiKey(process.env.GEMINI_API_KEY);
  if (currentKey !== cachedAiKey) {
    cachedAiKey = currentKey;
    ai = new GoogleGenAI({
      apiKey: currentKey || undefined,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return ai;
}

const THUMBNAIL_CONCEPT_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    headline: { type: 'string' },
    subjectAndComposition: { type: 'string' },
    facialExpressionAndEmotion: { type: 'string' },
    lightingAndEnvironment: { type: 'string' },
    imagePrompt: { type: 'string' },
    seoTitle: { type: 'string' },
    seoDescription: { type: 'string' },
    keywords: { type: 'array', items: { type: 'string' } },
  },
  required: [
    'title',
    'headline',
    'subjectAndComposition',
    'facialExpressionAndEmotion',
    'lightingAndEnvironment',
    'imagePrompt',
    'seoTitle',
    'seoDescription',
    'keywords',
  ],
};

function sanitizeTextFreePrompt(prompt: string, style: ThumbnailStyle): string {
  const base = prompt.trim().slice(0, 1400);
  const stylePrefix =
    style === '2d_cartoon'
      ? 'Clean vibrant 2D animated cartoon illustration, expressive character key art, bold silhouettes, cel-shaded lighting.'
      : 'Photorealistic cinematic 16:9 movie still, natural skin texture, shallow depth of field, high-contrast film lighting.';
  const guardrail =
    'NO text, NO letters, NO words, NO typography, NO captions, NO logos, NO watermarks, NO UI overlays.';
  const hasGuardrail = /\bno text\b/i.test(base);
  const combined = hasGuardrail ? base : `${base}. ${guardrail}`;
  return /photorealistic|2d animated|cartoon/i.test(combined)
    ? combined.slice(0, 1800)
    : `${stylePrefix} ${combined}`.slice(0, 1800);
}

export interface PlanThumbnailOptions {
  enforceQuota?: boolean;
  openRouterFetch?: typeof fetch;
  openRouterApiKey?: string;
  geminiClientOverride?: Pick<GoogleGenAI, 'interactions'>;
  timeoutMs?: number;
}

export async function planThumbnailConcept(
  params: {
    title: string;
    prompt: string;
    synopsis?: string;
    style?: ThumbnailStyle;
    brandLabel?: string;
  },
  options: PlanThumbnailOptions = {},
): Promise<ThumbnailConcept> {
  const apiKey = normalizeGeminiKey(process.env.GEMINI_API_KEY);
  const openRouterKey = normalizeOpenRouterKey(options.openRouterApiKey ?? process.env.OPENROUTER_API_KEY);
  const hasGemini = Boolean(apiKey || options.geminiClientOverride);
  const hasOpenRouter = Boolean(openRouterKey);

  if (!hasGemini && !hasOpenRouter) {
    throw new Error('Neither GEMINI_API_KEY nor OPENROUTER_API_KEY is configured on the server.');
  }

  const style: ThumbnailStyle = params.style === '2d_cartoon' ? '2d_cartoon' : 'realistic_cinematic';
  const styleInstruction =
    style === '2d_cartoon'
      ? 'You are a professional YouTube animation director specializing in vibrant, expressive 2D cartoon thumbnails with bold silhouettes, crisp cel shading, and clear visual storytelling.'
      : 'You are a professional YouTube and film creative director specializing in high-clickthrough photorealistic cinematic thumbnails with strong focal subject separation and high-contrast cinematic lighting.';

  const primaryModel = 'gemini-helium';
  const secondaryModel = resolveGeminiFallbackModel();
  const openRouterModels = resolveOpenRouterModelChain();
  const sysInstr = [
    styleInstruction,
    'Analyze the episode title and story prompt to design a 16:9 thumbnail concept with clear focal subject separation, negative space on one side for a headline overlay, expressive emotional direction, a punchy short headline, and SEO metadata.',
    'CRITICAL: The imagePrompt must describe ONLY the clean visual background artwork and subjects. It MUST contain NO text, NO letters, NO words, NO typography, NO logos, and NO watermarks because headline text and branding are composited separately by FrameForge.',
    'Return valid JSON matching the requested schema.',
  ].join(' ');
  const userInput = [
    `Style Mode: ${style}`,
    `Production Title: ${params.title}`,
    `Prompt / Concept: ${params.prompt}`,
    params.synopsis ? `Synopsis: ${params.synopsis}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const validateConceptObject = (parsed: Record<string, unknown>): ThumbnailConcept => {
    const rawTitle = String(parsed.title ?? '').trim();
    const rawHeadline = String(parsed.headline ?? '').trim();
    if (!rawTitle && !rawHeadline) {
      throw new Error('missing required title/headline fields.');
    }
    const rawImagePrompt = String(
      parsed.imagePrompt ??
        (style === '2d_cartoon'
          ? 'Vibrant 2D cartoon 16:9 key art scene with expressive hero on the right and clean background gradient on the left'
          : 'Photorealistic cinematic 16:9 movie scene with dramatic rim lighting and clean negative space on the left'),
    );
    return {
      title: String(parsed.title ?? params.title).slice(0, 120),
      headline: String(parsed.headline ?? 'Watch Now').slice(0, 50),
      subjectAndComposition: String(parsed.subjectAndComposition ?? '').slice(0, 300),
      facialExpressionAndEmotion: String(parsed.facialExpressionAndEmotion ?? '').slice(0, 200),
      lightingAndEnvironment: String(parsed.lightingAndEnvironment ?? '').slice(0, 250),
      imagePrompt: sanitizeTextFreePrompt(rawImagePrompt, style),
      seoTitle: String(parsed.seoTitle ?? params.title).slice(0, 100),
      seoDescription: String(parsed.seoDescription ?? params.prompt).slice(0, 300),
      keywords: Array.isArray(parsed.keywords)
        ? parsed.keywords.map(String).slice(0, 15)
        : style === '2d_cartoon'
          ? ['FrameForge', '2D Animation']
          : ['FrameForge', 'Cinematic'],
      style,
      brandLabel: (params.brandLabel ?? 'FRAMEFORGE').trim().slice(0, 32) || 'FRAMEFORGE',
    };
  };

  const client = options.geminiClientOverride ?? getAiClient();
  const geminiCandidates = [
    {
      id: 'gemini-primary',
      label: `Primary Gemini (${primaryModel})`,
      provider: 'google-gemini-api',
      model: primaryModel,
      requiresPaidCredits: false,
      quotaCategory: 'gemini_planning' as const,
      available: hasGemini,
      unavailableReason: hasGemini ? undefined : 'GEMINI_API_KEY not configured.',
      execute: async (): Promise<ThumbnailConcept> => {
        const resp = await client.interactions.create({
          model: primaryModel,
          system_instruction: sysInstr,
          input: userInput,
          response_format: { type: 'text', mime_type: 'application/json', schema: THUMBNAIL_CONCEPT_SCHEMA },
          store: false,
        });
        return parseAndValidateJsonObject(resp.output_text, `Gemini (${primaryModel})`, validateConceptObject);
      },
    },
    ...(secondaryModel && secondaryModel !== primaryModel
      ? [
          {
            id: 'gemini-secondary',
            label: `Secondary Gemini (${secondaryModel})`,
            provider: 'google-gemini-api',
            model: secondaryModel,
            requiresPaidCredits: false,
            quotaCategory: 'gemini_planning' as const,
            available: hasGemini,
            unavailableReason: hasGemini ? undefined : 'GEMINI_API_KEY not configured.',
            execute: async (): Promise<ThumbnailConcept> => {
              const resp = await client.interactions.create({
                model: secondaryModel,
                system_instruction: sysInstr,
                input: userInput,
                response_format: { type: 'text', mime_type: 'application/json', schema: THUMBNAIL_CONCEPT_SCHEMA },
                store: false,
              });
              return parseAndValidateJsonObject(resp.output_text, `Gemini (${secondaryModel})`, validateConceptObject);
            },
          },
        ]
      : []),
  ];

  const openRouterCandidates = openRouterModels.map((modelId, idx) => ({
    id: `openrouter-${idx + 1}`,
    label: `OpenRouter Free (${modelId})`,
    provider: 'openrouter-free',
    model: modelId,
    requiresPaidCredits: false,
    quotaCategory: 'openrouter_planning' as const,
    available: hasOpenRouter,
    unavailableReason: hasOpenRouter ? undefined : 'OPENROUTER_API_KEY not configured.',
    execute: async (): Promise<ThumbnailConcept> => {
      const res = await callOpenRouterChatJson<ThumbnailConcept>({
        model: modelId,
        systemInstruction: sysInstr,
        userPrompt: userInput,
        schemaHint: THUMBNAIL_CONCEPT_SCHEMA,
        label: `OpenRouter (${modelId})`,
        apiKey: openRouterKey,
        timeoutMs: options.timeoutMs,
        fetchImpl: options.openRouterFetch,
        validator: validateConceptObject,
      });
      return res.value;
    },
  }));

  const chainRes = await runFreeTierChain<ThumbnailConcept>({
    job: 'thumbnail_direction',
    candidates: [...geminiCandidates, ...openRouterCandidates],
    enforceQuota: options.enforceQuota !== false,
  });

  if (!chainRes.ok || !chainRes.value) {
    throw new Error(
      redactOpenRouterSecrets(
        chainRes.error ?? 'Thumbnail Director failed across all free models.',
        openRouterKey || apiKey,
      ),
    );
  }

  return chainRes.value;
}
