import fs from 'node:fs';
import path from 'node:path';
import type { EnvironmentType, TimeOfDayPreset, WeatherEffectType } from '../types.ts';
import { ALL_ENVIRONMENT_TYPES, resolveParallaxDepths, resolveLightingPreset, computeEnvironmentPackHash, isIndoorEnvironmentType, ENV_V2_TEMPLATE_ID, ENV_V2_TEMPLATE_VERSION } from './environmentSchema.ts';
import type { EnvironmentPackManifest } from './environmentSchema.ts';

function villageLayer(name: string, time: TimeOfDayPreset): string {
  const night = time === 'night' || time === 'dusk';
  const sky = time === 'night' ? '#101B35' : time === 'sunset' ? '#F3A078' : '#79C7E8';
  const roof = night ? '#493D38' : '#76513B';
  const art: Record<string,string> = {
    sky: `<defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="${sky}"/><stop offset="1" stop-color="#F5D7A0"/></linearGradient></defs><rect width="1600" height="900" fill="url(#sky)"/><circle cx="1280" cy="170" r="66" fill="${night ? '#F5E8B0' : '#FFF1A8'}"/><g fill="#FFF" opacity=".55"><path d="M170 190q30-48 72-8 36-48 78 5 44-2 46 36H150q-18-20 20-33z"/><path d="M900 120q26-38 61-5 35-40 70 4 40 0 42 29H885q-13-16 15-28z"/></g>`,
    far: '<path d="M0 565Q210 430 420 545T840 525T1260 520T1600 500V900H0Z" fill="#789C72"/><path d="M0 700Q300 635 600 680T1200 665T1600 650V900H0Z" fill="#8BA968"/><g fill="#315D43"><path d="M90 570l45-130 45 130zM118 500h34v120h-34zM1390 565l50-150 50 150zM1428 490h30v135h-30z"/></g>',
    mid: `<g><path d="M120 570V365h270v205z" fill="#E8D3A5" stroke="#78553D" stroke-width="12"/><path d="M90 380l165-130 165 130z" fill="${roof}" stroke="#4A342A" stroke-width="14"/><path d="M225 570V440h70v130z" fill="#6D4935"/><rect x="150" y="420" width="55" height="55" fill="#8FD2E8" stroke="#684B38" stroke-width="9"/></g><g><path d="M1030 590V390h310v200z" fill="#D7BE8C" stroke="#73533A" stroke-width="12"/><path d="M995 405l190-145 190 145z" fill="${roof}" stroke="#4A342A" stroke-width="14"/><path d="M1150 590V455h78v135z" fill="#674630"/><rect x="1065" y="435" width="58" height="55" fill="#8FD2E8" stroke="#684B38" stroke-width="8"/></g><g fill="#3C794B"><path d="M550 650q-80-120-10-190 80 40 10 190zM620 650q-15-150 75-180 45 90-75 180zM880 650q-70-130 0-200 85 50 0 200z"/></g><path d="M0 650H1600" stroke="#6A4A32" stroke-width="12"/>`,
    ground: '<rect y="640" width="1600" height="260" fill="#759B4E"/><path d="M0 770Q360 700 700 760T1300 750T1600 735V900H0Z" fill="#B58A55"/><path d="M0 815Q350 760 700 810T1400 790T1600 800" fill="none" stroke="#D5B17A" stroke-width="18"/><g stroke="#547B3C" stroke-width="5"><path d="M50 720l-12-38m12 38 18-30M430 745l-8-35m8 35 19-28M870 730l-12-40m12 40 20-30M1500 725l-10-38m10 38 18-28"/></g>',
    foreground: '<g fill="#24583C"><path d="M0 900V810q50-120 110-10 45-150 105-5 45-95 100 15v90z"/><path d="M1250 900v-85q55-140 115-8 48-120 105 0 45-100 130 10v83z"/></g><g stroke="#6B4B2E" stroke-width="13" fill="none"><path d="M0 835h430M1170 830h430"/><path d="M70 800v95m90-95v95m90-95v95m90-95v95m820-95v95m90-95v95m90-95v95m90-95v95"/></g>'
  };
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900" data-environment="village" data-layer="${name}">${art[name] ?? ''}</svg>`;
}

