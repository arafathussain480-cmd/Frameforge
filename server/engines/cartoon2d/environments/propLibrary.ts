import fs from 'node:fs';
import path from 'node:path';
import { ALL_PROP_KINDS } from './environmentSchema.ts';
import type { EnvironmentPropSpec, SceneCharacterPlacement } from '../types.ts';

export { ALL_PROP_KINDS };

export function materializePropAsset(input: {
  prop?: EnvironmentPropSpec;
  kind?: string;
  cacheRootDir: string;
  tintHex?: string;
}): { filePath: string; kind: string } {
  const prop = input.prop;
  const kind = String(prop?.kind ?? input.kind ?? 'object')
    .replace(/[^a-z0-9_-]/gi, '_');
  const tint = prop?.tintHex ?? input.tintHex ?? '#B77945';
  const filePath = path.join(input.cacheRootDir, 'props', `${kind}.svg`);

  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  const drawings: Record<string, string> = {
    book: '<path d="M110 100 Q250 65 250 115 V400 Q180 355 110 390Z"/><path d="M250 115 Q320 65 400 100 V390 Q320 355 250 400Z"/>',
    chair: '<path d="M145 120 H365 V270 H145Z"/><path d="M125 270 H385 V315 H125Z"/><path d="M155 315 V450 M355 315 V450"/>',
    table: '<path d="M70 170 H442 V230 H70Z"/><path d="M110 230 V440 M402 230 V440"/>',
    door: '<rect x="120" y="45" width="270" height="420" rx="8"/><circle cx="345" cy="255" r="12" fill="#FDE68A"/>',
    window: '<rect x="75" y="75" width="362" height="350" fill="#93C5FD"/><path d="M256 75 V425 M75 250 H437" fill="none"/>',
    bed: '<rect x="65" y="210" width="382" height="170" rx="25"/><rect x="85" y="155" width="140" height="75" rx="18"/><path d="M90 380 V450 M420 380 V450"/>',
    tree: '<path d="M256 55 L95 290 H190 L100 390 H412 L322 290 H417Z"/><path d="M230 380 H282 V490 H230Z"/>',
    car: '<path d="M70 270 L120 160 H350 L430 270 V365 H70Z"/><circle cx="145" cy="365" r="42" fill="#292524"/><circle cx="355" cy="365" r="42" fill="#292524"/>',
    lamp: '<path d="M240 100 H270 V430 H240Z"/><path d="M170 100 H340 L300 35 H210Z"/>',
  };
  const drawing = drawings[kind] ??
    '<rect x="120" y="120" width="272" height="250" rx="22"/><path d="M145 370V470 M367 370V470"/>';

  fs.writeFileSync(filePath,
    `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><g fill="${tint}" stroke="#292524" stroke-width="12" stroke-linejoin="round">${drawing}</g></svg>`
  );

  return { filePath, kind };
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
  if (!interaction) return null;
  const prop = props.find((p) => p.id === interaction.propId);
  if (!prop) return null;
  const kind = interaction.kind;
  const supported = ['hold','pick_up','sit','open_door','stand_near','point'].includes(kind);
  const attach = kind === 'hold' || kind === 'pick_up';
  return {
    kind,
    propId: prop.id,
    hand: interaction.hand ?? 'right',
    attachToCharacterHand: attach,
    supported,
    targetPositionX: kind === 'sit' ? prop.positionX : placement.positionX,
    ...(kind === 'open_door' ? { propStateOverride: 'open' } : {}),
  };
}
