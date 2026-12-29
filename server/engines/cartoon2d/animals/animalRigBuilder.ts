import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AnimalDesign,
  AnimalExpression,
  CharacterViewAngle,
} from '../types.ts';
import {
  deriveHighlightHex,
  deriveShadeHex,
  sanitizeHexColor,
} from '../rigs/rig-v2/characterRigSchema.ts';
import { ANIMAL_SPECIES_CATALOG } from './animalSpeciesCatalog.ts';
import { computeAnimalIdentityHash } from './animalDetector.ts';

export const ANIMAL_RIG_VERSION = 'animal-rig-v1';

export const ALL_ANIMAL_VIEWS: readonly CharacterViewAngle[] = [
  'front',
  'three_quarter',
  'profile',
  'back',
] as const;

export const ALL_ANIMAL_EXPRESSIONS: readonly AnimalExpression[] = [
  'neutral',
  'alert',
  'happy',
  'afraid',
  'aggressive',
  'eating',
  'sleeping',
] as const;

export type AnimalBodyPart =
  | 'tail'
  | 'back_limb_far'
  | 'front_limb_far'
  | 'wing_far'
  | 'torso'
  | 'back_limb_near'
  | 'front_limb_near'
  | 'neck_head'
  | 'ear_feature'
  | 'wing_near'
  | 'eyes'
  | 'eyelids'
  | 'mouth';

export interface AnimalPackManifest {
  schemaVersion: 1;
  rigVersion: string;
  animalId: string;
  species: AnimalDesign['species'];
  archetype: string;
  packId: string;
  packHash: string;
  relativeHeightToHuman: number;
  palette: AnimalDesign['palette'];
  pattern: AnimalDesign['pattern'];
  views: Record<CharacterViewAngle, Record<AnimalBodyPart, string>>;
  expressions: Record<AnimalExpression, { eyes: string; eyelids: string; mouth: string }>;
  assetHashes: Record<string, string>;
  generatedAt: string;
}

