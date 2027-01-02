import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MediaStorageAdapter } from '../../../storage/types.ts';
import type { queryDb } from '../../../db/client.ts';
import { getPropAssetPath } from '../environments/propLibrary.ts';
import {
  ALL_CHARACTER_EXPRESSIONS,
  ALL_CHARACTER_VIEWS,
  ALL_MOUTH_VISEMES,
  CHARACTER_BODY_PARTS,
  computeCharacterIdentityHash,
  type CharacterBodyPart,
} from '../rigs/rig-v2/characterRigSchema.ts';
import type {
  CharacterDesign,
  CharacterExpression,
  CharacterRigAssetPack,
  CharacterViewAngle,
  EnvironmentPropSpec,
  MouthViseme,
} from '../types.ts';
import { saveCartoonArtworkToLibrary, restoreCartoonArtworkFromLibrary } from './cartoonArtworkLibrary.ts';
import {
  buildCharacterExpressionPrompt,
  buildCharacterPartPrompt,
  buildCharacterViewReferencePrompt,
  buildCharacterVisemePrompt,
  buildFullCharacterReferencePrompt,
  restoreFullCharacterReference,
} from './characterArtworkLibrary.ts';
import { CloudflareLeonardoArtworkProvider, LeonardoArtworkError } from './leonardoArtworkProvider.ts';
import {
  FACIAL_EXPRESSION_LAYERS,
  hasVerifiedLocalManualCharacterPack,
  type FacialExpressionLayer,
} from './manualCharacterPackImporter.ts';
import { hasTransparentPngPixels } from './pngTransparency.ts';
import {
  auditCharacterArtworkProviders,
  type CharacterArtworkProviderAuditReport,
} from './providerCapabilities.ts';
import { SenseNovaArtworkError, SenseNovaArtworkProvider } from './sensenovaArtworkProvider.ts';
import {
  SOGNI_KREA_TURBO_MODEL_ID,
  SogniArtworkError,
  SogniKreaArtworkProvider,
} from './sogniKreaProvider.ts';
import type { ArtworkProviderRegistry } from './providerRegistry.ts';

export type CharacterGenerationSlotCategory =
  | 'full_body_reference'
  | 'view_reference'
  | 'body_part'
  | 'view_body_part'
  | 'expression'
  | 'viseme'
  | 'prop';

export interface CharacterGenerationCapabilities {
  providerId: string;
  modelId: string;
  supportsTextToImage: boolean;
  supportsReferenceConditioning: boolean;
  supportsImageToImage: boolean;
  supportsTransparency: boolean;
  supportsMultiViewConsistency: boolean;
  supportsExpressionConsistency: boolean;
  supportsIdentityConsistency: boolean;
  commercialUseAllowed: boolean;
  zeroCostConfirmed: boolean;
  forbiddenForCartoon?: boolean;
  paidBlocked?: boolean;
}

export type CharacterArtworkPipelineErrorCode =
  | 'missing_capability'
  | 'quota_exhausted'
  | 'billing_required'
  | 'zero_cost_unconfirmed'
  | 'auth_failed'
  | 'invalid_image'
  | 'opaque_image_rejected'
  | 'provider_failed';

export class CharacterArtworkPipelineError extends Error {
  constructor(
    public readonly code: CharacterArtworkPipelineErrorCode,
    message: string,
    public readonly providerId?: string,
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'CharacterArtworkPipelineError';
  }
}

export interface CharacterArtworkProviderAdapter {
  readonly providerId: string;
  readonly modelId: string;
  getCapabilities(): CharacterGenerationCapabilities;
  checkAvailability(): Promise<{ ok: boolean; remainingQuotaUnits?: number | null; reason?: string }>;
  generateFullBodyReference(input: {
    requestId: string;
    character: CharacterDesign;
    prompt: string;
    width: number;
    height: number;
  }): Promise<{
    imageBuffer: Buffer;
    seed?: number | null;
    providerRequestId?: string;
    remoteUrl?: string | null;
  }>;
  generateConditionedAsset(input: {
    requestId: string;
    slot: string;
    category: CharacterGenerationSlotCategory;
    character?: CharacterDesign;
    view?: CharacterViewAngle;
    part?: CharacterBodyPart;
    expression?: CharacterExpression;
    layer?: FacialExpressionLayer;
    viseme?: MouthViseme;
    prop?: EnvironmentPropSpec;
    prompt: string;
    referenceImageBuffer: Buffer;
    referenceImageUrl?: string | null;
    width: number;
    height: number;
  }): Promise<{
    imageBuffer: Buffer;
    seed?: number | null;
    providerRequestId?: string;
    usedReferenceConditioning: boolean;
    remoteUrl?: string | null;
  }>;
}

const FORBIDDEN_OR_PAID_PROVIDERS = ['flux', 'sdxl', 'gemini', 'paid', 'mock-paid', 'fake', 'svg'];

export function buildKittenChotoDesign(overrides: Partial<CharacterDesign> = {}): CharacterDesign {
  return {
    id: 'kitten_choto',
    characterProfileId: 'kitten_choto',
    name: 'Kitten Choto',
    role: 'companion_character',
    description:
      'Small playful cream-and-ginger tabby cartoon kitten character wearing a tiny red collar scarf, expressive amber eyes, standing upright with articulated 2D animation proportions.',
    personality: 'Curious, affectionate, playful',
    voiceId: 'Kore',
    voiceStyle: 'Bright playful young character voice',
    heightScale: 0.72,
    buildScale: 0.85,
    palette: {
      skinHex: '#F7D9A8',
      hairHex: '#D97724',
      shirtHex: '#DC2626',
      pantsHex: '#EA9E57',
      accentHex: '#F59E0B',
    },
    rigVersion: 'synfig-rig-v2',
    preferredView: 'three_quarter',
    appearance: {
      faceShape: 'round',
      hairStyle: 'short_spiky',
      eyeShape: 'wide',
      eyeColorHex: '#B45309',
      eyebrowShape: 'soft_arc',
      clothingStyle: 'tshirt_jeans',
      shoeStyle: 'sneakers',
      shoeColorHex: '#F59E0B',
      accessories: ['scarf'],
      headToBodyRatio: 0.32,
      shoulderWidthRatio: 0.9,
    },
    ...overrides,
  };
}

export class CloudflareLeonardoCharacterAdapter implements CharacterArtworkProviderAdapter {
  public readonly providerId = 'cloudflare-workers-ai';
  public readonly modelId: '@cf/leonardo/phoenix-1.0' | '@cf/leonardo/lucid-origin';
  private readonly provider: CloudflareLeonardoArtworkProvider;

  constructor(
    provider: CloudflareLeonardoArtworkProvider = new CloudflareLeonardoArtworkProvider(),
    modelId: '@cf/leonardo/phoenix-1.0' | '@cf/leonardo/lucid-origin' = '@cf/leonardo/phoenix-1.0',
  ) {
    this.provider = provider;
    this.modelId = modelId;
  }

