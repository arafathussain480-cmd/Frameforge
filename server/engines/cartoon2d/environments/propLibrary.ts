import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ALL_PROP_KINDS } from './environmentSchema.ts';
import { deriveHighlightHex, deriveShadeHex } from '../rigs/rig-v2/characterRigSchema.ts';
import type { EnvironmentPropSpec, PropKind, SceneCharacterPlacement } from '../types.ts';

export { ALL_PROP_KINDS };

export interface PropAnchorSpec {
  /** Normalized bottom-center anchor resting on ground (0..1 within 512x512). */
  groundAnchor: { x: number; y: number };
  /** Normalized hand-grip anchor when held/picked up (0..1 within 512x512). */
  gripAnchor: { x: number; y: number };
  /** Default rendered world scale when held in a character's hand. */
  heldScale: number;
}

const PROP_ANCHORS: Record<string, PropAnchorSpec> = {
  chair: { groundAnchor: { x: 0.5, y: 0.90 }, gripAnchor: { x: 0.5, y: 0.52 }, heldScale: 0.42 },
  table: { groundAnchor: { x: 0.5, y: 0.88 }, gripAnchor: { x: 0.5, y: 0.40 }, heldScale: 0.45 },
  door: { groundAnchor: { x: 0.5, y: 0.94 }, gripAnchor: { x: 0.72, y: 0.52 }, heldScale: 0.50 },
  window: { groundAnchor: { x: 0.5, y: 0.86 }, gripAnchor: { x: 0.5, y: 0.50 }, heldScale: 0.45 },
  bed: { groundAnchor: { x: 0.5, y: 0.89 }, gripAnchor: { x: 0.5, y: 0.55 }, heldScale: 0.48 },
  car: { groundAnchor: { x: 0.5, y: 0.82 }, gripAnchor: { x: 0.5, y: 0.50 }, heldScale: 0.50 },
  tree: { groundAnchor: { x: 0.5, y: 0.96 }, gripAnchor: { x: 0.5, y: 0.78 }, heldScale: 0.50 },
  building: { groundAnchor: { x: 0.5, y: 0.95 }, gripAnchor: { x: 0.5, y: 0.50 }, heldScale: 0.50 },
  book: { groundAnchor: { x: 0.5, y: 0.82 }, gripAnchor: { x: 0.28, y: 0.62 }, heldScale: 0.34 },
  phone: { groundAnchor: { x: 0.5, y: 0.86 }, gripAnchor: { x: 0.5, y: 0.62 }, heldScale: 0.24 },
  bag: { groundAnchor: { x: 0.5, y: 0.88 }, gripAnchor: { x: 0.5, y: 0.26 }, heldScale: 0.38 },
  food: { groundAnchor: { x: 0.5, y: 0.78 }, gripAnchor: { x: 0.5, y: 0.66 }, heldScale: 0.30 },
  lamp_post: { groundAnchor: { x: 0.5, y: 0.95 }, gripAnchor: { x: 0.5, y: 0.58 }, heldScale: 0.44 },
  lamp: { groundAnchor: { x: 0.5, y: 0.95 }, gripAnchor: { x: 0.5, y: 0.58 }, heldScale: 0.44 },
  bench: { groundAnchor: { x: 0.5, y: 0.88 }, gripAnchor: { x: 0.5, y: 0.54 }, heldScale: 0.45 },
  sofa: { groundAnchor: { x: 0.5, y: 0.88 }, gripAnchor: { x: 0.5, y: 0.56 }, heldScale: 0.48 },
  desk: { groundAnchor: { x: 0.5, y: 0.90 }, gripAnchor: { x: 0.5, y: 0.46 }, heldScale: 0.46 },
  signboard: { groundAnchor: { x: 0.5, y: 0.94 }, gripAnchor: { x: 0.5, y: 0.64 }, heldScale: 0.42 },
  campfire: { groundAnchor: { x: 0.5, y: 0.88 }, gripAnchor: { x: 0.5, y: 0.68 }, heldScale: 0.36 },
};

export function getPropAnchor(kind: string): PropAnchorSpec {
  const normalized = String(kind ?? '').trim().toLowerCase();
  return PROP_ANCHORS[normalized] ?? {
    groundAnchor: { x: 0.5, y: 0.90 },
    gripAnchor: { x: 0.5, y: 0.55 },
    heldScale: 0.35,
  };
}