function wrapSvg(id: string, body: string, defs = '', width = 512, height = 512): string {
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" data-asset="${safeId}">
  ${defs ? `<defs>${defs}</defs>` : ''}
  ${body}
</svg>
`;
}

function buildPatternMarkup(design: AnimalDesign, cx: number, cy: number, rx: number, ry: number): string {
  const mark = sanitizeHexColor(design.palette.markingHex, '#3E2723');
  const sec = sanitizeHexColor(design.palette.secondaryHex, '#F3E3CE');
  const acc = sanitizeHexColor(design.palette.accentHex, '#F59E0B');

  switch (design.pattern) {
    case 'striped':
      return [
        `<path d="M${cx - rx * 0.58} ${cy - ry * 0.72} Q${cx - rx * 0.48} ${cy} ${cx - rx * 0.62} ${cy + ry * 0.52}" stroke="${mark}" stroke-width="11" stroke-linecap="round" fill="none" opacity="0.88"/>`,
        `<path d="M${cx - rx * 0.18} ${cy - ry * 0.84} Q${cx - rx * 0.08} ${cy} ${cx - rx * 0.22} ${cy + ry * 0.62}" stroke="${mark}" stroke-width="12" stroke-linecap="round" fill="none" opacity="0.9"/>`,
        `<path d="M${cx + rx * 0.22} ${cy - ry * 0.8} Q${cx + rx * 0.3} ${cy} ${cx + rx * 0.18} ${cy + ry * 0.56}" stroke="${mark}" stroke-width="11" stroke-linecap="round" fill="none" opacity="0.88"/>`,
        `<path d="M${cx + rx * 0.56} ${cy - ry * 0.66} Q${cx + rx * 0.62} ${cy} ${cx + rx * 0.52} ${cy + ry * 0.42}" stroke="${mark}" stroke-width="9" stroke-linecap="round" fill="none" opacity="0.82"/>`,
      ].join('');
    case 'spotted':
      return [
        `<circle cx="${cx - rx * 0.45}" cy="${cy - ry * 0.25}" r="11" fill="${mark}" opacity="0.86"/>`,
        `<circle cx="${cx - rx * 0.12}" cy="${cy - ry * 0.42}" r="9" fill="${mark}" opacity="0.82"/>`,
        `<circle cx="${cx + rx * 0.24}" cy="${cy - ry * 0.18}" r="12" fill="${mark}" opacity="0.86"/>`,
        `<circle cx="${cx - rx * 0.2}" cy="${cy + ry * 0.12}" r="8" fill="${mark}" opacity="0.78"/>`,
        `<circle cx="${cx + rx * 0.46}" cy="${cy + ry * 0.06}" r="9" fill="${mark}" opacity="0.8"/>`,
      ].join('');
    case 'patched':
      return [
        `<path d="M${cx - rx * 0.55} ${cy - ry * 0.45} C${cx - rx * 0.2} ${cy - ry * 0.78} ${cx + rx * 0.15} ${cy - ry * 0.55} ${cx + rx * 0.02} ${cy - ry * 0.05} C${cx - rx * 0.12} ${cy + ry * 0.28} ${cx - rx * 0.62} ${cy + ry * 0.05} ${cx - rx * 0.55} ${cy - ry * 0.45} Z" fill="${mark}" opacity="0.84"/>`,
        `<ellipse cx="${cx + rx * 0.48}" cy="${cy + ry * 0.14}" rx="${rx * 0.28}" ry="${ry * 0.34}" fill="${mark}" opacity="0.78"/>`,
      ].join('');
    case 'woolly':
      return [
        `<circle cx="${cx - rx * 0.55}" cy="${cy - ry * 0.35}" r="36" fill="${sec}" opacity="0.65"/>`,
        `<circle cx="${cx - rx * 0.05}" cy="${cy - ry * 0.52}" r="42" fill="${sec}" opacity="0.65"/>`,
        `<circle cx="${cx + rx * 0.48}" cy="${cy - ry * 0.28}" r="36" fill="${sec}" opacity="0.62"/>`,
        `<circle cx="${cx - rx * 0.35}" cy="${cy + ry * 0.28}" r="32" fill="${sec}" opacity="0.55"/>`,
        `<circle cx="${cx + rx * 0.24}" cy="${cy + ry * 0.32}" r="34" fill="${sec}" opacity="0.55"/>`,
      ].join('');
    case 'feathered':
      return [
        `<path d="M${cx - rx * 0.45} ${cy - ry * 0.12} Q${cx - rx * 0.18} ${cy + ry * 0.22} ${cx + rx * 0.08} ${cy - ry * 0.06}" stroke="${mark}" stroke-width="5" fill="none" opacity="0.55"/>`,
        `<path d="M${cx - rx * 0.12} ${cy - ry * 0.32} Q${cx + rx * 0.18} ${cy + ry * 0.02} ${cx + rx * 0.44} ${cy - ry * 0.22}" stroke="${mark}" stroke-width="5" fill="none" opacity="0.55"/>`,
        `<path d="M${cx - rx * 0.28} ${cy + ry * 0.22} Q${cx + rx * 0.04} ${cy + ry * 0.48} ${cx + rx * 0.3} ${cy + ry * 0.24}" stroke="${sec}" stroke-width="5" fill="none" opacity="0.65"/>`,
      ].join('');
    case 'scaled':
      return [
        `<path d="M${cx - rx * 0.36} ${cy - ry * 0.18} A18 18 0 0 1 ${cx - rx * 0.1} ${cy - ry * 0.18}" stroke="${mark}" stroke-width="4" fill="none" opacity="0.45"/>`,
        `<path d="M${cx - rx * 0.08} ${cy - ry * 0.18} A18 18 0 0 1 ${cx + rx * 0.18} ${cy - ry * 0.18}" stroke="${mark}" stroke-width="4" fill="none" opacity="0.45"/>`,
        `<path d="M${cx - rx * 0.22} ${cy + ry * 0.14} A18 18 0 0 1 ${cx + rx * 0.04} ${cy + ry * 0.14}" stroke="${mark}" stroke-width="4" fill="none" opacity="0.45"/>`,
        `<path d="M${cx + rx * 0.06} ${cy + ry * 0.14} A18 18 0 0 1 ${cx + rx * 0.32} ${cy + ry * 0.14}" stroke="${mark}" stroke-width="4" fill="none" opacity="0.45"/>`,
      ].join('');
    case 'iridescent':
      return [
        `<ellipse cx="${cx - rx * 0.2}" cy="${cy - ry * 0.1}" rx="${rx * 0.4}" ry="${ry * 0.48}" fill="${sec}" opacity="0.45"/>`,
        `<circle cx="${cx + rx * 0.25}" cy="${cy - ry * 0.2}" r="14" fill="${mark}" opacity="0.65"/>`,
        `<circle cx="${cx + rx * 0.25}" cy="${cy - ry * 0.2}" r="6" fill="${acc}" opacity="0.9"/>`,
      ].join('');
    case 'solid':
    default:
      return '';
  }
}

export function buildAnimalPartSvg(
  part: AnimalBodyPart,
  view: CharacterViewAngle,
  design: AnimalDesign,
): string {
  const spec = ANIMAL_SPECIES_CATALOG[design.species];
  const a = spec.anatomy;
  const primary = sanitizeHexColor(design.palette.primaryHex, '#B97A45');
  const secondary = sanitizeHexColor(design.palette.secondaryHex, '#F3E3CE');
  const marking = sanitizeHexColor(design.palette.markingHex, '#3E2723');
  const accent = sanitizeHexColor(design.palette.accentHex, '#2B1B12');
  const eyeHex = sanitizeHexColor(design.palette.eyeHex, '#111827');
  const shade = deriveShadeHex(primary, 0.72);
  const highlight = deriveHighlightHex(primary, 1.24);
  const outline = deriveShadeHex(primary, 0.36);

  const gradId = `g_${design.species}_${part}_${view}`;
  const grad = `<linearGradient id="${gradId}" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="${highlight}"/><stop offset="52%" stop-color="${primary}"/><stop offset="100%" stop-color="${shade}"/></linearGradient>`;
  const stroke = `stroke="${outline}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"`;
  const viewSquashX = view === 'front' || view === 'back' ? 0.68 : view === 'three_quarter' ? 0.88 : 1.0;

  if (part === 'eyes' || part === 'eyelids' || part === 'mouth') {
    return buildAnimalExpressionPartSvg(part, 'neutral', view, design);
  }

  // ---- AQUATIC ----
  if (spec.archetype === 'aquatic') {
    const rx = Math.round(138 * viewSquashX);
    const ry = a.hasShell ? 76 : 64;
    if (part === 'torso') {
      const belly = `<ellipse cx="256" cy="${268 + ry * 0.25}" rx="${rx * 0.72}" ry="${ry * 0.42}" fill="${secondary}" opacity="0.88"/>`;
      const shell = a.hasShell
        ? `<path d="M${256 - rx} 266 C${256 - rx * 0.9} ${256 - ry * 1.45} ${256 + rx * 0.9} ${256 - ry * 1.45} ${256 + rx} 266 Z" fill="${marking}" ${stroke}/>`
        : '';
      const dorsal = a.hasDorsalFin
        ? `<path d="M238 ${256 - ry + 8} Q264 ${256 - ry - 58} 302 ${256 - ry + 6} Z" fill="${shade}" ${stroke}/>`
        : '';
      const sheen = `<path d="M${256 - rx * 0.65} ${256 - ry * 0.45} Q256 ${256 - ry * 0.85} ${256 + rx * 0.58} ${256 - ry * 0.42}" stroke="#FFFFFF" stroke-width="7" fill="none" stroke-linecap="round" opacity="0.28"/>`;
      return wrapSvg(
        `${design.species}_${part}_${view}`,
        `${dorsal}<ellipse cx="256" cy="256" rx="${rx}" ry="${ry}" fill="url(#${gradId})" ${stroke}/>${belly}${shell}${buildPatternMarkup(design, 256, 256, rx, ry)}${sheen}`,
        grad,
      );
    }
    if (part === 'tail') {
      const tailX = 256 - rx + 12;
      if (design.species === 'whale' || design.species === 'dolphin') {
        return wrapSvg(
          `${design.species}_${part}_${view}`,
          `<path d="M${tailX} 256 Q${tailX - 58} 252 ${tailX - 88} 214 Q${tailX - 66} 252 ${tailX - 42} 256 Q${tailX - 66} 264 ${tailX - 88} 298 Q${tailX - 58} 264 ${tailX} 256 Z" fill="url(#${gradId})" ${stroke}/>`,
          grad,
        );
      }
      return wrapSvg(
        `${design.species}_${part}_${view}`,
        `<path d="M${tailX} 256 L${tailX - 78} 198 Q${tailX - 52} 256 ${tailX - 78} 314 Z" fill="url(#${gradId})" ${stroke}/>`,
        grad,
      );
    }
    if (part === 'wing_far' || part === 'wing_near') {
      const yOff = part === 'wing_far' ? 12 : 34;
      const finFill = part === 'wing_far' ? shade : `url(#${gradId})`;
      return wrapSvg(
        `${design.species}_${part}_${view}`,
        `<path d="M268 ${256 + yOff} Q242 ${314 + yOff} 196 ${326 + yOff} Q218 ${286 + yOff} 248 ${256 + yOff} Z" fill="${finFill}" ${stroke}/>`,
        grad,
      );
    }
    if (part === 'neck_head') {
      const hx = view === 'front' ? 256 : 256 + rx * 0.72;
      const snout = a.hasSnout
        ? `<path d="M${hx + 34} 248 Q${hx + 84} 252 ${hx + 76} 270 Q${hx + 52} 276 ${hx + 30} 268 Z" fill="url(#${gradId})" ${stroke}/>`
        : '';
      return wrapSvg(
        `${design.species}_${part}_${view}`,
        `${snout}<ellipse cx="${hx}" cy="256" rx="46" ry="38" fill="url(#${gradId})" ${stroke}/>`,
        grad,
      );
    }
    if (part === 'back_limb_far' || part === 'back_limb_near' || part === 'front_limb_far' || part === 'front_limb_near') {
      if (!a.hasShell) return wrapSvg(`${design.species}_${part}_${view}`, '');
      const lx = part.startsWith('front') ? 320 : 196;
      const ly = part.endsWith('far') ? 302 : 310;
      return wrapSvg(
        `${design.species}_${part}_${view}`,
        `<ellipse cx="${lx}" cy="${ly}" rx="28" ry="18" transform="rotate(14 ${lx} ${ly})" fill="${part.endsWith('far') ? shade : primary}" ${stroke}/>`,
        grad,
      );
    }
    return wrapSvg(`${design.species}_${part}_${view}`, '');
  }

  // ---- INSECT ----
  if (spec.archetype === 'insect') {
    if (part === 'torso') {
      return wrapSvg(
        `${design.species}_${part}_${view}`,
        `<ellipse cx="256" cy="264" rx="${Math.round(52 * viewSquashX)}" ry="26" fill="url(#${gradId})" ${stroke}/>${buildPatternMarkup(design, 256, 264, 52, 26)}`,
        grad,
      );
    }
    if (part === 'wing_far' || part === 'wing_near') {
      const fill = design.species === 'bee' ? accent : primary;
      const op = design.species === 'bee' ? '0.62' : '0.92';
      const offset = part === 'wing_far' ? -18 : 0;
      return wrapSvg(
        `${design.species}_${part}_${view}`,
        `<path d="M256 254 C${204 + offset} 148 ${132 + offset} 146 ${146 + offset} 224 C${156 + offset} 264 ${214 + offset} 274 256 256 Z" fill="${fill}" opacity="${op}" ${stroke}/>` +
          (design.species === 'butterfly'
            ? `<circle cx="${182 + offset}" cy="204" r="14" fill="${accent}" opacity="0.88"/><circle cx="${208 + offset}" cy="236" r="8" fill="${secondary}" opacity="0.92"/>`
            : ''),
        grad,
      );
    }
    if (part === 'neck_head') {
      const ant = `<path d="M294 236 Q314 198 332 192" stroke="${marking}" stroke-width="4" fill="none" stroke-linecap="round"/><circle cx="332" cy="192" r="5" fill="${marking}"/><path d="M286 236 Q298 198 312 188" stroke="${marking}" stroke-width="4" fill="none" stroke-linecap="round"/>`;
      return wrapSvg(
        `${design.species}_${part}_${view}`,
        `${ant}<circle cx="294" cy="256" r="20" fill="${marking}" ${stroke}/>`,
        grad,
      );
    }
    return wrapSvg(`${design.species}_${part}_${view}`, '');
  }

  // ---- BIPED BIRD ----
  if (spec.archetype === 'biped_bird') {
    const rx = Math.round(78 * viewSquashX);
    const ry = 58;
    if (part === 'torso') {
      const featherRim = `<path d="M${256 - rx * 0.55} 230 Q256 206 ${256 + rx * 0.52} 228" stroke="#FFFFFF" stroke-width="5" fill="none" stroke-linecap="round" opacity="0.26"/>`;
      return wrapSvg(
        `${design.species}_${part}_${view}`,
        `<ellipse cx="256" cy="264" rx="${rx}" ry="${ry}" transform="rotate(-12 256 264)" fill="url(#${gradId})" ${stroke}/>` +
          `<ellipse cx="${256 + rx * 0.22}" cy="278" rx="${rx * 0.56}" ry="${ry * 0.56}" fill="${secondary}" opacity="0.85"/>` +
          buildPatternMarkup(design, 256, 264, rx, ry) + featherRim,
        grad,
      );
    }
    if (part === 'tail') {
      const len = Math.round(88 * a.tailLengthRatio);
      const fan =
        design.species === 'peacock'
          ? `<circle cx="${178 - len * 0.45}" cy="286" r="46" fill="${secondary}" ${stroke}/><circle cx="${178 - len * 0.45}" cy="286" r="18" fill="${marking}"/><circle cx="${178 - len * 0.45}" cy="286" r="8" fill="${accent}"/>`
          : '';
      return wrapSvg(
        `${design.species}_${part}_${view}`,
        `${fan}<path d="M196 272 L${196 - len} ${252 + Math.round(len * 0.36)} L${196 - len * 0.85} ${294 + Math.round(len * 0.22)} L208 286 Z" fill="${marking}" ${stroke}/>`,
        grad,
      );
    }
    if (part === 'wing_far' || part === 'wing_near') {
      const span = Math.round(118 * (a.wingSpanRatio / 1.8));
      const fill = part === 'wing_far' ? shade : `url(#${gradId})`;
      return wrapSvg(
        `${design.species}_${part}_${view}`,
        `<path d="M262 248 Q${252 - span * 0.45} 188 ${256 - span} 238 Q${236 - span * 0.35} 288 214 294 Q246 286 278 270 Z" fill="${fill}" ${stroke}/>`,
        grad,
      );
    }
    if (part === 'back_limb_far' || part === 'back_limb_near' || part === 'front_limb_far' || part === 'front_limb_near') {
      if (part.startsWith('front')) return wrapSvg(`${design.species}_${part}_${view}`, '');
      const x = part.endsWith('far') ? 240 : 264;
      const legHex = design.species === 'duck' || design.species === 'chicken' || design.species === 'eagle' ? accent : '#4B5563';
      return wrapSvg(
        `${design.species}_${part}_${view}`,
        `<path d="M${x} 312 L${x - 8} 358 L${x - 24} 366 M${x - 8} 358 L${x + 12} 368 M${x - 8} 358 L${x + 2} 374" stroke="${legHex}" stroke-width="8" stroke-linecap="round" fill="none"/>`,
        grad,
      );
    }
    if (part === 'neck_head') {
      const neckTopY = Math.round(202 - a.neckLengthRatio * 52);
      const hx = view === 'front' ? 256 : 306;
      const crest = a.hasCrest
        ? `<path d="M${hx - 10} ${neckTopY - 30} L${hx - 18} ${neckTopY - 62} L${hx - 2} ${neckTopY - 38} L${hx + 8} ${neckTopY - 66} L${hx + 12} ${neckTopY - 32} Z" fill="${accent}" ${stroke}/>`
        : '';
      const beak =
        design.species === 'parrot' || design.species === 'eagle'
          ? `<path d="M${hx + 28} ${neckTopY - 6} Q${hx + 66} ${neckTopY - 2} ${hx + 56} ${neckTopY + 26} Q${hx + 40} ${neckTopY + 12} ${hx + 28} ${neckTopY + 10} Z" fill="${accent}" ${stroke}/>`
          : `<path d="M${hx + 28} ${neckTopY - 8} L${hx + 68} ${neckTopY + 4} L${hx + 28} ${neckTopY + 14} Z" fill="${accent}" ${stroke}/>`;
      return wrapSvg(
        `${design.species}_${part}_${view}`,
        `<path d="M272 246 Q292 224 ${hx} ${neckTopY + 18}" stroke="url(#${gradId})" stroke-width="34" stroke-linecap="round" fill="none"/>${crest}${beak}<circle cx="${hx}" cy="${neckTopY}" r="${Math.round(34 * Math.max(0.85, a.headSizeRatio * 2.1))}" fill="url(#${gradId})" ${stroke}/>`,
        grad,
      );
    }
    return wrapSvg(`${design.species}_${part}_${view}`, '');
  }

  // ---- QUADRUPED ----
  const rx = Math.round(98 * (a.bodyLengthRatio / 1.48) * viewSquashX);
  const ry = Math.round(58 * Math.min(1.25, design.buildScale));
  const legLen = Math.round(96 * a.limbLengthRatio);
  const legW = Math.round(28 * Math.min(1.45, Math.max(0.75, design.buildScale)));

  if (part === 'torso') {
    const rim = `<path d="M${256 - rx * 0.68} ${252 - ry * 0.72} Q256 ${252 - ry * 0.98} ${256 + rx * 0.66} ${252 - ry * 0.68}" stroke="#FFFFFF" stroke-width="6" fill="none" stroke-linecap="round" opacity="0.24"/>`;
    const bellyAo = `<path d="M${256 - rx * 0.64} ${252 + ry * 0.62} Q256 ${252 + ry * 0.98} ${256 + rx * 0.64} ${252 + ry * 0.62}" stroke="${outline}" stroke-width="10" fill="none" stroke-linecap="round" opacity="0.22"/>`;
    return wrapSvg(
      `${design.species}_${part}_${view}`,
      `<ellipse cx="256" cy="252" rx="${rx}" ry="${ry}" fill="url(#${gradId})" ${stroke}/>` +
        `<ellipse cx="256" cy="${252 + ry * 0.42}" rx="${rx * 0.78}" ry="${ry * 0.42}" fill="${secondary}" opacity="0.72"/>` +
        buildPatternMarkup(design, 256, 252, rx, ry) + bellyAo + rim,
      grad,
    );
  }
  if (part === 'tail') {
    const tailLen = Math.round(92 * a.tailLengthRatio);
    const tailX = 256 - rx + 10;
    const tuft = design.species === 'lion' || design.species === 'cow' || design.species === 'horse'
      ? `<circle cx="${tailX - tailLen * 0.85}" cy="${246 + tailLen * 0.36}" r="14" fill="${marking}"/>`
      : '';
    return wrapSvg(
      `${design.species}_${part}_${view}`,
      `<path d="M${tailX} 238 Q${tailX - tailLen * 0.65} ${220 - tailLen * 0.25} ${tailX - tailLen * 0.85} ${246 + tailLen * 0.36}" stroke="${design.species === 'fox' ? primary : marking}" stroke-width="${design.species === 'fox' ? 28 : 16}" stroke-linecap="round" fill="none"/>${tuft}`,
      grad,
    );
  }
  if (part === 'back_limb_far' || part === 'back_limb_near' || part === 'front_limb_far' || part === 'front_limb_near') {
    const isFar = part.endsWith('far');
    const isFront = part.startsWith('front');
    const x = view === 'front' || view === 'back'
      ? isFar ? 228 : 284
      : isFront
        ? 256 + rx * 0.56 + (isFar ? -18 : 6)
        : 256 - rx * 0.56 + (isFar ? 18 : -6);
    const fill = isFar ? shade : `url(#${gradId})`;
    return wrapSvg(
      `${design.species}_${part}_${view}`,
      `<rect x="${Math.round(x - legW / 2)}" y="278" width="${legW}" height="${legLen}" rx="${Math.round(legW / 2)}" fill="${fill}" ${stroke}/>` +
        `<ellipse cx="${Math.round(x + 4)}" cy="${278 + legLen}" rx="${Math.round(legW * 0.64)}" ry="10" fill="${accent}"/>`,
      grad,
    );
  }
  if (part === 'neck_head') {
    const hx = view === 'front' ? 256 : Math.round(256 + rx * 0.72);
    const hy = Math.round(206 - a.neckLengthRatio * 68);
    const hr = Math.round(46 * (a.headSizeRatio / 0.48));
    const mane = a.hasMane
      ? `<circle cx="${hx - 14}" cy="${hy + 4}" r="${Math.round(hr * 1.28)}" fill="${marking}" ${stroke}/>`
      : '';
    const trunk = a.hasTrunk
      ? `<path d="M${hx + hr * 0.6} ${hy + 12} Q${hx + hr * 1.6} ${hy + 42} ${hx + hr * 1.25} ${hy + 118} Q${hx + hr * 1.05} ${hy + 132} ${hx + hr * 0.85} ${hy + 116}" stroke="url(#${gradId})" stroke-width="26" stroke-linecap="round" fill="none"/>`
      : '';
    const tusks = a.hasTusks
      ? `<path d="M${hx + hr * 0.4} ${hy + 22} Q${hx + hr * 1.25} ${hy + 46} ${hx + hr * 1.4} ${hy + 10}" stroke="${accent}" stroke-width="11" stroke-linecap="round" fill="none"/>`
      : '';
    const horns = a.hasHorns
      ? design.species === 'deer'
        ? `<path d="M${hx - 12} ${hy - hr * 0.75} L${hx - 24} ${hy - hr * 1.65} M${hx - 18} ${hy - hr * 1.22} L${hx + 2} ${hy - hr * 1.48} M${hx + 8} ${hy - hr * 0.75} L${hx + 24} ${hy - hr * 1.62} M${hx + 16} ${hy - hr * 1.22} L${hx + 38} ${hy - hr * 1.38}" stroke="${accent}" stroke-width="7" stroke-linecap="round" fill="none"/>`
        : `<path d="M${hx - 16} ${hy - hr * 0.68} Q${hx - 36} ${hy - hr * 1.2} ${hx - 18} ${hy - hr * 1.35}" stroke="${accent}" stroke-width="9" stroke-linecap="round" fill="none"/><path d="M${hx + 16} ${hy - hr * 0.68} Q${hx + 36} ${hy - hr * 1.2} ${hx + 18} ${hy - hr * 1.35}" stroke="${accent}" stroke-width="9" stroke-linecap="round" fill="none"/>`
      : '';
    const snout = a.hasSnout && !a.hasTrunk
      ? `<ellipse cx="${hx + hr * 0.72}" cy="${hy + 12}" rx="${Math.round(hr * 0.48)}" ry="${Math.round(hr * 0.34)}" fill="${secondary}" ${stroke}/><circle cx="${hx + hr * 1.05}" cy="${hy + 4}" r="7" fill="${accent}"/>`
      : '';
    const whiskers =
      design.species === 'tiger' || design.species === 'lion' || design.species === 'cat' || design.species === 'fox'
        ? `<path d="M${hx + hr * 0.76} ${hy + 12} L${hx + hr * 1.48} ${hy + 4} M${hx + hr * 0.76} ${hy + 18} L${hx + hr * 1.5} ${hy + 20} M${hx + hr * 0.76} ${hy + 24} L${hx + hr * 1.42} ${hy + 34}" stroke="#FFFFFF" stroke-width="3" opacity="0.72" stroke-linecap="round"/>`
        : '';
    return wrapSvg(
      `${design.species}_${part}_${view}`,
      `<path d="M${256 + rx * 0.45} 234 Q${hx - 10} ${hy + 22} ${hx} ${hy + 4}" stroke="url(#${gradId})" stroke-width="${Math.round(hr * 0.92)}" stroke-linecap="round" fill="none"/>` +
        `${mane}${horns}<ellipse cx="${hx}" cy="${hy}" rx="${hr}" ry="${Math.round(hr * 0.88)}" fill="url(#${gradId})" ${stroke}/>${snout}${whiskers}${tusks}${trunk}`,
      grad,
    );
  }
  if (part === 'ear_feature') {
    const hx = view === 'front' ? 256 : Math.round(256 + rx * 0.72);
    const hy = Math.round(206 - a.neckLengthRatio * 68);
    const hr = Math.round(46 * (a.headSizeRatio / 0.48));
    if (a.earShape === 'large_fan') {
      return wrapSvg(
        `${design.species}_${part}_${view}`,
        `<ellipse cx="${hx - hr * 0.78}" cy="${hy + 6}" rx="${Math.round(hr * 0.72)}" ry="${Math.round(hr * 0.96)}" fill="${shade}" ${stroke}/>`,
        grad,
      );
    }
    if (a.earShape === 'floppy') {
      return wrapSvg(
        `${design.species}_${part}_${view}`,
        `<ellipse cx="${hx - hr * 0.45}" cy="${hy + 6}" rx="15" ry="30" transform="rotate(18 ${hx - hr * 0.45} ${hy + 6})" fill="${marking}" ${stroke}/>`,
        grad,
      );
    }
    if (a.earShape === 'pointed') {
      const earH = design.species === 'rabbit' ? 68 : 34;
      return wrapSvg(
        `${design.species}_${part}_${view}`,
        `<path d="M${hx - 20} ${hy - hr * 0.56} L${hx - 28} ${hy - hr * 0.56 - earH} L${hx - 2} ${hy - hr * 0.72} Z" fill="${primary}" ${stroke}/>` +
          `<path d="M${hx + 8} ${hy - hr * 0.62} L${hx + 18} ${hy - hr * 0.62 - earH} L${hx + 28} ${hy - hr * 0.48} Z" fill="${primary}" ${stroke}/>`,
        grad,
      );
    }
    if (a.earShape === 'round' || a.earShape === 'small') {
      return wrapSvg(
        `${design.species}_${part}_${view}`,
        `<circle cx="${hx - 18}" cy="${hy - hr * 0.68}" r="14" fill="${primary}" ${stroke}/><circle cx="${hx - 18}" cy="${hy - hr * 0.68}" r="7" fill="${accent}"/>`,
        grad,
      );
    }
    return wrapSvg(`${design.species}_${part}_${view}`, `<circle cx="${hx}" cy="${hy}" r="1" fill="${eyeHex}" opacity="0"/>`);
  }
  return wrapSvg(`${design.species}_${part}_${view}`, '');
}