  public getCapabilities(): CharacterGenerationCapabilities {
    const cfg = this.provider.getConfiguration();
    return {
      providerId: this.providerId,
      modelId: this.modelId,
      supportsTextToImage: true,
      supportsReferenceConditioning: false,
      supportsImageToImage: false,
      supportsTransparency: false,
      supportsMultiViewConsistency: false,
      supportsExpressionConsistency: false,
      supportsIdentityConsistency: false,
      commercialUseAllowed: true,
      zeroCostConfirmed: cfg.zeroCostConfirmed && cfg.enabled && !cfg.paidPlanBlocked,
      forbiddenForCartoon: false,
      paidBlocked: cfg.paidPlanBlocked,
    };
  }

  public async checkAvailability() {
    const cfg = this.provider.getConfiguration();
    if (!cfg.eligibleForLiveGeneration) {
      return {
        ok: false,
        reason: cfg.paidPlanBlocked
          ? 'Paid/overage Cloudflare flags are forbidden under $0 policy.'
          : !cfg.enabled
            ? 'CLOUDFLARE_AI_ENABLE is not true.'
            : !cfg.zeroCostConfirmed
              ? 'CLOUDFLARE_AI_ZERO_COST_CONFIRMED is not true.'
              : `Missing Cloudflare credentials: ${cfg.missingEnvVars.join(', ')}.`,
      };
    }
    return { ok: true };
  }

  public async generateFullBodyReference(): Promise<never> {
    throw new CharacterArtworkPipelineError(
      'missing_capability',
      `Cloudflare Workers AI (${this.modelId}) generates opaque images only without transparent alpha PNG cutouts or reference conditioning; blocked from character-rig generation.`,
      this.providerId,
    );
  }

  public async generateConditionedAsset(): Promise<never> {
    throw new CharacterArtworkPipelineError(
      'missing_capability',
      `Cloudflare Workers AI (${this.modelId}) does not support reference-image conditioning or transparent PNG alpha output.`,
      this.providerId,
    );
  }

  public unwrapProviderError(err: unknown): CharacterArtworkPipelineError {
    if (err instanceof LeonardoArtworkError) {
      const codeMap: Record<LeonardoArtworkError['code'], CharacterArtworkPipelineErrorCode> = {
        not_configured: 'auth_failed',
        disabled_by_policy: 'zero_cost_unconfirmed',
        zero_cost_unconfirmed: 'zero_cost_unconfirmed',
        invalid_request: 'provider_failed',
        auth_failed: 'auth_failed',
        billing_required: 'billing_required',
        quota_exhausted: 'quota_exhausted',
        provider_failed: 'provider_failed',
        timeout: 'provider_failed',
        invalid_response: 'provider_failed',
        invalid_image: 'invalid_image',
      };
      return new CharacterArtworkPipelineError(codeMap[err.code], err.message, this.providerId, err.httpStatus);
    }
    return new CharacterArtworkPipelineError(
      'provider_failed',
      err instanceof Error ? err.message : String(err),
      this.providerId,
    );
  }
}

export class SenseNovaCharacterAdapter implements CharacterArtworkProviderAdapter {
  public readonly providerId = 'sensenova';
  public readonly modelId: string;
  private readonly provider: SenseNovaArtworkProvider;

  constructor(provider: SenseNovaArtworkProvider = new SenseNovaArtworkProvider()) {
    this.provider = provider;
    this.modelId = provider.getConfiguration().modelId;
  }

  public getCapabilities(): CharacterGenerationCapabilities {
    const cfg = this.provider.getConfiguration();
    return {
      providerId: this.providerId,
      modelId: cfg.modelId,
      supportsTextToImage: true,
      supportsReferenceConditioning: false,
      supportsImageToImage: false,
      supportsTransparency: false,
      supportsMultiViewConsistency: false,
      supportsExpressionConsistency: false,
      supportsIdentityConsistency: false,
      commercialUseAllowed: false,
      zeroCostConfirmed: cfg.zeroCostConfirmed && cfg.enabled,
      forbiddenForCartoon: false,
      paidBlocked: false,
    };
  }

  public async checkAvailability() {
    const cfg = this.provider.getConfiguration();
    if (!cfg.eligibleForLiveGeneration) {
      return {
        ok: false,
        reason: cfg.configError ?? `Missing SenseNova config/flags: ${cfg.missingEnvVars.join(', ')}.`,
      };
    }
    try {
      const list = await this.provider.listModels();
      if (!list.targetModelListed) {
        return {
          ok: false,
          reason: `Model "${list.targetModelId}" is not listed on SenseNova GET /models (${list.region}).`,
        };
      }
      return { ok: true };
    } catch (err) {
      if (err instanceof SenseNovaArtworkError) {
        return { ok: false, reason: err.message };
      }
      return { ok: false, reason: err instanceof Error ? err.message : String(err) };
    }
  }

  public async generateFullBodyReference(): Promise<never> {
    throw new CharacterArtworkPipelineError(
      'missing_capability',
      `SenseNova (${this.modelId}) has unverified /images/edits reference conditioning and does not output native transparent RGBA PNG cutouts.`,
      this.providerId,
    );
  }

  public async generateConditionedAsset(): Promise<never> {
    throw new CharacterArtworkPipelineError(
      'missing_capability',
      `SenseNova (${this.modelId}) does not have verified reference-conditioned transparent PNG generation enabled.`,
      this.providerId,
    );
  }
}

export class SogniKreaCharacterAdapter implements CharacterArtworkProviderAdapter {
  public readonly providerId = 'sogni-krea-2-turbo';
  public readonly modelId = SOGNI_KREA_TURBO_MODEL_ID;
  private readonly provider: SogniKreaArtworkProvider;

  constructor(provider: SogniKreaArtworkProvider = new SogniKreaArtworkProvider()) {
    this.provider = provider;
  }

  public getCapabilities(): CharacterGenerationCapabilities {
    const cfg = this.provider.getConfiguration();
    return {
      providerId: this.providerId,
      modelId: this.modelId,
      supportsTextToImage: true,
      supportsReferenceConditioning: true,
      supportsImageToImage: true,
      supportsTransparency: false,
      supportsMultiViewConsistency: false,
      supportsExpressionConsistency: false,
      supportsIdentityConsistency: false,
      commercialUseAllowed: true,
      zeroCostConfirmed: cfg.zeroCostConfirmed && cfg.enabled && !cfg.paidSparkBlocked,
      forbiddenForCartoon: false,
      paidBlocked: cfg.paidSparkBlocked,
    };
  }