function layerSvg(name: string, env: EnvironmentType, time: TimeOfDayPreset): string {
  if (env === 'village') return villageLayer(name, time);
  const grade = resolveLightingPreset(time);
  const ground = /water|river|beach/i.test(env) ? '#3B91A6' : '#6C9A55';
  const buildings = ['market','city','street'].includes(env)
    ? '<path d="M90 650V300h260v350zM400 650V220h300v430zM1050 650V330h360v320z" fill="#A58B73" stroke="#594A3D" stroke-width="14"/><g fill="#FDE68A"><rect x="135" y="390" width="60" height="85"/><rect x="240" y="390" width="60" height="85"/><rect x="465" y="330" width="65" height="90"/><rect x="570" y="330" width="65" height="90"/></g>'
    : '<path d="M120 600V380h280v220zM1040 610V400h330v210z" fill="#D8C49A" stroke="#76543A" stroke-width="12"/><path d="M85 395l175-135 175 135zM1000 415l205-150 205 150z" fill="#80583E"/>';
  const art: Record<string,string> = {
    sky: `<defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="${grade.skyTop}"/><stop offset="1" stop-color="${grade.skyBottom}"/></linearGradient></defs><rect width="1600" height="900" fill="url(#g)"/><circle cx="1280" cy="170" r="65" fill="${grade.celestialHex}"/>`,
    far: `<path d="M0 570Q350 360 700 550T1400 500T1600 520V900H0Z" fill="#7895A0"/>${buildings}`,
    mid: '<g fill="#326A45"><path d="M40 650l80-210 80 210zM1250 650l90-230 90 230z"/></g><path d="M0 660H1600" stroke="#5B7046" stroke-width="24"/>',
    ground: `<rect y="650" width="1600" height="250" fill="${ground}"/><path d="M0 760Q400 680 800 760T1600 745V900H0Z" fill="#B68B55"/>${env === 'river' || env === 'beach' ? '<path d="M0 640q250-45 500 0t500 0 600 0v260H0z" fill="#3B91A6"/>' : ''}`,
    foreground: '<path d="M0 900V820q120-150 240 0 110-130 220 0v80zM1180 900v-80q120-140 240 0 80-100 180 0v80z" fill="#285B3D"/>'
  };
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900" data-environment="${env}" data-layer="${name}">${art[name] ?? ''}</svg>`;
}

export function materializeEnvironmentPack(input: {
  environmentType: EnvironmentType; timeOfDay: TimeOfDayPreset; weather?: WeatherEffectType;
  cacheRootDir: string; lightingTintHex?: string; parallaxDepths?: any;
}): { manifest: EnvironmentPackManifest } {
  if (!ALL_ENVIRONMENT_TYPES.includes(input.environmentType)) throw new Error('Unsupported environment type');
  const weather = input.weather ?? 'none';
  const packHash = computeEnvironmentPackHash({ environmentType: input.environmentType, timeOfDay: input.timeOfDay, weather, lightingTintHex: input.lightingTintHex });
  const root = path.join(input.cacheRootDir, 'environments', input.environmentType, packHash);
  fs.mkdirSync(root, { recursive: true });
  const names = ['sky','far','mid','ground','foreground'] as const;
  const layers = {} as Record<typeof names[number], string>;
  const assetHashes = {} as Record<typeof names[number], string>;
  for (const name of names) {
    const file = path.join(root, `${name}.svg`);
    fs.writeFileSync(file, layerSvg(name, input.environmentType, input.timeOfDay));
    layers[name] = file; assetHashes[name] = packHash;
  }
  const manifest: EnvironmentPackManifest = {
    schemaVersion: 1, templateId: ENV_V2_TEMPLATE_ID, version: ENV_V2_TEMPLATE_VERSION,
    environmentType: input.environmentType, kind: isIndoorEnvironmentType(input.environmentType) ? 'indoor' : 'outdoor',
    timeOfDay: input.timeOfDay, weather, packId: `${input.environmentType}-${packHash}`, packHash,
    layers, assetHashes, parallaxDepths: resolveParallaxDepths(input.parallaxDepths), generatedAt: new Date().toISOString(),
  };
  return { manifest };
}

export function buildWeatherEffectsXml(input: { weather?: WeatherEffectType; intensity?: number; endFrame: number; indoor?: boolean; fogHex?: string }): string {
  const weather = input.weather ?? 'none';
  if (!weather || weather === 'none') return '';
  if (input.indoor && ['rain','clouds','fog','wind','falling_leaves'].includes(weather)) return '';
  const intensity = Math.max(0, Math.min(1, input.intensity ?? 0.5));
  return `<layer type="group" desc="Weather_${weather}"><param name="amount"><real>${intensity}</real></param><param name="end_frame"><integer>${input.endFrame}</integer></param><param name="color"><color>${input.fogHex ?? '#FFFFFF'}</color></param></layer>`;
}
export { ALL_ENVIRONMENT_TYPES, resolveLightingPreset };