export function buildAnimalExpressionPartSvg(
  part: 'eyes' | 'eyelids' | 'mouth',
  expression: AnimalExpression,
  view: CharacterViewAngle,
  design: AnimalDesign,
): string {
  const spec = ANIMAL_SPECIES_CATALOG[design.species];
  const eyeHex = sanitizeHexColor(design.palette.eyeHex, '#111827');
  const outline = deriveShadeHex(sanitizeHexColor(design.palette.primaryHex, '#666666'), 0.35);
  const cx = view === 'front' ? 256 : spec.archetype === 'quadruped' ? 328 : 306;
  const cy = spec.archetype === 'quadruped' ? 190 : 196;

  if (part === 'eyes') {
    const r = expression === 'afraid' ? 11 : expression === 'alert' ? 9 : 8;
    const eyeNodes =
      view === 'back'
        ? ''
        : view === 'front'
          ? `<circle cx="240" cy="${cy}" r="${r + 2}" fill="#FFFFFF" opacity="0.72"/><circle cx="240" cy="${cy}" r="${r}" fill="${eyeHex}"/><circle cx="243" cy="${cy - 3}" r="3.2" fill="#FFFFFF"/><circle cx="238" cy="${cy + 3}" r="1.6" fill="#FFFFFF" opacity="0.78"/><circle cx="272" cy="${cy}" r="${r + 2}" fill="#FFFFFF" opacity="0.72"/><circle cx="272" cy="${cy}" r="${r}" fill="${eyeHex}"/><circle cx="275" cy="${cy - 3}" r="3.2" fill="#FFFFFF"/><circle cx="270" cy="${cy + 3}" r="1.6" fill="#FFFFFF" opacity="0.78"/>`
          : `<circle cx="${cx}" cy="${cy}" r="${r + 2}" fill="#FFFFFF" opacity="0.72"/><circle cx="${cx}" cy="${cy}" r="${r}" fill="${eyeHex}"/><circle cx="${cx + 3}" cy="${cy - 3}" r="3.2" fill="#FFFFFF"/><circle cx="${cx - 2}" cy="${cy + 3}" r="1.6" fill="#FFFFFF" opacity="0.78"/>`;
    return wrapSvg(`${design.species}_eyes_${expression}_${view}`, eyeNodes);
  }
  if (part === 'eyelids') {
    const lid =
      expression === 'sleeping'
        ? `<path d="M${cx - 10} ${cy + 2} Q${cx} ${cy + 9} ${cx + 10} ${cy + 2}" stroke="${outline}" stroke-width="5" stroke-linecap="round" fill="none"/>`
        : expression === 'aggressive'
          ? `<path d="M${cx - 12} ${cy - 10} L${cx + 12} ${cy - 2}" stroke="${outline}" stroke-width="6" stroke-linecap="round"/>`
          : expression === 'happy'
            ? `<path d="M${cx - 10} ${cy - 2} Q${cx} ${cy - 10} ${cx + 10} ${cy - 2}" stroke="${outline}" stroke-width="5" stroke-linecap="round" fill="none"/>`
            : '';
    return wrapSvg(`${design.species}_eyelids_${expression}_${view}`, lid);
  }
  // mouth
  const mouth =
    expression === 'happy'
      ? `<path d="M${cx + 4} ${cy + 20} Q${cx + 18} ${cy + 30} ${cx + 30} ${cy + 18}" stroke="${outline}" stroke-width="4" stroke-linecap="round" fill="none"/>`
      : expression === 'eating'
        ? `<ellipse cx="${cx + 18}" cy="${cy + 22}" rx="10" ry="7" fill="#7F1D1D" stroke="${outline}" stroke-width="3"/>`
        : expression === 'aggressive'
          ? `<path d="M${cx + 4} ${cy + 24} L${cx + 32} ${cy + 24}" stroke="${outline}" stroke-width="6"/><path d="M${cx + 10} ${cy + 24} L${cx + 14} ${cy + 32} M${cx + 24} ${cy + 24} L${cx + 28} ${cy + 32}" stroke="#FFFFFF" stroke-width="4" stroke-linecap="round"/>`
          : `<path d="M${cx + 6} ${cy + 22} Q${cx + 18} ${cy + 24} ${cx + 28} ${cy + 22}" stroke="${outline}" stroke-width="4" stroke-linecap="round" fill="none"/>`;
  return wrapSvg(`${design.species}_mouth_${expression}_${view}`, mouth);
}