  public async checkAvailability() {
    const cfg = this.provider.getConfiguration();
    if (!cfg.eligibleForLiveGeneration) {
      return {
        ok: false,
        reason: cfg.paidSparkBlocked
          ? 'Paid Spark/subscription flags are forbidden under strict $0 policy.'
          : !cfg.enabled
            ? 'SOGNI_ENABLE is not true.'
            : !cfg.zeroCostConfirmed
              ? 'SOGNI_ZERO_COST_CONFIRMED is not true.'
              : 'SOGNI_API_KEY is not configured.',
      };
    }
    const budget = await this.provider.getBudgetStatus();
    if (budget.accountSnapshot?.requiresPaymentVerification && !cfg.paymentMethodExempt) {
      return {
        ok: false,
        remainingQuotaUnits: 0,
        reason:
          budget.accountSnapshot.blockingReason ??
          'Sogni web account requires payment verification unless exempt.',
      };
    }
    if (budget.pausedQuotaExhausted || budget.remainingMonthlySpark <= 0) {
      return {
        ok: false,
        remainingQuotaUnits: 0,
        reason: `Sogni free monthly Spark exhausted (${budget.monthlyAccountedSpark}/${budget.effectiveMonthlyLimitSpark} Spark; resets ${budget.resetsAtMonthlyUtc}).`,
      };
    }
    return { ok: true, remainingQuotaUnits: budget.remainingMonthlySpark };
  }

  private mapError(err: unknown): CharacterArtworkPipelineError {
    if (err instanceof SogniArtworkError) {
      const codeMap: Record<SogniArtworkError['code'], CharacterArtworkPipelineErrorCode> = {
        not_configured: 'auth_failed',
        disabled_by_policy: 'zero_cost_unconfirmed',
        zero_cost_unconfirmed: 'zero_cost_unconfirmed',
        payment_verification_required: 'billing_required',
        billing_required: 'billing_required',
        quota_exhausted: 'quota_exhausted',
        auth_failed: 'auth_failed',
        invalid_request: 'provider_failed',
        timeout: 'provider_failed',
        invalid_response: 'provider_failed',
        invalid_image: 'invalid_image',
        provider_failed: 'provider_failed',
      };
      return new CharacterArtworkPipelineError(codeMap[err.code], err.message, this.providerId, err.httpStatus);
    }
    return new CharacterArtworkPipelineError(
      'provider_failed',
      err instanceof Error ? err.message : String(err),
      this.providerId,
    );
  }

  public async generateFullBodyReference(input: {
    requestId: string;
    character: CharacterDesign;
    prompt: string;
    width: number;
    height: number;
  }) {
    try {
      const res = await this.provider.generate({
        requestId: input.requestId,
        task: 'character_generation',
        prompt: input.prompt,
        width: input.width,
        height: input.height,
      });
      return {
        imageBuffer: res.imageBuffer,
        seed: res.seed,
        providerRequestId: res.projectId,
        remoteUrl: res.imageUrl,
      };
    } catch (err) {
      throw this.mapError(err);
    }
  }

  public async generateConditionedAsset(input: {
    requestId: string;
    slot: string;
    category: CharacterGenerationSlotCategory;
    character?: CharacterDesign;
    view?: CharacterViewAngle;
    part?: CharacterBodyPart;
    expression?: CharacterExpression;
    layer?: FacialExpressionLayer;
    viseme?: MouthViseme;
    prop?: EnvironmentPropSpec;
    prompt: string;
    referenceImageBuffer: Buffer;
    referenceImageUrl?: string | null;
    width: number;
    height: number;
  }) {
    try {
      const res = await this.provider.generate({
        requestId: input.requestId,
        task: 'character_editing',
        prompt: input.prompt,
        width: input.width,
        height: input.height,
        startingImage: input.referenceImageBuffer,
        startingImageStrength: 0.52,
      });
      return {
        imageBuffer: res.imageBuffer,
        seed: res.seed,
        providerRequestId: res.projectId,
        usedReferenceConditioning: res.usedStartingImage,
        remoteUrl: res.imageUrl,
      };
    } catch (err) {
      throw this.mapError(err);
    }
  }
}

export interface CompletedCheckpointSlot {
  slot: string;
  category: CharacterGenerationSlotCategory;
  relativePath: string;
  sha256: string;
  width: number;
  height: number;
  cloudinaryUrl: string | null;
  providerId: string;
  modelId: string;
  usedReferenceConditioning: boolean;
  completedAt: string;
}

export interface CharacterGenerationCheckpoint {
  schemaVersion: 1;
  characterId: string;
  characterIdentityKey: string;
  status:
    | 'in_progress'
    | 'completed'
    | 'blocked_missing_capability'
    | 'paused_quota_exhausted'
    | 'failed';
  providerId: string | null;
  modelId: string | null;
  fullBodyChecksumSha256: string | null;
  completedSlots: Record<string, CompletedCheckpointSlot>;
  pendingSlots: string[];
  lastError: {
    code: string;
    message: string;
    failedSlot: string | null;
    occurredAt: string;
  } | null;
  updatedAt: string;
}

export interface VerifiedProviderCharacterProvenanceRecord {
  schemaVersion: 1;
  source: 'verified_free_provider_artwork';
  providerId: string;
  modelId: string;
  usedReferenceConditioning: true;
  licenseConfirmed: true;
  costUsd: 0;
  characterId: string;
  characterIdentityKey: string;
  generatedAt: string;
  assetChecksumsSha256: Record<string, string>;
}

export interface MissingCapabilityReport {
  characterId: string;
  characterName: string;
  characterIdentityKey: string;
  requiredCapabilities: string[];
  rejectedAdapters: Array<{
    providerId: string;
    modelId: string;
    reasons: string[];
  }>;
  providerAudit: CharacterArtworkProviderAuditReport;
  missingArtifactSlotsCount: number;
  recommendedNextSteps: string[];
}

export interface CharacterArtworkPipelineOptions {
  cacheRootDir: string;
  storage?: MediaStorageAdapter | null;
  syncCloudinary?: boolean;
  adapters?: CharacterArtworkProviderAdapter[];
  requiredViews?: readonly CharacterViewAngle[];
  requiredExpressions?: readonly CharacterExpression[];
  includePerViewParts?: boolean;
  generateViewReferences?: boolean;
  storyProps?: Array<{ prop: EnvironmentPropSpec; prompt?: string }>;
  resumeFromCheckpoint?: boolean;
  providerRegistry?: ArtworkProviderRegistry | null;
  dbQuery?: typeof queryDb;
  env?: NodeJS.ProcessEnv;
}

export interface CharacterArtworkPipelineResult {
  ok: boolean;
  blocked: boolean;
  quotaExhausted: boolean;
  characterId: string;
  characterIdentityKey: string;
  characterDir: string;
  checkpointPath: string;
  provenancePath: string | null;
  providerId: string | null;
  modelId: string | null;
  providerRequestsSent: number;
  reusedFromCacheCount: number;
  cloudinaryUploadedCount: number;
  cloudinaryReusedCount: number;
  checkpoint: CharacterGenerationCheckpoint;
  rigAssetPack: CharacterRigAssetPack | null;
  propPaths: Record<string, string>;
  missingCapabilityReport: MissingCapabilityReport | null;
  errorMessage: string | null;
}