function buildPropDrawing(kind: string, tint: string, state: 'default' | 'open' | 'closed' = 'default'): string {
  const light = deriveHighlightHex(tint, 1.24);
  const dark = deriveShadeHex(tint, 0.72);
  const stroke = '#231F20';

  switch (kind) {
    case 'chair':
      return `<rect x="148" y="96" width="216" height="168" rx="14" fill="${tint}" stroke="${stroke}" stroke-width="10"/>`
        + `<rect x="168" y="120" width="176" height="44" rx="8" fill="${light}" opacity="0.55"/>`
        + `<rect x="128" y="256" width="256" height="48" rx="12" fill="${dark}" stroke="${stroke}" stroke-width="10"/>`
        + `<path d="M158 304 V458 M354 304 V458 M194 304 V438 M318 304 V438" stroke="${stroke}" stroke-width="18" stroke-linecap="round"/>`;
    case 'table':
      return `<rect x="58" y="176" width="396" height="54" rx="10" fill="${tint}" stroke="${stroke}" stroke-width="10"/>`
        + `<rect x="74" y="186" width="364" height="18" rx="6" fill="${light}" opacity="0.5"/>`
        + `<rect x="86" y="230" width="340" height="22" fill="${dark}"/>`
        + `<rect x="108" y="252" width="34" height="198" rx="6" fill="${dark}" stroke="${stroke}" stroke-width="10"/>`
        + `<rect x="370" y="252" width="34" height="198" rx="6" fill="${dark}" stroke="${stroke}" stroke-width="10"/>`;
    case 'door': {
      const openTransform = state === 'open' ? ' transform="rotate(-62 128 56)"' : '';
      return `<rect x="106" y="38" width="300" height="444" rx="10" fill="${dark}" stroke="${stroke}" stroke-width="12"/>`
        + `<g${openTransform}><rect x="128" y="56" width="256" height="414" rx="6" fill="${tint}" stroke="${stroke}" stroke-width="8"/>`
        + `<rect x="158" y="92" width="196" height="142" rx="6" fill="${light}" opacity="0.35" stroke="${dark}" stroke-width="6"/>`
        + `<rect x="158" y="268" width="196" height="158" rx="6" fill="${light}" opacity="0.28" stroke="${dark}" stroke-width="6"/>`
        + `<circle cx="348" cy="258" r="16" fill="#FDE047" stroke="${stroke}" stroke-width="6"/></g>`;
    }
    case 'window':
      return `<rect x="64" y="68" width="384" height="368" rx="10" fill="${dark}" stroke="${stroke}" stroke-width="12"/>`
        + `<rect x="88" y="92" width="336" height="316" fill="#7DD3FC"/>`
        + `<polygon points="94,98 250,98 118,402 94,402" fill="#E0F2FE" opacity="0.65"/>`
        + `<line x1="256" y1="92" x2="256" y2="408" stroke="${dark}" stroke-width="16"/>`
        + `<line x1="88" y1="250" x2="424" y2="250" stroke="${dark}" stroke-width="16"/>`
        + `<rect x="46" y="422" width="420" height="28" rx="6" fill="${tint}" stroke="${stroke}" stroke-width="10"/>`;
    case 'bed':
      return `<rect x="52" y="138" width="48" height="318" rx="10" fill="${dark}" stroke="${stroke}" stroke-width="10"/>`
        + `<rect x="412" y="228" width="48" height="228" rx="10" fill="${dark}" stroke="${stroke}" stroke-width="10"/>`
        + `<rect x="84" y="238" width="340" height="118" rx="18" fill="#F8FAFC" stroke="${stroke}" stroke-width="9"/>`
        + `<rect x="108" y="206" width="112" height="58" rx="22" fill="#FFFFFF" stroke="${stroke}" stroke-width="8"/>`
        + `<rect x="208" y="238" width="214" height="118" rx="18" fill="${tint}" stroke="${stroke}" stroke-width="9"/>`
        + `<rect x="84" y="346" width="340" height="44" rx="8" fill="${dark}" stroke="${stroke}" stroke-width="9"/>`;
    case 'car':
      return `<path d="M58 294 L122 178 Q144 156 178 156 H334 Q366 156 388 184 L454 282 V372 H58Z" fill="${tint}" stroke="${stroke}" stroke-width="11" stroke-linejoin="round"/>`
        + `<path d="M148 184 H246 V268 H108Z" fill="#BAE6FD" stroke="${stroke}" stroke-width="7"/>`
        + `<path d="M266 184 H346 L396 268 H266Z" fill="#7DD3FC" stroke="${stroke}" stroke-width="7"/>`
        + `<rect x="424" y="298" width="28" height="26" rx="8" fill="#FEF08A" stroke="${stroke}" stroke-width="5"/>`
        + `<rect x="60" y="296" width="24" height="24" rx="6" fill="#EF4444" stroke="${stroke}" stroke-width="5"/>`
        + `<circle cx="150" cy="374" r="46" fill="#1F2937" stroke="${stroke}" stroke-width="9"/><circle cx="150" cy="374" r="20" fill="#CBD5E1"/>`
        + `<circle cx="366" cy="374" r="46" fill="#1F2937" stroke="${stroke}" stroke-width="9"/><circle cx="366" cy="374" r="20" fill="#CBD5E1"/>`;
    case 'tree':
      return `<path d="M226 488 L236 286 H278 L292 488Z" fill="#6D4C41" stroke="${stroke}" stroke-width="10"/>`
        + `<ellipse cx="182" cy="242" rx="96" ry="76" fill="${dark}" stroke="${stroke}" stroke-width="9"/>`
        + `<ellipse cx="332" cy="246" rx="94" ry="74" fill="${dark}" stroke="${stroke}" stroke-width="9"/>`
        + `<ellipse cx="256" cy="176" rx="126" ry="104" fill="${tint}" stroke="${stroke}" stroke-width="10"/>`
        + `<ellipse cx="218" cy="144" rx="68" ry="44" fill="${light}" opacity="0.65"/>`;
    case 'building':
      return `<rect x="86" y="64" width="340" height="422" rx="8" fill="${tint}" stroke="${stroke}" stroke-width="11"/>`
        + `<rect x="72" y="54" width="368" height="26" rx="4" fill="${dark}" stroke="${stroke}" stroke-width="8"/>`
        + [112, 198, 284].map((y) =>
            [128, 224, 320].map((x) =>
              `<rect x="${x}" y="${y}" width="64" height="58" rx="4" fill="#FEF3C7" stroke="${stroke}" stroke-width="6"/>`
            ).join('')
          ).join('')
        + `<rect x="218" y="388" width="76" height="98" rx="4" fill="${dark}" stroke="${stroke}" stroke-width="8"/>`;
    case 'book':
      return `<path d="M96 96 Q252 62 256 124 V420 Q176 374 96 406Z" fill="${tint}" stroke="${stroke}" stroke-width="11" stroke-linejoin="round"/>`
        + `<path d="M256 124 Q332 62 416 96 V406 Q336 374 256 420Z" fill="${light}" stroke="${stroke}" stroke-width="11" stroke-linejoin="round"/>`
        + `<path d="M126 146 H222 M126 190 H222 M126 234 H214 M290 146 H386 M290 190 H386 M290 234 H378" stroke="#FFFFFF" stroke-width="8" stroke-linecap="round" opacity="0.82"/>`
        + `<line x1="256" y1="124" x2="256" y2="420" stroke="${stroke}" stroke-width="10"/>`;
    case 'phone':
      return `<rect x="158" y="64" width="196" height="378" rx="30" fill="#1E293B" stroke="${stroke}" stroke-width="12"/>`
        + `<rect x="180" y="106" width="152" height="278" rx="12" fill="${tint === '#B77945' ? '#38BDF8' : tint}"/>`
        + `<polygon points="186,112 276,112 186,288" fill="#E0F2FE" opacity="0.45"/>`
        + `<rect x="226" y="82" width="60" height="10" rx="5" fill="#64748B"/>`
        + `<circle cx="256" cy="410" r="16" fill="#475569"/>`;
    case 'bag':
      return `<path d="M196 164 V112 Q256 62 316 112 V164" fill="none" stroke="${stroke}" stroke-width="16" stroke-linecap="round"/>`
        + `<rect x="116" y="160" width="280" height="288" rx="36" fill="${tint}" stroke="${stroke}" stroke-width="12"/>`
        + `<path d="M116 248 Q256 296 396 248" fill="none" stroke="${dark}" stroke-width="12"/>`
        + `<rect x="228" y="256" width="56" height="44" rx="10" fill="#FDE047" stroke="${stroke}" stroke-width="8"/>`;
    case 'food':
      return `<ellipse cx="256" cy="348" rx="184" ry="52" fill="#F8FAFC" stroke="${stroke}" stroke-width="10"/>`
        + `<path d="M116 334 Q138 192 256 184 Q374 192 396 334Z" fill="${tint}" stroke="${stroke}" stroke-width="10"/>`
        + `<circle cx="212" cy="288" r="24" fill="#EF4444"/><circle cx="298" cy="280" r="22" fill="#22C55E"/>`
        + `<circle cx="258" cy="252" r="20" fill="#FDE047"/>`
        + `<path d="M214 156 Q198 122 218 96 M262 152 Q246 116 266 88 M306 160 Q290 128 310 104" fill="none" stroke="#CBD5E1" stroke-width="10" stroke-linecap="round" opacity="0.72"/>`;
    case 'lamp':
    case 'lamp_post':
      return `<circle cx="256" cy="96" r="78" fill="#FEF08A" opacity="0.42"/>`
        + `<rect x="234" y="138" width="44" height="330" rx="8" fill="#334155" stroke="${stroke}" stroke-width="10"/>`
        + `<rect x="196" y="454" width="120" height="34" rx="10" fill="#1E293B" stroke="${stroke}" stroke-width="10"/>`
        + `<polygon points="168,144 344,144 308,52 204,52" fill="#FDE047" stroke="${stroke}" stroke-width="10"/>`;
    case 'bench':
      return `<rect x="66" y="168" width="380" height="44" rx="8" fill="${tint}" stroke="${stroke}" stroke-width="10"/>`
        + `<rect x="66" y="226" width="380" height="38" rx="8" fill="${light}" stroke="${stroke}" stroke-width="9"/>`
        + `<rect x="52" y="286" width="408" height="46" rx="10" fill="${dark}" stroke="${stroke}" stroke-width="10"/>`
        + `<rect x="96" y="332" width="28" height="118" rx="6" fill="#1E293B" stroke="${stroke}" stroke-width="9"/>`
        + `<rect x="388" y="332" width="28" height="118" rx="6" fill="#1E293B" stroke="${stroke}" stroke-width="9"/>`;
    case 'sofa':
      return `<rect x="78" y="156" width="356" height="148" rx="34" fill="${dark}" stroke="${stroke}" stroke-width="11"/>`
        + `<rect x="44" y="240" width="84" height="176" rx="28" fill="${tint}" stroke="${stroke}" stroke-width="10"/>`
        + `<rect x="384" y="240" width="84" height="176" rx="28" fill="${tint}" stroke="${stroke}" stroke-width="10"/>`
        + `<rect x="116" y="280" width="280" height="106" rx="24" fill="${light}" stroke="${stroke}" stroke-width="10"/>`
        + `<rect x="108" y="376" width="296" height="66" rx="14" fill="${dark}" stroke="${stroke}" stroke-width="10"/>`;
    case 'desk':
      return `<rect x="48" y="168" width="416" height="42" rx="8" fill="${tint}" stroke="${stroke}" stroke-width="10"/>`
        + `<rect x="78" y="210" width="128" height="236" rx="6" fill="${dark}" stroke="${stroke}" stroke-width="10"/>`
        + `<rect x="94" y="232" width="96" height="58" rx="4" fill="${light}" opacity="0.45"/><circle cx="142" cy="261" r="8" fill="#FDE047"/>`
        + `<rect x="94" y="310" width="96" height="58" rx="4" fill="${light}" opacity="0.45"/><circle cx="142" cy="339" r="8" fill="#FDE047"/>`
        + `<rect x="394" y="210" width="36" height="236" rx="6" fill="${dark}" stroke="${stroke}" stroke-width="10"/>`;
    case 'signboard':
      return `<rect x="234" y="266" width="44" height="214" rx="6" fill="#5D4037" stroke="${stroke}" stroke-width="10"/>`
        + `<rect x="66" y="88" width="380" height="196" rx="18" fill="${tint}" stroke="${stroke}" stroke-width="12"/>`
        + `<rect x="92" y="114" width="328" height="144" rx="10" fill="#FEF9C3" stroke="${dark}" stroke-width="6"/>`
        + `<line x1="132" y1="164" x2="380" y2="164" stroke="${stroke}" stroke-width="16" stroke-linecap="round"/>`
        + `<line x1="164" y1="212" x2="348" y2="212" stroke="${dark}" stroke-width="12" stroke-linecap="round"/>`;
    case 'campfire':
      return `<circle cx="256" cy="268" r="145" fill="#F97316" opacity="0.24"/>`
        + `<rect x="116" y="376" width="280" height="46" rx="18" transform="rotate(-10 256 399)" fill="#6D4C41" stroke="${stroke}" stroke-width="9"/>`
        + `<rect x="116" y="376" width="280" height="46" rx="18" transform="rotate(10 256 399)" fill="#5D4037" stroke="${stroke}" stroke-width="9"/>`
        + `<path d="M168 372 Q154 246 256 112 Q358 246 344 372Z" fill="#EA580C" stroke="${stroke}" stroke-width="9"/>`
        + `<path d="M204 372 Q196 286 256 186 Q316 286 308 372Z" fill="#FDE047"/>`
        + `<circle cx="132" cy="436" r="24" fill="#64748B" stroke="${stroke}" stroke-width="7"/>`
        + `<circle cx="380" cy="436" r="24" fill="#64748B" stroke="${stroke}" stroke-width="7"/>`
        + `<circle cx="256" cy="444" r="26" fill="#475569" stroke="${stroke}" stroke-width="7"/>`;
    default:
      return `<rect x="120" y="120" width="272" height="250" rx="22" fill="${tint}" stroke="${stroke}" stroke-width="12"/>`
        + `<path d="M145 370 V470 M367 370 V470" stroke="${stroke}" stroke-width="16" stroke-linecap="round"/>`;
  }
}