const ALL_PARTS: readonly AnimalBodyPart[] = [
  'tail',
  'back_limb_far',
  'front_limb_far',
  'wing_far',
  'torso',
  'back_limb_near',
  'front_limb_near',
  'neck_head',
  'ear_feature',
  'wing_near',
  'eyes',
  'eyelids',
  'mouth',
] as const;

/**
 * Materializes and caches a complete reusable 2D layered SVG animal rig pack
 * under `<cacheRootDir>/animals/<animalId>/<identityHash>/`.
 */
export function materializeAnimalAssetPack(input: {
  design: AnimalDesign;
  cacheRootDir: string;
}): { manifest: AnimalPackManifest; packHash: string } {
  const { design, cacheRootDir } = input;
  const spec = ANIMAL_SPECIES_CATALOG[design.species];
  const hash = design.identityHash ?? computeAnimalIdentityHash(design);
  const root = path.join(cacheRootDir, 'animals', design.id, hash);
  const assetHashes: Record<string, string> = {};

  const write = (file: string, content: string): string => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, 'utf8');
    assetHashes[path.relative(root, file)] = crypto
      .createHash('sha256')
      .update(content, 'utf8')
      .digest('hex')
      .slice(0, 16);
    return file;
  };

  const views = {} as AnimalPackManifest['views'];
  for (const view of ALL_ANIMAL_VIEWS) {
    const parts = {} as Record<AnimalBodyPart, string>;
    for (const part of ALL_PARTS) {
      parts[part] = write(
        path.join(root, 'views', view, `${part}.svg`),
        buildAnimalPartSvg(part, view, design),
      );
    }
    views[view] = parts;
  }

  const expressions = {} as AnimalPackManifest['expressions'];
  for (const expr of ALL_ANIMAL_EXPRESSIONS) {
    const exprRoot = path.join(root, 'expressions', expr);
    expressions[expr] = {
      eyes: write(path.join(exprRoot, 'eyes.svg'), buildAnimalExpressionPartSvg('eyes', expr, design.preferredView ?? 'profile', design)),
      eyelids: write(path.join(exprRoot, 'eyelids.svg'), buildAnimalExpressionPartSvg('eyelids', expr, design.preferredView ?? 'profile', design)),
      mouth: write(path.join(exprRoot, 'mouth.svg'), buildAnimalExpressionPartSvg('mouth', expr, design.preferredView ?? 'profile', design)),
    };
  }

  const manifest: AnimalPackManifest = {
    schemaVersion: 1,
    rigVersion: ANIMAL_RIG_VERSION,
    animalId: design.id,
    species: design.species,
    archetype: spec.archetype,
    packId: `${design.id}-${hash}`,
    packHash: hash,
    relativeHeightToHuman: design.heightScale,
    palette: design.palette,
    pattern: design.pattern,
    views,
    expressions,
    assetHashes,
    generatedAt: new Date().toISOString(),
  };

  fs.writeFileSync(path.join(root, 'pack.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return { manifest, packHash: hash };
}