function readPngHeader(data: Buffer): { ok: boolean; width?: number; height?: number; error?: string } {
  if (!Buffer.isBuffer(data) || data.length < 33) {
    return { ok: false, error: 'Image buffer is too small to be a valid PNG.' };
  }
  const headText = data.subarray(0, Math.min(data.length, 512)).toString('utf8').trim();
  if (headText.startsWith('<svg') || (headText.startsWith('<?xml') && headText.includes('<svg'))) {
    return { ok: false, error: 'SVG markup disguised as PNG is forbidden.' };
  }
  const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!data.subarray(0, 8).equals(pngSig) || data.subarray(12, 16).toString('ascii') !== 'IHDR') {
    return { ok: false, error: 'Invalid PNG signature or missing IHDR chunk.' };
  }
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  if (width < 16 || height < 16 || width > 4096 || height > 4096) {
    return { ok: false, error: `PNG dimensions ${width}x${height} outside allowed 16..4096 range.` };
  }
  return { ok: true, width, height };
}

function validateStrictTransparentPng(data: Buffer, slot: string): {
  width: number;
  height: number;
  sha256: string;
} {
  if (data.length > 10 * 1024 * 1024) {
    throw new CharacterArtworkPipelineError('invalid_image', `Generated PNG exceeds 10 MiB for ${slot}.`);
  }
  const header = readPngHeader(data);
  if (!header.ok || !header.width || !header.height) {
    throw new CharacterArtworkPipelineError('invalid_image', `Invalid PNG for ${slot}: ${header.error}`);
  }
  if (!hasTransparentPngPixels(data)) {
    throw new CharacterArtworkPipelineError(
      'opaque_image_rejected',
      `Generated asset for ${slot} has no transparent alpha pixels; opaque character/prop cutouts are rejected.`,
    );
  }
  return {
    width: header.width,
    height: header.height,
    sha256: crypto.createHash('sha256').update(data).digest('hex'),
  };
}

function writeAtomic(filePath: string, data: Buffer | string) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, filePath);
}

/**
 * Verifies local provenance for strictly validated character packs created EITHER by
 * manualCharacterPackImporter OR by an eligible $0 reference-conditioned transparent provider.
 */
export function hasVerifiedProviderCharacterPack(
  characterDir: string,
  character: CharacterDesign,
): boolean {
  const provenancePath = path.join(characterDir, 'pack-provenance.json');
  const fullBodyPath = path.join(characterDir, 'full-body-reference.png');
  if (!fs.existsSync(provenancePath) || !fs.existsSync(fullBodyPath)) return false;
  try {
    const prov = JSON.parse(
      fs.readFileSync(provenancePath, 'utf8'),
    ) as Partial<VerifiedProviderCharacterProvenanceRecord>;
    const expectedKey = computeCharacterIdentityHash(character);
    if (
      prov.source !== 'verified_free_provider_artwork' ||
      prov.licenseConfirmed !== true ||
      prov.costUsd !== 0 ||
      prov.usedReferenceConditioning !== true ||
      prov.characterId !== character.id ||
      prov.characterIdentityKey !== expectedKey ||
      !prov.providerId ||
      FORBIDDEN_OR_PAID_PROVIDERS.some((blocked) => prov.providerId!.toLowerCase().includes(blocked))
    ) {
      return false;
    }
    const bytes = fs.readFileSync(fullBodyPath);
    const png = readPngHeader(bytes);
    if (!png.ok || !hasTransparentPngPixels(bytes)) return false;
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    const recordedSha = prov.assetChecksumsSha256?.['full-body-reference.png'];
    return Boolean(recordedSha && recordedSha.toLowerCase() === sha.toLowerCase());
  } catch {
    return false;
  }
}

export function hasVerifiedCharacterArtworkPack(
  characterDir: string,
  character: CharacterDesign,
): boolean {
  return (
    hasVerifiedLocalManualCharacterPack(characterDir, character) ||
    hasVerifiedProviderCharacterPack(characterDir, character)
  );
}

function buildPropPrompt(prop: EnvironmentPropSpec): string {
  return [
    'Create one polished, highly detailed, hand-painted 2D animated film prop as a clean isolated object.',
    `Object: ${prop.kind}; visual state: ${prop.state ?? 'default'}; requested color: ${prop.tintHex ?? 'natural material colors'}.`,
    'Authentic Bangladeshi family-animation art direction, rich material texture, expressive cinematic lighting, clean readable silhouette, centered full object, transparent background, no characters, no text, no labels, no watermark, not 3D, not photorealistic.',
  ]
    .join(' ')
    .slice(0, 11500);
}

function evaluateAdapterEligibility(
  caps: CharacterGenerationCapabilities,
  workflowRequirements: {
    requiresMultiView: boolean;
    requiresExpressions: boolean;
  } = { requiresMultiView: true, requiresExpressions: true },
): string[] {
  const reasons: string[] = [];
  if (caps.forbiddenForCartoon || FORBIDDEN_OR_PAID_PROVIDERS.some((f) => caps.providerId.toLowerCase().includes(f) || caps.modelId.toLowerCase().includes(f))) {
    reasons.push(`Provider/model "${caps.providerId}/${caps.modelId}" is forbidden or paid-only for 2D cartoon artwork.`);
  }
  if (caps.paidBlocked) {
    reasons.push('Paid plan or overage billing is active/required (violates strict $0 budget).');
  }
  if (!caps.zeroCostConfirmed) {
    reasons.push('Verified $0 recurring free allowance is not confirmed.');
  }
  if (!caps.supportsTextToImage) {
    reasons.push('Missing text-to-image capability.');
  }
  if (!caps.supportsReferenceConditioning) {
    reasons.push('Missing reference-image conditioning (cannot lock identity across parts, views, expressions, or visemes).');
  }
  if (!caps.supportsTransparency) {
    reasons.push('Missing native transparent PNG alpha cutout capability.');
  }
  if (!caps.supportsIdentityConsistency) {
    reasons.push('Does not guarantee character identity consistency across generated slots.');
  }
  if (workflowRequirements.requiresMultiView && !caps.supportsMultiViewConsistency) {
    reasons.push('Missing multi-view character consistency capability for required turnaround/view parts.');
  }
  if (workflowRequirements.requiresExpressions && !caps.supportsExpressionConsistency) {
    reasons.push('Missing facial expression consistency capability for required character expressions.');
  }
  if (!caps.commercialUseAllowed) {
    reasons.push('Commercial-use license is unverified or restricted on current tier.');
  }
  return reasons;
}

export class CharacterArtworkGenerationPipeline {
  private readonly adapters: CharacterArtworkProviderAdapter[];
  private readonly env: NodeJS.ProcessEnv;

