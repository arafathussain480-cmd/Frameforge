import { GoogleGenAI } from '@google/genai';
import type { ThumbnailConcept } from './types.ts';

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

export async function planThumbnailConcept(params: {
  title: string;
  prompt: string;
  synopsis?: string;
}): Promise<ThumbnailConcept> {
  const apiKey = normalizeGeminiKey(process.env.GEMINI_API_KEY);
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }

  const interaction = await getAiClient().interactions.create({
    model: 'gemini-helium',
    system_instruction: [
      'You are a professional YouTube and media creator director specializing in high-clickthrough photorealistic cinematic thumbnails.',
      'Analyze the episode title and story prompt to design a 16:9 thumbnail concept with strong focal subject separation, high-contrast cinematic lighting, emotional facial direction, bold headline text, and SEO metadata.',
      'Return valid JSON matching the requested schema.',
    ].join(' '),
    input: [
      `Production Title: ${params.title}`,
      `Prompt / Concept: ${params.prompt}`,
      params.synopsis ? `Synopsis: ${params.synopsis}` : '',
    ].join('\n'),
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: THUMBNAIL_CONCEPT_SCHEMA,
    },
    store: false,
  });

  const text = interaction.output_text?.trim();
  if (!text) {
    throw new Error('Gemini Thumbnail Director returned an empty response.');
  }

  const parsed = JSON.parse(text) as Record<string, unknown>;
  return {
    title: String(parsed.title ?? params.title).slice(0, 120),
    headline: String(parsed.headline ?? 'Watch Now').slice(0, 50),
    subjectAndComposition: String(parsed.subjectAndComposition ?? '').slice(0, 300),
    facialExpressionAndEmotion: String(parsed.facialExpressionAndEmotion ?? '').slice(0, 200),
    lightingAndEnvironment: String(parsed.lightingAndEnvironment ?? '').slice(0, 250),
    imagePrompt: String(parsed.imagePrompt ?? 'Photorealistic cinematic 16:9 movie scene').slice(0, 800),
    seoTitle: String(parsed.seoTitle ?? params.title).slice(0, 100),
    seoDescription: String(parsed.seoDescription ?? params.prompt).slice(0, 300),
    keywords: Array.isArray(parsed.keywords) ? parsed.keywords.map(String).slice(0, 15) : ['FrameForge', 'Cinematic'],
  };
}
