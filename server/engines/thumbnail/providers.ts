import { GoogleGenAI } from '@google/genai';
import type { ThumbnailConcept, ThumbnailProviderAdapter } from './types.ts';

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

export class ImagenThumbnailAdapter implements ThumbnailProviderAdapter {
  readonly providerId = 'google-imagen-3';

  async generateThumbnail(params: {
    concept: ThumbnailConcept;
    aspectRatio?: '16:9';
    settings: { paidApiCallsEnabled: boolean };
  }): Promise<{ ok: boolean; imageUrl: string | null; error: string | null }> {
    const apiKey = normalizeGeminiKey(process.env.GEMINI_API_KEY);
    if (!apiKey) {
      return { ok: false, imageUrl: null, error: 'GEMINI_API_KEY is not configured for image generation.' };
    }
    if (!params.settings.paidApiCallsEnabled) {
      return {
        ok: false,
        imageUrl: null,
        error: 'Imagen 3 image generation requires paid API credits and explicit administrator approval in Settings.',
      };
    }

    try {
      const ai = new GoogleGenAI({ apiKey, httpOptions: { headers: { 'User-Agent': 'aistudio-build' } } });
      const response = await ai.models.generateImages({
        model: 'imagen-3.0-generate-002',
        prompt: params.concept.imagePrompt,
        config: {
          numberOfImages: 1,
          outputMimeType: 'image/jpeg',
          aspectRatio: params.aspectRatio ?? '16:9',
        },
      });

      const generated = response.generatedImages?.[0];
      if (!generated?.image?.imageBytes) {
        return { ok: false, imageUrl: null, error: 'Imagen 3 did not return image bytes.' };
      }

      const base64 = Buffer.from(generated.image.imageBytes, 'base64').toString('base64');
      const dataUrl = `data:image/jpeg;base64,${base64}`;
      return { ok: true, imageUrl: dataUrl, error: null };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, imageUrl: null, error: `Imagen 3 image generation failed: ${msg.slice(0, 300)}` };
    }
  }
}

export const defaultImagenAdapter = new ImagenThumbnailAdapter();
