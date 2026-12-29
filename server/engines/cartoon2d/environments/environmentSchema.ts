import crypto from 'node:crypto';
import type {
  BackgroundPreset,
  EnvironmentSpec,
  EnvironmentType,
  ParallaxDepthConfig,
  PropKind,
  SceneSpec,
  TimeOfDayPreset,
  WeatherEffectType,
} from '../types.ts';
import { isUsableAssetPathOrUrl } from '../rigs/rig-v2/characterRigSchema.ts';

export const ENV_V2_TEMPLATE_ID = 'frameforge-env-v2-master';
export const ENV_V2_TEMPLATE_VERSION = '2.0.0';

export const ALL_ENVIRONMENT_TYPES: readonly EnvironmentType[] = [
  'village',
  'city',
  'street',
  'house',
  'bedroom',
  'school',
  'classroom',
  'office',
  'hospital',
  'market',
  'park',
  'forest',
  'mountain',
  'river',
  'beach',
  'camp',
  'studio_dusk',
] as const;

export const INDOOR_ENVIRONMENT_TYPES = new Set<EnvironmentType>([
  'house',
  'bedroom',
  'classroom',
  'office',
  'hospital',
]);

export const ALL_LIGHTING_PRESETS: readonly TimeOfDayPreset[] = [
  'morning',
  'day',
  'afternoon',
  'sunset',
  'dusk',
  'night',
] as const;

export const ALL_WEATHER_EFFECTS: readonly WeatherEffectType[] = [
  'none',
  'clouds',
  'rain',
  'snow',
  'fog',
  'wind',
  'falling_leaves',
  'dust_motes',
] as const;

export const OUTDOOR_ONLY_WEATHER_EFFECTS = new Set<WeatherEffectType>([
  'clouds',
  'rain',
  'snow',
  'fog',
  'wind',
  'falling_leaves',
]);

export const DEFAULT_PARALLAX_DEPTHS: Required<ParallaxDepthConfig> = {
  sky: 0.0,
  far: 0.15,
  mid: 0.45,
  actors: 1.0,
  foreground: 1.25,
};

export interface LightingGradePreset {
  id: TimeOfDayPreset;
  skyTop: string;
  skyMid: string;
  skyBottom: string;
  celestialHex: string;
  celestialX: number;
  celestialY: number;
  celestialRadius: number;
  ambientHex: string;
  ambientAlpha: number;
  shadowTintHex: string;
  shadowAlpha: number;
  shadowSkewDeg: number;
  shadowOffsetX: number;
  rimLightHex: string;
  rimLightAlpha: number;
  hazeAlpha: number;
  farBlurAmount: number;
  fgBlurAmount: number;
  vignetteAlpha: number;
  windowLightHex: string;
  fogHex: string;
  showStars: boolean;
  showClouds: boolean;
  isNight: boolean;
}