  constructor(options: { adapters?: CharacterArtworkProviderAdapter[]; env?: NodeJS.ProcessEnv } = {}) {
    this.env = options.env ?? process.env;
    this.adapters = options.adapters ?? [
      new SogniKreaCharacterAdapter(new SogniKreaArtworkProvider({ env: this.env })),
      new SenseNovaCharacterAdapter(new SenseNovaArtworkProvider({ env: this.env })),
      new CloudflareLeonardoCharacterAdapter(
        new CloudflareLeonardoArtworkProvider({ env: this.env }),
        '@cf/leonardo/phoenix-1.0',
      ),
      new CloudflareLeonardoCharacterAdapter(
        new CloudflareLeonardoArtworkProvider({ env: this.env }),
        '@cf/leonardo/lucid-origin',
      ),
    ];
  }

  public async runCharacterWorkflow(
    character: CharacterDesign,
    options: CharacterArtworkPipelineOptions,
  ): Promise<CharacterArtworkPipelineResult> {
    const identityKey = computeCharacterIdentityHash(character);
    const characterDir = path.join(options.cacheRootDir, 'characters', character.id, identityKey);
    const checkpointPath = path.join(characterDir, 'generation-checkpoint.json');
    const provenancePath = path.join(characterDir, 'pack-provenance.json');
    const requiredViews = options.requiredViews ?? ALL_CHARACTER_VIEWS;
    const requiredExpressions = options.requiredExpressions ?? ALL_CHARACTER_EXPRESSIONS;
    const includePerViewParts = options.includePerViewParts ?? true;
    const generateViewReferences = options.generateViewReferences ?? true;
    const resumeFromCheckpoint = options.resumeFromCheckpoint ?? true;
    const syncCloudinary = options.syncCloudinary ?? true;
    const storage = options.storage ?? null;

    // Build complete ordered slot manifest for the 10-step workflow.
    interface PlannedSlot {
      slot: string;
      category: CharacterGenerationSlotCategory;
      relativePath: string;
      destPath: string;
      libraryKind: 'character_reference' | 'character_pose' | 'character_part' | 'character_expression' | 'story_prop';
      prompt: string;
      width: number;
      height: number;
      view?: CharacterViewAngle;
      part?: CharacterBodyPart;
      expression?: CharacterExpression;
      layer?: FacialExpressionLayer;
      viseme?: MouthViseme;
      prop?: EnvironmentPropSpec;
    }

    const plannedSlots: PlannedSlot[] = [
      {
        slot: 'fullBodyReference',
        category: 'full_body_reference',
        relativePath: 'full-body-reference.png',
        destPath: path.join(characterDir, 'full-body-reference.png'),
        libraryKind: 'character_reference',
        prompt: buildFullCharacterReferencePrompt(character),
        width: 1024,
        height: 1024,
      },
    ];

    if (generateViewReferences) {
      for (const view of requiredViews) {
        plannedSlots.push({
          slot: `viewRef.${view}`,
          category: 'view_reference',
          relativePath: `views/${view}/reference.png`,
          destPath: path.join(characterDir, 'views', view, 'reference.png'),
          libraryKind: 'character_pose',
          prompt: buildCharacterViewReferencePrompt(character, view),
          width: 1024,
          height: 1024,
          view,
        });
      }
    }

    for (const part of CHARACTER_BODY_PARTS) {
      plannedSlots.push({
        slot: `parts.${part}`,
        category: 'body_part',
        relativePath: `parts/${part}.png`,
        destPath: path.join(characterDir, 'parts', `${part}.png`),
        libraryKind: 'character_part',
        prompt: buildCharacterPartPrompt(character, part),
        width: 512,
        height: 512,
        part,
      });
    }

    if (includePerViewParts) {
      for (const view of requiredViews) {
        if (view === 'three_quarter') continue;
        for (const part of CHARACTER_BODY_PARTS) {
          plannedSlots.push({
            slot: `views.${view}.${part}`,
            category: 'view_body_part',
            relativePath: `views/${view}/${part}.png`,
            destPath: path.join(characterDir, 'views', view, `${part}.png`),
            libraryKind: 'character_part',
            prompt: buildCharacterPartPrompt(character, part, view),
            width: 512,
            height: 512,
            view,
            part,
          });
        }
      }
    }

    for (const expression of requiredExpressions) {
      for (const layer of FACIAL_EXPRESSION_LAYERS) {
        plannedSlots.push({
          slot: `expressions.${expression}.${layer}`,
          category: 'expression',
          relativePath: `face/expression-${expression}-${layer}.png`,
          destPath: path.join(characterDir, 'face', `expression-${expression}-${layer}.png`),
          libraryKind: 'character_expression',
          prompt: buildCharacterExpressionPrompt(character, expression, layer),
          width: 512,
          height: 512,
          expression,
          layer,
        });
      }
    }

    for (const viseme of ALL_MOUTH_VISEMES) {
      plannedSlots.push({
        slot: `visemes.${viseme}`,
        category: 'viseme',
        relativePath: `face/viseme-${viseme}.png`,
        destPath: path.join(characterDir, 'face', `viseme-${viseme}.png`),
        libraryKind: 'character_expression',
        prompt: buildCharacterVisemePrompt(character, viseme),
        width: 512,
        height: 512,
        viseme,
      });
    }

    for (const item of options.storyProps ?? []) {
      const targetPng = getPropAssetPath({ prop: item.prop, cacheRootDir: options.cacheRootDir }).replace(/\.svg$/i, '.png');
      const rel = path.relative(options.cacheRootDir, targetPng);
      plannedSlots.push({
        slot: `props.${item.prop.id}`,
        category: 'prop',
        relativePath: rel,
        destPath: targetPng,
        libraryKind: 'story_prop',
        prompt: item.prompt ?? buildPropPrompt(item.prop),
        width: 512,
        height: 512,
        prop: item.prop,
      });
    }

    // Load or initialize checkpoint atomically.
    let checkpoint: CharacterGenerationCheckpoint = {
      schemaVersion: 1,
      characterId: character.id,
      characterIdentityKey: identityKey,
      status: 'in_progress',
      providerId: null,
      modelId: null,
      fullBodyChecksumSha256: null,
      completedSlots: {},
      pendingSlots: plannedSlots.map((s) => s.slot),
      lastError: null,
      updatedAt: new Date().toISOString(),
    };

    if (resumeFromCheckpoint && fs.existsSync(checkpointPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(checkpointPath, 'utf8')) as CharacterGenerationCheckpoint;
        if (parsed.characterId === character.id && parsed.characterIdentityKey === identityKey) {
          checkpoint = {
            ...checkpoint,
            ...parsed,
            completedSlots: parsed.completedSlots ?? {},
          };
        }
      } catch {
        // Re-initialize corrupt checkpoint safely.
      }
    }

