import fs from 'node:fs';
import path from 'node:path';
import { ALL_PROP_KINDS } from './environmentSchema.ts';
import type { EnvironmentPropSpec, SceneCharacterPlacement } from '../types.ts';

export { ALL_PROP_KINDS };

const PROP_ART: Record<string, string> = {
  book: '<path d="M110 100Q250 65 250 115V400Q180 355 110 390Z"/><path d="M250 115Q320 65 400 100V390Q320 355 250 400Z"/><path d="M250 118V398" fill="none"/>',
  chair: '<path d="M145 120H365V270H145Z"/><path d="M125 270H385V315H125Z"/><path d="M155 315V450M355 315V450"/>',
  table: '<path d="M70 170H442V230H70Z"/><path d="M110 230V440M402 230V440"/>',
  door: '<rect x="120" y="45" width="270" height="420" rx="8"/><path d="M150 70H360V440H150Z" fill="none"/><circle cx="345" cy="255" r="12" fill="#FDE68A"/>',
  window: '<rect x="75" y="75" width="362" height="350" fill="#93C5FD"/><path d="M256 75V425M75 250H437" fill="none"/>',
  bed: '<rect x="65" y="210" width="382" height="170" rx="25"/><rect x="85" y="155" width="140" height="75" rx="18"/><path d="M90 380V450M420 380V450"/>',
  car: '<path d="M70 270L120 160H350L430 270V365H70Z"/><path d="M145 175H325L375 260H105Z" fill="#9DD8EA"/><circle cx="145" cy="365" r="42" fill="#292524"/><circle cx="355" cy="365" r="42" fill="#292524"/>',
  tree: '<path d="M256 55L95 290H190L100 390H412L322 290H417Z"/><path d="M230 380H282V490H230Z"/>',
  building: '<rect x="80" y="100" width="350" height="360" rx="8"/><path d="M60 110L255 25L450 110Z"/><g fill="#9DD8EA"><rect x="125" y="155" width="65" height="75"/><rect x="285" y="155" width="65" height="75"/><rect x="125" y="280" width="65" height="75"/><rect x="285" y="280" width="65" height="75"/></g><rect x="215" y="330" width="80" height="130" fill="#674630"/>',
  phone: '<rect x="155" y="45" width="205" height="420" rx="32"/><rect x="174" y="90" width="167" height="320" rx="8" fill="#9DD8EA"/><circle cx="258" cy="438" r="12" fill="#F8FAFC"/>',
  bag: '<path d="M110 175Q110 130 160 130H350Q400 130 400 175L430 435H80Z"/><path d="M175 145V105Q175 55 255 55Q335 55 335 105V145" fill="none"/><path d="M150 255H360V350H150Z" fill="none"/>',
  food: '<path d="M65 280Q255 430 447 280L400 400H110Z"/><circle cx="180" cy="235" r="65" fill="#E7A34B"/><circle cx="280" cy="210" r="70" fill="#7AAE53"/><circle cx="350" cy="255" r="48" fill="#D95F45"/>',
  lamp_post: '<path d="M245 90H275V465H245Z"/><path d="M180 95H340L305 35H215Z"/><path d="M205 465H315" fill="none"/>',
  bench: '<path d="M85 210H425V270H85Z"/><path d="M95 135H415V195H95Z"/><path d="M125 270V430M385 270V430"/>',
  sofa: '<path d="M80 220Q80 160 145 160H365Q430 160 430 220V365H80Z"/><path d="M60 270H125V410H60ZM385 270H450V410H385Z"/><path d="M110 255H400V345H110Z" fill="#D7A46A"/>',
  desk: '<path d="M55 150H455V220H55Z"/><path d="M95 220V455M415 220V455"/><rect x="310" y="45" width="105" height="100" rx="8"/>',
  signboard: '<path d="M245 200H275V480H245Z"/><rect x="45" y="55" width="422" height="190" rx="18"/><path d="M90 105H420M90 155H355" stroke="#F8FAFC" fill="none" stroke-width="14"/>',
  campfire: '<path d="M255 85Q330 190 270 270Q385 220 365 365Q340 465 255 465Q150 465 140 365Q130 285 205 225Q195 315 245 330Q300 260 255 85Z" fill="#F97316"/><path d="M105 410L405 455M405 410L105 455" fill="none" stroke="#713F12" stroke-width="28"/>',
};

export function materializePropAsset(input: { prop?: EnvironmentPropSpec; kind?: string; cacheRootDir: string; tintHex?: string }): { filePath: string; kind: string } {
  const rawKind = String(input.prop?.kind ?? input.kind ?? 'object');
  const kind = rawKind.replace(/[^a-z0-9_-]/gi, '_');
  const candidateTint = input.prop?.tintHex ?? input.tintHex ?? '#B77945';
  const tint = /^#[0-9a-fA-F]{6}$/.test(candidateTint) ? candidateTint : '#B77945';
  const tintKey = tint.slice(1).toLowerCase();
  const filePath = path.join(input.cacheRootDir, 'props', `${kind}-${tintKey}.svg`);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const drawing = PROP_ART[kind] ?? '<rect x="120" y="120" width="272" height="250" rx="22"/><path d="M145 370V470M367 370V470"/>';
  fs.writeFileSync(filePath, `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><g fill="${tint}" stroke="#292524" stroke-width="12" stroke-linejoin="round" stroke-linecap="round">${drawing}</g></svg>`);
  return { filePath, kind };
}

export function resolveCharacterPropInteraction(placement: SceneCharacterPlacement, props: EnvironmentPropSpec[]): null | {
  kind: string; propId: string; hand: 'left' | 'right'; attachToCharacterHand: boolean; supported: boolean;
  targetPositionX: number; propStateOverride?: string;
} {
  const interaction = placement.interaction;
  if (!interaction) return null;
  const prop = props.find((p) => p.id === interaction.propId);
  if (!prop) return null;
  const kind = interaction.kind;
  const supported = ['hold','pick_up','sit','open_door','stand_near','point'].includes(kind);
  const attach = kind === 'hold' || kind === 'pick_up';
  return {
    kind, propId: prop.id, hand: interaction.hand ?? 'right', attachToCharacterHand: attach, supported,
    targetPositionX: kind === 'sit' ? prop.positionX : placement.positionX,
    ...(kind === 'open_door' ? { propStateOverride: 'open' } : {}),
  };
}