export function resolveLightingPreset(
  timeOfDay: TimeOfDayPreset | undefined,
  overrideTintHex?: string,
  ambientIntensity?: number,
): LightingGradePreset {
  const base: LightingGradePreset = (() => {
    switch (timeOfDay) {
      case 'morning':
        return {
          id: 'morning',
          skyTop: '#2563EB',
          skyMid: '#93C5FD',
          skyBottom: '#FDE68A',
          celestialHex: '#FEF08A',
          celestialX: -2.45,
          celestialY: 0.96,
          celestialRadius: 0.40,
          ambientHex: '#FDBA74',
          ambientAlpha: 0.08,
          shadowTintHex: '#1E293B',
          shadowAlpha: 0.34,
          shadowSkewDeg: 28,
          shadowOffsetX: 0.22,
          rimLightHex: '#FEF08A',
          rimLightAlpha: 0.28,
          hazeAlpha: 0.14,
          farBlurAmount: 0.04,
          fgBlurAmount: 0.055,
          vignetteAlpha: 0.12,
          windowLightHex: '#FEF3C7',
          fogHex: '#FEF9C3',
          showStars: false,
          showClouds: true,
          isNight: false,
        };
      case 'afternoon':
        return {
          id: 'afternoon',
          skyTop: '#0369A1',
          skyMid: '#60A5FA',
          skyBottom: '#FEF08A',
          celestialHex: '#FDE047',
          celestialX: 1.95,
          celestialY: 1.18,
          celestialRadius: 0.38,
          ambientHex: '#F59E0B',
          ambientAlpha: 0.07,
          shadowTintHex: '#1E293B',
          shadowAlpha: 0.38,
          shadowSkewDeg: -18,
          shadowOffsetX: -0.14,
          rimLightHex: '#FDE68A',
          rimLightAlpha: 0.26,
          hazeAlpha: 0.12,
          farBlurAmount: 0.038,
          fgBlurAmount: 0.05,
          vignetteAlpha: 0.13,
          windowLightHex: '#FEF9C3',
          fogHex: '#FED7AA',
          showStars: false,
          showClouds: true,
          isNight: false,
        };
      case 'sunset':
        return {
          id: 'sunset',
          skyTop: '#4C1D95',
          skyMid: '#DB2777',
          skyBottom: '#FB923C',
          celestialHex: '#FDBA74',
          celestialX: -2.25,
          celestialY: 0.42,
          celestialRadius: 0.48,
          ambientHex: '#EA580C',
          ambientAlpha: 0.12,
          shadowTintHex: '#312E81',
          shadowAlpha: 0.42,
          shadowSkewDeg: 38,
          shadowOffsetX: 0.32,
          rimLightHex: '#FDBA74',
          rimLightAlpha: 0.40,
          hazeAlpha: 0.18,
          farBlurAmount: 0.045,
          fgBlurAmount: 0.06,
          vignetteAlpha: 0.20,
          windowLightHex: '#FDBA74',
          fogHex: '#FDE68A',
          showStars: false,
          showClouds: true,
          isNight: false,
        };
      case 'dusk':
        return {
          id: 'dusk',
          skyTop: '#1E1B4B',
          skyMid: '#4338CA',
          skyBottom: '#F97316',
          celestialHex: '#FB923C',
          celestialX: 2.35,
          celestialY: 0.56,
          celestialRadius: 0.42,
          ambientHex: '#7C2D12',
          ambientAlpha: 0.11,
          shadowTintHex: '#0F172A',
          shadowAlpha: 0.44,
          shadowSkewDeg: -34,
          shadowOffsetX: -0.28,
          rimLightHex: '#FDBA74',
          rimLightAlpha: 0.30,
          hazeAlpha: 0.16,
          farBlurAmount: 0.048,
          fgBlurAmount: 0.062,
          vignetteAlpha: 0.24,
          windowLightHex: '#FDBA74',
          fogHex: '#C4B5FD',
          showStars: true,
          showClouds: true,
          isNight: false,
        };
      case 'night':
        return {
          id: 'night',
          skyTop: '#020617',
          skyMid: '#0F172A',
          skyBottom: '#1E293B',
          celestialHex: '#E2E8F0',
          celestialX: 2.30,
          celestialY: 1.48,
          celestialRadius: 0.34,
          ambientHex: '#0F172A',
          ambientAlpha: 0.18,
          shadowTintHex: '#020617',
          shadowAlpha: 0.50,
          shadowSkewDeg: -22,
          shadowOffsetX: -0.18,
          rimLightHex: '#93C5FD',
          rimLightAlpha: 0.30,
          hazeAlpha: 0.10,
          farBlurAmount: 0.048,
          fgBlurAmount: 0.065,
          vignetteAlpha: 0.30,
          windowLightHex: '#FDE047',
          fogHex: '#334155',
          showStars: true,
          showClouds: false,
          isNight: true,
        };
      case 'day':
      default:
        return {
          id: 'day',
          skyTop: '#1D4ED8',
          skyMid: '#60A5FA',
          skyBottom: '#BAE6FD',
          celestialHex: '#FACC15',
          celestialX: 1.65,
          celestialY: 1.42,
          celestialRadius: 0.40,
          ambientHex: '#FFFFFF',
          ambientAlpha: 0.0,
          shadowTintHex: '#0F172A',
          shadowAlpha: 0.36,
          shadowSkewDeg: -10,
          shadowOffsetX: -0.08,
          rimLightHex: '#FEF9C3',
          rimLightAlpha: 0.20,
          hazeAlpha: 0.10,
          farBlurAmount: 0.036,
          fgBlurAmount: 0.048,
          vignetteAlpha: 0.10,
          windowLightHex: '#E0F2FE',
          fogHex: '#E0F2FE',
          showStars: false,
          showClouds: true,
          isNight: false,
        };
    }
  })();

  let out = base;
  if (overrideTintHex && /^#[0-9a-fA-F]{6}$/.test(overrideTintHex.trim())) {
    out = {
      ...out,
      ambientHex: overrideTintHex.trim().toUpperCase(),
      ambientAlpha: Math.max(out.ambientAlpha, 0.12),
    };
  }
  if (typeof ambientIntensity === 'number' && Number.isFinite(ambientIntensity)) {
    out = {
      ...out,
      ambientAlpha: Math.max(0, Math.min(0.65, out.ambientAlpha * Math.max(0, Math.min(2, ambientIntensity)))),
    };
  }
  return out;
}

