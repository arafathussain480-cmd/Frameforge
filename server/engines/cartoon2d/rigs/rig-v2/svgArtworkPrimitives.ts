import {
  deriveHighlightHex,
  deriveShadeHex,
  sanitizeHexColor,
  type CharacterBodyPart,
  type NormalizedCharacterAppearance,
} from './characterRigSchema.ts';
import type {
  CharacterExpression,
  CharacterViewAngle,
  MouthViseme,
  CharacterDesign,
} from '../../types.ts';

function escId(s: string): string {
  return s.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function paletteSet(design: CharacterDesign, appearance: NormalizedCharacterAppearance) {
  const skin = sanitizeHexColor(design.palette?.skinHex, '#D8A27A');
  const hair = sanitizeHexColor(design.palette?.hairHex, '#1F2937');
  const shirt = sanitizeHexColor(design.palette?.shirtHex, '#0F766E');
  const pants = sanitizeHexColor(design.palette?.pantsHex, '#334155');
  const accent = sanitizeHexColor(design.palette?.accentHex, '#F59E0B');
  const eye = sanitizeHexColor(appearance.eyeColorHex, '#2C1A11');
  const shoe = sanitizeHexColor(appearance.shoeColorHex, '#1E293B');

  return {
    skin,
    skinLight: deriveHighlightHex(skin, 1.18),
    skinShade: deriveShadeHex(skin, 0.78),
    skinDeep: deriveShadeHex(skin, 0.62),
    blush: '#E57A7A',
    ink: '#211916',
    hair,
    hairLight: deriveHighlightHex(hair, 1.55),
    hairShade: deriveShadeHex(hair, 0.62),
    shirt,
    shirtLight: deriveHighlightHex(shirt, 1.24),
    shirtShade: deriveShadeHex(shirt, 0.72),
    pants,
    pantsLight: deriveHighlightHex(pants, 1.22),
    pantsShade: deriveShadeHex(pants, 0.68),
    accent,
    accentLight: deriveHighlightHex(accent, 1.28),
    accentShade: deriveShadeHex(accent, 0.72),
    eye,
    eyeLight: deriveHighlightHex(eye, 1.65),
    shoe,
    shoeLight: deriveHighlightHex(shoe, 1.32),
    shoeShade: deriveShadeHex(shoe, 0.62),
  };
}

function viewWidthScale(view: CharacterViewAngle): number {
  if (view === 'profile') return 0.72;
  if (view === 'three_quarter') return 0.90;
  return 1.0;
}

function viewShiftX(view: CharacterViewAngle, amount = 18): number {
  if (view === 'profile') return amount;
  if (view === 'three_quarter') return Math.round(amount * 0.55);
  return 0;
}

function linearGrad(id: string, c1: string, c2: string, x1 = '0%', y1 = '0%', x2 = '100%', y2 = '100%'): string {
  return `<linearGradient id="${id}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"><stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/></linearGradient>`;
}

function radialGrad(id: string, c1: string, c2: string, cx = '40%', cy = '35%', r = '68%'): string {
  return `<radialGradient id="${id}" cx="${cx}" cy="${cy}" r="${r}"><stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/></radialGradient>`;
}

function wrapSvg(
  id: string,
  width: number,
  height: number,
  defs: string,
  body: string,
  meta: Record<string, string>,
): string {
  const attrs = Object.entries(meta)
    .map(([k, v]) => `data-${k}="${escId(v)}"`)
    .join(' ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" ${attrs}><defs>${defs}</defs><g id="${escId(id)}">${body}</g></svg>`;
}

function faceContourPath(shape: NormalizedCharacterAppearance['faceShape'], view: CharacterViewAngle): string {
  const sx = viewShiftX(view, 16);
  const wScale = viewWidthScale(view);
  const hw = Math.round(132 * wScale);
  const cx = 256 + sx * 0.25;
  const l = Math.round(cx - hw);
  const r = Math.round(cx + hw);
  switch (shape) {
    case 'round':
      return `M${l} 225 C${l} 105 ${cx - 60} 72 ${cx} 72 C${cx + 60} 72 ${r} 105 ${r} 225 C${r} 352 ${cx + 80} 420 ${cx} 422 C${cx - 80} 420 ${l} 352 ${l} 225 Z`;
    case 'square':
      return `M${l + 6} 190 C${l + 6} 98 ${cx - 72} 74 ${cx} 74 C${cx + 72} 74 ${r - 6} 98 ${r - 6} 190 L${r - 12} 338 C${r - 14} 388 ${cx + 76} 418 ${cx} 420 C${cx - 76} 418 ${l + 14} 388 ${l + 12} 338 Z`;
    case 'heart':
      return `M${l} 205 C${l} 100 ${cx - 64} 70 ${cx} 72 C${cx + 64} 70 ${r} 100 ${r} 205 C${r} 310 ${cx + 58} 382 ${cx} 424 C${cx - 58} 382 ${l} 310 ${l} 205 Z`;
    case 'long':
      return `M${l + 10} 210 C${l + 10} 84 ${cx - 58} 58 ${cx} 58 C${cx + 58} 58 ${r - 10} 84 ${r - 10} 210 C${r - 10} 358 ${cx + 64} 440 ${cx} 442 C${cx - 64} 440 ${l + 10} 358 ${l + 10} 210 Z`;
    case 'oval':
    default:
      return `M${l + 6} 215 C${l + 6} 98 ${cx - 64} 72 ${cx} 72 C${cx + 64} 72 ${r - 6} 98 ${r - 6} 215 C${r - 6} 348 ${cx + 68} 426 ${cx} 428 C${cx - 68} 426 ${l + 6} 348 ${l + 6} 215 Z`;
  }
}

function buildHairBackSvg(
  appearance: NormalizedCharacterAppearance,
  view: CharacterViewAngle,
  p: ReturnType<typeof paletteSet>,
  gid: string,
): { defs: string; body: string } {
  const defs = linearGrad(gid, p.hairLight, p.hairShade, '20%', '0%', '85%', '100%');
  const stroke = `stroke="${p.ink}" stroke-width="5.5" stroke-linejoin="round"`;
  if (appearance.hairStyle === 'bald') {
    return { defs, body: '' };
  }
  if (view === 'back') {
    const extraTail =
      appearance.hairStyle === 'ponytail'
        ? `<path d="M222 195 Q256 175 290 195 C320 265 305 395 256 465 C207 395 192 265 222 195 Z" fill="url(#${gid})" ${stroke}/><path d="M226 205 Q256 220 286 205" fill="none" stroke="${p.accent}" stroke-width="11" stroke-linecap="round"/>`
        : appearance.hairStyle === 'bun'
          ? `<circle cx="256" cy="145" r="64" fill="url(#${gid})" ${stroke}/><path d="M210 176 Q256 196 302 176" fill="none" stroke="${p.accent}" stroke-width="9" stroke-linecap="round"/>`
          : appearance.hairStyle === 'long_wavy'
            ? `<path d="M98 205 C88 330 112 440 165 488 Q256 465 347 488 C400 440 424 330 414 205 Z" fill="url(#${gid})" ${stroke}/>`
            : '';
    const sheen = `<path d="M168 168 Q256 118 344 168" fill="none" stroke="${p.hairLight}" stroke-width="12" stroke-linecap="round" opacity="0.52"/>`;
    return {
      defs,
      body: `<path d="M104 228 C98 92 172 44 256 44 C340 44 414 92 408 228 C402 332 365 395 256 404 C147 395 110 332 104 228 Z" fill="url(#${gid})" ${stroke}/>${sheen}${extraTail}<path d="M180 230 Q210 310 198 375 M256 222 Q262 315 256 382 M332 230 Q302 310 314 375" fill="none" stroke="${p.hairShade}" stroke-width="4" stroke-linecap="round" opacity="0.55"/>`,
    };
  }
  const shift = view === 'profile' ? -28 : view === 'three_quarter' ? -12 : 0;
  let extra = '';
  if (appearance.hairStyle === 'long_wavy') {
    extra = `<path d="M${100 + shift} 210 C${82 + shift} 325 ${98 + shift} 432 ${148 + shift} 486 Q256 472 ${364 + shift * 0.4} 486 C${416 + shift * 0.4} 432 ${426 + shift * 0.4} 325 ${408 + shift * 0.4} 210 Z" fill="url(#${gid})" ${stroke}/>`;
  } else if (appearance.hairStyle === 'ponytail') {
    extra = `<path d="M${116 + shift} 195 C${44 + shift} 235 ${42 + shift} 365 ${98 + shift} 448 C${126 + shift} 382 ${142 + shift} 290 ${152 + shift} 218 Z" fill="url(#${gid})" ${stroke}/><ellipse cx="${126 + shift}" cy="202" rx="18" ry="22" fill="${p.accent}" stroke="${p.ink}" stroke-width="4"/>`;
  } else if (appearance.hairStyle === 'bun') {
    extra = `<circle cx="${162 + shift}" cy="112" r="56" fill="url(#${gid})" ${stroke}/>`;
  } else if (appearance.hairStyle === 'curly') {
    extra = `<circle cx="${122 + shift}" cy="215" r="56" fill="url(#${gid})" ${stroke}/><circle cx="${388 + shift * 0.3}" cy="215" r="54" fill="url(#${gid})" ${stroke}/><circle cx="${146 + shift}" cy="312" r="46" fill="url(#${gid})" ${stroke}/><circle cx="${368 + shift * 0.3}" cy="312" r="46" fill="url(#${gid})" ${stroke}/>`;
  } else if (appearance.hairStyle === 'bob') {
    extra = `<path d="M${104 + shift} 210 C${96 + shift} 312 ${118 + shift} 382 ${176 + shift} 388 H${336 + shift * 0.4} C${394 + shift * 0.4} 382 ${416 + shift * 0.4} 312 ${408 + shift * 0.4} 210 Z" fill="url(#${gid})" ${stroke}/>`;
  }
  const crown = `<path d="M${108 + shift} 224 C${102 + shift} 96 ${176 + shift * 0.3} 48 256 48 C340 48 ${412 + shift * 0.3} 96 ${404 + shift * 0.3} 224 C${392 + shift * 0.3} 320 342 364 256 368 C170 364 ${120 + shift} 320 ${108 + shift} 224 Z" fill="url(#${gid})" ${stroke}/>`;
  return { defs, body: `${extra}${crown}` };
}

function buildHairFrontSvg(
  appearance: NormalizedCharacterAppearance,
  view: CharacterViewAngle,
  p: ReturnType<typeof paletteSet>,
  gid: string,
): { defs: string; body: string } {
  const defs = linearGrad(gid, p.hairLight, p.hair, '0%', '0%', '100%', '100%');
  if (appearance.hairStyle === 'bald' || view === 'back') {
    return { defs, body: '' };
  }
  const stroke = `stroke="${p.ink}" stroke-width="5" stroke-linejoin="round"`;
  const sx = viewShiftX(view, 14);
  let locks = '';
  if (appearance.hairStyle === 'short_spiky') {
    locks = `<path d="M${116 + sx} 206 L${132 + sx} 122 L${184 + sx} 148 L${218 + sx} 76 L${262 + sx} 138 L${318 + sx} 86 L${344 + sx} 142 L${394 + sx} 128 L${396 + sx} 204 C${348 + sx} 152 ${296 + sx} 168 ${256 + sx} 198 C${222 + sx} 164 ${168 + sx} 156 ${116 + sx} 206 Z" fill="url(#${gid})" ${stroke}/>`;
  } else if (appearance.hairStyle === 'curly') {
    locks = `<path d="M${112 + sx} 205 C${98 + sx} 122 ${148 + sx} 86 ${186 + sx} 110 C${212 + sx} 68 ${292 + sx} 68 ${318 + sx} 106 C${368 + sx} 84 ${414 + sx} 128 ${396 + sx} 205 C${350 + sx} 150 ${290 + sx} 162 ${256 + sx} 188 C${210 + sx} 160 ${158 + sx} 154 ${112 + sx} 205 Z" fill="url(#${gid})" ${stroke}/>`;
  } else if (appearance.hairStyle === 'side_part') {
    locks = `<path d="M${114 + sx} 214 C${116 + sx} 98 ${188 + sx} 56 ${262 + sx} 58 C${338 + sx} 60 ${404 + sx} 102 ${398 + sx} 212 C${368 + sx} 144 ${314 + sx} 146 ${266 + sx} 198 C${230 + sx} 132 ${164 + sx} 134 ${114 + sx} 214 Z" fill="url(#${gid})" ${stroke}/>`;
  } else {
    // bob / long_wavy / ponytail / bun front bangs
    locks = `<path d="M${112 + sx} 230 C${110 + sx} 102 ${180 + sx} 58 ${256 + sx} 58 C${334 + sx} 58 ${402 + sx} 104 ${400 + sx} 228 C${374 + sx} 154 ${322 + sx} 158 ${298 + sx} 210 C${268 + sx} 152 ${236 + sx} 150 ${212 + sx} 208 C${182 + sx} 154 ${138 + sx} 162 ${112 + sx} 230 Z" fill="url(#${gid})" ${stroke}/>`;
  }
  const sheen = `<path d="M${166 + sx} 124 Q${256 + sx} 86 ${346 + sx} 126" fill="none" stroke="${p.hairLight}" stroke-width="11" stroke-linecap="round" opacity="0.58"/><path d="M${192 + sx} 142 Q${256 + sx} 112 ${320 + sx} 140" fill="none" stroke="#FFFFFF" stroke-width="4" stroke-linecap="round" opacity="0.24"/>`;
  return { defs, body: `${locks}${sheen}` };
}

function buildClothingDetailSvg(
  appearance: NormalizedCharacterAppearance,
  p: ReturnType<typeof paletteSet>,
  gid: string,
): { defs: string; body: string } {
  const defs = linearGrad(gid, p.shirtLight, p.shirtShade, '15%', '0%', '85%', '100%');
  const stroke = `stroke="${p.ink}" stroke-width="5.5" stroke-linejoin="round"`;
  let body = '';
  switch (appearance.clothingStyle) {
    case 'kurta_pajama':
      body = `
        <path d="M124 72 C175 44 337 44 388 72 L408 468 Q256 492 104 468 Z" fill="url(#${gid})" ${stroke}/>
        <path d="M214 58 L256 112 L298 58" fill="none" stroke="${p.accent}" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>
        <rect x="242" y="108" width="28" height="128" rx="8" fill="${p.shirtLight}" stroke="${p.accent}" stroke-width="4"/>
        <circle cx="256" cy="134" r="5.5" fill="${p.accentLight}"/><circle cx="256" cy="168" r="5.5" fill="${p.accentLight}"/><circle cx="256" cy="202" r="5.5" fill="${p.accentLight}"/>
        <path d="M150 320 Q190 360 174 445 M362 320 Q322 360 338 445" fill="none" stroke="${p.shirtShade}" stroke-width="6" stroke-linecap="round" opacity="0.55"/>`;
      break;
    case 'jacket_pants':
      body = `
        <path d="M118 70 Q256 42 394 70 L402 436 H110 Z" fill="url(#${gid})" ${stroke}/>
        <path d="M218 58 L256 142 L294 58 Z" fill="#F8FAFC" stroke="${p.ink}" stroke-width="4"/>
        <path d="M218 62 L182 140 L248 164 M294 62 L330 140 L264 164" fill="${p.shirtShade}" ${stroke}/>
        <path d="M256 142 V436" stroke="${p.accent}" stroke-width="7"/>
        <rect x="148" y="295" width="66" height="58" rx="8" fill="${p.shirtShade}" opacity="0.65" stroke="${p.ink}" stroke-width="4"/>
        <rect x="298" y="295" width="66" height="58" rx="8" fill="${p.shirtShade}" opacity="0.65" stroke="${p.ink}" stroke-width="4"/>`;
      break;
    case 'dress':
      body = `
        <path d="M152 68 Q256 44 360 68 L352 216 L432 478 Q256 504 80 478 L160 216 Z" fill="url(#${gid})" ${stroke}/>
        <path d="M156 214 Q256 232 356 214" fill="none" stroke="${p.accent}" stroke-width="18" stroke-linecap="round"/>
        <path d="M196 248 Q182 365 152 470 M256 242 V482 M316 248 Q330 365 360 470" fill="none" stroke="${p.shirtShade}" stroke-width="6" opacity="0.5"/>`;
      break;
    case 'school_uniform':
      body = `
        <path d="M126 70 Q256 44 386 70 L394 426 H118 Z" fill="#F8FAFC" ${stroke}/>
        <path d="M196 62 L238 118 L256 96 L274 118 L316 62" fill="#E2E8F0" ${stroke}/>
        <path d="M244 108 H268 L274 265 L256 298 L238 265 Z" fill="${p.shirt}" ${stroke}/>
        <rect x="150" y="205" width="58" height="58" rx="6" fill="#FFFFFF" stroke="${p.pants}" stroke-width="4"/>
        <rect x="118" y="380" width="276" height="46" rx="6" fill="${p.pants}" ${stroke}/>`;
      break;
    case 'hoodie':
      body = `
        <path d="M118 76 Q256 38 394 76 L402 444 Q256 462 110 444 Z" fill="url(#${gid})" ${stroke}/>
        <path d="M168 62 Q256 146 344 62 Q256 36 168 62 Z" fill="${p.shirtShade}" ${stroke}/>
        <path d="M226 114 V228 M286 114 V228" stroke="#F8FAFC" stroke-width="8" stroke-linecap="round"/>
        <path d="M174 282 H338 L356 392 H156 Z" fill="${p.shirtShade}" opacity="0.6" ${stroke}/>`;
      break;
    case 'tshirt_jeans':
    default:
      body = `
        <path d="M124 72 Q256 46 388 72 L394 432 Q256 448 118 432 Z" fill="url(#${gid})" ${stroke}/>
        <path d="M192 64 Q256 122 320 64" fill="none" stroke="${p.shirtShade}" stroke-width="14" stroke-linecap="round"/>
        <rect x="172" y="168" width="168" height="18" rx="9" fill="${p.accent}" opacity="0.88"/>
        <path d="M148 310 Q192 342 184 416 M364 310 Q320 342 328 416" fill="none" stroke="${p.shirtShade}" stroke-width="6" stroke-linecap="round" opacity="0.45"/>`;
      break;
  }
  return { defs, body };
}

function buildAccessoriesSvg(
  appearance: NormalizedCharacterAppearance,
  view: CharacterViewAngle,
  p: ReturnType<typeof paletteSet>,
): string {
  const list = appearance.accessories ?? [];
  if (list.length === 0) return '';
  const sx = viewShiftX(view, 14);
  const parts: string[] = [];

  if (list.includes('glasses') && view !== 'back') {
    if (view === 'profile') {
      parts.push(`<circle cx="${306 + sx}" cy="242" r="38" fill="#E0F2FE" fill-opacity="0.28" stroke="${p.ink}" stroke-width="9"/><path d="M${268 + sx} 242 H195" stroke="${p.ink}" stroke-width="8" stroke-linecap="round"/>`);
    } else {
      parts.push(
        `<circle cx="${198 + sx}" cy="242" r="42" fill="#E0F2FE" fill-opacity="0.26" stroke="${p.ink}" stroke-width="8"/>` +
        `<circle cx="${314 + sx}" cy="242" r="42" fill="#E0F2FE" fill-opacity="0.26" stroke="${p.ink}" stroke-width="8"/>` +
        `<path d="M${240 + sx} 240 Q${256 + sx} 226 ${272 + sx} 240" fill="none" stroke="${p.ink}" stroke-width="7"/>` +
        `<path d="M${172 + sx} 226 L${190 + sx} 214 M${288 + sx} 226 L${306 + sx} 214" stroke="#FFFFFF" stroke-width="5" stroke-linecap="round" opacity="0.72"/>`,
      );
    }
  }
  if (list.includes('hat')) {
    parts.push(`<path d="M108 134 C122 52 390 52 404 134 Z" fill="${p.accent}" stroke="${p.ink}" stroke-width="6"/><path d="M72 138 Q256 168 440 138 Q256 112 72 138 Z" fill="${p.accentShade}" stroke="${p.ink}" stroke-width="6"/>`);
  }
  if (list.includes('headband')) {
    parts.push(`<path d="M118 164 Q256 122 394 164" fill="none" stroke="${p.accent}" stroke-width="18" stroke-linecap="round"/><path d="M118 164 Q256 122 394 164" fill="none" stroke="${p.accentLight}" stroke-width="5" stroke-linecap="round" opacity="0.6"/>`);
  }
  if (list.includes('scarf')) {
    parts.push(`<path d="M148 398 Q256 440 364 398 L374 446 Q256 488 138 446 Z" fill="${p.accent}" stroke="${p.ink}" stroke-width="6"/><path d="M298 428 L338 504 L286 508 L266 438 Z" fill="${p.accentShade}" stroke="${p.ink}" stroke-width="5"/>`);
  }
  if (list.includes('earrings') && view !== 'back') {
    parts.push(`<circle cx="122" cy="292" r="11" fill="${p.accentLight}" stroke="${p.ink}" stroke-width="4"/><circle cx="390" cy="292" r="11" fill="${p.accentLight}" stroke="${p.ink}" stroke-width="4"/>`);
  }
  if (list.includes('backpack') && view === 'back') {
    parts.push(`<rect x="132" y="128" width="248" height="286" rx="46" fill="${p.accentShade}" stroke="${p.ink}" stroke-width="7"/><rect x="166" y="266" width="180" height="104" rx="22" fill="${p.accent}" stroke="${p.ink}" stroke-width="5"/>`);
  }
  if (list.includes('watch')) {
    parts.push(`<rect x="218" y="420" width="76" height="32" rx="8" fill="${p.accent}" stroke="${p.ink}" stroke-width="4"/>`);
  }
  return parts.join('');
}

export function buildCharacterPartSvg(
  part: CharacterBodyPart,
  view: CharacterViewAngle,
  design: CharacterDesign,
  appearance: NormalizedCharacterAppearance,
): string {
  const p = paletteSet(design, appearance);
  const gBase = `g_${escId(part)}_${view}`;
  const sx = viewShiftX(view, 14);
  const ws = viewWidthScale(view);
  const stroke = `stroke="${p.ink}" stroke-width="5.5" stroke-linejoin="round" stroke-linecap="round"`;

  switch (part) {
    case 'head':
    case 'face': {
      const defs = `${radialGrad(`${gBase}_skin`, p.skinLight, p.skin, '38%', '30%', '72%')}${linearGrad(`${gBase}_sh`, p.skin, p.skinShade, '60%', '20%', '100%', '100%')}`;
      const contour = faceContourPath(appearance.faceShape, view);
      const ears =
        view === 'profile'
          ? `<ellipse cx="176" cy="252" rx="24" ry="38" fill="${p.skin}" ${stroke}/><path d="M174 236 Q186 252 174 268" fill="none" stroke="${p.skinShade}" stroke-width="5" stroke-linecap="round"/>`
          : `<ellipse cx="${Math.round(256 - 134 * ws)}" cy="252" rx="22" ry="36" fill="${p.skinShade}" ${stroke}/><ellipse cx="${Math.round(256 + 134 * ws)}" cy="252" rx="22" ry="36" fill="${p.skin}" ${stroke}/>`;
      const shadeSide = `<path d="${contour}" fill="none" stroke="${p.skinShade}" stroke-width="14" opacity="0.28"/>`;
      const blush =
        view === 'back'
          ? ''
          : view === 'profile'
            ? `<ellipse cx="${296 + sx}" cy="296" rx="24" ry="13" fill="${p.blush}" opacity="0.30"/>`
            : `<ellipse cx="${182 + sx}" cy="296" rx="24" ry="13" fill="${p.blush}" opacity="0.28"/><ellipse cx="${330 + sx}" cy="296" rx="24" ry="13" fill="${p.blush}" opacity="0.28"/>`;
      const rim = `<path d="M${Math.round(256 - 110 * ws)} 148 Q256 76 ${Math.round(256 + 110 * ws)} 148" fill="none" stroke="#FFFFFF" stroke-width="7" opacity="0.22" stroke-linecap="round"/>`;
      const chinShadow = view === 'back' ? '' : `<path d="M${Math.round(256 - 68 * ws)} 388 Q256 418 ${Math.round(256 + 68 * ws)} 388" fill="none" stroke="${p.skinDeep}" stroke-width="12" stroke-linecap="round" opacity="0.22"/>`;
      return wrapSvg(part, 512, 512, defs, `${ears}<path d="${contour}" fill="url(#${gBase}_skin)" ${stroke}/>${shadeSide}${chinShadow}${blush}${rim}`, { part, view, style: appearance.faceShape });
    }
    case 'hair_back': {
      const { defs, body } = buildHairBackSvg(appearance, view, p, `${gBase}_hb`);
      return wrapSvg(part, 512, 512, defs, body, { part, view, hair: appearance.hairStyle });
    }
    case 'hair_front': {
      const { defs, body } = buildHairFrontSvg(appearance, view, p, `${gBase}_hf`);
      return wrapSvg(part, 512, 512, defs, body, { part, view, hair: appearance.hairStyle });
    }
    case 'eyes': {
      if (view === 'back') return wrapSvg(part, 512, 512, '', '', { part, view });
      const defs = `${radialGrad(`${gBase}_iris`, p.eyeLight, p.eye, '45%', '35%', '65%')}`;
      const rx = appearance.eyeShape === 'wide' ? 36 : appearance.eyeShape === 'sharp' ? 38 : 34;
      const ry = appearance.eyeShape === 'wide' ? 40 : appearance.eyeShape === 'round' ? 36 : appearance.eyeShape === 'droopy' ? 28 : 30;
      const eyeOne = (cx: number, cy: number, irisOffsetX = 0) =>
        `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="#FFFFFF" stroke="${p.ink}" stroke-width="5"/>` +
        `<path d="M${cx - rx + 4} ${cy - 4} Q${cx} ${cy - ry + 2} ${cx + rx - 4} ${cy - 4} Q${cx} ${cy - ry * 0.45} ${cx - rx + 4} ${cy - 4} Z" fill="#CBD5E1" opacity="0.52"/>` +
        `<ellipse cx="${cx + irisOffsetX}" cy="${cy + 2}" rx="${Math.round(rx * 0.56)}" ry="${Math.round(ry * 0.68)}" fill="url(#${gBase}_iris)" stroke="${p.ink}" stroke-width="2.5"/>` +
        `<circle cx="${cx + irisOffsetX}" cy="${cy + 3}" r="${Math.round(Math.min(rx, ry) * 0.28)}" fill="#111827"/>` +
        `<circle cx="${cx + irisOffsetX - 7}" cy="${cy - 8}" r="7.5" fill="#FFFFFF"/>` +
        `<circle cx="${cx + irisOffsetX + 8}" cy="${cy + 9}" r="3.5" fill="#FFFFFF" opacity="0.82"/>` +
        `<path d="M${cx - rx + 8} ${cy + ry * 0.58} Q${cx} ${cy + ry * 0.88} ${cx + rx - 8} ${cy + ry * 0.58}" fill="none" stroke="${p.eyeLight}" stroke-width="3" opacity="0.32" stroke-linecap="round"/>` +
        `<path d="M${cx - rx - 3} ${cy - 6} Q${cx} ${cy - ry - 10} ${cx + rx + 4} ${cy - 4}" fill="none" stroke="${p.ink}" stroke-width="9" stroke-linecap="round"/>` +
        `<path d="M${cx - rx + 5} ${cy + ry * 0.70} Q${cx} ${cy + ry + 7} ${cx + rx - 5} ${cy + ry * 0.70}" fill="none" stroke="${p.skinShade}" stroke-width="4" stroke-linecap="round" opacity="0.72"/>` +
        `<path d="M${cx - rx + 2} ${cy - ry * 0.70} l-10 -9 M${cx - rx + 10} ${cy - ry * 0.86} l-5 -11 M${cx + rx - 2} ${cy - ry * 0.70} l10 -9" fill="none" stroke="${p.ink}" stroke-width="3.5" stroke-linecap="round"/>`;
      const body =
        view === 'profile'
          ? eyeOne(294 + sx, 250, 8)
          : `${eyeOne(194 + sx, 250, 3)}${eyeOne(318 + sx, 250, 3)}`;
      return wrapSvg(part, 512, 512, defs, body, { part, view, eye: appearance.eyeShape });
    }
    case 'eyelids': {
      if (view === 'back') return wrapSvg(part, 512, 512, '', '', { part, view });
      const lidOne = (cx: number) =>
        `<path d="M${cx - 38} 232 Q${cx} 198 ${cx + 38} 232 Q${cx} 222 ${cx - 38} 232 Z" fill="${p.skinShade}" stroke="${p.ink}" stroke-width="4.5" stroke-linejoin="round"/>`;
      const body = view === 'profile' ? lidOne(294 + sx) : `${lidOne(194 + sx)}${lidOne(318 + sx)}`;
      return wrapSvg(part, 512, 512, '', body, { part, view });
    }
    case 'eyebrows': {
      if (view === 'back') return wrapSvg(part, 512, 512, '', '', { part, view });
      const sw = appearance.eyebrowShape === 'thick_angled' ? 14 : appearance.eyebrowShape === 'raised_thin' ? 7 : 10;
      const brow = (cx: number, flip: number) =>
        appearance.eyebrowShape === 'straight'
          ? `<path d="M${cx - 34} 204 L${cx + 34} 202" fill="none" stroke="${p.hair}" stroke-width="${sw}" stroke-linecap="round"/>`
          : `<path d="M${cx - 36} ${210 + flip * 2} Q${cx} 188 ${cx + 36} ${208 - flip * 2}" fill="none" stroke="${p.hair}" stroke-width="${sw}" stroke-linecap="round"/>`;
      const body = view === 'profile' ? brow(294 + sx, 1) : `${brow(194 + sx, 1)}${brow(318 + sx, -1)}`;
      return wrapSvg(part, 512, 512, '', body, { part, view, brow: appearance.eyebrowShape });
    }
    case 'nose': {
      if (view === 'back') return wrapSvg(part, 512, 512, '', '', { part, view });
      const body =
        view === 'profile'
          ? `<path d="M294 252 Q338 296 318 320 Q298 326 284 316" fill="${p.skin}" stroke="${p.skinDeep}" stroke-width="5" stroke-linecap="round"/>`
          : `<path d="M${256 + sx} 262 Q${266 + sx} 296 ${252 + sx} 312 Q${242 + sx} 316 ${236 + sx} 310" fill="none" stroke="${p.skinDeep}" stroke-width="5.5" stroke-linecap="round"/><ellipse cx="${254 + sx}" cy="306" rx="10" ry="6" fill="${p.skinLight}" opacity="0.5"/>`;
      return wrapSvg(part, 512, 512, '', body, { part, view });
    }
    case 'mouth': {
      if (view === 'back') return wrapSvg(part, 512, 512, '', '', { part, view });
      const body = `<path d="M${222 + sx} 352 Q${256 + sx} 368 ${290 + sx} 352" fill="none" stroke="#6F2323" stroke-width="6.5" stroke-linecap="round"/><path d="M${238 + sx} 366 Q${256 + sx} 374 ${274 + sx} 366" fill="none" stroke="${p.skinShade}" stroke-width="4" stroke-linecap="round"/>`;
      return wrapSvg(part, 512, 512, '', body, { part, view });
    }
    case 'neck': {
      const defs = linearGrad(`${gBase}_nk`, p.skinShade, p.skin, '50%', '0%', '50%', '100%');
      const body = `<path d="M204 72 H308 L318 424 Q256 462 194 424 Z" fill="url(#${gBase}_nk)" ${stroke}/><path d="M208 92 Q256 168 304 92" fill="${p.skinDeep}" opacity="0.28"/>`;
      return wrapSvg(part, 512, 512, defs, body, { part, view });
    }
    case 'torso': {
      const { defs, body } = buildClothingDetailSvg(appearance, p, `${gBase}_tr`);
      const seamRim = `<path d="M138 96 Q152 248 134 404" fill="none" stroke="#FFFFFF" stroke-width="6" stroke-linecap="round" opacity="0.14"/><path d="M374 96 Q360 248 378 404" fill="none" stroke="${p.ink}" stroke-width="6" stroke-linecap="round" opacity="0.16"/>`;
      return wrapSvg(part, 512, 512, defs, `${body}${seamRim}`, { part, view, clothing: appearance.clothingStyle });
    }
    case 'clothing': {
      const defs = linearGrad(`${gBase}_cl`, p.accentLight, p.accentShade, '0%', '0%', '100%', '100%');
      const body =
        appearance.clothingStyle === 'kurta_pajama'
          ? `<path d="M214 58 L256 116 L298 58 L290 78 L256 130 L222 78 Z" fill="url(#${gBase}_cl)" stroke="${p.ink}" stroke-width="4.5"/>`
          : `<path d="M168 62 Q256 122 344 62" fill="none" stroke="url(#${gBase}_cl)" stroke-width="14" stroke-linecap="round"/>`;
      return wrapSvg(part, 512, 512, defs, body, { part, view, clothing: appearance.clothingStyle });
    }
    case 'pelvis': {
      const defs = linearGrad(`${gBase}_pl`, p.pantsLight, p.pantsShade, '0%', '0%', '100%', '100%');
      const body = `<path d="M132 98 H380 L396 348 Q256 392 116 348 Z" fill="url(#${gBase}_pl)" ${stroke}/><rect x="130" y="96" width="252" height="36" rx="10" fill="${p.ink}" opacity="0.88"/><rect x="234" y="94" width="44" height="40" rx="6" fill="${p.accent}" stroke="${p.ink}" stroke-width="4"/>`;
      return wrapSvg(part, 512, 512, defs, body, { part, view });
    }
    case 'left_upper_arm':
    case 'right_upper_arm': {
      const defs = linearGrad(`${gBase}_ua`, p.shirtLight, p.shirtShade, '0%', '0%', '100%', '100%');
      // Curved shoulder-to-elbow silhouette; avoids the old capsule placeholder.
      const body = `<path d="M256 -8 C166 -8 126 56 142 154 C152 228 180 322 188 438 Q256 472 324 438 C332 322 360 228 370 154 C386 56 346 -8 256 -8 Z" fill="url(#${gBase}_ua)" ${stroke}/><path d="M174 92 Q186 202 214 344" fill="none" stroke="#FFFFFF" stroke-width="10" stroke-linecap="round" opacity="0.20"/><path d="M188 420 Q256 452 324 420" fill="none" stroke="${p.shirtShade}" stroke-width="9" stroke-linecap="round" opacity="0.75"/>`;
      return wrapSvg(part, 512, 512, defs, body, { part, view });
    }
    case 'left_forearm':
    case 'right_forearm': {
      const defs = linearGrad(`${gBase}_fa`, p.skinLight, p.skinShade, '0%', '0%', '100%', '100%');
      // Exposed forearm skin is separate from the shirt sleeve.
      const body = `<path d="M256 -10 C180 -10 146 58 160 152 C174 250 194 354 204 482 Q256 510 308 482 C318 354 338 250 352 152 C366 58 332 -10 256 -10 Z" fill="url(#${gBase}_fa)" ${stroke}/><path d="M184 104 Q198 240 222 410" fill="none" stroke="${p.skinLight}" stroke-width="9" stroke-linecap="round" opacity="0.34"/><path d="M204 468 Q256 496 308 468" fill="none" stroke="${p.skinDeep}" stroke-width="7" stroke-linecap="round" opacity="0.55"/>`;
      return wrapSvg(part, 512, 512, defs, body, { part, view });
    }
    case 'left_hand':
    case 'right_hand': {
      const flip = part === 'left_hand' ? -1 : 1;
      const defs = radialGrad(`${gBase}_hn`, p.skinLight, p.skinShade, '40%', '35%', '70%');
      const thumbPath = part === 'left_hand' ? 'M190 260 Q128 242 112 190 Q104 160 126 150 Q150 142 164 174 L218 230' : 'M322 260 Q384 242 400 190 Q408 160 386 150 Q362 142 348 174 L294 230';
      const body = `<path d="M178 238 Q168 276 184 328 Q204 390 256 398 Q308 390 328 328 Q344 276 334 238 Q320 196 286 190 H226 Q192 196 178 238Z" fill="url(#${gBase}_hn)" ${stroke}/><path d="${thumbPath}" fill="url(#${gBase}_hn)" ${stroke}/><path d="M202 242 Q190 198 190 92 M232 220 Q223 160 226 66 M264 216 Q264 146 266 58 M294 228 Q306 164 306 78" fill="none" stroke="${p.ink}" stroke-width="29" stroke-linecap="round"/><path d="M202 242 Q190 198 190 92 M232 220 Q223 160 226 66 M264 216 Q264 146 266 58 M294 228 Q306 164 306 78" fill="none" stroke="${p.skin}" stroke-width="23" stroke-linecap="round"/><path d="M206 302 Q256 326 306 302 M220 344 Q256 360 292 344 M224 260 Q256 274 288 260" fill="none" stroke="${p.skinDeep}" stroke-width="5" stroke-linecap="round" opacity="0.48"/>`;
      return wrapSvg(part, 512, 512, defs, body, { part, view });
    }
    case 'left_thigh':
    case 'right_thigh': {
      const defs = linearGrad(`${gBase}_th`, p.pantsLight, p.pantsShade, '0%', '0%', '100%', '100%');
      const body = `<path d="M154 0 C130 42 136 144 162 242 C176 292 176 410 196 494 Q256 520 316 494 C336 410 336 292 350 242 C376 144 382 42 358 0 Q256 -18 154 0 Z" fill="url(#${gBase}_th)" ${stroke}/><path d="M184 70 Q178 224 218 432" fill="none" stroke="#FFFFFF" stroke-width="10" stroke-linecap="round" opacity="0.15"/><path d="M196 482 Q256 506 316 482" fill="none" stroke="${p.pantsShade}" stroke-width="8" opacity="0.62"/>`;
      return wrapSvg(part, 512, 512, defs, body, { part, view });
    }
    case 'left_shin':
    case 'right_shin': {
      const defs = linearGrad(`${gBase}_sn`, p.pantsLight, p.pantsShade, '0%', '0%', '100%', '100%');
      const body = `<path d="M164 0 Q256 -18 348 0 C374 76 352 178 330 260 C318 324 322 430 302 500 Q256 520 210 500 C190 430 194 324 182 260 C160 178 138 76 164 0 Z" fill="url(#${gBase}_sn)" ${stroke}/><path d="M184 76 Q198 210 222 414" fill="none" stroke="#FFFFFF" stroke-width="9" stroke-linecap="round" opacity="0.14"/><path d="M210 482 Q256 502 302 482" fill="none" stroke="${p.pantsShade}" stroke-width="12" stroke-linecap="round"/>`;
      return wrapSvg(part, 512, 512, defs, body, { part, view });
    }
    case 'left_foot':
    case 'right_foot': {
      const defs = linearGrad(`${gBase}_ft`, p.shoeLight, p.shoeShade, '20%', '0%', '80%', '100%');
      const sole = `<path d="M98 332 H424 Q444 332 440 356 L422 372 H104 Z" fill="#F8FAFC" stroke="${p.ink}" stroke-width="5"/>`;
      const body =
        appearance.shoeStyle === 'boots'
          ? `<path d="M128 96 H268 L286 226 L426 278 Q448 308 424 336 H102 L128 96 Z" fill="url(#${gBase}_ft)" ${stroke}/>${sole}`
          : appearance.shoeStyle === 'sandals'
            ? `<path d="M124 268 Q256 238 416 286 L428 338 H108 Z" fill="${p.skin}" ${stroke}/><path d="M180 250 L234 328 M290 256 L336 332" stroke="${p.shoe}" stroke-width="18" stroke-linecap="round"/>${sole}`
            : `<path d="M128 198 H266 Q324 238 424 274 Q450 302 428 336 H102 Q92 268 128 198 Z" fill="url(#${gBase}_ft)" ${stroke}/><path d="M242 232 L276 254 M276 246 L310 266" stroke="#FFFFFF" stroke-width="7" stroke-linecap="round" opacity="0.82"/>${sole}`;
      return wrapSvg(part, 512, 512, defs, body, { part, view, shoe: appearance.shoeStyle });
    }
    case 'accessories': {
      const body = buildAccessoriesSvg(appearance, view, p);
      return wrapSvg(part, 512, 512, '', body, { part, view, acc: (appearance.accessories ?? []).join('_') || 'none' });
    }
    default: {
      const defs = linearGrad(gBase, p.skinLight, p.skinShade);
      return wrapSvg(part, 512, 512, defs, `<rect x="148" y="96" width="216" height="320" rx="84" fill="url(#${gBase})" ${stroke}/>`, { part, view });
    }
  }
}

export function buildVisemeSvg(viseme: MouthViseme, design: CharacterDesign): string {
  const skin = sanitizeHexColor(design.palette?.skinHex, '#D8A27A');
  const skinShade = deriveShadeHex(skin, 0.78);
  const ink = '#2B1616';
  const lip = '#B44B52';
  const cavity = '#4A1219';
  const tongue = '#E06675';
  const defs = `${linearGrad(`mv_cav_${viseme}`, '#2B090E', cavity, '50%', '0%', '50%', '100%')}${linearGrad(`mv_tng_${viseme}`, '#F28B96', tongue, '50%', '0%', '50%', '100%')}`;
  let body = '';

  switch (viseme) {
    case 'closed':
      body = `<path d="M24 64 Q64 70 104 64" fill="none" stroke="${ink}" stroke-width="5.5" stroke-linecap="round"/><path d="M40 76 Q64 84 88 76" fill="none" stroke="${skinShade}" stroke-width="4" stroke-linecap="round" opacity="0.72"/>`;
      break;
    case 'mbp':
      body = `<path d="M22 65 Q44 58 64 62 Q84 58 106 65 Q84 74 64 72 Q44 74 22 65 Z" fill="${lip}" stroke="${ink}" stroke-width="4.5" stroke-linejoin="round"/><path d="M24 66 Q64 63 104 66" fill="none" stroke="${ink}" stroke-width="4" stroke-linecap="round"/>`;
      break;
    case 'fv':
      body = `<path d="M24 58 Q64 52 104 58 Q96 80 64 80 Q32 80 24 58 Z" fill="url(#mv_cav_fv)" stroke="${ink}" stroke-width="4.5"/><path d="M30 58 Q64 55 98 58 L94 70 H34 Z" fill="#FFFFFF"/><path d="M30 74 Q64 66 98 74 Q64 86 30 74 Z" fill="${lip}" stroke="${ink}" stroke-width="3.5"/>`;
      break;
    case 'oo':
      body = `<ellipse cx="64" cy="64" rx="22" ry="20" fill="${lip}" stroke="${ink}" stroke-width="4.5"/><ellipse cx="64" cy="64" rx="13" ry="12" fill="url(#mv_cav_oo)"/><path d="M52 54 Q64 48 76 54" fill="none" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="round" opacity="0.45"/>`;
      break;
    case 'oh':
      body = `<ellipse cx="64" cy="64" rx="28" ry="30" fill="${lip}" stroke="${ink}" stroke-width="4.5"/><ellipse cx="64" cy="64" rx="21" ry="23" fill="url(#mv_cav_oh)"/><path d="M48 78 Q64 68 80 78 Q64 88 48 78 Z" fill="url(#mv_tng_oh)"/>`;
      break;
    case 'ee':
      body = `<path d="M16 54 Q64 44 112 54 Q102 82 64 84 Q26 82 16 54 Z" fill="url(#mv_cav_ee)" stroke="${ink}" stroke-width="4.5" stroke-linejoin="round"/><path d="M24 55 Q64 49 104 55 L100 66 H28 Z" fill="#FFFFFF"/><path d="M28 70 H100 L96 80 Q64 84 32 80 Z" fill="#F1F5F9"/><line x1="64" y1="53" x2="64" y2="80" stroke="#CBD5E1" stroke-width="1.8" opacity="0.65"/>`;
      break;
    case 'wide':
      body = `<path d="M18 44 Q64 36 110 44 Q104 94 64 98 Q24 94 18 44 Z" fill="url(#mv_cav_wide)" stroke="${ink}" stroke-width="4.5" stroke-linejoin="round"/><path d="M26 45 Q64 40 102 45 L98 60 H30 Z" fill="#FFFFFF"/><path d="M32 80 Q64 62 96 80 Q64 98 32 80 Z" fill="url(#mv_tng_wide)"/>`;
      break;
    case 'ah':
    default:
      body = `<path d="M24 34 Q64 26 104 34 Q106 102 64 108 Q22 102 24 34 Z" fill="url(#mv_cav_ah)" stroke="${ink}" stroke-width="5" stroke-linejoin="round"/><path d="M30 36 Q64 31 98 36 L94 52 H34 Z" fill="#FFFFFF"/><path d="M34 86 Q64 60 94 86 Q64 108 34 86 Z" fill="url(#mv_tng_ah)"/>`;
      break;
  }

  return wrapSvg(`viseme_${viseme}`, 128, 128, defs, body, { viseme });
}

export function buildExpressionPackSvgs(
  expression: CharacterExpression,
  design: CharacterDesign,
  appearance: NormalizedCharacterAppearance,
): { eyebrows: string; eyelids: string; mouth: string } {
  const p = paletteSet(design, appearance);
  const sw = appearance.eyebrowShape === 'thick_angled' ? 9 : 6.5;

  const browPath: Record<CharacterExpression, string> = {
    neutral: 'M18 48 Q38 40 56 48 M72 48 Q90 40 110 48',
    happy: 'M18 44 Q38 28 56 42 M72 42 Q90 28 110 44',
    excited: 'M16 38 Q38 20 56 36 M72 36 Q90 20 112 38',
    sad: 'M18 52 L56 38 M72 38 L110 52',
    afraid: 'M18 44 L56 26 M72 26 L110 44',
    angry: 'M18 36 L56 54 M72 54 L110 36',
    surprised: 'M18 34 Q38 14 56 34 M72 34 Q90 14 110 34',
    confused: 'M18 50 Q38 46 56 40 M72 30 Q90 22 110 42',
    thinking: 'M18 50 L56 46 M72 34 Q90 22 110 38',
  };

  const eyelidMarkup: Record<CharacterExpression, string> = {
    neutral: `<path d="M24 58 Q38 50 52 58 M76 58 Q90 50 104 58" fill="none" stroke="${p.ink}" stroke-width="4.5" stroke-linecap="round"/>`,
    happy: `<path d="M24 62 Q38 48 52 62 M76 62 Q90 48 104 62" fill="none" stroke="${p.ink}" stroke-width="5" stroke-linecap="round"/>`,
    excited: `<ellipse cx="38" cy="58" rx="11" ry="13" fill="#FFFFFF" stroke="${p.ink}" stroke-width="4"/><circle cx="38" cy="58" r="6" fill="${p.eye}"/><circle cx="35" cy="54" r="2.5" fill="#FFFFFF"/><ellipse cx="90" cy="58" rx="11" ry="13" fill="#FFFFFF" stroke="${p.ink}" stroke-width="4"/><circle cx="90" cy="58" r="6" fill="${p.eye}"/><circle cx="87" cy="54" r="2.5" fill="#FFFFFF"/>`,
    sad: `<path d="M24 58 Q38 66 52 58 M76 58 Q90 66 104 58" fill="none" stroke="${p.ink}" stroke-width="5" stroke-linecap="round"/>`,
    afraid: `<ellipse cx="38" cy="58" rx="12" ry="14" fill="#FFFFFF" stroke="${p.ink}" stroke-width="4"/><circle cx="38" cy="58" r="4.5" fill="${p.eye}"/><ellipse cx="90" cy="58" rx="12" ry="14" fill="#FFFFFF" stroke="${p.ink}" stroke-width="4"/><circle cx="90" cy="58" r="4.5" fill="${p.eye}"/>`,
    angry: `<path d="M24 52 L52 60 M76 60 L104 52" stroke="${p.ink}" stroke-width="6" stroke-linecap="round"/><path d="M26 60 Q38 64 50 60 M78 60 Q90 64 102 60" fill="none" stroke="${p.skinShade}" stroke-width="3"/>`,
    surprised: `<ellipse cx="38" cy="58" rx="12" ry="15" fill="#FFFFFF" stroke="${p.ink}" stroke-width="4"/><circle cx="38" cy="58" r="5" fill="${p.eye}"/><ellipse cx="90" cy="58" rx="12" ry="15" fill="#FFFFFF" stroke="${p.ink}" stroke-width="4"/><circle cx="90" cy="58" r="5" fill="${p.eye}"/>`,
    confused: `<path d="M24 60 Q38 56 52 60" fill="none" stroke="${p.ink}" stroke-width="4.5"/><ellipse cx="90" cy="56" rx="10" ry="11" fill="#FFFFFF" stroke="${p.ink}" stroke-width="4"/><circle cx="90" cy="56" r="5" fill="${p.eye}"/>`,
    thinking: `<path d="M24 58 H52 M76 58 Q90 52 104 58" fill="none" stroke="${p.ink}" stroke-width="4.5" stroke-linecap="round"/>`,
  };

  const mouthMarkup: Record<CharacterExpression, string> = {
    neutral: `<path d="M36 82 Q64 86 92 82" fill="none" stroke="#5B2020" stroke-width="5.5" stroke-linecap="round"/>`,
    happy: `<path d="M28 70 Q64 114 100 70 Z" fill="#FFFFFF" stroke="#5B2020" stroke-width="5" stroke-linejoin="round"/>`,
    excited: `<path d="M26 66 Q64 118 102 66 Z" fill="#4A1219" stroke="#2B1616" stroke-width="5"/><path d="M32 68 H96 L92 78 H36 Z" fill="#FFFFFF"/><path d="M40 96 Q64 80 88 96 Z" fill="#E06675"/>`,
    sad: `<path d="M32 96 Q64 68 96 96" fill="none" stroke="#5B2020" stroke-width="5.5" stroke-linecap="round"/>`,
    afraid: `<path d="M36 82 Q48 74 64 82 Q80 74 92 82 Q80 98 64 96 Q48 98 36 82 Z" fill="#4A1219" stroke="#2B1616" stroke-width="4.5"/>`,
    angry: `<path d="M32 92 Q64 72 96 92" fill="none" stroke="#5B2020" stroke-width="6" stroke-linecap="round"/><path d="M40 86 H88" stroke="#FFFFFF" stroke-width="4"/>`,
    surprised: `<ellipse cx="64" cy="84" rx="18" ry="22" fill="#4A1219" stroke="#2B1616" stroke-width="5"/>`,
    confused: `<path d="M36 88 Q54 78 68 88 Q82 96 94 84" fill="none" stroke="#5B2020" stroke-width="5.5" stroke-linecap="round"/>`,
    thinking: `<path d="M42 86 Q68 80 92 84" fill="none" stroke="#5B2020" stroke-width="5.5" stroke-linecap="round"/>`,
  };

  return {
    eyebrows: wrapSvg(`expr_${expression}_eyebrows`, 128, 128, '', `<path d="${browPath[expression]}" fill="none" stroke="${p.hair}" stroke-width="${sw}" stroke-linecap="round"/>`, { expression, layer: 'eyebrows' }),
    eyelids: wrapSvg(`expr_${expression}_eyelids`, 128, 128, '', eyelidMarkup[expression], { expression, layer: 'eyelids' }),
    mouth: wrapSvg(`expr_${expression}_mouth`, 128, 128, '', mouthMarkup[expression], { expression, layer: 'mouth' }),
  };
}
