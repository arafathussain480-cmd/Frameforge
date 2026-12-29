import fs from 'node:fs';
import path from 'node:path';
import type { EnvironmentType, TimeOfDayPreset, WeatherEffectType } from '../types.ts';
import { ALL_ENVIRONMENT_TYPES, resolveParallaxDepths, resolveLightingPreset, computeEnvironmentPackHash, isIndoorEnvironmentType, ENV_V2_TEMPLATE_ID, ENV_V2_TEMPLATE_VERSION } from './environmentSchema.ts';
import type { EnvironmentPackManifest } from './environmentSchema.ts';

function villageLayer(name: string, time: TimeOfDayPreset): string {
  const grade = resolveLightingPreset(time);
  const night = time === 'night';
  const dusk = time === 'dusk' || time === 'sunset';
  const roof = night ? '#53616B' : dusk ? '#745D52' : '#557783';
  const roofLight = night ? '#81909A' : '#A9BEC1';
  const wall = night ? '#827B6D' : '#D8C19A';
  const wallShade = night ? '#554F4A' : '#A98965';
  const leaf = night ? '#28533F' : '#32764B';
  const leafLight = night ? '#47775A' : '#65A85F';
  const field = night ? '#345744' : dusk ? '#65834A' : '#83A957';
  const water = night ? '#304D62' : '#5C9CA5';
  const windowGlow = night ? '#FFE7A3' : '#8EC8D6';
  const sunY = grade.celestialY < 0 ? 185 : 155;

  const art: Record<string, string> = {
    sky:
      '<defs><linearGradient id="villageSky" x1="0" y1="0" x2="0" y2="1">' +
      '<stop stop-color="' + grade.skyTop + '"/><stop offset=".58" stop-color="' + grade.skyMid + '"/><stop offset="1" stop-color="' + grade.skyBottom + '"/>' +
      '</linearGradient><radialGradient id="villageSun"><stop stop-color="' + grade.celestialHex + '" stop-opacity=".95"/><stop offset=".34" stop-color="' + grade.celestialHex + '" stop-opacity=".34"/><stop offset="1" stop-color="' + grade.celestialHex + '" stop-opacity="0"/></radialGradient>' +
      '<linearGradient id="horizonMist" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#FFFFFF" stop-opacity="0"/><stop offset="1" stop-color="#FFF7E7" stop-opacity=".28"/></linearGradient></defs>' +
      '<rect width="1600" height="900" fill="url(#villageSky)"/><circle cx="1270" cy="' + sunY + '" r="190" fill="url(#villageSun)"/>' +
      '<circle cx="1270" cy="' + sunY + '" r="54" fill="' + grade.celestialHex + '" opacity=".92"/>' +
      '<g fill="#FFFFFF" opacity="' + (night ? '.08' : '.42') + '">' +
      '<path d="M115 215q35-58 88-12 42-56 91 6 52-4 58 39H90q-20-20 25-33z"/>' +
      '<path d="M680 145q28-43 70-7 40-48 83 5 44-1 49 32H665q-16-18 15-30z"/>' +
      '<path d="M1060 300q25-35 57-5 34-39 69 3 38-1 41 27h-180q-13-15 13-25z"/></g>' +
      (night ? '<g fill="#FFF8D6" opacity=".8"><circle cx="210" cy="105" r="3"/><circle cx="410" cy="180" r="2.5"/><circle cx="760" cy="85" r="3"/><circle cx="1010" cy="115" r="2"/><circle cx="1450" cy="95" r="3"/><circle cx="1350" cy="260" r="2"/></g>' : '') +
      '<path d="M0 510Q240 465 430 500T820 475T1210 495T1600 460V700H0Z" fill="url(#horizonMist)"/>',

    far:
      '<defs><linearGradient id="farField" x1="0" y1="0" x2="0" y2="1"><stop stop-color="' + leafLight + '"/><stop offset="1" stop-color="' + field + '"/></linearGradient>' +
      '<pattern id="farRiceRows" width="42" height="24" patternUnits="userSpaceOnUse"><path d="M0 20Q20 9 42 20" fill="none" stroke="' + (night ? '#63816B' : '#A7C17B') + '" stroke-width="3" opacity=".55"/></pattern></defs>' +
      '<path d="M0 535Q170 445 355 520T730 505T1110 490T1600 510V900H0Z" fill="#6D9270"/>' +
      '<path d="M0 610Q220 540 460 610T930 590T1320 570T1600 600V900H0Z" fill="url(#farField)"/>' +
      '<path d="M0 610Q220 540 460 610T930 590T1320 570T1600 600V900H0Z" fill="url(#farRiceRows)" opacity=".7"/>' +
      '<path d="M0 700Q260 625 520 690T1050 675T1600 660V900H0Z" fill="' + (night ? '#315743' : '#739A51') + '"/>' +
      '<path d="M0 700Q260 625 520 690T1050 675T1600 660V900H0Z" fill="url(#farRiceRows)" opacity=".5"/>' +
      '<g fill="' + (night ? '#1D4336' : '#285A3D') + '">' +
      '<path d="M115 590q-38-105 8-190 56 57 22 190z"/><path d="M137 470q-85-74-112-22 48 42 112 22z"/><path d="M138 450q42-83 93-64-22 55-93 64z"/>' +
      '<path d="M1390 590q-42-118 8-212 64 62 28 212z"/><path d="M1410 445q-90-70-128-15 54 42 128 15z"/><path d="M1410 420q50-85 104-60-28 58-104 60z"/>' +
      '<path d="M750 590l35-125 35 125zM770 500h30v120h-30z"/><path d="M1010 600l45-155 45 155zM1040 500h28v125h-28z"/></g>' +
      '<g fill="' + roof + '" stroke="' + wallShade + '" stroke-width="7" opacity=".85">' +
      '<path d="M470 585V520l90-65 95 65v65z"/><path d="M455 520l105-82 112 82z"/>' +
      '<path d="M1160 570V510l74-54 80 54v60z"/><path d="M1145 510l90-70 95 70z"/></g>' +
      '<path d="M0 740Q300 690 600 735T1200 720T1600 710" fill="none" stroke="' + (night ? '#7B956C' : '#C1CC8C') + '" stroke-width="8" opacity=".45"/>',

    mid:
      '<defs><linearGradient id="mudWall" x1="0" y1="0" x2="0" y2="1"><stop stop-color="' + wall + '"/><stop offset="1" stop-color="' + wallShade + '"/></linearGradient>' +
      '<linearGradient id="tinRoof" x1="0" y1="0" x2="0" y2="1"><stop stop-color="' + roofLight + '"/><stop offset=".55" stop-color="' + roof + '"/><stop offset="1" stop-color="' + (night ? '#34424D' : '#3D5B66') + '"/></linearGradient>' +
      '<pattern id="tinRibs" width="22" height="22" patternUnits="userSpaceOnUse"><path d="M4 0V22M13 0V22" stroke="#E6F0E9" stroke-width="3" opacity=".22"/></pattern>' +
      '<pattern id="mudTexture" width="48" height="36" patternUnits="userSpaceOnUse"><path d="M4 9l9-3m15 20 8-4M18 31l5-2" stroke="#765C43" stroke-width="2" opacity=".18"/></pattern></defs>' +
      '<ellipse cx="330" cy="706" rx="285" ry="34" fill="#182C25" opacity=".18"/>' +
      '<path d="M95 485L300 385L525 485V695H95Z" fill="url(#mudWall)" stroke="#795D43" stroke-width="12" stroke-linejoin="round"/><path d="M95 485L300 385L525 485V695H95Z" fill="url(#mudTexture)"/>' +
      '<path d="M65 485L300 345L555 485L525 510L300 405L95 510Z" fill="url(#tinRoof)" stroke="#344C57" stroke-width="13" stroke-linejoin="round"/>' +
      '<path d="M65 485L300 345L555 485L525 510L300 405L95 510Z" fill="url(#tinRibs)"/><path d="M86 490L300 372L536 490" fill="none" stroke="#D7E1D8" stroke-width="8" opacity=".55"/>' +
      '<path d="M115 690H535" stroke="#6E4D34" stroke-width="22"/><path d="M222 545V690H320V545Q272 500 222 545Z" fill="#60422F" stroke="#3F3027" stroke-width="10"/>' +
      '<path d="M240 560Q270 520 302 560V690H240Z" fill="#8C6444"/><circle cx="299" cy="620" r="7" fill="#E9C77B"/>' +
      '<rect x="130" y="535" width="68" height="62" rx="3" fill="' + windowGlow + '" stroke="#634A37" stroke-width="10"/><path d="M164 535V597M130 566H198" stroke="#634A37" stroke-width="8"/>' +
      '<path d="M112 610H200" stroke="#F0D7AE" stroke-width="7" opacity=".4"/>' +
      '<ellipse cx="1200" cy="716" rx="330" ry="38" fill="#182C25" opacity=".2"/>' +
      '<path d="M950 500L1180 390L1450 500V690H950Z" fill="url(#mudWall)" stroke="#795D43" stroke-width="12"/>' +
      '<path d="M920 500L1180 350L1480 500L1450 522L1180 410L950 522Z" fill="url(#tinRoof)" stroke="#344C57" stroke-width="13"/>' +
      '<path d="M920 500L1180 350L1480 500L1450 522L1180 410L950 522Z" fill="url(#tinRibs)"/><path d="M980 690H1445" stroke="#6E4D34" stroke-width="22"/>' +
      '<path d="M1020 535V690M1400 535V690" stroke="#795B3E" stroke-width="18"/><path d="M1000 530H1420" stroke="#76543A" stroke-width="16"/>' +
      '<rect x="1080" y="535" width="90" height="72" fill="' + windowGlow + '" stroke="#634A37" stroke-width="10"/><path d="M1125 535V607M1080 570H1170" stroke="#634A37" stroke-width="8"/>' +
      '<path d="M1225 545V690H1330V545Q1278 500 1225 545Z" fill="#60422F" stroke="#3F3027" stroke-width="10"/><circle cx="1310" cy="620" r="7" fill="#E9C77B"/>' +
      '<path d="M950 625H1450" stroke="#D9C29B" stroke-width="6" opacity=".35"/>' +
      '<g fill="' + leaf + '" stroke="#1D5038" stroke-width="7"><path d="M640 690Q555 520 625 445Q705 500 640 690Z"/><path d="M650 690Q680 485 770 465Q790 580 650 690Z"/>' +
      '<path d="M650 690Q530 590 520 505Q615 500 650 690Z"/><path d="M820 690Q770 530 825 455Q895 510 820 690Z"/><path d="M820 690Q885 520 965 520Q950 610 820 690Z"/></g>' +
      '<g fill="none" stroke="' + leafLight + '" stroke-width="8" opacity=".75"><path d="M650 680Q600 550 625 465M650 680Q700 535 760 485M650 680Q580 590 540 520M820 680Q800 545 830 475M820 680Q880 555 945 530"/></g>' +
      '<path d="M440 665L610 665L680 690L470 690Z" fill="#956A42" stroke="#61442E" stroke-width="9"/><path d="M470 660V700M630 660V700" stroke="#60452F" stroke-width="10"/>' +
      '<g fill="#FDE68A" opacity="' + (night ? '.95' : '.4') + '"><rect x="260" y="575" width="12" height="12"/><rect x="1260" y="570" width="12" height="12"/></g>',

    ground:
      '<defs><linearGradient id="groundGrass" x1="0" y1="0" x2="0" y2="1"><stop stop-color="' + leafLight + '"/><stop offset="1" stop-color="' + field + '"/></linearGradient>' +
      '<pattern id="riceTexture" width="34" height="30" patternUnits="userSpaceOnUse"><path d="M8 28q-8-16 0-25m0 25q9-15 16-22m-16 22q-2-12-10-18" fill="none" stroke="' + (night ? '#86A67B' : '#D3E0A4') + '" stroke-width="3" opacity=".5"/></pattern></defs>' +
      '<rect y="690" width="1600" height="210" fill="url(#groundGrass)"/><path d="M0 800Q280 720 560 790T1110 785T1600 760V900H0Z" fill="' + field + '"/>' +
      '<path d="M0 800Q280 720 560 790T1110 785T1600 760V900H0Z" fill="url(#riceTexture)" opacity=".75"/>' +
      '<path d="M-80 900Q240 735 550 785T980 900Z" fill="#A97C4E"/><path d="M-80 900Q240 735 550 785T980 900" fill="none" stroke="#D4AE78" stroke-width="18"/>' +
      '<path d="M1070 900Q1100 785 1240 765Q1390 760 1510 850L1600 900Z" fill="' + water + '" stroke="#355E57" stroke-width="10"/><path d="M1100 850Q1240 785 1400 835" fill="none" stroke="#C3E3D3" stroke-width="9" opacity=".55"/>' +
      '<path d="M1110 850Q1200 825 1290 840L1335 865L1140 875Z" fill="#956A42" stroke="#61442E" stroke-width="8"/>' +
      '<path d="M-40 900Q245 765 550 810" fill="none" stroke="#E5C494" stroke-width="7" opacity=".65"/>' +
      '<g fill="none" stroke="' + leaf + '" stroke-width="7" stroke-linecap="round"><path d="M80 800q-20-50-8-90m8 90q18-50 38-67M390 790q-16-44-4-82m4 82q18-40 40-54M900 810q-18-45-8-82m8 82q18-42 40-57M1450 785q-14-44-2-75m2 75q18-40 36-52"/></g>' +
      '<g fill="' + (night ? '#D9E5A5' : '#F5E7A7') + '" opacity=".65"><circle cx="160" cy="820" r="5"/><circle cx="470" cy="850" r="4"/><circle cx="1120" cy="825" r="5"/><circle cx="1510" cy="850" r="4"/></g>',

    foreground:
      '<defs><linearGradient id="fgLeaf" x1="0" y1="0" x2="1" y2="1"><stop stop-color="' + leafLight + '"/><stop offset="1" stop-color="' + leaf + '"/></linearGradient></defs>' +
      '<g fill="url(#fgLeaf)" stroke="#1D5038" stroke-width="8"><path d="M0 900V805Q45 690 105 810Q160 665 225 810Q280 705 340 830V900Z"/>' +
      '<path d="M1260 900V820Q1310 680 1370 810Q1430 660 1490 810Q1540 700 1600 820V900Z"/><path d="M360 900Q350 780 420 730Q480 800 470 900Z"/><path d="M1100 900Q1085 790 1150 740Q1210 805 1200 900Z"/></g>' +
      '<g fill="none" stroke="#B3D18A" stroke-width="7" opacity=".7"><path d="M55 895Q65 790 105 760M145 895Q180 790 225 770M1320 895Q1340 790 1370 765M1460 895Q1480 790 1510 770"/></g>' +
      '<g stroke="#684A30" stroke-width="14" fill="none"><path d="M0 850H1600M0 895H1600"/><path d="M70 820V900M210 820V900M350 820V900M490 820V900M630 820V900M770 820V900M910 820V900M1050 820V900M1190 820V900M1330 820V900M1470 820V900"/></g>' +
      '<g fill="#E7C879"><circle cx="90" cy="770" r="10"/><circle cx="275" cy="795" r="8"/><circle cx="1390" cy="775" r="10"/><circle cx="1530" cy="790" r="8"/></g>'
  };
  return '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900" data-environment="village" data-layer="' + name + '">' + (art[name] ?? '') + '</svg>';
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