export function resolveEnvironmentTypeFromScene(scene: Pick<SceneSpec, 'backgroundPreset' | 'backgroundDescription' | 'environmentSpec'>): EnvironmentType {
  if (scene.environmentSpec?.environmentType && ALL_ENVIRONMENT_TYPES.includes(scene.environmentSpec.environmentType)) {
    return scene.environmentSpec.environmentType;
  }
  const tpl = (scene.environmentSpec?.templateId ?? '').toLowerCase();
  if (ALL_ENVIRONMENT_TYPES.includes(tpl as EnvironmentType)) {
    return tpl as EnvironmentType;
  }
  const presetIsIndoor = scene.backgroundPreset === 'cozy_room' || scene.backgroundPreset === 'classroom';
  const explicitOutdoor = scene.environmentSpec?.kind === 'outdoor';
  const desc = (scene.backgroundDescription ?? '').toLowerCase();
  const keywordMap: Array<[string[], EnvironmentType]> = [
    [['hospital', 'clinic', 'ward'], 'hospital'],
    [['classroom', 'chalkboard'], 'classroom'],
    [['school', 'campus'], 'school'],
    [['office', 'cubicle', 'conference'], 'office'],
    [['bedroom', 'pillow', 'blanket'], 'bedroom'],
    [['market', 'bazaar', 'stall', 'shop'], 'market'],
    [['village', 'cottage', 'gram', 'rural'], 'village'],
    [['beach', 'ocean', 'sand', 'shore', 'coast'], 'beach'],
    [['river', 'stream', 'boat', 'ghat', 'pond'], 'river'],
    [['camp', 'campfire', 'tent'], 'camp'],
    [['forest', 'jungle', 'woods'], 'forest'],
    [['mountain', 'peak', 'hill', 'cliff'], 'mountain'],
    [['city', 'skyscraper', 'downtown'], 'city'],
    [['street', 'road', 'alley', 'sidewalk'], 'street'],
    [['park', 'garden', 'playground'], 'park'],
    [['house', 'room', 'living', 'sofa', 'kitchen', 'home'], 'house'],
  ];
  for (const [keywords, envType] of keywordMap) {
    if (presetIsIndoor && !explicitOutdoor && !INDOOR_ENVIRONMENT_TYPES.has(envType)) {
      continue;
    }
    if (keywords.some((kw) => desc.includes(kw))) return envType;
  }

  switch (scene.backgroundPreset as BackgroundPreset) {
    case 'sunny_park':
      return 'park';
    case 'cozy_room':
      return 'house';
    case 'night_street':
      return 'street';
    case 'classroom':
      return 'classroom';
    case 'mountain_path':
      return 'mountain';
    case 'studio_dusk':
    default:
      return 'studio_dusk';
  }
}