    const persistCheckpoint = (status: CharacterGenerationCheckpoint['status']) => {
      checkpoint.status = status;
      checkpoint.pendingSlots = plannedSlots
        .map((s) => s.slot)
        .filter((slot) => !checkpoint.completedSlots[slot]);
      checkpoint.updatedAt = new Date().toISOString();
      writeAtomic(checkpointPath, JSON.stringify(checkpoint, null, 2));
    };

    // Pre-flight adapter audit & eligibility gate: ZERO HTTP generation calls if incapable.
    const requiresMultiView =
      generateViewReferences ||
      includePerViewParts ||
      requiredViews.some((v) => v !== (character.preferredView ?? 'three_quarter'));
    const requiresExpressions = requiredExpressions.length > 0;
    const adapterList = options.adapters ?? this.adapters;
    const rejectedAdapters: MissingCapabilityReport['rejectedAdapters'] = [];
    let selectedAdapter: CharacterArtworkProviderAdapter | null = null;

    for (const adapter of adapterList) {
      const caps = adapter.getCapabilities();
      const capReasons = evaluateAdapterEligibility(caps, {
        requiresMultiView,
        requiresExpressions,
      });
      if (capReasons.length > 0) {
        rejectedAdapters.push({ providerId: caps.providerId, modelId: caps.modelId, reasons: capReasons });
        continue;
      }
      const avail = await adapter.checkAvailability();
      if (!avail.ok) {
        rejectedAdapters.push({
          providerId: caps.providerId,
          modelId: caps.modelId,
          reasons: [avail.reason ?? 'Provider runtime check reported unavailable.'],
        });
        continue;
      }
      selectedAdapter = adapter;
      break;
    }

    const libraryOnlyMode = !selectedAdapter;
    if (libraryOnlyMode) {
      // A complete, already-approved Cloudinary character pack must remain usable
      // even when no live provider is currently eligible. Do not block before the
      // per-slot Cloudinary restore pass; generation still remains forbidden.
      const report: MissingCapabilityReport = {
        characterId: character.id,
        characterName: character.name,
        characterIdentityKey: identityKey,
        requiredCapabilities: [
          'complete verified transparent PNG character pack in persistent library',
          'zero-cost provider required only if any slot is missing',
        ],
        rejectedAdapters,
        providerAudit: auditCharacterArtworkProviders({ env: this.env }),
        missingArtifactSlotsCount: plannedSlots.filter((s) => !checkpoint.completedSlots[s.slot]).length,
        recommendedNextSteps: [
          'Restore the complete approved character pack from Cloudinary.',
          'If any required slot is missing, configure an eligible $0 provider or import the missing approved assets.',
        ],
      };
      checkpoint.lastError = null;
      persistCheckpoint('in_progress');
      // The report is retained for diagnostics; no generation provider is selected.
      void report;
    }

    const activeCaps: CharacterGenerationCapabilities = selectedAdapter?.getCapabilities() ?? {
      providerId: 'cloudinary-library',
      modelId: 'approved-persistent-assets',
      supportsTextToImage: false,
      supportsReferenceConditioning: true,
      supportsImageToImage: false,
      supportsTransparency: true,
      supportsMultiViewConsistency: true,
      supportsExpressionConsistency: true,
      supportsIdentityConsistency: true,
      commercialUseAllowed: true,
      zeroCostConfirmed: true,
      forbiddenForCartoon: false,
      paidBlocked: false,
    };
    checkpoint.providerId = activeCaps.providerId;
    checkpoint.modelId = activeCaps.modelId;

    let providerRequestsSent = 0;
    let reusedFromCacheCount = 0;
    let cloudinaryUploadedCount = 0;
    let cloudinaryReusedCount = 0;

    let fullBodyBuffer: Buffer | null = null;
    let fullBodyUrl: string | null = null;

    const persistToCloudinaryAndNeon = async (
      slotItem: PlannedSlot,
      bytes: Buffer,
      width: number,
      height: number,
      sha256: string,
      usedReferenceConditioning: boolean,
    ): Promise<string | null> => {
      if (!syncCloudinary || !storage || !storage.getConfiguration().configured || storage.providerId !== 'cloudinary') {
        return null;
      }
      if (slotItem.slot === 'fullBodyReference') {
        const res = await saveCartoonArtworkToLibrary(
          storage,
          {
            kind: 'character_reference',
            providerId: activeCaps.providerId,
            modelId: activeCaps.modelId,
            data: bytes,
            checksumSha256: sha256,
            width,
            height,
            prompt: slotItem.prompt,
            characterIdentityKey: identityKey,
            tags: ['frameforge', '2d-cartoon', 'full-character', character.role],
            metadata: {
              characterId: character.id,
              characterName: character.name,
              characterProfileId: character.characterProfileId ?? null,
              referenceType: 'full_body_master',
              providerId: activeCaps.providerId,
              modelId: activeCaps.modelId,
              usedReferenceConditioning: false,
            },
          },
          { dbQuery: options.dbQuery },
        );
        if (res.ok) {
          if (res.reused) cloudinaryReusedCount += 1;
          else cloudinaryUploadedCount += 1;
        }
        return res.secureUrl;
      }
      const res = await saveCartoonArtworkToLibrary(
        storage,
        {
          kind: slotItem.libraryKind,
          providerId: activeCaps.providerId,
          modelId: activeCaps.modelId,
          data: bytes,
          checksumSha256: sha256,
          width,
          height,
          prompt: slotItem.prompt,
          characterIdentityKey: identityKey,
          tags: ['frameforge', '2d-cartoon', activeCaps.providerId, activeCaps.modelId, character.id, slotItem.category],
          metadata: {
            characterId: character.id,
            characterName: character.name,
            slot: slotItem.slot,
            view: slotItem.view ?? null,
            part: slotItem.part ?? null,
            expression: slotItem.expression ?? null,
            layer: slotItem.layer ?? null,
            viseme: slotItem.viseme ?? null,
            propId: slotItem.prop?.id ?? null,
            providerId: activeCaps.providerId,
            modelId: activeCaps.modelId,
            usedReferenceConditioning,
          },
        },
        { dbQuery: options.dbQuery },
      );
      if (res.ok) {
        if (res.reused) cloudinaryReusedCount += 1;
        else cloudinaryUploadedCount += 1;
      }
      return res.secureUrl;
    };

    const tryLoadExistingValidPng = (slotItem: PlannedSlot): {
      buffer: Buffer;
      width: number;
      height: number;
      sha256: string;
    } | null => {
      if (!resumeFromCheckpoint || !fs.existsSync(slotItem.destPath)) return null;
      try {
        const bytes = fs.readFileSync(slotItem.destPath);
        const header = readPngHeader(bytes);
        if (!header.ok || !header.width || !header.height || !hasTransparentPngPixels(bytes)) {
          return null;
        }
        const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
        const prev = checkpoint.completedSlots[slotItem.slot];
        if (prev && prev.sha256 && prev.sha256 !== sha256) {
          return null;
        }
        return { buffer: bytes, width: header.width, height: header.height, sha256 };
      } catch {
        return null;
      }
    };

