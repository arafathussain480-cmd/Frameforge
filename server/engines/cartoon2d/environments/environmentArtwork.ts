import fs from 'node:fs';
import path from 'node:path';
import type { EnvironmentType, TimeOfDayPreset, WeatherEffectType } from '../types.ts';
import {
  ALL_ENVIRONMENT_TYPES,
  resolveParallaxDepths,
  resolveLightingPreset,
  computeEnvironmentPackHash,
  isIndoorEnvironmentType,
  ENV_V2_TEMPLATE_ID,
  ENV_V2_TEMPLATE_VERSION,
} from './environmentSchema.ts';
import type { EnvironmentPackManifest } from './environmentSchema.ts';

function layerSvg(name: string, env: EnvironmentType, time: TimeOfDayPreset): string {
  const sky = time === 'night' ? '#101B38' : time === 'sunset' ? '#F59E75' : '#83C5E8';
  const ground = /water|river|beach/i.test(env) ? '#3B91A6' : '#6C9A55';
  const shapes: Record<string,string> = {
    sky: `<rect width="1600" height="900" fill="${sky}"/>`,
    far: `<path d="M0 540 Q250 280 500 520 T1000 500 T1600 450 V900 H0Z" fill="#7895A0"/>`,
    mid: `<path d="M0 650 Q300 440 600 640 T1200 590 T1600 610 V900 H0Z" fill="#63866A"/>`,
    ground: `<path d="M0 680 Q500 630 900 690 T1600 650 V900 H0Z" fill="${ground}"/>`,
    foreground: `<path d="M0 840 Q400 780 800 840 T1600 820 V900 H0Z" fill="#405E43"/>`,
  };
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900" data-environment="${env}" data-layer="${name}">${shapes[name] ?? ''}</svg>`;
}

export function materializeEnvironmentPack(input: {
  environmentType: EnvironmentType;
  timeOfDay: TimeOfDayPreset;
  weather?: WeatherEffectType;
  cacheRootDir: string;
  lightingTintHex?: string;
  parallaxDepths?: any;
}): { manifest: EnvironmentPackManifest } {
  const weather = input.weather ?? 'none';
  const packHash = computeEnvironmentPackHash({
    environmentType: input.environmentType,
    timeOfDay: input.timeOfDay,
    weather,
    lightingTintHex: input.lightingTintHex,
  });
  const root = path.join(input.cacheRootDir, 'environments', input.environmentType, packHash);
  fs.mkdirSync(root, { recursive: true });
  const names = ['sky','far','mid','ground','foreground'] as const;
  const layers = {} as Record<typeof names[number], string>;
  const assetHashes = {} as Record<typeof names[number], string>;
  for (const name of names) {
    const file = path.join(root, `${name}.svg`);
    fs.writeFileSync(file, layerSvg(name, input.environmentType, input.timeOfDay));
    layers[name] = file;
    assetHashes[name] = packHash;
  }
  const manifest: EnvironmentPackManifest = {
    schemaVersion: 1,
    templateId: ENV_V2_TEMPLATE_ID,
    version: ENV_V2_TEMPLATE_VERSION,
    environmentType: input.environmentType,
    kind: isIndoorEnvironmentType(input.environmentType) ? 'indoor' : 'outdoor',
    timeOfDay: input.timeOfDay,
    weather,
    packId: `${input.environmentType}-${packHash}`,
    packHash,
    layers,
    assetHashes,
    parallaxDepths: resolveParallaxDepths(input.parallaxDepths),
    generatedAt: new Date().toISOString(),
  };
  return { manifest };
}

export function buildWeatherEffectsXml(input: {
  weather?: WeatherEffectType;
  intensity?: number;
  endFrame: number;
  indoor?: boolean;
  fogHex?: string;
}): string {
  const weather = input.weather ?? 'none';
  if (!weather || weather === 'none') return '';
  if (input.indoor && ['rain','clouds','fog','wind','falling_leaves'].includes(weather)) return '';
  const intensity = Math.max(0, Math.min(1, input.intensity ?? 0.5));
  return `<layer type="group" desc="Weather_${weather}"><param name="amount"><real>${intensity}</real></param><param name="end_frame"><integer>${input.endFrame}</integer></param><param name="color"><color>${input.fogHex ?? '#FFFFFF'}</color></param></layer>`;
}

export { ALL_ENVIRONMENT_TYPES, resolveLightingPreset };
