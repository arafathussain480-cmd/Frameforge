import type { EnvironmentType, TimeOfDayPreset } from '../types.ts';
import { resolveLightingPreset, type EnvironmentLayerName, type LightingGradePreset } from './environmentSchema.ts';
import { deriveHighlightHex, deriveShadeHex } from '../rigs/rig-v2/characterRigSchema.ts';

function esc(s: string): string {
  return s.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function wrapSvg(
  env: EnvironmentType,
  layer: EnvironmentLayerName,
  time: TimeOfDayPreset,
  defs: string,
  body: string,
): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900" data-environment="${esc(env)}" data-layer="${esc(layer)}" data-time="${esc(time)}"><defs>${defs}</defs>${body}</svg>`;
}

function palmTree(x: number, groundY: number, scale: number, frondColor: string, trunkColor: string, lean = 26): string {
  const tx = x + lean * scale;
  const ty = groundY - 235 * scale;
  return `<path d="M${x - 10 * scale} ${groundY} Q${x + lean * 0.35 * scale} ${groundY - 120 * scale} ${tx - 5 * scale} ${ty} L${tx + 6 * scale} ${ty} Q${x + lean * 0.45 * scale + 12 * scale} ${groundY - 120 * scale} ${x + 12 * scale} ${groundY} Z" fill="${trunkColor}"/>`
    + `<path d="M${tx} ${ty} Q${tx - 78 * scale} ${ty - 44 * scale} ${tx - 118 * scale} ${ty + 18 * scale} Q${tx - 58 * scale} ${ty - 14 * scale} ${tx} ${ty + 8 * scale}Z" fill="${frondColor}"/>`
    + `<path d="M${tx} ${ty} Q${tx + 76 * scale} ${ty - 48 * scale} ${tx + 124 * scale} ${ty + 14 * scale} Q${tx + 56 * scale} ${ty - 16 * scale} ${tx} ${ty + 8 * scale}Z" fill="${frondColor}"/>`
    + `<path d="M${tx} ${ty} Q${tx - 46 * scale} ${ty - 78 * scale} ${tx - 76 * scale} ${ty - 44 * scale} Q${tx - 24 * scale} ${ty - 32 * scale} ${tx} ${ty + 2 * scale}Z" fill="${deriveHighlightHex(frondColor, 1.15)}"/>`
    + `<path d="M${tx} ${ty} Q${tx + 44 * scale} ${ty - 82 * scale} ${tx + 82 * scale} ${ty - 42 * scale} Q${tx + 28 * scale} ${ty - 30 * scale} ${tx} ${ty + 2 * scale}Z" fill="${deriveHighlightHex(frondColor, 1.12)}"/>`
    + `<path d="M${tx} ${ty} Q${tx - 12 * scale} ${ty - 62 * scale} ${tx + 8 * scale} ${ty - 92 * scale} Q${tx + 18 * scale} ${ty - 48 * scale} ${tx + 4 * scale} ${ty + 4 * scale}Z" fill="${deriveShadeHex(frondColor, 0.85)}"/>`;
}

function leafyTree(x: number, groundY: number, scale: number, foliageHex: string, trunkHex = '#5D4037'): string {
  const dark = deriveShadeHex(foliageHex, 0.78);
  const light = deriveHighlightHex(foliageHex, 1.22);
  return `<path d="M${x - 16 * scale} ${groundY} L${x - 10 * scale} ${groundY - 125 * scale} H${x + 10 * scale} L${x + 18 * scale} ${groundY} Z" fill="${trunkHex}"/>`
    + `<ellipse cx="${x - 36 * scale}" cy="${groundY - 140 * scale}" rx="${68 * scale}" ry="${52 * scale}" fill="${dark}"/>`
    + `<ellipse cx="${x + 40 * scale}" cy="${groundY - 135 * scale}" rx="${64 * scale}" ry="${48 * scale}" fill="${dark}"/>`
    + `<ellipse cx="${x}" cy="${groundY - 178 * scale}" rx="${86 * scale}" ry="${68 * scale}" fill="${foliageHex}"/>`
    + `<ellipse cx="${x - 26 * scale}" cy="${groundY - 196 * scale}" rx="${48 * scale}" ry="${34 * scale}" fill="${light}" opacity="0.72"/>`;
}

function bdCottage(x: number, groundY: number, w: number, h: number, wallHex: string, roofHex: string, winHex: string, isNight: boolean): string {
  const overhang = 28;
  const rx = x - overhang;
  const rw = w + overhang * 2;
  const roofPeak = groundY - h - 78;
  const verandaH = h * 0.62;
  const glow = isNight ? ` opacity="0.95"` : ` opacity="0.78"`;
  const roofRibs = Array.from({ length: 8 }, (_, i) => {
    const t = (i + 1) / 9;
    const topX = x + w * 0.14 + w * 0.72 * t;
    const bottomX = rx + rw * t;
    return `<path d="M${topX.toFixed(1)} ${(roofPeak + 3).toFixed(1)} L${bottomX.toFixed(1)} ${(groundY - h + 6).toFixed(1)}"/>`;
  }).join('');
  return `<rect x="${x}" y="${groundY - h}" width="${w}" height="${h}" rx="4" fill="${wallHex}" stroke="${deriveShadeHex(wallHex, 0.65)}" stroke-width="3"/>`
    + `<rect x="${x}" y="${groundY - 26}" width="${w}" height="26" fill="${deriveShadeHex(wallHex, 0.72)}"/>`
    + `<rect x="${x - 14}" y="${groundY - verandaH}" width="${w + 28}" height="10" fill="${deriveShadeHex(roofHex, 0.78)}"/>`
    + `<rect x="${x + 8}" y="${groundY - verandaH + 10}" width="10" height="${verandaH - 10}" fill="#5D4037"/>`
    + `<rect x="${x + w - 18}" y="${groundY - verandaH + 10}" width="10" height="${verandaH - 10}" fill="#5D4037"/>`
    + `<polygon points="${rx},${groundY - h + 6} ${x + w * 0.14},${roofPeak} ${x + w * 0.86},${roofPeak} ${rx + rw},${groundY - h + 6}" fill="${roofHex}" stroke="${deriveShadeHex(roofHex, 0.6)}" stroke-width="3"/>`
    + `<line x1="${x + w * 0.14}" y1="${roofPeak}" x2="${x + w * 0.86}" y2="${roofPeak}" stroke="${deriveHighlightHex(roofHex, 1.3)}" stroke-width="5"/>`
    + `<g data-roof="tinRibs" fill="none" stroke="${deriveShadeHex(roofHex, 0.72)}" stroke-width="4" opacity="0.72">${roofRibs}</g>`
    + `<g data-roof="tinRoofHighlights" fill="none" stroke="${deriveHighlightHex(roofHex, 1.35)}" stroke-width="2" opacity="0.62">${roofRibs}</g>`
    + `<rect x="${x + w * 0.42}" y="${groundY - h * 0.64}" width="${w * 0.16}" height="${h * 0.64}" rx="3" fill="#6D4C41" stroke="#3E2723" stroke-width="3"/>`
    + `<rect x="${x + w * 0.12}" y="${groundY - h * 0.54}" width="${w * 0.18}" height="${h * 0.28}" rx="3" fill="${winHex}" stroke="#4E342E" stroke-width="4"${glow}/>`
    + `<rect x="${x + w * 0.70}" y="${groundY - h * 0.54}" width="${w * 0.18}" height="${h * 0.28}" rx="3" fill="${winHex}" stroke="#4E342E" stroke-width="4"${glow}/>`;
}