    const tryRestoreFromCloudinary = async (slotItem: PlannedSlot): Promise<{
      buffer: Buffer;
      width: number;
      height: number;
      sha256: string;
      secureUrl: string | null;
    } | null> => {
      if (!syncCloudinary || !storage || !storage.getConfiguration().configured || storage.providerId !== 'cloudinary') {
        return null;
      }
      try {
        if (slotItem.slot === 'fullBodyReference') {
          const restored = await restoreFullCharacterReference(storage, identityKey, {
            dbQuery: options.dbQuery,
          });
          if (!restored || !hasTransparentPngPixels(restored.data)) return null;
          const header = readPngHeader(restored.data);
          if (!header.ok || !header.width || !header.height) return null;
          writeAtomic(slotItem.destPath, restored.data);
          cloudinaryReusedCount += 1;
          return {
            buffer: restored.data,
            width: header.width,
            height: header.height,
            sha256: restored.checksumSha256,
            secureUrl: restored.secureUrl,
          };
        }
        const restored = await restoreCartoonArtworkFromLibrary(
          storage,
          {
            kind: slotItem.libraryKind,
            prompt: slotItem.prompt,
            characterIdentityKey: slotItem.category === 'prop' ? undefined : identityKey,
          },
          { dbQuery: options.dbQuery },
        );
        if (!restored || !hasTransparentPngPixels(restored.data)) return null;
        const header = readPngHeader(restored.data);
        if (!header.ok || !header.width || !header.height) return null;
        writeAtomic(slotItem.destPath, restored.data);
        cloudinaryReusedCount += 1;
        return {
          buffer: restored.data,
          width: header.width,
          height: header.height,
          sha256: restored.checksumSha256,
          secureUrl: restored.secureUrl,
        };
      } catch {
        return null;
      }
    };

