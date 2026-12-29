import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { EnvironmentType, TimeOfDayPreset, WeatherEffectType } from '../types.ts';
import {
  ALL_ENVIRONMENT_TYPES,
  OUTDOOR_ONLY_WEATHER_EFFECTS,
  resolveParallaxDepths,
  resolveLightingPreset,
  computeEnvironmentPackHash,
  isIndoorEnvironmentType,
  ENV_V2_TEMPLATE_ID,
  ENV_V2_TEMPLATE_VERSION,
} from './environmentSchema.ts';
import type { EnvironmentPackManifest } from './environmentSchema.ts';
import { buildEnvironmentLayerSvg } from './environmentSvgBuilders.ts';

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
  const names = ['sky', 'far', 'mid', 'ground', 'foreground'] as const;
  const layers = {} as Record<typeof names[number], string>;
  const assetHashes = {} as Record<typeof names[number], string>;
  for (const name of names) {
    const file = path.join(root, `${name}.svg`);
    const content = buildEnvironmentLayerSvg(input.environmentType, name, input.timeOfDay);
    fs.writeFileSync(file, content, 'utf8');
    layers[name] = file;
    assetHashes[name] = crypto.createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 16);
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

function hexToLinearRgb(hex: string): { r: number; g: number; b: number } {
  const cleaned = /^#[0-9a-fA-F]{6}$/.test(hex.trim()) ? hex.trim().slice(1) : 'FFFFFF';
  const toLinear = (v: number) => Number(Math.pow(v / 255, 2.2).toFixed(4));
  return {
    r: toLinear(parseInt(cleaned.slice(0, 2), 16)),
    g: toLinear(parseInt(cleaned.slice(2, 4), 16)),
    b: toLinear(parseInt(cleaned.slice(4, 6), 16)),
  };
}

function colorParamXml(hex: string, alpha = 1): string {
  const rgb = hexToLinearRgb(hex);
  const a = Number(Math.max(0, Math.min(1, alpha)).toFixed(4));
  return `<color><r>${rgb.r}</r><g>${rgb.g}</g><b>${rgb.b}</b><a>${a}</a></color>`;
}