function buildOutdoorSky(env: EnvironmentType, time: TimeOfDayPreset, g: LightingGradePreset): string {
  const stars = g.showStars
    ? [
        [140, 92, 2.8], [280, 148, 2.1], [440, 74, 3.2], [610, 130, 2.2], [790, 68, 2.8],
        [950, 118, 2.0], [1120, 82, 3.0], [1290, 140, 2.3], [1460, 86, 2.6], [360, 210, 1.8],
        [870, 198, 2.0], [1220, 205, 1.9], [680, 224, 1.7],
      ].map(([cx, cy, r], i) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#F8FAFC" opacity="${(0.55 + (i % 4) * 0.1).toFixed(2)}"/>`).join('')
    : '';
  const cx = 800 + g.celestialX * 190;
  const cy = 440 - g.celestialY * 180;
  const cr = g.celestialRadius * 135;
  const clouds = g.showClouds
    ? `<g opacity="0.68"><ellipse cx="320" cy="210" rx="120" ry="38" fill="#F8FAFC"/><ellipse cx="365" cy="186" rx="76" ry="42" fill="#FFFFFF"/><ellipse cx="265" cy="198" rx="64" ry="30" fill="#E2E8F0"/></g>`
      + `<g opacity="0.58"><ellipse cx="1180" cy="168" rx="138" ry="36" fill="#F8FAFC"/><ellipse cx="1225" cy="144" rx="82" ry="40" fill="#FFFFFF"/></g>`
    : '';
  const defs = `<linearGradient id="sky_${esc(env)}" x1="0" y1="0" x2="0" y2="1">`
    + `<stop offset="0%" stop-color="${g.skyTop}"/>`
    + `<stop offset="56%" stop-color="${g.skyMid}"/>`
    + `<stop offset="100%" stop-color="${g.skyBottom}"/></linearGradient>`
    + `<radialGradient id="glow_${esc(env)}" cx="50%" cy="50%" r="50%">`
    + `<stop offset="0%" stop-color="${g.celestialHex}" stop-opacity="0.95"/>`
    + `<stop offset="45%" stop-color="${g.celestialHex}" stop-opacity="0.34"/>`
    + `<stop offset="100%" stop-color="${g.celestialHex}" stop-opacity="0"/></radialGradient>`;
  const body = `<rect width="1600" height="900" fill="url(#sky_${esc(env)})"/>`
    + stars
    + `<circle cx="${cx}" cy="${cy}" r="${cr * 2.4}" fill="url(#glow_${esc(env)})"/>`
    + `<circle cx="${cx}" cy="${cy}" r="${cr}" fill="${g.celestialHex}" opacity="0.95"/>`
    + clouds
    + `<rect y="560" width="1600" height="340" fill="${g.fogHex}" opacity="0.16"/>`;
  return wrapSvg(env, 'sky', time, defs, body);
}

function buildIndoorRoomSky(env: EnvironmentType, time: TimeOfDayPreset, g: LightingGradePreset, wallTop: string, wallBot: string): string {
  const defs = `<linearGradient id="wall_${esc(env)}" x1="0" y1="0" x2="0" y2="1">`
    + `<stop offset="0%" stop-color="${wallTop}"/><stop offset="100%" stop-color="${wallBot}"/></linearGradient>`
    + `<linearGradient id="winSky_${esc(env)}" x1="0" y1="0" x2="0" y2="1">`
    + `<stop offset="0%" stop-color="${g.skyTop}"/><stop offset="100%" stop-color="${g.windowLightHex}"/></linearGradient>`;
  const body = `<rect width="1600" height="900" fill="url(#wall_${esc(env)})"/>`
    + `<rect x="0" y="0" width="1600" height="95" fill="${deriveShadeHex(wallTop, 0.72)}"/>`
    + `<rect x="0" y="545" width="1600" height="16" fill="${deriveShadeHex(wallBot, 0.74)}"/>`
    + `<rect x="0" y="561" width="1600" height="145" fill="${deriveShadeHex(wallBot, 0.88)}"/>`
    + `<rect x="0" y="88" width="1600" height="10" fill="${deriveHighlightHex(wallTop, 1.15)}" opacity="0.45"/>`;
  return wrapSvg(env, 'sky', time, defs, body);
}

function buildWindowCutout(x: number, y: number, w: number, h: number, g: LightingGradePreset, frameHex = '#4E342E'): string {
  return `<rect x="${x - 10}" y="${y - 10}" width="${w + 20}" height="${h + 24}" rx="4" fill="${frameHex}"/>`
    + `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${g.windowLightHex}"/>`
    + `<rect x="${x}" y="${y}" width="${w}" height="${h * 0.48}" fill="${g.skyMid}" opacity="0.55"/>`
    + `<line x1="${x + w / 2}" y1="${y}" x2="${x + w / 2}" y2="${y + h}" stroke="${frameHex}" stroke-width="10"/>`
    + `<line x1="${x}" y1="${y + h / 2}" x2="${x + w}" y2="${y + h / 2}" stroke="${frameHex}" stroke-width="10"/>`
    + `<rect x="${x - 18}" y="${y + h + 8}" width="${w + 36}" height="16" rx="3" fill="${deriveHighlightHex(frameHex, 1.25)}"/>`;
}

export function buildEnvironmentLayerSvg(
  env: EnvironmentType,
  layer: EnvironmentLayerName,
  time: TimeOfDayPreset,
): string {
  const g = resolveLightingPreset(time);
  const night = g.isNight;

  if (layer === 'sky') {
    switch (env) {
      case 'house': return buildIndoorRoomSky(env, time, g, '#E7D5C0', '#CBB094');
      case 'bedroom': return buildIndoorRoomSky(env, time, g, '#DDD6FE', '#A5B4FC');
      case 'classroom': return buildIndoorRoomSky(env, time, g, '#DCE7DE', '#B9CBBF');
      case 'office': return buildIndoorRoomSky(env, time, g, '#E2E8F0', '#CBD5E1');
      case 'hospital': return buildIndoorRoomSky(env, time, g, '#E0F2FE', '#CCFBF1');
      default: return buildOutdoorSky(env, time, g);
    }
  }

  switch (env) {
    case 'village': {
      if (layer === 'far') {
        const defs = `<linearGradient id="vf" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${night ? '#1E3A5F' : '#6F9C72'}"/><stop offset="100%" stop-color="${night ? '#0F172A' : '#4E7A55'}"/></linearGradient>`;
        const riceRows = Array.from({ length: 11 }, (_, i) => {
          const y = 566 + i * 17;
          return `<path d="M${-40 + i * 7} ${y} Q380 ${y - 32} 790 ${y + 2} T1640 ${y - 8}" stroke="${night ? '#284D38' : (i % 2 ? '#79A85D' : '#9ABF70')}" stroke-width="5" opacity="0.68" fill="none"/>`;
        }).join('');
        const body = `<path d="M0 540 Q240 430 500 510 T1060 475 T1600 515 V900 H0Z" fill="url(#vf)"/>`
          + `<path d="M0 580 Q320 500 690 565 T1360 540 T1600 570 V900 H0Z" fill="${night ? '#152A42' : '#58855D'}" opacity="0.9"/>`
          + `<g data-detail="farRiceRows">${riceRows}</g>`
          + palmTree(210, 565, 0.72, night ? '#1B3B2F' : '#2E6A3E', '#4E342E', 28)
          + palmTree(1370, 560, 0.78, night ? '#1B3B2F' : '#2E6A3E', '#4E342E', -24);
        return wrapSvg(env, layer, time, defs, body);
      }
      if (layer === 'mid') {
        const body = bdCottage(175, 665, 310, 175, '#E9D5B8', '#A14834', g.windowLightHex, night)
          + bdCottage(1040, 658, 355, 195, '#DFCCB0', '#7C5840', g.windowLightHex, night)
          + leafyTree(620, 660, 1.05, night ? '#1A402E' : '#2F7D3E')
          + leafyTree(855, 664, 0.88, night ? '#163628' : '#3E9149')
          + palmTree(525, 665, 0.92, night ? '#1E4633' : '#2B7A3B', '#5D4037', -32)
          + '<path d="M770 672 Q744 560 780 490 Q818 550 792 672Z" fill="#789B4C"/><path d="M780 505 Q690 430 625 472 Q690 486 780 526Z M780 505 Q868 420 934 466 Q870 482 780 526Z M780 505 Q752 390 786 360 Q820 424 780 526Z" fill="#4F9145" stroke="#326D39" stroke-width="5"/>'
          + '<g data-detail="bambooGrove" stroke-linecap="round"><path d="M930 674 Q916 550 936 430 M956 674 Q944 536 966 410 M982 674 Q974 560 990 458 M1008 674 Q1000 548 1016 430 M1034 674 Q1028 566 1042 462" stroke="#5F9147" stroke-width="14" fill="none"/><path d="M930 500 q-52 -50 -82 -24 q42 6 82 24 M966 474 q48 -52 82 -30 q-40 8 -82 30 M990 526 q-46 -42 -74 -18 q36 4 74 18 M1016 488 q50 -40 76 -14 q-38 4 -76 14" fill="#397A3D"/></g>'
          + '<g data-detail="villageFence" stroke="#815735" stroke-width="10" stroke-linecap="round"><path d="M80 682 Q400 672 720 682 M80 710 Q400 700 720 710"/><path d="M100 650 v72 M220 648 v72 M340 648 v72 M460 648 v72 M580 648 v72 M700 650 v72" /></g>'
          + `<path d="M0 660 Q800 642 1600 664 V710 H0Z" fill="${night ? '#1F3D2B' : '#4E8F43'}"/>`;
        return wrapSvg(env, layer, time, '', body);
      }
      if (layer === 'ground') {
        const defs = `<linearGradient id="vg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${night ? '#1E3A28' : '#5EA34B'}"/><stop offset="100%" stop-color="${night ? '#112218' : '#3A6E31'}"/></linearGradient>`
          + `<linearGradient id="vp" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="${night ? '#4A3B2B' : '#C8A16B'}"/><stop offset="100%" stop-color="${night ? '#3D3024' : '#B58B55'}"/></linearGradient>`;
        const riceTexture = Array.from({ length: 16 }, (_, i) => {
          const y = 676 + i * 11;
          return `<path d="M${i * 13} ${y} q42 -15 84 0 t84 0 t84 0 t84 0" stroke="${night ? '#274C2D' : '#A6C96C'}" stroke-width="3" opacity="0.55" fill="none"/>`;
        }).join('');
        const body = `<path d="M0 655 Q520 638 980 662 T1600 648 V900 H0Z" fill="url(#vg)"/>`
          + `<path d="M0 715 Q420 680 860 720 T1600 698 V790 Q1050 820 560 785 T0 808Z" fill="url(#vp)"/>`
          + `<g data-detail="riceTexture">${riceTexture}</g>`
          + `<path d="M1070 900 Q1100 816 1228 804 Q1388 786 1510 856 Q1550 884 1600 900 Z" fill="${night ? '#173D4A' : '#4A9BB0'}" stroke="${night ? '#2D6470' : '#A6DCE2'}" stroke-width="7"/>`
          + `<path d="M1120 882 Q1260 820 1450 862" fill="none" stroke="#C8EEF0" stroke-width="5" opacity="0.55"/>`
          + `<path d="M220 655 Q310 685 260 718" stroke="#A67C52" stroke-width="26" fill="none" opacity="0.55"/>`
          + '<ellipse cx="390" cy="842" rx="29" ry="8" fill="#3D2C22" opacity=".22"/><path d="M378 786 Q350 812 360 834 Q390 852 420 834 Q430 812 402 786Z" fill="#B9653F" stroke="#713F2D" stroke-width="4"/><ellipse cx="390" cy="786" rx="13" ry="6" fill="#D58A5C" stroke="#713F2D" stroke-width="3"/><path d="M370 810 Q390 824 412 810" stroke="#E5A078" stroke-width="5" fill="none"/>'
          + '<g data-detail="pondReeds" stroke="#477D3E" stroke-width="8" fill="none" stroke-linecap="round"><path d="M1320 842 q-16 -48 -5 -88 M1342 850 q10 -58 34 -82 M1460 865 q-5 -44 20 -70"/></g><g fill="#5F9D4E"><path d="M1315 762 q-36 -22 -52 -4 q32 8 52 4 M1376 768 q28 -26 50 -14 q-24 20 -50 14 M1480 795 q26 -26 44 -18 q-18 22 -44 18"/></g>';
        return wrapSvg(env, layer, time, defs, body);
      }
      return wrapSvg(env, layer, time, '',
        `<ellipse cx="60" cy="840" rx="185" ry="95" fill="${night ? '#0B1E14' : '#1E4D2B'}"/>`
        + `<ellipse cx="1540" cy="852" rx="195" ry="102" fill="${night ? '#0B1E14' : '#1B4326'}"/>`
        + `<path d="M120 900 Q135 760 180 710 Q152 795 165 900Z" fill="${night ? '#133120' : '#2C6A36'}"/>`
        + `<path d="M1440 900 Q1425 750 1390 700 Q1415 790 1408 900Z" fill="${night ? '#133120' : '#2C6A36'}"/>`
      );
    }

    case 'city': {
      if (layer === 'far') {
        const blocks = [
          [0, 310, 140], [130, 220, 130], [250, 340, 150], [390, 175, 165], [545, 290, 145],
          [680, 145, 185], [855, 260, 155], [1000, 195, 175], [1165, 315, 150], [1305, 235, 155], [1450, 290, 150],
        ];
        const body = blocks.map(([x, y, w], i) => {
          const fill = night ? (i % 2 === 0 ? '#111C32' : '#1A2945') : (i % 2 === 0 ? '#64748B' : '#475569');
          const wins = Array.from({ length: 6 }, (_, r) =>
            Array.from({ length: 3 }, (_, c) =>
              `<rect x="${x + 18 + c * 36}" y="${y + 26 + r * 42}" width="18" height="22" fill="${g.windowLightHex}" opacity="${((r + c + i) % 3 === 0 ? 0.85 : 0.25)}"/>`
            ).join('')
          ).join('');
          return `<rect x="${x}" y="${y}" width="${w}" height="${700 - y}" fill="${fill}"/>${wins}`;
        }).join('');
        return wrapSvg(env, layer, time, '', body);
      }
      if (layer === 'mid') {
        const shops: Array<[number, number, number, string, string]> = [
          [40, 440, 290, '#D97706', '#9A3412'],
          [360, 415, 340, '#0F766E', '#115E59'],
          [740, 450, 260, '#BE123C', '#881337'],
          [1040, 405, 330, '#4338CA', '#312E81'],
          [1400, 460, 200, '#475569', '#334155'],
        ];
        const body = shops.map(([x, y, w, wall, awn]) =>
          `<rect x="${x}" y="${y}" width="${w}" height="${680 - y}" fill="${night ? deriveShadeHex(wall, 0.55) : wall}" stroke="#1E293B" stroke-width="3"/>`
          + `<polygon points="${x - 10},${y + 92} ${x + w + 10},${y + 92} ${x + w},${y + 52} ${x},${y + 52}" fill="${awn}"/>`
          + `<rect x="${x + 26}" y="${y + 112}" width="${w - 52}" height="90" fill="${g.windowLightHex}" opacity="${night ? 0.9 : 0.72}"/>`
        ).join('');
        return wrapSvg(env, layer, time, '', body);
      }
      if (layer === 'ground') {
        const body = `<rect y="650" width="1600" height="58" fill="#94A3B8"/>`
          + `<rect y="708" width="1600" height="192" fill="#334155"/>`
          + Array.from({ length: 10 }, (_, i) => `<rect x="${i * 180 + 30}" y="795" width="96" height="12" rx="4" fill="#FDE047" opacity="0.82"/>`).join('');
        return wrapSvg(env, layer, time, '', body);
      }
      return wrapSvg(env, layer, time, '',
        `<rect x="115" y="470" width="18" height="430" fill="#1E293B"/><circle cx="124" cy="466" r="24" fill="${g.windowLightHex}" opacity="0.85"/>`
        + `<rect x="1465" y="490" width="22" height="410" fill="#0F172A"/><circle cx="1476" cy="485" r="26" fill="${g.windowLightHex}" opacity="0.85"/>`
      );
    }

    case 'street': {
      if (layer === 'far') {
        const body = `<path d="M0 440 H260 V360 H480 V470 H760 V340 H1020 V455 H1320 V370 H1600 V900 H0Z" fill="${night ? '#0F172A' : '#64748B'}"/>`
          + `<rect x="290" y="395" width="26" height="32" fill="${g.windowLightHex}" opacity="0.8"/>`
          + `<rect x="815" y="380" width="32" height="36" fill="${g.windowLightHex}" opacity="0.85"/>`
          + `<rect x="1370" y="408" width="28" height="32" fill="${g.windowLightHex}" opacity="0.75"/>`;
        return wrapSvg(env, layer, time, '', body);
      }
      if (layer === 'mid') {
        const lamp = (x: number) =>
          `<rect x="${x}" y="385" width="12" height="275" fill="#1E293B"/>`
          + `<path d="M${x + 6} 385 Q${x + 6} 350 ${x + 56} 350" stroke="#1E293B" stroke-width="8" fill="none"/>`
          + `<circle cx="${x + 56}" cy="364" r="56" fill="#FDE68A" opacity="${night ? 0.34 : 0.14}"/>`
          + `<rect x="${x + 42}" y="346" width="28" height="16" rx="4" fill="#FEF08A"/>`;
        const body = `<rect x="40" y="470" width="390" height="190" fill="${night ? '#334155' : '#D6C3A5'}" stroke="#1E293B" stroke-width="3"/>`
          + `<rect x="92" y="510" width="120" height="90" fill="${g.windowLightHex}" opacity="0.85"/>`
          + `<rect x="260" y="535" width="95" height="125" fill="#6D4C41"/>`
          + `<rect x="1140" y="445" width="420" height="215" fill="${night ? '#1E293B' : '#CBD5E1'}" stroke="#0F172A" stroke-width="3"/>`
          + `<path d="M1130 500 H1570 L1555 468 H1145Z" fill="#B91C1C"/>`
          + lamp(480) + lamp(1030)
          + `<path d="M0 320 Q800 375 1600 315" stroke="#0F172A" stroke-width="3" fill="none" opacity="0.5"/>`;
        return wrapSvg(env, layer, time, '', body);
      }
      if (layer === 'ground') {
        const body = `<rect y="655" width="1600" height="52" fill="#CBD5E1"/>`
          + `<rect y="707" width="1600" height="193" fill="#1F2937"/>`
          + `<rect y="707" width="1600" height="10" fill="#64748B"/>`
          + Array.from({ length: 8 }, (_, i) => `<rect x="${i * 215 + 24}" y="792" width="120" height="10" rx="4" fill="#FACC15" opacity="0.85"/>`).join('');
        return wrapSvg(env, layer, time, '', body);
      }
      return wrapSvg(env, layer, time, '',
        `<rect x="0" y="838" width="1600" height="62" fill="#0F172A" opacity="0.65"/>`
        + `<ellipse cx="1480" cy="842" rx="140" ry="70" fill="#1E293B" opacity="0.72"/>`
      );
    }

    case 'market': {
      if (layer === 'far') {
        const body = `<rect y="400" width="1600" height="300" fill="${night ? '#1E293B' : '#9CA3AF'}"/>`
          + Array.from({ length: 7 }, (_, i) => `<rect x="${i * 235 + 20}" y="${335 + (i % 3) * 28}" width="190" height="320" fill="${night ? '#0F172A' : '#6B7280'}"/>`).join('');
        return wrapSvg(env, layer, time, '', body);
      }
      if (layer === 'mid') {
        const stallColors = [['#DC2626', '#FEF3C7'], ['#0D9488', '#CCFBF1'], ['#D97706', '#FEF08A'], ['#7C3AED', '#EDE9FE']];
        const stalls = stallColors.map(([c1, c2], i) => {
          const x = 60 + i * 380;
          return `<rect x="${x + 18}" y="470" width="12" height="190" fill="#5D4037"/>`
            + `<rect x="${x + 286}" y="470" width="12" height="190" fill="#5D4037"/>`
            + `<polygon points="${x},475 ${x + 316},475 ${x + 294},412 ${x + 22},412" fill="${c1}"/>`
            + `<rect x="${x + 28}" y="585" width="260" height="75" fill="#78350F" stroke="#451A03" stroke-width="4"/>`
            + `<circle cx="${x + 86}" cy="570" r="24" fill="${c2}"/><circle cx="${x + 136}" cy="566" r="26" fill="#F97316"/>`
            + `<circle cx="${x + 190}" cy="570" r="24" fill="#22C55E"/><circle cx="${x + 236}" cy="572" r="22" fill="#EF4444"/>`;
        }).join('');
        const festoon = `<path d="M0 320 Q400 390 800 330 T1600 325" stroke="#292524" stroke-width="4" fill="none"/>`
          + Array.from({ length: 11 }, (_, i) => `<circle cx="${i * 145 + 70}" cy="${350 + (i % 2) * 18}" r="14" fill="${i % 2 === 0 ? '#FDE047' : '#FB923C'}"/>`).join('');
        return wrapSvg(env, layer, time, '', stalls + festoon);
      }
      if (layer === 'ground') {
        const body = `<rect y="655" width="1600" height="245" fill="${night ? '#3B2F2F' : '#B89B72'}"/>`
          + Array.from({ length: 12 }, (_, i) => `<line x1="${i * 145}" y1="655" x2="${i * 145 - 80}" y2="900" stroke="#785A3D" stroke-width="2" opacity="0.35"/>`).join('');
        return wrapSvg(env, layer, time, '', body);
      }
      return wrapSvg(env, layer, time, '', `<rect x="0" y="838" width="1600" height="62" fill="#451A03" opacity="0.45"/>`
        + `<polygon points="0,780 185,845 185,900 0,900" fill="#991B1B" opacity="0.72"/>`);
    }

    case 'park': {
      if (layer === 'far') {
        return wrapSvg(env, layer, time, '',
          `<path d="M0 555 Q340 435 760 530 T1600 490 V900 H0Z" fill="${night ? '#1B3B2E' : '#5EA86A'}"/>`
          + `<path d="M0 595 Q420 520 920 590 T1600 560 V900 H0Z" fill="${night ? '#143024' : '#4B9658'}"/>`);
      }
      if (layer === 'mid') {
        const body = leafyTree(220, 665, 1.15, night ? '#1C4B33' : '#2E8B57')
          + leafyTree(1360, 662, 1.22, night ? '#183F2B' : '#228B22')
          + leafyTree(780, 650, 0.78, night ? '#1D4D36' : '#3DA35D')
          + `<rect x="470" y="618" width="190" height="16" rx="4" fill="#92400E"/>`
          + `<rect x="470" y="592" width="190" height="16" rx="4" fill="#B45309"/>`
          + `<rect x="490" y="618" width="12" height="50" fill="#451A03"/><rect x="628" y="618" width="12" height="50" fill="#451A03"/>`
          + `<rect x="975" y="455" width="12" height="210" fill="#1E293B"/><circle cx="981" cy="445" r="20" fill="${g.windowLightHex}"/>`;
        return wrapSvg(env, layer, time, '', body);
      }
      if (layer === 'ground') {
        return wrapSvg(env, layer, time, '',
          `<rect y="652" width="1600" height="248" fill="${night ? '#1E3F29' : '#57A94E'}"/>`
          + `<path d="M0 735 Q450 690 920 735 T1600 715 V805 Q960 835 450 795 T0 820Z" fill="${night ? '#645A4D' : '#D6C29F'}"/>`);
      }
      return wrapSvg(env, layer, time, '',
        `<ellipse cx="75" cy="840" rx="185" ry="90" fill="${night ? '#0F291A' : '#1E6433'}"/>`
        + `<ellipse cx="1510" cy="848" rx="190" ry="95" fill="${night ? '#0F291A' : '#19542A'}"/>`
        + `<circle cx="150" cy="790" r="10" fill="#F43F5E"/><circle cx="195" cy="805" r="9" fill="#FACC15"/><circle cx="1430" cy="798" r="10" fill="#FB923C"/>`);
    }

    case 'forest': {
      if (layer === 'far') {
        const trunks = Array.from({ length: 14 }, (_, i) =>
          `<rect x="${i * 122 + 12}" y="120" width="${30 + (i % 3) * 14}" height="640" fill="${night ? '#11221B' : '#2D4F3C'}"/>`
        ).join('');
        return wrapSvg(env, layer, time, '',
          `<rect y="140" width="1600" height="760" fill="${night ? '#0E1F19' : '#3A664D'}" opacity="0.72"/>` + trunks);
      }
      if (layer === 'mid') {
        const body = leafyTree(170, 675, 1.35, night ? '#133123' : '#1E603A', '#3E2723')
          + leafyTree(540, 665, 1.15, night ? '#193C2A' : '#267346', '#4E342E')
          + leafyTree(1060, 668, 1.25, night ? '#143324' : '#20683E', '#3E2723')
          + leafyTree(1430, 678, 1.4, night ? '#112B1E' : '#1B5734', '#3E2723')
          + `<path d="M360 0 L520 720 H440 L280 0Z" fill="#FEF08A" opacity="${night ? 0.03 : 0.14}"/>`
          + `<path d="M980 0 L840 720 H760 L900 0Z" fill="#FEF08A" opacity="${night ? 0.03 : 0.12}"/>`;
        return wrapSvg(env, layer, time, '', body);
      }
      if (layer === 'ground') {
        return wrapSvg(env, layer, time, '',
          `<rect y="655" width="1600" height="245" fill="${night ? '#142619' : '#3B5E31'}"/>`
          + `<path d="M0 735 Q550 705 1040 745 T1600 720 V825 Q1020 845 500 810 T0 830Z" fill="${night ? '#3B2F23' : '#7C5E3C'}"/>`);
      }
      return wrapSvg(env, layer, time, '',
        `<ellipse cx="50" cy="835" rx="190" ry="110" fill="#0B2214"/>`
        + `<ellipse cx="1555" cy="835" rx="195" ry="115" fill="#0B2214"/>`
        + `<rect x="0" y="0" width="95" height="900" fill="#2A1A14" opacity="0.88"/>`
        + `<rect x="1510" y="0" width="90" height="900" fill="#241611" opacity="0.88"/>`);
    }

    case 'mountain': {
      if (layer === 'far') {
        const body = `<polygon points="0,680 280,260 580,680" fill="${night ? '#1E293B' : '#64748B'}"/>`
          + `<polygon points="280,260 365,388 288,370 218,392" fill="#F1F5F9" opacity="0.88"/>`
          + `<polygon points="440,680 820,175 1210,680" fill="${night ? '#334155' : '#475569'}"/>`
          + `<polygon points="820,175 948,342 845,318 712,350" fill="#F8FAFC" opacity="0.92"/>`
          + `<polygon points="1030,680 1350,275 1640,680" fill="${night ? '#1E293B' : '#5B6B82'}"/>`
          + `<polygon points="1350,275 1442,395 1355,375 1268,398" fill="#E2E8F0" opacity="0.86"/>`;
        return wrapSvg(env, layer, time, '', body);
      }
      if (layer === 'mid') {
        const pine = (x: number, y: number, s: number) =>
          `<rect x="${x - 8 * s}" y="${y - 24 * s}" width="${16 * s}" height="${30 * s}" fill="#4E342E"/>`
          + `<polygon points="${x},${y - 160 * s} ${x - 52 * s},${y - 48 * s} ${x + 52 * s},${y - 48 * s}" fill="${night ? '#173A2B' : '#1E5F3E'}"/>`
          + `<polygon points="${x},${y - 115 * s} ${x - 66 * s},${y - 16 * s} ${x + 66 * s},${y - 16 * s}" fill="${night ? '#112E22' : '#174B30'}"/>`;
        return wrapSvg(env, layer, time, '',
          `<path d="M0 570 Q420 460 880 565 T1600 500 V720 H0Z" fill="${night ? '#1F3A32' : '#4E7A5B'}"/>`
          + pine(180, 665, 1.05) + pine(310, 670, 0.85) + pine(1280, 665, 1.15) + pine(1410, 670, 0.9));
      }
      if (layer === 'ground') {
        return wrapSvg(env, layer, time, '',
          `<rect y="655" width="1600" height="245" fill="${night ? '#223A27' : '#658E47'}"/>`
          + `<path d="M0 735 Q500 685 1020 740 T1600 715 V815 Q1040 845 500 800 T0 825Z" fill="#9A7E5C"/>`);
      }
      return wrapSvg(env, layer, time, '',
        `<ellipse cx="95" cy="860" rx="165" ry="70" fill="#334155"/>`
        + `<ellipse cx="1510" cy="855" rx="175" ry="78" fill="#1E293B"/>`);
    }

    case 'river': {
      if (layer === 'far') {
        return wrapSvg(env, layer, time, '',
          `<path d="M0 520 Q420 455 860 510 T1600 475 V580 H0Z" fill="${night ? '#1A3433' : '#4D805B'}"/>`
          + palmTree(280, 520, 0.62, night ? '#18362B' : '#2C6A3D', '#4E342E', 24)
          + palmTree(1220, 510, 0.66, night ? '#18362B' : '#2C6A3D', '#4E342E', -22));
      }
      if (layer === 'mid') {
        const defs = `<linearGradient id="water_riv" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${night ? '#1E3A5F' : '#38BDF8'}"/><stop offset="100%" stop-color="${night ? '#0F172A' : '#0284C7'}"/></linearGradient>`;
        const boat = `<path d="M920 595 Q1045 645 1170 590 L1145 572 Q1045 606 945 572Z" fill="#5D4037" stroke="#292524" stroke-width="3"/>`
          + `<path d="M995 580 Q1045 520 1095 580Z" fill="#92400E"/>`
          + `<line x1="925" y1="590" x2="880" y2="625" stroke="#3E2723" stroke-width="6"/>`;
        const ghat = `<rect x="110" y="615" width="320" height="22" fill="#94A3B8"/><rect x="130" y="637" width="320" height="22" fill="#64748B"/>`;
        return wrapSvg(env, layer, time, defs,
          `<rect y="545" width="1600" height="165" fill="url(#water_riv)"/>`
          + `<path d="M120 580 H360 M520 605 H810 M1160 578 H1480" stroke="#E0F2FE" stroke-width="4" opacity="0.45"/>`
          + boat + ghat + palmTree(95, 650, 1.0, night ? '#1C4634' : '#2C7A42', '#4E342E', 42));
      }
      if (layer === 'ground') {
        return wrapSvg(env, layer, time, '',
          `<path d="M0 660 Q580 638 1120 668 T1600 652 V900 H0Z" fill="${night ? '#1E3A2A' : '#589D48'}"/>`
          + `<path d="M0 675 Q520 655 1040 688 T1600 672 V720 Q1020 732 510 706 T0 715Z" fill="#C4A676"/>`);
      }
      return wrapSvg(env, layer, time, '',
        `<path d="M70 900 Q80 740 120 675 Q102 785 110 900Z" fill="${night ? '#163626' : '#2F7D3E'}"/>`
        + `<path d="M1480 900 Q1465 730 1425 660 Q1448 775 1445 900Z" fill="${night ? '#163626' : '#2F7D3E'}"/>`);
    }

    case 'beach': {
      if (layer === 'far') {
        const defs = `<linearGradient id="sea_b" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${night ? '#0F2942' : '#0EA5E9'}"/><stop offset="100%" stop-color="${night ? '#082F49' : '#0369A1'}"/></linearGradient>`;
        return wrapSvg(env, layer, time, defs,
          `<rect y="505" width="1600" height="175" fill="url(#sea_b)"/>`
          + `<path d="M0 535 H1600 M160 568 H740 M960 580 H1480" stroke="#BAE6FD" stroke-width="4" opacity="0.45"/>`);
      }
      if (layer === 'mid') {
        return wrapSvg(env, layer, time, '',
          `<path d="M0 645 Q380 618 780 648 T1600 632 V678 H0Z" fill="#F0F9FF" opacity="0.72"/>`
          + palmTree(210, 680, 1.15, night ? '#1B4332' : '#2D8A4E', '#6D4C41', 54)
          + palmTree(1375, 675, 1.05, night ? '#1B4332' : '#2D8A4E', '#6D4C41', -46));
      }
      if (layer === 'ground') {
        const defs = `<linearGradient id="sand_b" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${night ? '#8C7B63' : '#FDE68A'}"/><stop offset="100%" stop-color="${night ? '#5C5040' : '#EAB308'}"/></linearGradient>`;
        return wrapSvg(env, layer, time, defs,
          `<path d="M0 658 Q560 635 1120 664 T1600 648 V900 H0Z" fill="url(#sand_b)"/>`);
      }
      return wrapSvg(env, layer, time, '',
        `<path d="M0 800 Q150 760 280 900 H0Z" fill="${night ? '#4A3F31' : '#CA8A04'}" opacity="0.45"/>`
        + `<path d="M1320 900 Q1450 770 1600 815 V900Z" fill="${night ? '#4A3F31' : '#CA8A04'}" opacity="0.45"/>`);
    }

    case 'camp': {
      if (layer === 'far') {
        return wrapSvg(env, layer, time, '',
          `<polygon points="0,660 260,340 540,660" fill="${night ? '#111C2D' : '#475569'}"/>`
          + `<polygon points="380,660 760,290 1160,660" fill="${night ? '#17253B' : '#334155'}"/>`
          + `<polygon points="980,660 1320,350 1640,660" fill="${night ? '#111C2D' : '#475569'}"/>`);
      }
      if (layer === 'mid') {
        return wrapSvg(env, layer, time, '',
          leafyTree(180, 665, 1.15, night ? '#112E22' : '#1E5B3A', '#3E2723')
          + leafyTree(1420, 665, 1.2, night ? '#112E22' : '#1E5B3A', '#3E2723')
          + `<polygon points="330,665 510,490 690,665" fill="#D97706" stroke="#78350F" stroke-width="4"/>`
          + `<polygon points="480,665 510,550 545,665" fill="#451A03"/>`
          + `<circle cx="980" cy="635" r="95" fill="#F97316" opacity="0.22"/>`
          + `<path d="M945 660 L980 595 L1015 660Z" fill="#F97316"/>`
          + `<path d="M960 660 L980 618 L1000 660Z" fill="#FDE047"/>`
          + `<rect x="935" y="655" width="90" height="16" rx="6" fill="#5D4037"/>`);
      }
      if (layer === 'ground') {
        return wrapSvg(env, layer, time, '',
          `<rect y="655" width="1600" height="245" fill="${night ? '#1C2E20' : '#4D7C3E'}"/>`
          + `<ellipse cx="980" cy="690" rx="220" ry="38" fill="#F59E0B" opacity="0.16"/>`);
      }
      return wrapSvg(env, layer, time, '',
        `<ellipse cx="70" cy="848" rx="170" ry="88" fill="#0A1910"/>`
        + `<ellipse cx="1540" cy="852" rx="175" ry="92" fill="#0A1910"/>`);
    }

    case 'school': {
      if (layer === 'far') {
        return wrapSvg(env, layer, time, '',
          `<path d="M0 555 Q460 475 940 540 T1600 505 V700 H0Z" fill="${night ? '#1E3A2F' : '#589C64'}"/>`);
      }
      if (layer === 'mid') {
        const arches = Array.from({ length: 5 }, (_, i) =>
          `<path d="M${350 + i * 185} 660 V515 Q${415 + i * 185} 465 ${480 + i * 185} 515 V660Z" fill="${night ? '#1E293B' : '#7C2D12'}" opacity="0.82"/>`
          + `<rect x="${380 + i * 185}" y="520" width="70" height="65" fill="${g.windowLightHex}" opacity="0.82"/>`
        ).join('');
        return wrapSvg(env, layer, time, '',
          `<rect x="290" y="340" width="1020" height="325" fill="${night ? '#3B2C2A' : '#F3E5D0'}" stroke="#78350F" stroke-width="4"/>`
          + `<rect x="268" y="320" width="1064" height="36" fill="#991B1B"/>`
          + arches
          + `<rect x="140" y="310" width="10" height="355" fill="#475569"/>`
          + `<rect x="150" y="318" width="90" height="54" fill="#006A4E"/><circle cx="192" cy="345" r="14" fill="#F42A41"/>`
          + leafyTree(1435, 665, 1.0, night ? '#183C2B' : '#2E7D32'));
      }
      if (layer === 'ground') {
        return wrapSvg(env, layer, time, '',
          `<rect y="655" width="1600" height="245" fill="${night ? '#1F3B27' : '#5AA64E'}"/>`
          + `<rect x="220" y="665" width="1160" height="75" fill="#CBD5E1"/>`);
      }
      return wrapSvg(env, layer, time, '',
        `<ellipse cx="60" cy="845" rx="150" ry="75" fill="${night ? '#0E2417' : '#1E542B'}"/>`
        + `<ellipse cx="1540" cy="845" rx="150" ry="75" fill="${night ? '#0E2417' : '#1E542B'}"/>`);
    }

    case 'studio_dusk': {
      if (layer === 'far') {
        return wrapSvg(env, layer, time, '',
          `<ellipse cx="800" cy="640" rx="920" ry="250" fill="${deriveShadeHex(g.skyMid, 0.52)}" opacity="0.72"/>`
          + `<path d="M0 575 Q360 440 760 540 T1600 470 V900 H0Z" fill="#1E293B" opacity="0.88"/>`);
      }
      if (layer === 'mid') {
        return wrapSvg(env, layer, time, '',
          `<rect x="140" y="320" width="22" height="350" fill="#0F172A"/>`
          + `<rect x="1438" y="320" width="22" height="350" fill="#0F172A"/>`
          + `<polygon points="151,320 520,760 220,760" fill="${g.celestialHex}" opacity="0.16"/>`
          + `<polygon points="1449,320 1080,760 1380,760" fill="${g.rimLightHex}" opacity="0.16"/>`
          + `<ellipse cx="800" cy="665" rx="460" ry="48" fill="${g.windowLightHex}" opacity="0.12"/>`);
      }
      if (layer === 'ground') {
        const defs = `<linearGradient id="st_g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#334155"/><stop offset="100%" stop-color="#0F172A"/></linearGradient>`;
        return wrapSvg(env, layer, time, defs,
          `<rect y="655" width="1600" height="245" fill="url(#st_g)"/>`
          + `<line x1="0" y1="658" x2="1600" y2="658" stroke="${g.rimLightHex}" stroke-width="3" opacity="0.4"/>`);
      }
      return wrapSvg(env, layer, time, '',
        `<polygon points="0,700 180,900 0,900" fill="#020617" opacity="0.72"/>`
        + `<polygon points="1600,700 1420,900 1600,900" fill="#020617" opacity="0.72"/>`);
    }

    case 'house': {
      if (layer === 'far') {
        return wrapSvg(env, layer, time, '',
          buildWindowCutout(195, 190, 290, 260, g)
          + `<rect x="740" y="185" width="180" height="140" rx="6" fill="#FDE68A" stroke="#6D4C41" stroke-width="10"/>`
          + `<circle cx="830" cy="245" r="32" fill="#D97706" opacity="0.7"/>`);
      }
      if (layer === 'mid') {
        return wrapSvg(env, layer, time, '',
          `<rect x="1080" y="195" width="340" height="465" rx="6" fill="#5D4037" stroke="#3E2723" stroke-width="6"/>`
          + [295, 395, 495, 585].map((y) => `<rect x="1096" y="${y}" width="308" height="14" fill="#3E2723"/>`).join('')
          + `<rect x="1120" y="232" width="28" height="63" fill="#2563EB"/><rect x="1154" y="242" width="24" height="53" fill="#DC2626"/>`
          + `<rect x="1280" y="330" width="30" height="65" fill="#16A34A"/><rect x="1318" y="340" width="26" height="55" fill="#D97706"/>`
          + `<rect x="260" y="510" width="460" height="110" rx="18" fill="#B45309" stroke="#78350F" stroke-width="5"/>`
          + `<rect x="240" y="580" width="500" height="80" rx="14" fill="#D97706"/>`);
      }
      if (layer === 'ground') {
        return wrapSvg(env, layer, time, '',
          `<rect y="655" width="1600" height="245" fill="#7C5338"/>`
          + Array.from({ length: 6 }, (_, i) => `<line x1="0" y1="${690 + i * 38}" x2="1600" y2="${690 + i * 38}" stroke="#5D3A24" stroke-width="3" opacity="0.55"/>`).join('')
          + `<ellipse cx="800" cy="765" rx="340" ry="58" fill="#991B1B" opacity="0.72"/>`);
      }
      return wrapSvg(env, layer, time, '',
        `<rect x="0" y="0" width="128" height="900" fill="#7F1D1D" opacity="0.88"/>`
        + `<rect x="1472" y="0" width="128" height="900" fill="#7F1D1D" opacity="0.88"/>`);
    }

    case 'bedroom': {
      if (layer === 'far') {
        return wrapSvg(env, layer, time, '',
          buildWindowCutout(1040, 175, 290, 250, g, '#64748B')
          + `<rect x="280" y="210" width="210" height="160" rx="8" fill="#F8FAFC" stroke="#6366F1" stroke-width="8"/>`
          + `<circle cx="385" cy="290" r="42" fill="#A5B4FC"/>`);
      }
      if (layer === 'mid') {
        return wrapSvg(env, layer, time, '',
          `<rect x="140" y="425" width="520" height="235" rx="12" fill="#4F46E5" stroke="#312E81" stroke-width="6"/>`
          + `<rect x="160" y="470" width="480" height="125" rx="16" fill="#E0E7FF"/>`
          + `<rect x="175" y="445" width="150" height="62" rx="18" fill="#FFFFFF"/>`
          + `<rect x="705" y="535" width="125" height="125" rx="6" fill="#92400E"/>`
          + `<rect x="748" y="468" width="38" height="67" fill="#FEF08A"/>`
          + `<polygon points="732,470 802,470 788,425 746,425" fill="#F59E0B"/>`);
      }
      if (layer === 'ground') {
        return wrapSvg(env, layer, time, '',
          `<rect y="655" width="1600" height="245" fill="#64748B"/>`
          + `<rect x="210" y="705" width="580" height="120" rx="22" fill="#C7D2FE" opacity="0.72"/>`);
      }
      return wrapSvg(env, layer, time, '',
        `<rect x="0" y="0" width="118" height="900" fill="#4338CA" opacity="0.82"/>`
        + `<rect x="1482" y="0" width="118" height="900" fill="#4338CA" opacity="0.82"/>`);
    }

    case 'classroom': {
      if (layer === 'far') {
        return wrapSvg(env, layer, time, '',
          buildWindowCutout(95, 195, 250, 270, g, '#475569')
          + `<rect x="445" y="185" width="760" height="325" rx="8" fill="#78350F"/>`
          + `<rect x="468" y="208" width="714" height="279" fill="#14532D"/>`
          + `<line x1="510" y1="280" x2="880" y2="280" stroke="#E2E8F0" stroke-width="5" opacity="0.75"/>`
          + `<line x1="510" y1="335" x2="1040" y2="335" stroke="#FEF08A" stroke-width="4" opacity="0.7"/>`
          + `<circle cx="1365" cy="240" r="52" fill="#F8FAFC" stroke="#334155" stroke-width="8"/>`
          + `<line x1="1365" y1="240" x2="1365" y2="206" stroke="#0F172A" stroke-width="5"/>`
          + `<line x1="1365" y1="240" x2="1392" y2="250" stroke="#0F172A" stroke-width="4"/>`);
      }
      if (layer === 'mid') {
        return wrapSvg(env, layer, time, '',
          `<rect x="1030" y="520" width="320" height="24" fill="#92400E"/>`
          + `<rect x="1055" y="544" width="20" height="118" fill="#78350F"/>`
          + `<rect x="1305" y="544" width="20" height="118" fill="#78350F"/>`
          + `<rect x="265" y="575" width="220" height="18" fill="#B45309"/>`
          + `<rect x="285" y="593" width="14" height="72" fill="#78350F"/>`
          + `<rect x="455" y="593" width="14" height="72" fill="#78350F"/>`);
      }
      if (layer === 'ground') {
        return wrapSvg(env, layer, time, '',
          `<rect y="655" width="1600" height="245" fill="#A3784C"/>`
          + Array.from({ length: 8 }, (_, i) => `<line x1="${i * 220}" y1="655" x2="${i * 220 - 110}" y2="900" stroke="#78502D" stroke-width="2" opacity="0.4"/>`).join(''));
      }
      return wrapSvg(env, layer, time, '',
        `<rect x="0" y="0" width="70" height="900" fill="#334155" opacity="0.45"/>`
        + `<rect x="1530" y="0" width="70" height="900" fill="#334155" opacity="0.45"/>`);
    }

    case 'office': {
      if (layer === 'far') {
        return wrapSvg(env, layer, time, '',
          `<rect x="120" y="160" width="560" height="340" fill="${g.skyMid}" opacity="0.8"/>`
          + `<rect x="120" y="160" width="560" height="340" fill="none" stroke="#334155" stroke-width="14"/>`
          + `<line x1="400" y1="160" x2="400" y2="500" stroke="#334155" stroke-width="10"/>`
          + `<rect x="860" y="210" width="520" height="250" rx="6" fill="#FFFFFF" stroke="#64748B" stroke-width="8"/>`
          + `<rect x="910" y="340" width="60" height="80" fill="#3B82F6"/>`
          + `<rect x="1000" y="295" width="60" height="125" fill="#10B981"/>`
          + `<rect x="1090" y="265" width="60" height="155" fill="#F59E0B"/>`);
      }
      if (layer === 'mid') {
        return wrapSvg(env, layer, time, '',
          `<rect x="900" y="515" width="420" height="24" fill="#475569"/>`
          + `<rect x="920" y="539" width="22" height="120" fill="#334155"/>`
          + `<rect x="1278" y="539" width="22" height="120" fill="#334155"/>`
          + `<rect x="1040" y="420" width="145" height="90" rx="6" fill="#0F172A"/>`
          + `<rect x="1050" y="430" width="125" height="70" fill="#38BDF8" opacity="0.78"/>`);
      }
      if (layer === 'ground') {
        return wrapSvg(env, layer, time, '',
          `<rect y="655" width="1600" height="245" fill="#475569"/>`
          + Array.from({ length: 12 }, (_, i) => `<line x1="${i * 145}" y1="655" x2="${i * 145}" y2="900" stroke="#334155" stroke-width="2" opacity="0.45"/>`).join(''));
      }
      return wrapSvg(env, layer, time, '',
        `<rect x="0" y="0" width="84" height="900" fill="#1E293B" opacity="0.65"/>`
        + `<rect x="1516" y="0" width="84" height="900" fill="#1E293B" opacity="0.65"/>`);
    }

    case 'hospital': {
      if (layer === 'far') {
        return wrapSvg(env, layer, time, '',
          buildWindowCutout(1110, 175, 290, 250, g, '#64748B')
          + `<rect x="260" y="210" width="84" height="84" rx="10" fill="#FFFFFF" stroke="#0D9488" stroke-width="6"/>`
          + `<rect x="292" y="226" width="20" height="52" fill="#EF4444"/><rect x="276" y="242" width="52" height="20" fill="#EF4444"/>`
          + `<rect x="510" y="255" width="380" height="220" rx="8" fill="#CCFBF1" stroke="#0F766E" stroke-width="5"/>`);
      }
      if (layer === 'mid') {
        return wrapSvg(env, layer, time, '',
          `<rect x="190" y="455" width="540" height="205" rx="10" fill="#FFFFFF" stroke="#94A3B8" stroke-width="6"/>`
          + `<rect x="210" y="475" width="140" height="55" rx="12" fill="#E0F2FE"/>`
          + `<rect x="210" y="515" width="500" height="75" rx="8" fill="#0EA5E9" opacity="0.72"/>`
          + `<rect x="820" y="340" width="10" height="320" fill="#64748B"/>`
          + `<rect x="808" y="355" width="34" height="56" rx="8" fill="#BAE6FD"/>`);
      }
      if (layer === 'ground') {
        return wrapSvg(env, layer, time, '',
          `<rect y="655" width="1600" height="245" fill="#CBD5E1"/>`
          + `<line x1="0" y1="695" x2="1600" y2="695" stroke="#94A3B8" stroke-width="3" opacity="0.5"/>`);
      }
      return wrapSvg(env, layer, time, '',
        `<rect x="0" y="0" width="90" height="900" fill="#99F6E4" opacity="0.55"/>`
        + `<rect x="1510" y="0" width="90" height="900" fill="#99F6E4" opacity="0.55"/>`);
    }
  }
}