function resolvePropTint(kind: string, requested?: string): string {
  const fallback = kind === 'tree' ? '#2E7D32' :
    kind === 'car' ? '#2563EB' :
    kind === 'book' ? '#DC2626' :
    kind === 'phone' ? '#38BDF8' :
    kind === 'sofa' ? '#D97706' :
    kind === 'signboard' ? '#0F766E' :
    kind === 'campfire' ? '#F97316' : '#B77945';
  return typeof requested === 'string' && /^#[0-9a-fA-F]{6}$/.test(requested.trim())
    ? requested.trim().toUpperCase()
    : fallback;
}

function resolvePropState(requested?: string): 'default' | 'open' | 'closed' {
  return requested === 'open' || requested === 'closed' ? requested : 'default';
}

export function getPropAssetPath(input: {
  prop?: EnvironmentPropSpec;
  kind?: string;
  cacheRootDir: string;
  tintHex?: string;
}): string {
  const rawKind = String(input.prop?.kind ?? input.kind ?? 'object').trim().toLowerCase();
  const kind = rawKind.replace(/[^a-z0-9_-]/gi, '_');
  if (!ALL_PROP_KINDS.includes(kind as PropKind)) {
    throw new Error(`Unsupported environment prop kind: ${rawKind || '(empty)'}`);
  }
  const tint = resolvePropTint(kind, input.prop?.tintHex ?? input.tintHex);
  const state = resolvePropState(input.prop?.state);
  const key = crypto.createHash('sha256').update(`${kind}| ${tint}| ${state}`).digest('hex').slice(0, 12);
  return path.join(input.cacheRootDir, 'props', `${kind}-${key}.svg`);
}