function seededRand(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function animatedGroup(
  desc: string,
  endFrame: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  innerXml: string,
  angleDeg0 = 0,
  angleDeg1 = 0,
): string {
  return `<layer type="group" active="true" version="0.1" desc="${desc}">`
    + `<param name="transformation"><composite type="transformation">`
    + `<offset><animated type="vector">`
    + `<waypoint time="0f" before="linear" after="linear"><vector><x>${x0.toFixed(3)}</x><y>${y0.toFixed(3)}</y></vector></waypoint>`
    + `<waypoint time="${endFrame}f" before="linear" after="linear"><vector><x>${x1.toFixed(3)}</x><y>${y1.toFixed(3)}</y></vector></waypoint>`
    + `</animated></offset>`
    + (angleDeg0 !== angleDeg1
      ? `<angle><animated type="angle">`
        + `<waypoint time="0f" before="linear" after="linear"><angle value="${angleDeg0.toFixed(2)}"/></waypoint>`
        + `<waypoint time="${endFrame}f" before="linear" after="linear"><angle value="${angleDeg1.toFixed(2)}"/></waypoint>`
        + `</animated></angle>`
      : `<angle><angle value="${angleDeg0.toFixed(2)}"/></angle>`)
    + `<skew_angle><angle value="0.0"/></skew_angle>`
    + `<scale><vector><x>1.0</x><y>1.0</y></vector></scale>`
    + `</composite></param>`
    + `<param name="canvas"><canvas>${innerXml}</canvas></param>`
    + `</layer>`;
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
  if (input.indoor && OUTDOOR_ONLY_WEATHER_EFFECTS.has(weather)) return '';

  const intensity = Number(Math.max(0.05, Math.min(1, input.intensity ?? 0.5)).toFixed(3));
  const safeEndFrame = Math.max(1, Math.round(Number(input.endFrame) || 1));
  const tintHex = input.fogHex ?? '#E2E8F0';
  const particles: string[] = [];

  if (weather === 'rain') {
    const count = Math.round(16 + intensity * 16); // 16..32 streaks
    for (let i = 0; i < count; i++) {
      const rx = -4.2 + seededRand(i * 3 + 1) * 8.4;
      const y0 = 2.6 + seededRand(i * 3 + 2) * 2.2;
      const y1 = -2.8 - seededRand(i * 3 + 3) * 1.4;
      const len = 0.22 + seededRand(i + 7) * 0.14;
      const streak = `<layer type="rectangle" active="true" version="0.2" desc="RainDrop_${i}">`
        + `<param name="color">${colorParamXml('#BAE6FD', 0.42 + intensity * 0.34)}</param>`
        + `<param name="point1"><vector><x>-0.008</x><y>${len.toFixed(3)}</y></vector></param>`
        + `<param name="point2"><vector><x>0.008</x><y>0.0</y></vector></param>`
        + `</layer>`;
      particles.push(animatedGroup(`RainStreak_${i}`, safeEndFrame, rx + 0.55, y0, rx - 0.55, y1, streak, -12, -12));
    }
    // Subtle ground splash ripples
    for (let i = 0; i < 6; i++) {
      const sx = -3.4 + i * 1.35 + (seededRand(i + 41) - 0.5) * 0.5;
      const ripple = `<layer type="circle" active="true" version="0.2" desc="RainRipple_${i}">`
        + `<param name="color">${colorParamXml('#E0F2FE', 0.30)}</param>`
        + `<param name="radius"><real value="0.06"/></param>`
        + `<param name="origin"><vector><x>0</x><y>0</y></vector></param>`
        + `</layer>`;
      particles.push(animatedGroup(`RainRippleGrp_${i}`, safeEndFrame, sx, -1.16, sx + 0.04, -1.16, ripple));
    }
  } else if (weather === 'snow') {
    const count = Math.round(16 + intensity * 16); // 16..32 flakes
    for (let i = 0; i < count; i++) {
      const rx = -4.1 + seededRand(i * 5 + 11) * 8.2;
      const drift = (seededRand(i * 5 + 12) - 0.5) * 1.4;
      const y0 = 2.4 + seededRand(i * 5 + 13) * 1.8;
      const y1 = -2.4 - seededRand(i * 5 + 14) * 1.1;
      const r = 0.025 + seededRand(i + 9) * 0.032;
      const flake = `<layer type="circle" active="true" version="0.2" desc="SnowFlake_${i}">`
        + `<param name="color">${colorParamXml('#F8FAFC', 0.72 + intensity * 0.2)}</param>`
        + `<param name="radius"><real value="${r.toFixed(3)}"/></param>`
        + `<param name="origin"><vector><x>0</x><y>0</y></vector></param>`
        + `</layer>`;
      particles.push(animatedGroup(`SnowDrift_${i}`, safeEndFrame, rx, y0, rx + drift, y1, flake));
    }
  } else if (weather === 'falling_leaves') {
    const count = Math.round(10 + intensity * 10);
    const leafColors = ['#D97706', '#EA580C', '#65A30D', '#B45309'];
    for (let i = 0; i < count; i++) {
      const rx = -4.0 + seededRand(i * 4 + 21) * 7.8;
      const y0 = 2.3 + seededRand(i * 4 + 22) * 1.6;
      const y1 = -1.7 - seededRand(i * 4 + 23) * 0.8;
      const leaf = `<layer type="circle" active="true" version="0.2" desc="Leaf_${i}">`
        + `<param name="color">${colorParamXml(leafColors[i % leafColors.length], 0.88)}</param>`
        + `<param name="radius"><real value="0.055"/></param>`
        + `<param name="origin"><vector><x>0</x><y>0</y></vector></param>`
        + `</layer>`;
      particles.push(animatedGroup(`LeafFall_${i}`, safeEndFrame, rx, y0, rx + 1.65, y1, leaf, -25, 195));
    }
  } else if (weather === 'wind') {
    const count = Math.round(8 + intensity * 8);
    for (let i = 0; i < count; i++) {
      const y = -0.8 + seededRand(i * 2 + 31) * 2.8;
      const x0 = -5.2 - seededRand(i + 3) * 2.0;
      const x1 = 5.2 + seededRand(i + 5) * 1.6;
      const len = 0.75 + seededRand(i + 17) * 0.85;
      const wisp = `<layer type="rectangle" active="true" version="0.2" desc="WindStreak_${i}">`
        + `<param name="color">${colorParamXml('#F1F5F9', 0.22 + intensity * 0.18)}</param>`
        + `<param name="point1"><vector><x>${(-len * 0.5).toFixed(3)}</x><y>0.012</y></vector></param>`
        + `<param name="point2"><vector><x>${(len * 0.5).toFixed(3)}</x><y>-0.012</y></vector></param>`
        + `</layer>`;
      particles.push(animatedGroup(`WindWisp_${i}`, safeEndFrame, x0, y, x1, y + 0.12, wisp));
    }
  } else if (weather === 'clouds') {
    for (let i = 0; i < 4; i++) {
      const y = 1.15 + (i % 2) * 0.42;
      const x0 = -4.2 + i * 2.2;
      const x1 = x0 + 1.6 + intensity * 1.2;
      const cloud = `<layer type="circle" active="true" version="0.2" desc="CloudPuffA_${i}">`
        + `<param name="color">${colorParamXml('#F8FAFC', 0.44)}</param><param name="radius"><real value="0.34"/></param>`
        + `<param name="origin"><vector><x>-0.32</x><y>0</y></vector></param></layer>`
        + `<layer type="circle" active="true" version="0.2" desc="CloudPuffB_${i}">`
        + `<param name="color">${colorParamXml('#FFFFFF', 0.52)}</param><param name="radius"><real value="0.44"/></param>`
        + `<param name="origin"><vector><x>0.06</x><y>0.08</y></vector></param></layer>`
        + `<layer type="circle" active="true" version="0.2" desc="CloudPuffC_${i}">`
        + `<param name="color">${colorParamXml('#E2E8F0', 0.40)}</param><param name="radius"><real value="0.30"/></param>`
        + `<param name="origin"><vector><x>0.42</x><y>-0.02</y></vector></param></layer>`;
      particles.push(animatedGroup(`WeatherCloud_${i}`, safeEndFrame, x0, y, x1, y, cloud));
    }
  } else if (weather === 'fog') {
    for (let i = 0; i < 5; i++) {
      const y = -1.6 + i * 0.55;
      const x0 = -0.8 + (i % 2) * 0.9;
      const x1 = x0 - (i % 2 === 0 ? 1.1 : -1.1);
      const band = `<layer type="rectangle" active="true" version="0.2" desc="FogBand_${i}">`
        + `<param name="color">${colorParamXml(tintHex, 0.14 + intensity * 0.16)}</param>`
        + `<param name="point1"><vector><x>-5.8</x><y>0.38</y></vector></param>`
        + `<param name="point2"><vector><x>5.8</x><y>-0.38</y></vector></param>`
        + `</layer>`;
      particles.push(animatedGroup(`FogDrift_${i}`, safeEndFrame, x0, y, x1, y, band));
    }
  } else if (weather === 'dust_motes') {
    const count = Math.round(14 + intensity * 10);
    for (let i = 0; i < count; i++) {
      const x0 = -3.8 + seededRand(i * 3 + 51) * 7.6;
      const y0 = -1.0 + seededRand(i * 3 + 52) * 3.0;
      const dx = (seededRand(i * 3 + 53) - 0.5) * 0.65;
      const dy = (seededRand(i * 3 + 54) - 0.35) * 0.45;
      const r = 0.018 + seededRand(i + 29) * 0.022;
      const mote = `<layer type="circle" active="true" version="0.2" desc="DustMote_${i}">`
        + `<param name="color">${colorParamXml('#FEF3C7', 0.36 + intensity * 0.24)}</param>`
        + `<param name="radius"><real value="${r.toFixed(3)}"/></param>`
        + `<param name="origin"><vector><x>0</x><y>0</y></vector></param>`
        + `</layer>`;
      particles.push(animatedGroup(`DustFloat_${i}`, safeEndFrame, x0, y0, x0 + dx, y0 + dy, mote));
    }
  }

  return `<layer type="group" active="true" version="0.1" desc="Weather_${weather}">`
    + `<param name="amount"><real value="${intensity}"/></param>`
    + `<param name="canvas"><canvas end-time="${safeEndFrame}f">`
    + `<layer type="solid_color" active="false" desc="WeatherTint_${weather}">`
    + `<param name="amount"><real value="0"/></param>`
    + `<param name="color">${colorParamXml(tintHex, 1)}</param>`
    + `</layer>`
    + particles.join('')
    + `</canvas></param></layer>`;
}

export { ALL_ENVIRONMENT_TYPES, resolveLightingPreset };