    try {
      for (const slotItem of plannedSlots) {
        const cached = tryLoadExistingValidPng(slotItem);
        if (cached) {
          reusedFromCacheCount += 1;
          const existingMeta = checkpoint.completedSlots[slotItem.slot];
          checkpoint.completedSlots[slotItem.slot] = {
            slot: slotItem.slot,
            category: slotItem.category,
            relativePath: slotItem.relativePath,
            sha256: cached.sha256,
            width: cached.width,
            height: cached.height,
            cloudinaryUrl: existingMeta?.cloudinaryUrl ?? null,
            providerId: existingMeta?.providerId ?? activeCaps.providerId,
            modelId: existingMeta?.modelId ?? activeCaps.modelId,
            usedReferenceConditioning: existingMeta?.usedReferenceConditioning ?? (slotItem.slot !== 'fullBodyReference'),
            completedAt: existingMeta?.completedAt ?? new Date().toISOString(),
          };
          if (slotItem.slot === 'fullBodyReference') {
            fullBodyBuffer = cached.buffer;
            fullBodyUrl = existingMeta?.cloudinaryUrl ?? null;
            checkpoint.fullBodyChecksumSha256 = cached.sha256;
          }
          continue;
        }

        const restored = await tryRestoreFromCloudinary(slotItem);
        if (restored) {
          reusedFromCacheCount += 1;
          checkpoint.completedSlots[slotItem.slot] = {
            slot: slotItem.slot,
            category: slotItem.category,
            relativePath: slotItem.relativePath,
            sha256: restored.sha256,
            width: restored.width,
            height: restored.height,
            cloudinaryUrl: restored.secureUrl,
            providerId: 'cloudinary-library',
            modelId: activeCaps.modelId,
            usedReferenceConditioning: slotItem.slot !== 'fullBodyReference',
            completedAt: new Date().toISOString(),
          };
          if (slotItem.slot === 'fullBodyReference') {
            fullBodyBuffer = restored.buffer;
            fullBodyUrl = restored.secureUrl;
            checkpoint.fullBodyChecksumSha256 = restored.sha256;
          }
          persistCheckpoint('in_progress');
          continue;
        }

        if (!selectedAdapter) {
          throw new CharacterArtworkPipelineError(
            'missing_capability',
            `Persistent character pack for "${character.id}" is incomplete: missing slot "${slotItem.slot}". No eligible $0 provider is available to generate it; refusing unverified fallback artwork.`,
            'cloudinary-library',
          );
        }

        const reqId = `ff-${character.id}-${identityKey}-${slotItem.slot}-${crypto.randomUUID().slice(0, 8)}`;
        providerRequestsSent += 1;

        let generatedBuffer: Buffer;
        let usedRefCond = false;
        let remoteUrl: string | null = null;

        if (slotItem.slot === 'fullBodyReference') {
          const gen = await selectedAdapter.generateFullBodyReference({
            requestId: reqId,
            character,
            prompt: slotItem.prompt,
            width: slotItem.width,
            height: slotItem.height,
          });
          generatedBuffer = gen.imageBuffer;
          remoteUrl = gen.remoteUrl ?? null;
          usedRefCond = false;
        } else {
          if (!fullBodyBuffer) {
            throw new CharacterArtworkPipelineError(
              'provider_failed',
              'Master full-body reference buffer was unavailable for conditioned generation.',
              activeCaps.providerId,
            );
          }
          const gen = await selectedAdapter.generateConditionedAsset({
            requestId: reqId,
            slot: slotItem.slot,
            category: slotItem.category,
            character,
            view: slotItem.view,
            part: slotItem.part,
            expression: slotItem.expression,
            layer: slotItem.layer,
            viseme: slotItem.viseme,
            prop: slotItem.prop,
            prompt: slotItem.prompt,
            referenceImageBuffer: fullBodyBuffer,
            referenceImageUrl: fullBodyUrl,
            width: slotItem.width,
            height: slotItem.height,
          });
          if (!gen.usedReferenceConditioning) {
            throw new CharacterArtworkPipelineError(
              'missing_capability',
              `Adapter "${activeCaps.providerId}" returned usedReferenceConditioning=false for ${slotItem.slot}; unconditioned outputs cannot be trusted for identity consistency.`,
              activeCaps.providerId,
            );
          }
          generatedBuffer = gen.imageBuffer;
          remoteUrl = gen.remoteUrl ?? null;
          usedRefCond = true;
        }

        const validated = validateStrictTransparentPng(generatedBuffer, slotItem.slot);
        writeAtomic(slotItem.destPath, generatedBuffer);

        const uploadedUrl =
          (await persistToCloudinaryAndNeon(
            slotItem,
            generatedBuffer,
            validated.width,
            validated.height,
            validated.sha256,
            usedRefCond,
          )) ?? remoteUrl;

        checkpoint.completedSlots[slotItem.slot] = {
          slot: slotItem.slot,
          category: slotItem.category,
          relativePath: slotItem.relativePath,
          sha256: validated.sha256,
          width: validated.width,
          height: validated.height,
          cloudinaryUrl: uploadedUrl,
          providerId: activeCaps.providerId,
          modelId: activeCaps.modelId,
          usedReferenceConditioning: usedRefCond,
          completedAt: new Date().toISOString(),
        };

        if (slotItem.slot === 'fullBodyReference') {
          fullBodyBuffer = generatedBuffer;
          fullBodyUrl = uploadedUrl;
          checkpoint.fullBodyChecksumSha256 = validated.sha256;
        }

        persistCheckpoint('in_progress');
      }

      // All slots completed & validated: write verified pack-provenance.json atomically.
      const assetChecksumsSha256: Record<string, string> = {};
      for (const entry of Object.values(checkpoint.completedSlots)) {
        assetChecksumsSha256[entry.relativePath] = entry.sha256;
      }
      if (!libraryOnlyMode) {
        const provenance: VerifiedProviderCharacterProvenanceRecord = {
          schemaVersion: 1,
          source: 'verified_free_provider_artwork',
          providerId: activeCaps.providerId,
          modelId: activeCaps.modelId,
          usedReferenceConditioning: true,
          licenseConfirmed: true,
          costUsd: 0,
          characterId: character.id,
          characterIdentityKey: identityKey,
          generatedAt: new Date().toISOString(),
          assetChecksumsSha256,
        };
        writeAtomic(provenancePath, JSON.stringify(provenance, null, 2));
      } else if (fs.existsSync(provenancePath)) {
        // Do not relabel restored library assets as newly generated provider art.
        fs.unlinkSync(provenancePath);
      }
      checkpoint.lastError = null;
      persistCheckpoint('completed');

      // Assemble Synfig Rig V2-compatible CharacterRigAssetPack.
      const partUrls: Record<string, string> = {};
      for (const part of CHARACTER_BODY_PARTS) {
        partUrls[part] = path.join(characterDir, 'parts', `${part}.png`);
      }
      const views: Partial<Record<CharacterViewAngle, Record<string, string>>> = {
        three_quarter: { ...partUrls },
      };
      if (includePerViewParts) {
        for (const view of requiredViews) {
          if (view === 'three_quarter') continue;
          const map: Record<string, string> = {};
          for (const part of CHARACTER_BODY_PARTS) {
            map[part] = path.join(characterDir, 'views', view, `${part}.png`);
          }
          views[view] = map;
        }
      }
      const expressions: Partial<Record<CharacterExpression, Record<string, string>>> = {};
      for (const expr of requiredExpressions) {
        expressions[expr] = {
          eyebrows: path.join(characterDir, 'face', `expression-${expr}-eyebrows.png`),
          eyelids: path.join(characterDir, 'face', `expression-${expr}-eyelids.png`),
          mouth: path.join(characterDir, 'face', `expression-${expr}-mouth.png`),
        };
      }
      const visemes: Partial<Record<MouthViseme, string>> = {};
      for (const v of ALL_MOUTH_VISEMES) {
        visemes[v] = path.join(characterDir, 'face', `viseme-${v}.png`);
      }

      const fullBodyPath = path.join(characterDir, 'full-body-reference.png');
      const fullBodyEntry = checkpoint.completedSlots.fullBodyReference;
      const rigAssetPack: CharacterRigAssetPack = {
        packId: `ai-${character.id}-${identityKey}`,
        version: '2.0.0',
        hash: identityKey,
        partUrls,
        views,
        expressions,
        visemes,
        fullBodyImagePath: fullBodyPath,
        ...(fullBodyEntry?.cloudinaryUrl ? { fullBodyImageUrl: fullBodyEntry.cloudinaryUrl } : {}),
        fullBodyChecksumSha256: fullBodyEntry?.sha256,
        fullBodyHasTransparentPixels: true,
        fullBodyCutoutImagePath: fullBodyPath,
        ...(fullBodyEntry?.cloudinaryUrl ? { fullBodyCutoutImageUrl: fullBodyEntry.cloudinaryUrl } : {}),
      };
      character.rigAssetPack = rigAssetPack;

      const propPaths: Record<string, string> = {};
      for (const item of options.storyProps ?? []) {
        propPaths[item.prop.id] = getPropAssetPath({ prop: item.prop, cacheRootDir: options.cacheRootDir }).replace(/\.svg$/i, '.png');
      }

      return {
        ok: true,
        blocked: false,
        quotaExhausted: false,
        characterId: character.id,
        characterIdentityKey: identityKey,
        characterDir,
        checkpointPath,
        provenancePath,
        providerId: activeCaps.providerId,
        modelId: activeCaps.modelId,
        providerRequestsSent,
        reusedFromCacheCount,
        cloudinaryUploadedCount,
        cloudinaryReusedCount,
        checkpoint,
        rigAssetPack,
        propPaths,
        missingCapabilityReport: null,
        errorMessage: null,
      };
    } catch (err) {
      const pipelineErr =
        err instanceof CharacterArtworkPipelineError
          ? err
          : new CharacterArtworkPipelineError(
              'provider_failed',
              err instanceof Error ? err.message : String(err),
              activeCaps.providerId,
            );
      const isQuota = pipelineErr.code === 'quota_exhausted' || pipelineErr.httpStatus === 429;
      const failedSlot = plannedSlots.find((s) => !checkpoint.completedSlots[s.slot])?.slot ?? null;
      if (isQuota && options.providerRegistry && activeCaps.providerId === 'sogni-krea-2-turbo') {
        await options.providerRegistry.pauseOnQuotaExhausted('sogni-krea-2-turbo', pipelineErr.message).catch(() => {});
      }
      checkpoint.lastError = {
        code: pipelineErr.code,
        message: pipelineErr.message,
        failedSlot,
        occurredAt: new Date().toISOString(),
      };
      persistCheckpoint(
        isQuota
          ? 'paused_quota_exhausted'
          : pipelineErr.code === 'missing_capability'
            ? 'blocked_missing_capability'
            : 'failed',
      );

      return {
        ok: false,
        blocked: pipelineErr.code === 'missing_capability',
        quotaExhausted: isQuota,
        characterId: character.id,
        characterIdentityKey: identityKey,
        characterDir,
        checkpointPath,
        provenancePath: fs.existsSync(provenancePath) ? provenancePath : null,
        providerId: activeCaps.providerId,
        modelId: activeCaps.modelId,
        providerRequestsSent,
        reusedFromCacheCount,
        cloudinaryUploadedCount,
        cloudinaryReusedCount,
        checkpoint,
        rigAssetPack: null,
        propPaths: {},
        missingCapabilityReport: null,
        errorMessage: pipelineErr.message,
      };
    }
  }
}