export function materializePropAsset(input: {
  prop?: EnvironmentPropSpec;
  kind?: string;
  cacheRootDir: string;
  tintHex?: string;
}): { filePath: string; kind: string; anchor: PropAnchorSpec } {
  const rawKind = String(input.prop?.kind ?? input.kind ?? 'object').trim().toLowerCase();
  const kind = rawKind.replace(/[^a-z0-9_-]/gi, '_');
  const tint = resolvePropTint(kind, input.prop?.tintHex ?? input.tintHex);
  const state = resolvePropState(input.prop?.state);
  const filePath = getPropAssetPath(input);
  const anchor = getPropAnchor(kind);

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(
      filePath,
      `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512" data-prop="${kind}" data-state="${state}" data-tint="${tint}" data-ground-y="${anchor.groundAnchor.y}" data-grip-x="${anchor.gripAnchor.x}" data-grip-y="${anchor.gripAnchor.y}">${buildPropDrawing(kind, tint, state)}</svg>`,
    );
  }

  return { filePath, kind, anchor };
}

export function resolveCharacterPropInteraction(
  placement: SceneCharacterPlacement,
  props: EnvironmentPropSpec[],
): null | {
  kind: string;
  propId: string;
  hand: 'left' | 'right';
  attachToCharacterHand: boolean;
  supported: boolean;
  targetPositionX: number;
  propStateOverride?: string;
} {
  const interaction = placement.interaction;
  // Explicit scene interaction wins; otherwise honor the prop's heldByCharacterId
  // so story/environment plans can declare ownership once without duplicating it
  // in both the character placement and prop specification.
  const prop = interaction
    ? props.find((p) => p.id === interaction.propId)
    : props.find((candidate) => candidate.heldByCharacterId === placement.characterId);
  if (!prop) return null;
  const kind = interaction?.kind ?? 'hold';
  const supported = ['hold', 'pick_up', 'sit', 'open_door', 'stand_near', 'point'].includes(kind);
  const attach = kind === 'hold' || kind === 'pick_up';
  return {
    kind,
    propId: prop.id,
    hand: interaction?.hand ?? 'right',
    attachToCharacterHand: attach,
    supported,
    targetPositionX: kind === 'sit' ? prop.positionX : placement.positionX,
    ...(kind === 'open_door' ? { propStateOverride: 'open' } : {}),
  };
}