export function isIndoorEnvironmentType(envType: EnvironmentType, spec?: EnvironmentSpec): boolean {
  if (spec?.kind === 'indoor') return true;
  if (spec?.kind === 'outdoor') return false;
  return INDOOR_ENVIRONMENT_TYPES.has(envType);
}

export function resolveParallaxDepths(config?: ParallaxDepthConfig): Required<ParallaxDepthConfig> {
  const clampDepth = (val: number | undefined, fallback: number): number =>
    typeof val === 'number' && Number.isFinite(val) ? Math.max(0, Math.min(2.0, val)) : fallback;
  return {
    sky: clampDepth(config?.sky, DEFAULT_PARALLAX_DEPTHS.sky),
    far: clampDepth(config?.far, DEFAULT_PARALLAX_DEPTHS.far),
    mid: clampDepth(config?.mid, DEFAULT_PARALLAX_DEPTHS.mid),
    actors: clampDepth(config?.actors, DEFAULT_PARALLAX_DEPTHS.actors),
    foreground: clampDepth(config?.foreground, DEFAULT_PARALLAX_DEPTHS.foreground),
  };
}

export function computeEnvironmentPackHash(params: {
  environmentType: EnvironmentType;
  timeOfDay: TimeOfDayPreset;
  weather?: WeatherEffectType;
  lightingTintHex?: string;
}): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        templateId: ENV_V2_TEMPLATE_ID,
        version: ENV_V2_TEMPLATE_VERSION,
        environmentType: params.environmentType,
        timeOfDay: params.timeOfDay,
        weather: params.weather ?? 'none',
        lightingTintHex: params.lightingTintHex ?? null,
      }),
      'utf-8',
    )
    .digest('hex')
    .slice(0, 16);
}

export type EnvironmentLayerName = 'sky' | 'far' | 'mid' | 'ground' | 'foreground';

export interface ResolvedEnvironmentLayer {
  layer: EnvironmentLayerName;
  url: string | null;
  source: 'spec_override' | 'fallback_procedural';
  fallbackReason: string | null;
}

export function resolveEnvironmentLayerAsset(
  spec: EnvironmentSpec | undefined,
  layer: EnvironmentLayerName,
): ResolvedEnvironmentLayer {
  const candidate = spec?.layerAssetUrls?.[layer];
  if (candidate) {
    if (isUsableAssetPathOrUrl(candidate)) {
      return { layer, url: candidate, source: 'spec_override', fallbackReason: null };
    }
    return {
      layer,
      url: null,
      source: 'fallback_procedural',
      fallbackReason: `Missing or unreadable environment layer asset for ${layer}`,
    };
  }
  return { layer, url: null, source: 'fallback_procedural', fallbackReason: null };
}

export const ALL_PROP_KINDS: readonly PropKind[] = [
  'chair',
  'table',
  'door',
  'window',
  'bed',
  'car',
  'tree',
  'building',
  'book',
  'phone',
  'bag',
  'food',
  'lamp_post',
  'bench',
  'sofa',
  'desk',
  'signboard',
  'campfire',
] as const;

export interface EnvironmentPackManifest {
  schemaVersion: 1;
  templateId: string;
  version: string;
  environmentType: EnvironmentType;
  kind: 'indoor' | 'outdoor';
  timeOfDay: TimeOfDayPreset;
  weather: WeatherEffectType;
  packId: string;
  packHash: string;
  layers: Record<EnvironmentLayerName, string>;
  assetHashes: Record<EnvironmentLayerName, string>;
  parallaxDepths: Required<ParallaxDepthConfig>;
  generatedAt: string;
}
