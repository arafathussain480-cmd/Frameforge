import {
  DEFAULT_GROUND_Y,
  DEFAULT_RIG_DIMENSIONS,
  clamp,
  solveCharacterMotion,
  type CharacterFramePose,
} from './motionSolver.ts';
import {
  resolveCharacterPartAsset,
  resolveCharacterVisemeAsset,
} from './rigs/rig-v2/characterRigSchema.ts';
import {
  isIndoorEnvironmentType,
  resolveEnvironmentLayerAsset,
  resolveEnvironmentTypeFromScene,
  resolveLightingPreset,
  resolveParallaxDepths,
} from './environments/environmentSchema.ts';
import { resolveCharacterPropInteraction } from './environments/propLibrary.ts';
import { buildWeatherEffectsXml } from './environments/environmentArtwork.ts';
import type {
  BackgroundPreset,
  CharacterDesign,
  CharacterExpression,
  CharacterViewAngle,
  LipSyncCue,
  MouthViseme,
  RigCompilerVersion,
  SceneCharacterPlacement,
  SceneSpec,
} from './types.ts';

export const RIG_COMPILER_VERSION_V1: RigCompilerVersion = 'synfig-rig-v1';
export const RIG_COMPILER_VERSION_V2: RigCompilerVersion = 'synfig-rig-v2';

export const ALL_VISEMES: readonly MouthViseme[] = [
  'closed',
  'mbp',
  'fv',
  'oo',
  'oh',
  'ee',
  'wide',
  'ah',
] as const;

export interface CompileSceneOptions {
  width?: number;
  height?: number;
  fps?: number;
  rigCompilerVersion?: RigCompilerVersion;
}

function xmlEscape(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function hexToRgb(hex: string): { r: string; g: string; b: string } {
  const clean = String(hex ?? '').replace('#', '').trim();
  const safe = /^[0-9a-fA-F]{6}$/.test(clean) ? clean : '3B82F6';
  return {
    r: (parseInt(safe.slice(0, 2), 16) / 255).toFixed(3),
    g: (parseInt(safe.slice(2, 4), 16) / 255).toFixed(3),
    b: (parseInt(safe.slice(4, 6), 16) / 255).toFixed(3),
  };
}

function colorXml(hex: string, alpha = 1): string {
  const { r, g, b } = hexToRgb(hex);
  return `<color><r>${r}</r><g>${g}</g><b>${b}</b><a>${clamp(alpha, 0, 1).toFixed(3)}</a></color>`;
}

function rectLayer(
  desc: string,
  hex: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  alpha = 1,
): string {
  return `<layer type="rectangle" active="true" version="0.2" desc="${xmlEscape(desc)}"><param name="color">${colorXml(hex, alpha)}</param><param name="point1"><vector><x>${x1.toFixed(3)}</x><y>${y1.toFixed(3)}</y></vector></param><param name="point2"><vector><x>${x2.toFixed(3)}</x><y>${y2.toFixed(3)}</y></vector></param></layer>`;
}

function circleLayer(
  desc: string,
  hex: string,
  x: number,
  y: number,
  radius: number,
  alpha = 1,
): string {
  return `<layer type="circle" active="true" version="0.2" desc="${xmlEscape(desc)}"><param name="color">${colorXml(hex, alpha)}</param><param name="radius"><real value="${radius.toFixed(3)}"/></param><param name="origin"><vector><x>${x.toFixed(3)}</x><y>${y.toFixed(3)}</y></vector></param></layer>`;
}

function importImageLayer(desc: string, filename: string, scale = 1, x = 0, y = 0): string {
  return `<layer type="group" active="true" version="0.1" desc="${xmlEscape(desc)}"><param name="transformation"><composite type="transformation"><offset><vector><x>${x.toFixed(3)}</x><y>${y.toFixed(3)}</y></vector></offset><angle><angle value="0.0"/></angle><skew_angle><angle value="0.0"/></skew_angle><scale><vector><x>${scale.toFixed(3)}</x><y>${scale.toFixed(3)}</y></vector></scale></composite></param><param name="canvas"><canvas><layer type="import" active="true" version="0.1" desc="${xmlEscape(`${desc}_Img`)}"><param name="filename"><string>${xmlEscape(filename)}</string></param><param name="use_cairo"><bool value="false"/></param></layer></canvas></param></layer>`;
}

/**
 * Resolves whether a scene should compile with legacy synfig-rig-v1 or Phase 1A synfig-rig-v2.
 * Preserves full backward compatibility: existing v1 manifests stay on synfig-rig-v1 unless
 * opted in via scene/manifest/character/placement rigVersion or compiler option.
 */
export function resolveRigCompilerVersion(
  scene: SceneSpec,
  characters: CharacterDesign[],
  options: CompileSceneOptions = {},
): RigCompilerVersion {
  if (options.rigCompilerVersion) return options.rigCompilerVersion;
  if (scene.rigCompilerVersion) return scene.rigCompilerVersion;
  const usedIds = new Set(scene.characters.map((c) => c.characterId));
  const hasV2Placement = scene.characters.some((p) => p.rigVersion === RIG_COMPILER_VERSION_V2);
  const hasV2Char = characters.some((c) => usedIds.has(c.id) && c.rigVersion === RIG_COMPILER_VERSION_V2);
  return hasV2Placement || hasV2Char ? RIG_COMPILER_VERSION_V2 : RIG_COMPILER_VERSION_V1;
}

// ---------------------------------------------------------------------------
// LEGACY v1 COMPILER (PRESERVED WORKING FALLBACK)
// ---------------------------------------------------------------------------

function backgroundPaletteV1(preset: BackgroundPreset): {
  skyTop: string;
  skyBottom: string;
  hill: string;
  ground: string;
  accent: string;
} {
  switch (preset) {
    case 'sunny_park':
      return { skyTop: '#3B82F6', skyBottom: '#93C5FD', hill: '#16A34A', ground: '#15803D', accent: '#FACC15' };
    case 'cozy_room':
      return { skyTop: '#3F2D20', skyBottom: '#6B4D36', hill: '#573D2B', ground: '#452E1E', accent: '#F59E0B' };
    case 'night_street':
      return { skyTop: '#0F172A', skyBottom: '#1E293B', hill: '#111827', ground: '#334155', accent: '#FDE68A' };
    case 'classroom':
      return { skyTop: '#CBD5E1', skyBottom: '#E2E8F0', hill: '#14532D', ground: '#78350F', accent: '#94A3B8' };
    case 'mountain_path':
      return { skyTop: '#1D4ED8', skyBottom: '#7DD3FC', hill: '#475569', ground: '#65A30D', accent: '#F1F5F9' };
    case 'studio_dusk':
    default:
      return { skyTop: '#121822', skyBottom: '#1E293B', hill: '#1F2937', ground: '#273244', accent: '#E2E8F0' };
  }
}

function browAngleForExpressionV1(expression: CharacterExpression): { left: number; right: number; mouthTilt: number } {
  switch (expression) {
    case 'happy':
    case 'excited':
      return { left: -8, right: 8, mouthTilt: 0 };
    case 'sad':
    case 'afraid':
      return { left: 16, right: -16, mouthTilt: 0 };
    case 'angry':
      return { left: -20, right: 20, mouthTilt: 4 };
    case 'surprised':
      return { left: -12, right: 12, mouthTilt: 0 };
    case 'confused':
    case 'thinking':
      return { left: 10, right: -6, mouthTilt: -6 };
    case 'neutral':
    default:
      return { left: 0, right: 0, mouthTilt: 0 };
  }
}

function compileCharacterRigLayerV1(
  placement: SceneCharacterPlacement,
  design: CharacterDesign,
  endFrame: number,
  fps: number,
  cues: LipSyncCue[],
): string {
  const dir = placement.facing === 'left' ? -1 : 1;
  const hScale = Math.max(0.7, Math.min(1.25, design.heightScale));
  const bScale = Math.max(0.8, Math.min(1.25, design.buildScale));
  const baseX = Math.max(-3.2, Math.min(3.2, placement.positionX));
  const startX =
    placement.action === 'walk_in_left'
      ? -4.6
      : placement.action === 'walk_in_right'
        ? 4.6
        : baseX;
  const endX =
    placement.action === 'exit_left'
      ? -4.8
      : placement.action === 'exit_right'
        ? 4.8
        : baseX;

  const isWalking =
    placement.action === 'walk_in_left' ||
    placement.action === 'walk_in_right' ||
    placement.action === 'exit_left' ||
    placement.action === 'exit_right';

  const rootWaypoints: string[] = [];
  const stepFrames = Math.max(12, Math.round(fps * 0.75));
  for (let f = 0; f <= endFrame; f += stepFrames) {
    const t = endFrame > 0 ? f / endFrame : 0;
    const x = startX + (endX - startX) * (isWalking ? Math.min(1, t * 1.4) : t);
    const bounceY = isWalking
      ? -0.25 + Math.abs(Math.sin(t * Math.PI * 6)) * 0.14
      : placement.action === 'celebrate'
        ? -0.25 + Math.abs(Math.sin(t * Math.PI * 4)) * 0.26
        : -0.25 + ((Math.round(f / stepFrames) % 2) * 0.05);
    rootWaypoints.push(
      `<waypoint time="${f}f" before="clamped" after="clamped"><vector><x>${x.toFixed(3)}</x><y>${bounceY.toFixed(3)}</y></vector></waypoint>`,
    );
  }
  if (!rootWaypoints.some((w) => w.includes(`time="${endFrame}f"`))) {
    rootWaypoints.push(
      `<waypoint time="${endFrame}f" before="clamped" after="clamped"><vector><x>${endX.toFixed(3)}</x><y>-0.250</y></vector></waypoint>`,
    );
  }

  const legWaypointsL: string[] = [];
  const legWaypointsR: string[] = [];
  const cycleStep = Math.max(6, Math.round(fps * 0.3));
  for (let f = 0; f <= endFrame; f += cycleStep) {
    const phase = Math.sin((f / fps) * Math.PI * 3.0);
    const amp = isWalking ? 24 : placement.action === 'celebrate' ? 12 : 0;
    legWaypointsL.push(`<waypoint time="${f}f" before="clamped" after="clamped"><angle value="${(phase * amp).toFixed(1)}"/></waypoint>`);
    legWaypointsR.push(`<waypoint time="${f}f" before="clamped" after="clamped"><angle value="${(-phase * amp).toFixed(1)}"/></waypoint>`);
  }

  const armWaypoints: string[] = [];
  for (let f = 0; f <= endFrame; f += Math.max(8, Math.round(fps * 0.4))) {
    let angle = 14;
    if (placement.action === 'wave') angle = 88 + Math.sin((f / fps) * Math.PI * 4) * 26;
    else if (placement.action === 'celebrate') angle = 128 + Math.sin((f / fps) * Math.PI * 5) * 18;
    else if (placement.action === 'point') angle = 82;
    else if (placement.action === 'talk') angle = 34 + Math.sin((f / fps) * Math.PI * 2.5) * 18;
    else if (isWalking) angle = Math.sin((f / fps) * Math.PI * 3) * 22;
    armWaypoints.push(`<waypoint time="${f}f" before="clamped" after="clamped"><angle value="${angle.toFixed(1)}"/></waypoint>`);
  }

  const eyeWaypoints: string[] = [
    `<waypoint time="0f" before="clamped" after="clamped"><vector><x>1.0</x><y>1.0</y></vector></waypoint>`,
  ];
  const blinkInterval = Math.round(fps * 3.2);
  for (let f = Math.round(fps * 1.1); f + 4 < endFrame; f += blinkInterval) {
    eyeWaypoints.push(`<waypoint time="${f}f" before="clamped" after="clamped"><vector><x>1.0</x><y>1.0</y></vector></waypoint>`);
    eyeWaypoints.push(`<waypoint time="${f + 2}f" before="clamped" after="clamped"><vector><x>1.0</x><y>0.12</y></vector></waypoint>`);
    eyeWaypoints.push(`<waypoint time="${f + 5}f" before="clamped" after="clamped"><vector><x>1.0</x><y>1.0</y></vector></waypoint>`);
  }
  eyeWaypoints.push(`<waypoint time="${endFrame}f" before="clamped" after="clamped"><vector><x>1.0</x><y>1.0</y></vector></waypoint>`);

  const charCues = cues
    .filter((c) => c.speakerId === design.id && c.startFrame <= endFrame)
    .sort((a, b) => a.startFrame - b.startFrame);
  const mouthScaleWaypoints: string[] = [
    `<waypoint time="0f" before="clamped" after="clamped"><vector><x>1.000</x><y>0.220</y></vector></waypoint>`,
  ];
  for (const cue of charCues) {
    const sy = Math.max(0.2, Math.min(2.1, 0.22 + cue.openness * 1.85));
    const sx = cue.viseme === 'oo' || cue.viseme === 'oh' ? 0.72 : cue.viseme === 'wide' || cue.viseme === 'ee' ? 1.25 : 1.0;
    const f = Math.min(endFrame, Math.max(0, cue.startFrame));
    mouthScaleWaypoints.push(
      `<waypoint time="${f}f" before="clamped" after="clamped"><vector><x>${sx.toFixed(3)}</x><y>${sy.toFixed(3)}</y></vector></waypoint>`,
    );
  }
  mouthScaleWaypoints.push(
    `<waypoint time="${endFrame}f" before="clamped" after="clamped"><vector><x>1.000</x><y>0.220</y></vector></waypoint>`,
  );

  const expr = browAngleForExpressionV1(placement.expression);
  const desc = xmlEscape(`Char_${design.id}_${design.name}`);

  return `
  <layer type="group" active="true" version="0.1" desc="${desc}">
    <param name="transformation">
      <composite type="transformation">
        <offset>
          <animated type="vector">
            ${rootWaypoints.join('\n            ')}
          </animated>
        </offset>
        <angle><angle value="0.0"/></angle>
        <skew_angle><angle value="0.0"/></skew_angle>
        <scale><vector><x>${(dir * bScale).toFixed(3)}</x><y>${hScale.toFixed(3)}</y></vector></scale>
      </composite>
    </param>
    <param name="canvas">
      <canvas>
        <layer type="circle" active="true" version="0.2" desc="${desc}_Shadow">
          <param name="color">${colorXml('#0A0D12', 0.42)}</param>
          <param name="radius"><real value="0.48"/></param>
          <param name="origin"><vector><x>0.0</x><y>-0.98</y></vector></param>
        </layer>
        <layer type="group" active="true" version="0.1" desc="${desc}_LeftLeg">
          <param name="transformation">
            <composite type="transformation">
              <offset><vector><x>-0.14</x><y>-0.35</y></vector></offset>
              <angle><animated type="angle">${legWaypointsL.join('')}</animated></angle>
              <skew_angle><angle value="0.0"/></skew_angle>
              <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
            </composite>
          </param>
          <param name="canvas"><canvas>
            <layer type="rectangle" active="true" version="0.2" desc="LegL">
              <param name="color">${colorXml(design.palette.pantsHex)}</param>
              <param name="point1"><vector><x>-0.09</x><y>0.04</y></vector></param>
              <param name="point2"><vector><x>0.09</x><y>-0.62</y></vector></param>
            </layer>
          </canvas></param>
        </layer>
        <layer type="group" active="true" version="0.1" desc="${desc}_RightLeg">
          <param name="transformation">
            <composite type="transformation">
              <offset><vector><x>0.14</x><y>-0.35</y></vector></offset>
              <angle><animated type="angle">${legWaypointsR.join('')}</animated></angle>
              <skew_angle><angle value="0.0"/></skew_angle>
              <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
            </composite>
          </param>
          <param name="canvas"><canvas>
            <layer type="rectangle" active="true" version="0.2" desc="LegR">
              <param name="color">${colorXml(design.palette.pantsHex)}</param>
              <param name="point1"><vector><x>-0.09</x><y>0.04</y></vector></param>
              <param name="point2"><vector><x>0.09</x><y>-0.62</y></vector></param>
            </layer>
          </canvas></param>
        </layer>
        <layer type="rectangle" active="true" version="0.2" desc="${desc}_Torso">
          <param name="color">${colorXml(design.palette.shirtHex)}</param>
          <param name="point1"><vector><x>-0.34</x><y>0.36</y></vector></param>
          <param name="point2"><vector><x>0.34</x><y>-0.38</y></vector></param>
        </layer>
        <layer type="rectangle" active="true" version="0.2" desc="${desc}_Accent">
          <param name="color">${colorXml(design.palette.accentHex)}</param>
          <param name="point1"><vector><x>-0.22</x><y>0.36</y></vector></param>
          <param name="point2"><vector><x>0.22</x><y>0.24</y></vector></param>
        </layer>
        <layer type="rectangle" active="true" version="0.2" desc="${desc}_LeftArm">
          <param name="color">${colorXml(design.palette.shirtHex)}</param>
          <param name="point1"><vector><x>-0.50</x><y>0.26</y></vector></param>
          <param name="point2"><vector><x>-0.35</x><y>-0.26</y></vector></param>
        </layer>
        <layer type="group" active="true" version="0.1" desc="${desc}_RightArmPivot">
          <param name="transformation">
            <composite type="transformation">
              <offset><vector><x>0.34</x><y>0.24</y></vector></offset>
              <angle><animated type="angle">${armWaypoints.join('')}</animated></angle>
              <skew_angle><angle value="0.0"/></skew_angle>
              <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
            </composite>
          </param>
          <param name="canvas"><canvas>
            <layer type="rectangle" active="true" version="0.2" desc="Forearm">
              <param name="color">${colorXml(design.palette.shirtHex)}</param>
              <param name="point1"><vector><x>-0.06</x><y>0.07</y></vector></param>
              <param name="point2"><vector><x>0.56</x><y>-0.07</y></vector></param>
            </layer>
            <layer type="circle" active="true" version="0.2" desc="Hand">
              <param name="color">${colorXml(design.palette.skinHex)}</param>
              <param name="radius"><real value="0.11"/></param>
              <param name="origin"><vector><x>0.60</x><y>0.0</y></vector></param>
            </layer>
          </canvas></param>
        </layer>
        <layer type="group" active="true" version="0.1" desc="${desc}_Head">
          <param name="transformation">
            <composite type="transformation">
              <offset><vector><x>0.0</x><y>0.74</y></vector></offset>
              <angle><angle value="${expr.mouthTilt.toFixed(1)}"/></angle>
              <skew_angle><angle value="0.0"/></skew_angle>
              <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
            </composite>
          </param>
          <param name="canvas"><canvas>
            <layer type="circle" active="true" version="0.2" desc="Face">
              <param name="color">${colorXml(design.palette.skinHex)}</param>
              <param name="radius"><real value="0.34"/></param>
              <param name="origin"><vector><x>0.0</x><y>0.0</y></vector></param>
            </layer>
            <layer type="circle" active="true" version="0.2" desc="Hair">
              <param name="color">${colorXml(design.palette.hairHex)}</param>
              <param name="radius"><real value="0.30"/></param>
              <param name="origin"><vector><x>-0.02</x><y>0.17</y></vector></param>
            </layer>
            <layer type="group" active="true" version="0.1" desc="Eyes">
              <param name="transformation">
                <composite type="transformation">
                  <offset><vector><x>0.04</x><y>0.02</y></vector></offset>
                  <angle><angle value="0.0"/></angle>
                  <skew_angle><angle value="0.0"/></skew_angle>
                  <scale><animated type="vector">${eyeWaypoints.join('')}</animated></scale>
                </composite>
              </param>
              <param name="canvas"><canvas>
                <layer type="circle" active="true" version="0.2" desc="EyeL">
                  <param name="color">${colorXml('#111827')}</param>
                  <param name="radius"><real value="0.045"/></param>
                  <param name="origin"><vector><x>-0.10</x><y>0.0</y></vector></param>
                </layer>
                <layer type="circle" active="true" version="0.2" desc="EyeR">
                  <param name="color">${colorXml('#111827')}</param>
                  <param name="radius"><real value="0.045"/></param>
                  <param name="origin"><vector><x>0.11</x><y>0.0</y></vector></param>
                </layer>
              </canvas></param>
            </layer>
            <layer type="group" active="true" version="0.1" desc="BrowL">
              <param name="transformation"><composite type="transformation">
                <offset><vector><x>-0.06</x><y>0.12</y></vector></offset>
                <angle><angle value="${expr.left.toFixed(1)}"/></angle>
                <skew_angle><angle value="0.0"/></skew_angle>
                <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
              </composite></param>
              <param name="canvas"><canvas>
                <layer type="rectangle" active="true" version="0.2" desc="BrowLShape">
                  <param name="color">${colorXml(design.palette.hairHex)}</param>
                  <param name="point1"><vector><x>-0.06</x><y>0.02</y></vector></param>
                  <param name="point2"><vector><x>0.06</x><y>-0.015</y></vector></param>
                </layer>
              </canvas></param>
            </layer>
            <layer type="group" active="true" version="0.1" desc="BrowR">
              <param name="transformation"><composite type="transformation">
                <offset><vector><x>0.15</x><y>0.12</y></vector></offset>
                <angle><angle value="${expr.right.toFixed(1)}"/></angle>
                <skew_angle><angle value="0.0"/></skew_angle>
                <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
              </composite></param>
              <param name="canvas"><canvas>
                <layer type="rectangle" active="true" version="0.2" desc="BrowRShape">
                  <param name="color">${colorXml(design.palette.hairHex)}</param>
                  <param name="point1"><vector><x>-0.06</x><y>0.02</y></vector></param>
                  <param name="point2"><vector><x>0.06</x><y>-0.015</y></vector></param>
                </layer>
              </canvas></param>
            </layer>
            <layer type="group" active="true" version="0.1" desc="MouthPivot">
              <param name="transformation"><composite type="transformation">
                <offset><vector><x>0.04</x><y>-0.14</y></vector></offset>
                <angle><angle value="0.0"/></angle>
                <skew_angle><angle value="0.0"/></skew_angle>
                <scale><animated type="vector">${mouthScaleWaypoints.join('')}</animated></scale>
              </composite></param>
              <param name="canvas"><canvas>
                <layer type="circle" active="true" version="0.2" desc="MouthShape">
                  <param name="color">${colorXml('#7F1D1D')}</param>
                  <param name="radius"><real value="0.085"/></param>
                  <param name="origin"><vector><x>0.0</x><y>0.0</y></vector></param>
                </layer>
              </canvas></param>
            </layer>
          </canvas></param>
        </layer>
      </canvas>
    </param>
  </layer>`;
}

/**
 * Legacy v1 Synfig compiler retained verbatim as a stable fallback for schemaVersion: 1
 * manifests using rigVersion: 'synfig-rig-v1'.
 */
export function compileSceneToSynfigXmlV1(
  scene: SceneSpec,
  characters: CharacterDesign[],
  options: { width?: number; height?: number; fps?: number } = {},
): string {
  const width = options.width ?? 1280;
  const height = options.height ?? 720;
  const fps = options.fps ?? 24;
  const endFrame = Math.max(12, Math.round(scene.durationSeconds * fps) - 1);
  const bg = backgroundPaletteV1(scene.backgroundPreset);
  const charById = new Map(characters.map((c) => [c.id, c]));

  let camStart = { x: 0, y: 0, scale: 1.0 };
  let camEnd = { x: 0, y: 0, scale: 1.0 };
  if (scene.cameraMove === 'pan_left') {
    camStart = { x: 0.45, y: 0, scale: 1.06 };
    camEnd = { x: -0.45, y: 0, scale: 1.06 };
  } else if (scene.cameraMove === 'pan_right') {
    camStart = { x: -0.45, y: 0, scale: 1.06 };
    camEnd = { x: 0.45, y: 0, scale: 1.06 };
  } else if (scene.cameraMove === 'zoom_in') {
    camStart = { x: 0, y: 0, scale: 1.0 };
    camEnd = { x: 0, y: -0.08, scale: 1.16 };
  } else if (scene.cameraMove === 'zoom_out') {
    camStart = { x: 0, y: -0.08, scale: 1.16 };
    camEnd = { x: 0, y: 0, scale: 1.0 };
  }

  const rigLayers = scene.characters
    .map((placement) => {
      const design = charById.get(placement.characterId);
      if (!design) return '';
      return compileCharacterRigLayerV1(placement, design, endFrame, fps, scene.lipSyncCues ?? []);
    })
    .filter(Boolean)
    .join('\n');

  const safeTitle = xmlEscape(scene.title || scene.id);
  const safeDesc = xmlEscape(scene.actionSummary || scene.backgroundDescription || scene.title);

  return `<?xml version="1.0" encoding="UTF-8"?>
<canvas version="1.0" width="${width}" height="${height}" xres="2834.645752" yres="2834.645752"
        view-box="-4.0 2.25 4.0 -2.25" antialias="1" fps="${fps.toFixed(6)}"
        begin-time="0f" end-time="${endFrame}f" bgcolor="0.070000 0.086000 0.110000 1.000000">
  <name>${safeTitle}</name>
  <desc>${safeDesc}</desc>
  <layer type="group" active="true" version="0.1" desc="CameraRig">
    <param name="transformation">
      <composite type="transformation">
        <offset><animated type="vector">
          <waypoint time="0f" before="linear" after="linear"><vector><x>${camStart.x.toFixed(3)}</x><y>${camStart.y.toFixed(3)}</y></vector></waypoint>
          <waypoint time="${endFrame}f" before="linear" after="linear"><vector><x>${camEnd.x.toFixed(3)}</x><y>${camEnd.y.toFixed(3)}</y></vector></waypoint>
        </animated></offset>
        <angle><angle value="0.0"/></angle>
        <skew_angle><angle value="0.0"/></skew_angle>
        <scale><animated type="vector">
          <waypoint time="0f" before="linear" after="linear"><vector><x>${camStart.scale.toFixed(3)}</x><y>${camStart.scale.toFixed(3)}</y></vector></waypoint>
          <waypoint time="${endFrame}f" before="linear" after="linear"><vector><x>${camEnd.scale.toFixed(3)}</x><y>${camEnd.scale.toFixed(3)}</y></vector></waypoint>
        </animated></scale>
      </composite>
    </param>
    <param name="canvas"><canvas>
      <layer type="SolidColor" active="true" version="0.1" desc="SkyTop">
        <param name="color">${colorXml(bg.skyTop)}</param>
      </layer>
      <layer type="rectangle" active="true" version="0.2" desc="SkyHorizon">
        <param name="color">${colorXml(bg.skyBottom)}</param>
        <param name="point1"><vector><x>-4.8</x><y>0.4</y></vector></param>
        <param name="point2"><vector><x>4.8</x><y>-1.2</y></vector></param>
      </layer>
      <layer type="circle" active="true" version="0.2" desc="CelestialAccent">
        <param name="color">${colorXml(bg.accent, 0.85)}</param>
        <param name="radius"><real value="0.48"/></param>
        <param name="origin"><vector><x>2.4</x><y>1.35</y></vector></param>
      </layer>
      <layer type="group" active="true" version="0.1" desc="CloudParallax">
        <param name="transformation"><composite type="transformation">
          <offset><animated type="vector">
            <waypoint time="0f" before="linear" after="linear"><vector><x>-3.4</x><y>1.25</y></vector></waypoint>
            <waypoint time="${endFrame}f" before="linear" after="linear"><vector><x>3.4</x><y>1.18</y></vector></waypoint>
          </animated></offset>
          <angle><angle value="0.0"/></angle>
          <skew_angle><angle value="0.0"/></skew_angle>
          <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
        </composite></param>
        <param name="canvas"><canvas>
          <layer type="circle" active="true" version="0.2" desc="CloudA">
            <param name="color">${colorXml('#E2E8F0', 0.45)}</param>
            <param name="radius"><real value="0.34"/></param>
            <param name="origin"><vector><x>-0.32</x><y>0.0</y></vector></param>
          </layer>
          <layer type="circle" active="true" version="0.2" desc="CloudB">
            <param name="color">${colorXml('#F8FAFC', 0.50)}</param>
            <param name="radius"><real value="0.44"/></param>
            <param name="origin"><vector><x>0.06</x><y>0.08</y></vector></param>
          </layer>
        </canvas></param>
      </layer>
      <layer type="circle" active="true" version="0.2" desc="MidgroundHill">
        <param name="color">${colorXml(bg.hill)}</param>
        <param name="radius"><real value="3.6"/></param>
        <param name="origin"><vector><x>-1.8</x><y>-3.5</y></vector></param>
      </layer>
      <layer type="rectangle" active="true" version="0.2" desc="GroundPlane">
        <param name="color">${colorXml(bg.ground)}</param>
        <param name="point1"><vector><x>-4.8</x><y>-1.15</y></vector></param>
        <param name="point2"><vector><x>4.8</x><y>-2.8</y></vector></param>
      </layer>
      ${rigLayers}
    </canvas></param>
  </layer>
</canvas>
`;
}

// ---------------------------------------------------------------------------
// PHASE 1A v2 COMPILER FOUNDATION (synfig-rig-v2)
// NOTE: Vector shapes inside v2 rig groups are articulated placeholder rig
// geometry designed so Phase 2 illustrated SVG/PNG part packs drop in cleanly
// via rigAssetPack.partUrls (<layer type="import">) without changing the rig.
// ---------------------------------------------------------------------------

interface TimeOfDayGrade {
  skyTop: string;
  skyBottom: string;
  celestialHex: string;
  celestialY: number;
  overlayHex: string;
  overlayAlpha: number;
  showStars: boolean;
  showClouds: boolean;
  windowLightHex: string;
}

function resolveTimeOfDayGrade(
  timeOfDay: SceneSpec['timeOfDay'],
  overrideTint?: string,
  ambientIntensity?: number,
): TimeOfDayGrade {
  const preset = resolveLightingPreset(timeOfDay, overrideTint, ambientIntensity);
  return {
    skyTop: preset.skyTop,
    skyBottom: preset.skyBottom,
    celestialHex: preset.celestialHex,
    celestialY: preset.celestialY,
    overlayHex: preset.ambientHex,
    overlayAlpha: preset.ambientAlpha,
    showStars: preset.showStars,
    showClouds: preset.showClouds,
    windowLightHex: preset.windowLightHex,
  };
}

function isIndoorScene(scene: SceneSpec): boolean {
  const envType = resolveEnvironmentTypeFromScene(scene);
  return isIndoorEnvironmentType(envType, scene.environmentSpec);
}

interface CameraSample {
  frame: number;
  x: number;
  y: number;
  scale: number;
  angleDeg: number;
}

function sampleCameraTrack(
  scene: SceneSpec,
  endFrame: number,
  fps: number,
  motionsByCharId: Map<string, ReturnType<typeof solveCharacterMotion>>,
): CameraSample[] {
  const step = Math.max(2, Math.round(fps / 12));
  const targetMotion = scene.cameraTargetCharacterId
    ? motionsByCharId.get(scene.cameraTargetCharacterId)
    : undefined;
  const shakeIntensity = clamp(scene.cameraShakeIntensity ?? 0.65, 0.1, 1.0);

  const out: CameraSample[] = [];
  for (let f = 0; f <= endFrame; f += step) {
    const t = endFrame > 0 ? f / endFrame : 0;
    const ease = t * t * (3 - 2 * t);
    let x = 0;
    let y = 0;
    let scale = 1.0;
    let angleDeg = 0;

    if (scene.cameraMove === 'pan_left') {
      x = 0.65 - 1.3 * ease;
      scale = 1.08;
    } else if (scene.cameraMove === 'pan_right') {
      x = -0.65 + 1.3 * ease;
      scale = 1.08;
    } else if (scene.cameraMove === 'zoom_in') {
      y = -0.08 * ease;
      scale = 1.0 + 0.2 * ease;
    } else if (scene.cameraMove === 'zoom_out') {
      y = -0.08 * (1 - ease);
      scale = 1.2 - 0.2 * ease;
    } else if (scene.cameraMove === 'shake') {
      const decay = 0.45 + 0.55 * Math.sin(t * Math.PI);
      x = (Math.sin(f * 1.9) * 0.14 + Math.cos(f * 3.1) * 0.08) * shakeIntensity * decay;
      y = (Math.cos(f * 2.3) * 0.10 + Math.sin(f * 3.7) * 0.05) * shakeIntensity * decay;
      angleDeg = Math.sin(f * 2.1) * 1.6 * shakeIntensity * decay;
      scale = 1.06;
    }

    if (targetMotion) {
      const tf = Math.min(targetMotion.frames.length - 1, f);
      const targetX = clamp(targetMotion.frames[tf]?.rootWorld.x ?? 0, -1.8, 1.8);
      x = clamp(x + -targetX * 0.55, -2.0, 2.0);
    }

    out.push({ frame: f, x, y, scale, angleDeg });
  }
  if (out[out.length - 1]?.frame !== endFrame) {
    out.push({ ...out[out.length - 1], frame: endFrame });
  }
  return out;
}

function vectorWaypointsXml(points: Array<{ frame: number; x: number; y: number }>): string {
  return points
    .map(
      (p) =>
        `<waypoint time="${p.frame}f" before="clamped" after="clamped"><vector><x>${p.x.toFixed(3)}</x><y>${p.y.toFixed(3)}</y></vector></waypoint>`,
    )
    .join('');
}

function angleWaypointsXml(points: Array<{ frame: number; deg: number }>): string {
  return points
    .map(
      (p) =>
        `<waypoint time="${p.frame}f" before="clamped" after="clamped"><angle value="${p.deg.toFixed(2)}"/></waypoint>`,
    )
    .join('');
}

function sampleStride<T>(arr: T[], step: number): T[] {
  if (arr.length <= 2 || step <= 1) return arr;
  const out: T[] = [];
  for (let i = 0; i < arr.length; i += step) out.push(arr[i]);
  if (out[out.length - 1] !== arr[arr.length - 1]) out.push(arr[arr.length - 1]);
  return out;
}

function expressionRigParams(expr: CharacterExpression): {
  browLeftDeg: number;
  browRightDeg: number;
  browOffsetY: number;
  eyelidTopY: number;
  mouthTiltDeg: number;
  eyeScaleY: number;
} {
  switch (expr) {
    case 'happy':
      return { browLeftDeg: -10, browRightDeg: 10, browOffsetY: 0.025, eyelidTopY: 0.055, mouthTiltDeg: 0, eyeScaleY: 0.92 };
    case 'excited':
      return { browLeftDeg: -14, browRightDeg: 14, browOffsetY: 0.048, eyelidTopY: 0.072, mouthTiltDeg: 2, eyeScaleY: 1.12 };
    case 'sad':
      return { browLeftDeg: 18, browRightDeg: -18, browOffsetY: 0.015, eyelidTopY: 0.032, mouthTiltDeg: -6, eyeScaleY: 0.85 };
    case 'afraid':
      return { browLeftDeg: 22, browRightDeg: -22, browOffsetY: 0.046, eyelidTopY: 0.078, mouthTiltDeg: -5, eyeScaleY: 1.18 };
    case 'angry':
      return { browLeftDeg: -22, browRightDeg: 22, browOffsetY: -0.022, eyelidTopY: 0.024, mouthTiltDeg: 5, eyeScaleY: 0.78 };
    case 'surprised':
      return { browLeftDeg: -14, browRightDeg: 14, browOffsetY: 0.055, eyelidTopY: 0.075, mouthTiltDeg: 0, eyeScaleY: 1.15 };
    case 'confused':
      return { browLeftDeg: 14, browRightDeg: -12, browOffsetY: 0.018, eyelidTopY: 0.042, mouthTiltDeg: -7, eyeScaleY: 0.94 };
    case 'thinking':
      return { browLeftDeg: 11, browRightDeg: -8, browOffsetY: 0.012, eyelidTopY: 0.038, mouthTiltDeg: -5, eyeScaleY: 0.90 };
    case 'neutral':
    default:
      return { browLeftDeg: 0, browRightDeg: 0, browOffsetY: 0, eyelidTopY: 0.058, mouthTiltDeg: 0, eyeScaleY: 1.0 };
  }
}

function buildEightVisemeSwitchXml(
  design: CharacterDesign,
  endFrame: number,
  cues: LipSyncCue[],
  lipHex = '#7F1D1D',
  mouthTiltDeg = 0,
): string {
  const charId = design.id;
  const charCues = cues
    .filter((c) => c.speakerId === charId && c.startFrame <= endFrame)
    .sort((a, b) => a.startFrame - b.startFrame);

  const waypoints: Array<{ frame: number; layerName: string }> = [
    { frame: 0, layerName: 'viseme_closed' },
  ];
  for (const cue of charCues) {
    const startF = Math.min(endFrame, Math.max(0, cue.startFrame));
    const endF = Math.min(endFrame, Math.max(startF + 1, cue.endFrame));
    const viseme: MouthViseme = ALL_VISEMES.includes(cue.viseme) ? cue.viseme : 'closed';
    waypoints.push({ frame: startF, layerName: `viseme_${viseme}` });
    if (endF < endFrame) {
      waypoints.push({ frame: endF, layerName: 'viseme_closed' });
    }
  }
  waypoints.push({ frame: endFrame, layerName: 'viseme_closed' });

  const byFrame = new Map<number, string>();
  for (const wp of waypoints) byFrame.set(wp.frame, wp.layerName);
  const sortedWp = Array.from(byFrame.entries())
    .sort((a, b) => a[0] - b[0])
    .map(
      ([frame, name]) =>
        `<waypoint time="${frame}f" before="constant" after="constant"><string>${name}</string></waypoint>`,
    )
    .join('');

  const fallbackVisemeArtwork: Record<MouthViseme, string> = {
    closed: rectLayer('ClosedLip', lipHex, -0.075, 0.008, 0.075, -0.008),
    mbp: rectLayer('PressedLip', '#4C0519', -0.088, 0.011, 0.088, -0.011),
    fv: `${rectLayer('FvCavity', lipHex, -0.072, 0.018, 0.072, -0.022)}${rectLayer('FvTeeth', '#FFFFFF', -0.060, 0.016, 0.060, -0.004)}`,
    oo: `${circleLayer('OoOuter', lipHex, 0, 0, 0.044)}${circleLayer('OoInner', '#450A0A', 0, -0.003, 0.026)}`,
    oh: `${circleLayer('OhOuter', lipHex, 0, 0, 0.064)}${circleLayer('OhInner', '#450A0A', 0, -0.004, 0.044)}${circleLayer('OhTongue', '#FB7185', 0, -0.028, 0.022)}`,
    ee: `${rectLayer('EeOuter', lipHex, -0.105, 0.028, 0.105, -0.028)}${rectLayer('EeTeethTop', '#FFFFFF', -0.090, 0.022, 0.090, 0.004)}${rectLayer('EeTeethBot', '#F1F5F9', -0.088, -0.004, 0.088, -0.020)}`,
    wide: `${rectLayer('WideOuter', '#450A0A', -0.112, 0.042, 0.112, -0.048)}${rectLayer('WideTeeth', '#FFFFFF', -0.096, 0.038, 0.096, 0.012)}${circleLayer('WideTongue', '#FB7185', 0, -0.028, 0.038)}`,
    ah: `${rectLayer('AhOuter', '#450A0A', -0.088, 0.056, 0.088, -0.068)}${rectLayer('AhTeeth', '#FFFFFF', -0.074, 0.050, 0.074, 0.022)}${circleLayer('AhTongue', '#FB7185', 0, -0.036, 0.044)}`,
  };

  // Prefer illustrated SVG mouth artwork from rigAssetPack.visemes when available; fall back safely.
  const visemeLayers = ALL_VISEMES.map((v) => {
    const resolved = resolveCharacterVisemeAsset(design.rigAssetPack, v);
    const content = resolved.url
      ? importImageLayer(`Viseme_${v}_Art`, resolved.url, 0.24, 0, 0)
      : fallbackVisemeArtwork[v];
    return `<layer type="group" active="true" version="0.1" desc="viseme_${v}"><param name="canvas"><canvas>${content}</canvas></param></layer>`;
  });

  // Mouth rotation (mouthTiltDeg) is applied ONLY to MouthPivot, never to the Head!
  return `
  <layer type="group" active="true" version="0.1" desc="MouthPivot">
    <param name="transformation"><composite type="transformation">
      <offset><vector><x>0.035</x><y>-0.135</y></vector></offset>
      <angle><angle value="${mouthTiltDeg.toFixed(1)}"/></angle>
      <skew_angle><angle value="0.0"/></skew_angle>
      <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
    </composite></param>
    <param name="canvas"><canvas>
      <layer type="switch" active="true" version="0.1" desc="MouthVisemeSwitch">
        <param name="layer_name"><animated type="string">${sortedWp}</animated></param>
        <param name="canvas"><canvas>
          ${visemeLayers.join('\n          ')}
        </canvas></param>
      </layer>
    </canvas></param>
  </layer>`;
}

function viewGeometryOffsets(view: CharacterViewAngle): {
  torsoHalfW: number;
  faceOffsetX: number;
  eyeLeftX: number;
  eyeRightX: number;
  earLeftVisible: boolean;
  earRightX: number;
  noseX: number;
  showFace: boolean;
} {
  if (view === 'back') {
    return {
      torsoHalfW: 0.32,
      faceOffsetX: 0,
      eyeLeftX: -0.1,
      eyeRightX: 0.1,
      earLeftVisible: true,
      earRightX: 0.32,
      noseX: 0,
      showFace: false,
    };
  }
  if (view === 'profile') {
    return {
      torsoHalfW: 0.22,
      faceOffsetX: 0.04,
      eyeLeftX: 0.06,
      eyeRightX: 0.14,
      earLeftVisible: false,
      earRightX: -0.22,
      noseX: 0.29,
      showFace: true,
    };
  }
  if (view === 'three_quarter') {
    return {
      torsoHalfW: 0.29,
      faceOffsetX: 0.02,
      eyeLeftX: -0.05,
      eyeRightX: 0.14,
      earLeftVisible: false,
      earRightX: -0.30,
      noseX: 0.12,
      showFace: true,
    };
  }
  return {
    torsoHalfW: 0.33,
    faceOffsetX: 0,
    eyeLeftX: -0.105,
    eyeRightX: 0.105,
    earLeftVisible: true,
    earRightX: 0.32,
    noseX: 0.02,
    showFace: true,
  };
}

function compileArticulatedLimbXml(params: {
  desc: string;
  rootX: number;
  rootY: number;
  upperLen: number;
  lowerLen: number;
  thickness: number;
  upperHex: string;
  lowerHex: string;
  endHex: string;
  endKind: 'hand' | 'foot';
  upperAngles: Array<{ frame: number; deg: number }>;
  lowerAngles: Array<{ frame: number; deg: number }>;
  endAngles?: Array<{ frame: number; deg: number }>;
  upperPartUrl?: string;
  lowerPartUrl?: string;
  endPartUrl?: string;
  endExtraXml?: string;
}): string {
  const halfT = params.thickness * 0.5;
  const upperVisual = params.upperPartUrl
    ? importImageLayer(`${params.desc}_UpperAsset`, params.upperPartUrl, 0.36, 0, -params.upperLen * 0.5)
    : `${rectLayer(`${params.desc}_UpperSeg`, params.upperHex, -halfT, 0.02, halfT, -params.upperLen)}${circleLayer(`${params.desc}_JointCap`, params.upperHex, 0, 0, halfT * 1.05)}`;

  const lowerVisual = params.lowerPartUrl
    ? importImageLayer(`${params.desc}_LowerAsset`, params.lowerPartUrl, 0.34, 0, -params.lowerLen * 0.5)
    : `${rectLayer(`${params.desc}_LowerSeg`, params.lowerHex, -halfT * 0.9, 0.02, halfT * 0.9, -params.lowerLen)}${circleLayer(`${params.desc}_MidJointCap`, params.lowerHex, 0, 0, halfT * 0.95)}`;

  const endVisual = params.endPartUrl
    ? importImageLayer(`${params.desc}_EndAsset`, params.endPartUrl, 0.24, 0, -0.02)
    : params.endKind === 'hand'
      ? circleLayer(`${params.desc}_Hand`, params.endHex, 0, -0.04, 0.078)
      : rectLayer(`${params.desc}_Foot`, params.endHex, -0.06, 0.03, 0.14, -0.045);

  const endTransformAngle = params.endAngles
    ? `<animated type="angle">${angleWaypointsXml(params.endAngles)}</animated>`
    : `<angle value="0.0"/>`;

  return `
  <layer type="group" active="true" version="0.1" desc="${xmlEscape(params.desc)}_Upper">
    <param name="transformation"><composite type="transformation">
      <offset><vector><x>${params.rootX.toFixed(3)}</x><y>${params.rootY.toFixed(3)}</y></vector></offset>
      <angle><animated type="angle">${angleWaypointsXml(params.upperAngles)}</animated></angle>
      <skew_angle><angle value="0.0"/></skew_angle>
      <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
    </composite></param>
    <param name="canvas"><canvas>
      ${upperVisual}
      <layer type="group" active="true" version="0.1" desc="${xmlEscape(params.desc)}_Lower">
        <param name="transformation"><composite type="transformation">
          <offset><vector><x>0.0</x><y>${(-params.upperLen).toFixed(3)}</y></vector></offset>
          <angle><animated type="angle">${angleWaypointsXml(params.lowerAngles)}</animated></angle>
          <skew_angle><angle value="0.0"/></skew_angle>
          <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
        </composite></param>
        <param name="canvas"><canvas>
          ${lowerVisual}
          <layer type="group" active="true" version="0.1" desc="${xmlEscape(params.desc)}_${params.endKind === 'hand' ? 'HandPivot' : 'FootPivot'}">
            <param name="transformation"><composite type="transformation">
              <offset><vector><x>0.0</x><y>${(-params.lowerLen).toFixed(3)}</y></vector></offset>
              <angle>${endTransformAngle}</angle>
              <skew_angle><angle value="0.0"/></skew_angle>
              <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
            </composite></param>
            <param name="canvas"><canvas>
              ${endVisual}
              ${params.endExtraXml ?? ''}
            </canvas></param>
          </layer>
        </canvas></param>
      </layer>
    </canvas></param>
  </layer>`;
}

function compileCharacterRigLayerV2(
  placement: SceneCharacterPlacement,
  design: CharacterDesign,
  motion: ReturnType<typeof solveCharacterMotion>,
  endFrame: number,
  _fps: number,
  cues: LipSyncCue[],
  heldPropXml?: { hand: 'left' | 'right'; xml: string },
): { shadowXml: string; characterXml: string } {
  const dims = DEFAULT_RIG_DIMENSIONS;
  const view: CharacterViewAngle = placement.view ?? design.preferredView ?? 'three_quarter';
  const vg = viewGeometryOffsets(view);
  const expr = expressionRigParams(placement.expression);
  const step = Math.max(1, Math.round(_fps / 12)); // Smooth 12Hz keyframe curve interpolated by Synfig
  const sampled = sampleStride(motion.frames, step);
  const rawDesc = `Char_${design.id}_${design.name}`;
  const desc = xmlEscape(rawDesc);

  const partUrl = (part: Parameters<typeof resolveCharacterPartAsset>[2]): string | undefined =>
    resolveCharacterPartAsset(design.rigAssetPack, view, part).url ?? undefined;

  // Separate ground-pinned shadow (NEVER inherits root bounce/jump Y).
  const shadowOffsets = sampled.map((p: CharacterFramePose) => ({
    frame: p.frame,
    x: p.shadowWorld.x,
    y: p.shadowWorld.y,
  }));
  const shadowScales = sampled.map((p: CharacterFramePose) => ({
    frame: p.frame,
    x: p.shadowScaleX,
    y: p.shadowScaleY * 0.24,
  }));
  const shadowXml = `
  <layer type="group" active="true" version="0.1" desc="${desc}_Shadow">
    <param name="transformation"><composite type="transformation">
      <offset><animated type="vector">${vectorWaypointsXml(shadowOffsets)}</animated></offset>
      <angle><angle value="0.0"/></angle>
      <skew_angle><angle value="0.0"/></skew_angle>
      <scale><animated type="vector">${vectorWaypointsXml(shadowScales)}</animated></scale>
    </composite></param>
    <param name="canvas"><canvas>
      ${circleLayer(`${rawDesc}_ShadowDisc`, '#0A0D12', 0, 0, dims.shadowRadiusX, 0.38)}
    </canvas></param>
  </layer>`;

  // Root transform tracks world X/Y + squash/stretch + non-zero facing flip.
  const rootOffsets = sampled.map((p) => ({
    frame: p.frame,
    x: p.rootWorld.x,
    y: p.rootWorld.y,
  }));
  const rootScales = sampled.map((p) => ({
    frame: p.frame,
    x: p.dir * Math.max(0.18, p.bScale * p.squashScaleX),
    y: p.hScale * p.squashScaleY,
  }));
  const rootAngles = sampled.map((p) => ({
    frame: p.frame,
    deg: p.torsoTiltDeg,
  }));
  const headAngles = sampled.map((p) => ({
    frame: p.frame,
    deg: p.headTiltDeg,
  }));
  const hairAngles = sampled.map((p) => ({
    frame: p.frame,
    deg: p.hairSwayDeg,
  }));
  const garmentAngles = sampled.map((p) => ({
    frame: p.frame,
    deg: p.garmentSwayDeg,
  }));
  // Dynamic per-frame expression animation (blinks + emotion shifts across beats).
  const eyeScales = sampled.map((p) => ({
    frame: p.frame,
    x: 1.0,
    y: clamp(p.eyeOpenScaleY * expressionRigParams(p.expression).eyeScaleY, 0.08, 1.28),
  }));
  const gazeOffsets = sampled.map((p) => ({
    frame: p.frame,
    x: p.gazeOffset.x,
    y: p.gazeOffset.y,
  }));
  const browLeftOffsets = sampled.map((p) => ({
    frame: p.frame,
    x: vg.eyeLeftX + 0.02,
    y: 0.145 + expressionRigParams(p.expression).browOffsetY,
  }));
  const browLeftAngles = sampled.map((p) => ({
    frame: p.frame,
    deg: expressionRigParams(p.expression).browLeftDeg,
  }));
  const browRightOffsets = sampled.map((p) => ({
    frame: p.frame,
    x: vg.eyeRightX + 0.02,
    y: 0.145 + expressionRigParams(p.expression).browOffsetY,
  }));
  const browRightAngles = sampled.map((p) => ({
    frame: p.frame,
    deg: expressionRigParams(p.expression).browRightDeg,
  }));

  const shoeHex = design.appearance?.shoeColorHex ?? '#1F2937';
  const leftLegXml = compileArticulatedLimbXml({
    desc: `${rawDesc}_LeftLeg`,
    rootX: -dims.hipOffsetX,
    rootY: dims.hipOffsetY,
    upperLen: dims.upperLegLength,
    lowerLen: dims.lowerLegLength,
    thickness: 0.145,
    upperHex: design.palette.pantsHex,
    lowerHex: design.palette.pantsHex,
    endHex: shoeHex,
    endKind: 'foot',
    upperAngles: sampled.map((p) => ({ frame: p.frame, deg: p.leftLegIk.upperAngleDeg })),
    lowerAngles: sampled.map((p) => ({ frame: p.frame, deg: p.leftLegIk.lowerAngleDeg })),
    endAngles: sampled.map((p) => ({ frame: p.frame, deg: p.leftFootAngleDeg })),
    upperPartUrl: partUrl('left_thigh'),
    lowerPartUrl: partUrl('left_shin'),
    endPartUrl: partUrl('left_foot'),
  });
  const rightLegXml = compileArticulatedLimbXml({
    desc: `${rawDesc}_RightLeg`,
    rootX: dims.hipOffsetX,
    rootY: dims.hipOffsetY,
    upperLen: dims.upperLegLength,
    lowerLen: dims.lowerLegLength,
    thickness: 0.145,
    upperHex: design.palette.pantsHex,
    lowerHex: design.palette.pantsHex,
    endHex: shoeHex,
    endKind: 'foot',
    upperAngles: sampled.map((p) => ({ frame: p.frame, deg: p.rightLegIk.upperAngleDeg })),
    lowerAngles: sampled.map((p) => ({ frame: p.frame, deg: p.rightLegIk.lowerAngleDeg })),
    endAngles: sampled.map((p) => ({ frame: p.frame, deg: p.rightFootAngleDeg })),
    upperPartUrl: partUrl('right_thigh'),
    lowerPartUrl: partUrl('right_shin'),
    endPartUrl: partUrl('right_foot'),
  });
  const leftArmXml = compileArticulatedLimbXml({
    desc: `${rawDesc}_LeftArmPivot`,
    rootX: -dims.shoulderOffsetX,
    rootY: dims.shoulderOffsetY,
    upperLen: dims.upperArmLength,
    lowerLen: dims.lowerArmLength,
    thickness: 0.115,
    upperHex: design.palette.shirtHex,
    lowerHex: design.palette.shirtHex,
    endHex: design.palette.skinHex,
    endKind: 'hand',
    upperAngles: sampled.map((p) => ({ frame: p.frame, deg: p.leftArmIk.upperAngleDeg })),
    lowerAngles: sampled.map((p) => ({ frame: p.frame, deg: p.leftArmIk.lowerAngleDeg })),
    upperPartUrl: partUrl('left_upper_arm'),
    lowerPartUrl: partUrl('left_forearm'),
    endPartUrl: partUrl('left_hand'),
    endExtraXml: heldPropXml?.hand === 'left' ? heldPropXml.xml : undefined,
  });
  const rightArmXml = compileArticulatedLimbXml({
    desc: `${rawDesc}_RightArmPivot`,
    rootX: dims.shoulderOffsetX,
    rootY: dims.shoulderOffsetY,
    upperLen: dims.upperArmLength,
    lowerLen: dims.lowerArmLength,
    thickness: 0.115,
    upperHex: design.palette.shirtHex,
    lowerHex: design.palette.shirtHex,
    endHex: design.palette.skinHex,
    endKind: 'hand',
    upperAngles: sampled.map((p) => ({ frame: p.frame, deg: p.rightArmIk.upperAngleDeg })),
    lowerAngles: sampled.map((p) => ({ frame: p.frame, deg: p.rightArmIk.lowerAngleDeg })),
    upperPartUrl: partUrl('right_upper_arm'),
    lowerPartUrl: partUrl('right_forearm'),
    endPartUrl: partUrl('right_hand'),
    endExtraXml: heldPropXml?.hand === 'right' ? heldPropXml.xml : undefined,
  });

  const pelvisUrl = partUrl('pelvis');
  const torsoUrl = partUrl('torso');
  const clothingUrl = partUrl('clothing');
  const torsoVisual = torsoUrl
    ? `${pelvisUrl ? importImageLayer(`${rawDesc}_PelvisAsset`, pelvisUrl, 0.44, 0, -0.25) : ''}${importImageLayer(`${rawDesc}_TorsoAsset`, torsoUrl, 0.62, 0, 0.03)}${clothingUrl ? importImageLayer(`${rawDesc}_ClothingAsset`, clothingUrl, 0.62, 0, 0.03) : ''}`
    : `${rectLayer(`${rawDesc}_Pelvis`, design.palette.pantsHex, -vg.torsoHalfW * 0.92, -0.18, vg.torsoHalfW * 0.92, -0.36)}${rectLayer(`${rawDesc}_Torso`, design.palette.shirtHex, -vg.torsoHalfW, 0.32, vg.torsoHalfW, -0.22)}${rectLayer(`${rawDesc}_Collar`, design.palette.accentHex, -vg.torsoHalfW * 0.65, 0.34, vg.torsoHalfW * 0.65, 0.21)}${rectLayer(`${rawDesc}_Belt`, '#1E293B', -vg.torsoHalfW * 0.96, -0.16, vg.torsoHalfW * 0.96, -0.23)}`;

  const neckUrl = partUrl('neck');
  const neckVisual = neckUrl
    ? importImageLayer(`${rawDesc}_NeckAsset`, neckUrl, 0.26, 0, 0.36)
    : rectLayer(`${rawDesc}_Neck`, design.palette.skinHex, -0.085, 0.44, 0.085, 0.28);

  const headUrl = partUrl('head');
  const faceUrl = partUrl('face');
  const hairBackUrl = partUrl('hair_back');
  const hairFrontUrl = partUrl('hair_front');
  const eyesUrl = partUrl('eyes');
  const noseUrl = partUrl('nose');
  const accessoriesUrl = partUrl('accessories');

  const headVisual = (faceUrl ?? headUrl)
    ? `${hairBackUrl ? importImageLayer(`${rawDesc}_HairBackAsset`, hairBackUrl, 0.72, -0.02, 0.06) : ''}${importImageLayer(`${rawDesc}_HeadAsset`, (faceUrl ?? headUrl)!, 0.68, vg.faceOffsetX, 0)}${noseUrl ? importImageLayer(`${rawDesc}_NoseAsset`, noseUrl, 0.20, vg.noseX, -0.04) : ''}`
    : `${circleLayer('HairBack', design.palette.hairHex, -0.04, 0.08, 0.36)}${view !== 'profile' && vg.earLeftVisible ? circleLayer('EarL', design.palette.skinHex, -0.32, 0.01, 0.075) : ''}${circleLayer('EarR', design.palette.skinHex, vg.earRightX, 0.01, 0.075)}${circleLayer('Face', design.palette.skinHex, vg.faceOffsetX, 0, 0.33)}${vg.showFace ? `${circleLayer('CheekL', '#FDA4AF', vg.eyeLeftX - 0.02, -0.07, 0.042, 0.28)}${circleLayer('CheekR', '#FDA4AF', vg.eyeRightX + 0.02, -0.07, 0.042, 0.28)}${noseUrl ? importImageLayer('NoseAsset', noseUrl, 0.20, vg.noseX, -0.04) : circleLayer('Nose', design.palette.skinHex, vg.noseX, -0.04, 0.036)}` : ''}`;

  const mouthSwitchXml = vg.showFace
    ? buildEightVisemeSwitchXml(design, endFrame, cues, '#7F1D1D', expr.mouthTiltDeg)
    : '';

  const facialDetailsXml = vg.showFace
    ? `
          <!-- Expressive Eyes with Gaze Pupils & Eyelids -->
          <layer type="group" active="true" version="0.1" desc="Eyes">
            <param name="transformation"><composite type="transformation">
              <offset><vector><x>0.020</x><y>0.030</y></vector></offset>
              <angle><angle value="0.0"/></angle>
              <skew_angle><angle value="0.0"/></skew_angle>
              <scale><animated type="vector">${vectorWaypointsXml(eyeScales)}</animated></scale>
            </composite></param>
            <param name="canvas"><canvas>
              ${eyesUrl ? importImageLayer('EyesAsset', eyesUrl, 0.42, (vg.eyeLeftX + vg.eyeRightX) * 0.5, 0) : `${circleLayer('EyeScleraL', '#FFFFFF', vg.eyeLeftX, 0, 0.072)}${circleLayer('EyeScleraR', '#FFFFFF', vg.eyeRightX, 0, 0.072)}`}
              <layer type="group" active="true" version="0.1" desc="PupilsGaze">
                <param name="transformation"><composite type="transformation">
                  <offset><animated type="vector">${vectorWaypointsXml(gazeOffsets)}</animated></offset>
                  <angle><angle value="0.0"/></angle>
                  <skew_angle><angle value="0.0"/></skew_angle>
                  <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
                </composite></param>
                <param name="canvas"><canvas>
                  ${circleLayer('PupilL', design.appearance?.eyeColorHex ?? '#111827', vg.eyeLeftX, 0, 0.038)}
                  ${circleLayer('HighlightL', '#FFFFFF', vg.eyeLeftX + 0.014, 0.016, 0.012)}
                  ${circleLayer('PupilR', design.appearance?.eyeColorHex ?? '#111827', vg.eyeRightX, 0, 0.038)}
                  ${circleLayer('HighlightR', '#FFFFFF', vg.eyeRightX + 0.014, 0.016, 0.012)}
                </canvas></param>
              </layer>
              ${rectLayer('EyelidL', design.palette.skinHex, vg.eyeLeftX - 0.075, 0.088, vg.eyeLeftX + 0.075, expr.eyelidTopY)}
              ${rectLayer('EyelidR', design.palette.skinHex, vg.eyeRightX - 0.075, 0.088, vg.eyeRightX + 0.075, expr.eyelidTopY)}
            </canvas></param>
          </layer>
          <!-- Animated Expressive Brows -->
          <layer type="group" active="true" version="0.1" desc="BrowL">
            <param name="transformation"><composite type="transformation">
              <offset><animated type="vector">${vectorWaypointsXml(browLeftOffsets)}</animated></offset>
              <angle><animated type="angle">${angleWaypointsXml(browLeftAngles)}</animated></angle>
              <skew_angle><angle value="0.0"/></skew_angle>
              <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
            </composite></param>
            <param name="canvas"><canvas>
              ${rectLayer('BrowLShape', design.palette.hairHex, -0.07, 0.022, 0.07, -0.018)}
            </canvas></param>
          </layer>
          <layer type="group" active="true" version="0.1" desc="BrowR">
            <param name="transformation"><composite type="transformation">
              <offset><animated type="vector">${vectorWaypointsXml(browRightOffsets)}</animated></offset>
              <angle><animated type="angle">${angleWaypointsXml(browRightAngles)}</animated></angle>
              <skew_angle><angle value="0.0"/></skew_angle>
              <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
            </composite></param>
            <param name="canvas"><canvas>
              ${rectLayer('BrowRShape', design.palette.hairHex, -0.07, 0.022, 0.07, -0.018)}
            </canvas></param>
          </layer>
          ${mouthSwitchXml}`
    : '';

  const hairFrontXml = hairFrontUrl
    ? importImageLayer('HairFrontAsset', hairFrontUrl, 0.66, 0, 0.05)
    : `${circleLayer('HairCrown', design.palette.hairHex, -0.01, 0.04, 0.27)}${rectLayer('HairBangL', design.palette.hairHex, -0.25, 0.04, -0.04, -0.09)}${rectLayer('HairBangR', design.palette.hairHex, 0.02, 0.03, 0.24, -0.06)}`;

  const backHairOverlayXml =
    view === 'back'
      ? hairBackUrl
        ? importImageLayer(`${rawDesc}_HairBackCover`, hairBackUrl, 0.72, 0, 0.06)
        : circleLayer(`${rawDesc}_HairBackCover`, design.palette.hairHex, 0, 0.04, 0.36)
      : '';

  const accessoriesXml = accessoriesUrl
    ? importImageLayer(`${rawDesc}_AccessoriesAsset`, accessoriesUrl, 0.68, vg.faceOffsetX, 0)
    : '';

  const characterXml = `
  <layer type="group" active="true" version="0.1" desc="${desc}">
    <param name="transformation"><composite type="transformation">
      <offset><animated type="vector">${vectorWaypointsXml(rootOffsets)}</animated></offset>
      <angle><animated type="angle">${angleWaypointsXml(rootAngles)}</animated></angle>
      <skew_angle><angle value="0.0"/></skew_angle>
      <scale><animated type="vector">${vectorWaypointsXml(rootScales)}</animated></scale>
    </composite></param>
    <param name="canvas"><canvas>
      ${leftArmXml}
      ${leftLegXml}
      ${rightLegXml}
      <!-- Secondary-motion clothing tail (scarf/coat hem) -->
      <layer type="group" active="true" version="0.1" desc="${desc}_GarmentSway">
        <param name="transformation"><composite type="transformation">
          <offset><vector><x>${(-vg.torsoHalfW * 0.55).toFixed(3)}</x><y>0.220</y></vector></offset>
          <angle><animated type="angle">${angleWaypointsXml(garmentAngles)}</animated></angle>
          <skew_angle><angle value="0.0"/></skew_angle>
          <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
        </composite></param>
        <param name="canvas"><canvas>
          ${rectLayer('ScarfTail', design.palette.accentHex, -0.06, 0.02, 0.08, -0.34)}
        </canvas></param>
      </layer>
      ${torsoVisual}
      ${neckVisual}
      <!-- Articulated Head (ZERO mouthTilt leakage onto head angle!) -->
      <layer type="group" active="true" version="0.1" desc="${desc}_Head">
        <param name="transformation"><composite type="transformation">
          <offset><vector><x>0.0</x><y>${dims.headOffsetY.toFixed(3)}</y></vector></offset>
          <angle><animated type="angle">${angleWaypointsXml(headAngles)}</animated></angle>
          <skew_angle><angle value="0.0"/></skew_angle>
          <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
        </composite></param>
        <param name="canvas"><canvas>
          ${headVisual}
          ${facialDetailsXml}
          <!-- Secondary-motion front hair bangs -->
          <layer type="group" active="true" version="0.1" desc="HairFrontSway">
            <param name="transformation"><composite type="transformation">
              <offset><vector><x>0.0</x><y>0.220</y></vector></offset>
              <angle><animated type="angle">${angleWaypointsXml(hairAngles)}</animated></angle>
              <skew_angle><angle value="0.0"/></skew_angle>
              <scale><vector><x>1.0</x><y>1.0</y></vector></scale>
            </composite></param>
            <param name="canvas"><canvas>
              ${hairFrontXml}
            </canvas></param>
          </layer>
          ${backHairOverlayXml}
          ${accessoriesXml}
        </canvas></param>
      </layer>
      ${rightArmXml}
    </canvas></param>
  </layer>`;

  return { shadowXml, characterXml };
}

function buildParallaxPlaneXml(
  desc: string,
  cameraSamples: CameraSample[],
  multiplier: number,
  innerXml: string,
  applyZoom = true,
  applyAngle = true,
): string {
  const offsets = cameraSamples.map((c) => ({
    frame: c.frame,
    x: c.x * multiplier,
    y: c.y * Math.min(1, multiplier),
  }));
  const scales = cameraSamples.map((c) => {
    const s = applyZoom ? 1 + (c.scale - 1) * Math.min(1.15, multiplier) : 1;
    return { frame: c.frame, x: s, y: s };
  });
  const angles = cameraSamples.map((c) => ({
    frame: c.frame,
    deg: applyAngle ? c.angleDeg * Math.min(1, multiplier) : 0,
  }));

  return `
  <layer type="group" active="true" version="0.1" desc="${xmlEscape(desc)}">
    <param name="transformation"><composite type="transformation">
      <offset><animated type="vector">${vectorWaypointsXml(offsets)}</animated></offset>
      <angle><animated type="angle">${angleWaypointsXml(angles)}</animated></angle>
      <skew_angle><angle value="0.0"/></skew_angle>
      <scale><animated type="vector">${vectorWaypointsXml(scales)}</animated></scale>
    </composite></param>
    <param name="canvas"><canvas>
      ${innerXml}
    </canvas></param>
  </layer>`;
}

function buildEnvironmentPlanesV2(
  scene: SceneSpec,
  endFrame: number,
  groundY: number,
): {
  skyXml: string;
  farXml: string;
  midXml: string;
  actorGroundXml: string;
  fgXml: string;
  gradeXml: string;
} {
  const indoor = isIndoorScene(scene);
  const tod = resolveTimeOfDayGrade(
    scene.timeOfDay,
    scene.environmentSpec?.lightingTintHex,
    scene.environmentSpec?.ambientIntensity,
  );
  const urls = {
    sky: resolveEnvironmentLayerAsset(scene.environmentSpec, 'sky').url,
    far: resolveEnvironmentLayerAsset(scene.environmentSpec, 'far').url,
    mid: resolveEnvironmentLayerAsset(scene.environmentSpec, 'mid').url,
    ground: resolveEnvironmentLayerAsset(scene.environmentSpec, 'ground').url,
    foreground: resolveEnvironmentLayerAsset(scene.environmentSpec, 'foreground').url,
  };

  if (indoor) {
    const isClassroom = scene.backgroundPreset === 'classroom' || scene.environmentSpec?.environmentType === 'classroom';
    const wallTop = isClassroom ? '#CBD5E1' : '#7C5A43';
    const wallBot = isClassroom ? '#E2E8F0' : '#5B4030';
    const floorHex = isClassroom ? '#92400E' : '#452E1E';
    const trimHex = isClassroom ? '#64748B' : '#3E2723';

    const skyXml = urls.sky
      ? importImageLayer('IndoorWindowSkyAsset', urls.sky, 20.0)
      : `${rectLayer('RoomBackdrop', wallTop, -6.5, 3.5, 6.5, -3.5)}${rectLayer('RoomWallLower', wallBot, -6.5, 0.3, 6.5, groundY)}`;

    const farXml = urls.far
      ? importImageLayer('IndoorFarAsset', urls.far, 20.0)
      : `${rectLayer('RoomCeiling', trimHex, -6.5, 2.5, 6.5, 1.85)}${rectLayer('RoomBaseboard', trimHex, -6.5, groundY + 0.14, 6.5, groundY)}${rectLayer('WindowFrameOuter', '#334155', -2.65, 1.48, -0.75, -0.18)}${rectLayer('WindowSkyPane', tod.windowLightHex, -2.53, 1.36, -0.87, -0.06)}${rectLayer('WindowMullionV', '#334155', -1.73, 1.36, -1.67, -0.06)}${rectLayer('WindowMullionH', '#334155', -2.53, 0.68, -0.87, 0.62)}`;

    const midXml = urls.mid
      ? importImageLayer('IndoorMidAsset', urls.mid, 20.0)
      : isClassroom
        ? `${rectLayer('ChalkboardFrame', '#78350F', 0.25, 1.32, 3.05, -0.10)}${rectLayer('ChalkboardSurface', '#14532D', 0.36, 1.21, 2.94, 0.01)}${rectLayer('ChalkTray', '#78350F', 0.22, 0.01, 3.08, -0.10)}${rectLayer('TeacherDeskTop', '#92400E', 1.10, -0.58, 2.75, -0.68)}${rectLayer('TeacherDeskLegL', '#78350F', 1.18, -0.68, 1.30, groundY)}${rectLayer('TeacherDeskLegR', '#78350F', 2.55, -0.68, 2.67, groundY)}`
        : `${rectLayer('BookshelfFrame', '#3E2723', 0.85, 1.25, 2.55, groundY)}${rectLayer('Shelf1', '#5D4037', 0.94, 0.72, 2.46, 0.66)}${rectLayer('Shelf2', '#5D4037', 0.94, 0.14, 2.46, 0.08)}${rectLayer('Shelf3', '#5D4037', 0.94, -0.44, 2.46, -0.50)}${rectLayer('BookA', '#2563EB', 1.04, 1.08, 1.18, 0.72)}${rectLayer('BookB', '#DC2626', 1.22, 1.04, 1.34, 0.72)}${rectLayer('BookC', '#16A34A', 1.52, 0.48, 1.66, 0.14)}${rectLayer('SofaBack', '#B45309', -2.85, -0.22, -0.55, -0.78)}${rectLayer('SofaSeat', '#D97706', -2.92, -0.72, -0.48, -0.96)}`;

    const actorGroundXml = urls.ground
      ? importImageLayer('IndoorGroundAsset', urls.ground, 20.0)
      : `${rectLayer('IndoorFloor', floorHex, -6.8, groundY + 0.06, 6.8, -3.2)}${rectLayer('FloorPlankLine1', trimHex, -6.8, groundY - 0.18, 6.8, groundY - 0.21, 0.45)}${rectLayer('FloorPlankLine2', trimHex, -6.8, groundY - 0.52, 6.8, groundY - 0.56, 0.45)}`;

    const fgXml = urls.foreground
      ? importImageLayer('IndoorFgAsset', urls.foreground, 20.0)
      : `${rectLayer('CurtainL', '#991B1B', -4.7, 2.35, -3.95, -2.35, 0.85)}${rectLayer('CurtainR', '#991B1B', 3.95, 2.35, 4.7, -2.35, 0.85)}`;

    const gradeXml = tod.overlayAlpha > 0
      ? rectLayer('IndoorTimeGrade', tod.overlayHex, -6.8, 3.2, 6.8, -3.2, tod.overlayAlpha * 0.7)
      : '';

    return { skyXml, farXml, midXml, actorGroundXml, fgXml, gradeXml };
  }

  // Outdoor environment templates (distinct silhouette geometry per preset)
  const isNightStreet = scene.backgroundPreset === 'night_street';
  const isMountain = scene.backgroundPreset === 'mountain_path';
  const isDuskStudio = scene.backgroundPreset === 'studio_dusk';

  const skyStars = tod.showStars
    ? `${circleLayer('Star1', '#F8FAFC', -2.9, 1.65, 0.028, 0.85)}${circleLayer('Star2', '#F8FAFC', -1.4, 1.85, 0.022, 0.75)}${circleLayer('Star3', '#F8FAFC', 0.4, 1.72, 0.030, 0.90)}${circleLayer('Star4', '#F8FAFC', 1.8, 1.56, 0.024, 0.80)}${circleLayer('Star5', '#F8FAFC', 3.1, 1.80, 0.026, 0.85)}`
    : '';

  const cloudAnim = tod.showClouds
    ? `<layer type="group" active="true" version="0.1" desc="CloudDrift"><param name="transformation"><composite type="transformation"><offset><animated type="vector"><waypoint time="0f" before="linear" after="linear"><vector><x>-3.8</x><y>1.28</y></vector></waypoint><waypoint time="${endFrame}f" before="linear" after="linear"><vector><x>3.8</x><y>1.20</y></vector></waypoint></animated></offset><angle><angle value="0.0"/></angle><skew_angle><angle value="0.0"/></skew_angle><scale><vector><x>1.0</x><y>1.0</y></vector></scale></composite></param><param name="canvas"><canvas>${circleLayer('CloudA', '#F8FAFC', -0.34, 0, 0.30, 0.55)}${circleLayer('CloudB', '#FFFFFF', 0.08, 0.09, 0.40, 0.60)}${circleLayer('CloudC', '#E2E8F0', 0.48, -0.02, 0.28, 0.50)}</canvas></param></layer>`
    : '';

  const skyXml = urls.sky
    ? importImageLayer('OutdoorSkyAsset', urls.sky, 20.0)
    : `${rectLayer('SkyTop', tod.skyTop, -6.5, 3.2, 6.5, -0.6)}${rectLayer('SkyHorizon', tod.skyBottom, -6.5, 0.65, 6.5, -1.25)}${skyStars}${circleLayer('CelestialBody', tod.celestialHex, 2.35, tod.celestialY, 0.42, 0.90)}${cloudAnim}`;

  const farXml = urls.far
    ? importImageLayer('OutdoorFarAsset', urls.far, 20.0)
    : isNightStreet
      ? `${rectLayer('SkylineBldg1', '#0F172A', -4.8, 0.85, -3.1, groundY)}${rectLayer('SkylineBldg2', '#1E293B', -2.9, 1.35, -1.2, groundY)}${rectLayer('SkylineBldg3', '#0F172A', -0.8, 0.65, 0.9, groundY)}${rectLayer('SkylineBldg4', '#1E293B', 1.4, 1.48, 3.2, groundY)}${rectLayer('SkylineBldg5', '#0F172A', 3.4, 0.95, 5.2, groundY)}${rectLayer('BldgWin1', tod.windowLightHex, -2.55, 0.85, -2.25, 0.55, 0.85)}${rectLayer('BldgWin2', tod.windowLightHex, 1.85, 1.05, 2.15, 0.75, 0.85)}`
      : isMountain
        ? `${circleLayer('PeakFar1', '#475569', -2.8, -1.5, 2.2)}${circleLayer('PeakFar2', '#64748B', 0.4, -1.8, 2.7)}${circleLayer('PeakFar3', '#334155', 3.1, -1.4, 2.1)}${circleLayer('SnowCap2', '#F1F5F9', 0.4, 0.55, 0.52, 0.75)}`
        : `${circleLayer('FarRidge1', isDuskStudio ? '#1F2937' : '#22C55E', -2.6, -2.3, 2.6, 0.85)}${circleLayer('FarRidge2', isDuskStudio ? '#334155' : '#16A34A', 2.2, -2.6, 3.1, 0.90)}`;

  const midXml = urls.mid
    ? importImageLayer('OutdoorMidAsset', urls.mid, 20.0)
    : isNightStreet
      ? `${rectLayer('LampPostL', '#334155', -2.45, 0.45, -2.35, groundY)}${circleLayer('LampGlowL', '#FDE68A', -2.40, 0.52, 0.24, 0.42)}${rectLayer('LampPostR', '#334155', 2.25, 0.45, 2.35, groundY)}${circleLayer('LampGlowR', '#FDE68A', 2.30, 0.52, 0.24, 0.42)}`
      : `${rectLayer('TreeTrunkL', '#78350F', -3.05, -0.15, -2.80, groundY)}${circleLayer('TreeCanopyL', isDuskStudio ? '#1E3A5F' : '#15803D', -2.92, 0.25, 0.62)}${rectLayer('TreeTrunkR', '#78350F', 2.85, -0.25, 3.08, groundY)}${circleLayer('TreeCanopyR', isDuskStudio ? '#1E3A5F' : '#166534', 2.96, 0.12, 0.56)}${circleLayer('BushMid', isDuskStudio ? '#1F2937' : '#16A34A', -1.2, groundY + 0.08, 0.36)}`;

  const groundHex = isNightStreet ? '#334155' : isDuskStudio ? '#273244' : isMountain ? '#65A30D' : '#15803D';
  const pathHex = isNightStreet ? '#1E293B' : isMountain ? '#A16207' : '#CA8A04';
  const actorGroundXml = urls.ground
    ? importImageLayer('OutdoorGroundAsset', urls.ground, 20.0)
    : `${rectLayer('GroundPlane', groundHex, -7.2, groundY + 0.08, 7.2, -3.2)}${rectLayer('WalkPath', pathHex, -7.2, groundY + 0.04, 7.2, groundY - 0.36, isNightStreet ? 0.95 : 0.48)}`;

  const fgXml = urls.foreground
    ? importImageLayer('OutdoorFgAsset', urls.foreground, 20.0)
    : `${circleLayer('FgFoliageL', '#064E3B', -4.35, -1.65, 0.82, 0.72)}${circleLayer('FgFoliageR', '#064E3B', 4.35, -1.72, 0.78, 0.72)}`;

  const gradeXml = tod.overlayAlpha > 0
    ? rectLayer('OutdoorTimeGrade', tod.overlayHex, -7.2, 3.2, 7.2, -3.2, tod.overlayAlpha)
    : '';

  return { skyXml, farXml, midXml, actorGroundXml, fgXml, gradeXml };
}

/**
 * Phase 1A + Phase 2 + Phase 3 v2 Synfig compiler (`synfig-rig-v2`):
 * - Uses pure-TS deterministic 2-bone IK motionSolver.ts
 * - Layered character part SVG artwork + 4 view angles + 9 animated expressions + 8 viseme SVGs
 * - 5-plane parallax environment (Sky, FarBg, MidBg, Actors, Foreground) with configurable speeds
 * - 17 indoor & outdoor environment templates with 6 time-of-day grades & weather particles
 * - Reusable prop library & non-duplicating hand-held character-prop interactions
 */
export function compileSceneToSynfigXmlV2(
  scene: SceneSpec,
  characters: CharacterDesign[],
  options: CompileSceneOptions = {},
): string {
  const width = options.width ?? 1280;
  const height = options.height ?? 720;
  const fps = Math.max(12, Math.round(options.fps ?? 24));
  const endFrame = Math.max(12, Math.round(scene.durationSeconds * fps) - 1);
  const groundY = Number.isFinite(scene.environmentSpec?.groundY)
    ? (scene.environmentSpec?.groundY as number)
    : DEFAULT_GROUND_Y;
  const charById = new Map(characters.map((c) => [c.id, c]));

  // Pre-solve deterministic motion for every character in the scene.
  const motionsByCharId = new Map<string, ReturnType<typeof solveCharacterMotion>>();
  scene.characters.forEach((placement, idx) => {
    const design = charById.get(placement.characterId);
    if (!design) return;
    motionsByCharId.set(
      placement.characterId,
      solveCharacterMotion({
        placement,
        design,
        durationSeconds: scene.durationSeconds,
        fps,
        groundY,
        scenePlacements: scene.characters,
        characterIndex: idx,
      }),
    );
  });

  const camSamples = sampleCameraTrack(scene, endFrame, fps, motionsByCharId);
  const env = buildEnvironmentPlanesV2(scene, endFrame, groundY);

  // Resolve Phase 3 character-to-prop interactions so held props attach to hands and skip world duplication.
  const sceneProps = scene.environmentSpec?.props ?? [];
  const heldPropIds = new Set<string>();
  const openedDoorIds = new Set<string>();
  const heldPropXmlByCharId = new Map<string, { hand: 'left' | 'right'; xml: string }>();
  for (const placement of scene.characters) {
    const resolved = resolveCharacterPropInteraction(placement, sceneProps);
    if (!resolved) continue;
    if (resolved.kind === 'open_door') {
      openedDoorIds.add(resolved.propId);
    }
    if (resolved.attachToCharacterHand) {
      const prop = sceneProps.find((p) => p.id === resolved.propId);
      if (prop) {
        heldPropIds.add(prop.id);
        const xml = prop.assetUrl
          ? importImageLayer(`HeldProp_${prop.id}`, prop.assetUrl, clamp(prop.scale ?? 0.35, 0.15, 1.0), 0, -0.02)
          : rectLayer(`HeldProp_${prop.id}_${prop.kind}`, prop.tintHex ?? '#F59E0B', -0.08, 0.08, 0.08, -0.08);
        heldPropXmlByCharId.set(placement.characterId, { hand: resolved.hand, xml });
      }
    }
  }

  const shadowLayers: string[] = [];
  const characterLayers: string[] = [];
  for (const placement of scene.characters) {
    const design = charById.get(placement.characterId);
    const motion = motionsByCharId.get(placement.characterId);
    if (!design || !motion) continue;
    const compiled = compileCharacterRigLayerV2(
      placement,
      design,
      motion,
      endFrame,
      fps,
      scene.lipSyncCues ?? [],
      heldPropXmlByCharId.get(design.id),
    );
    shadowLayers.push(compiled.shadowXml);
    characterLayers.push(compiled.characterXml);
  }

  // Optional world props placed cleanly into their designated depth plane.
  const propBucket = { far: [] as string[], mid: [] as string[], actors: [] as string[], foreground: [] as string[] };
  for (const prop of sceneProps) {
    if (heldPropIds.has(prop.id) || prop.heldByCharacterId) continue;
    const plane = prop.plane ?? 'mid';
    const px = prop.positionX;
    const py = prop.positionY ?? groundY + 0.25;
    const ps = clamp(prop.scale ?? 1, 0.25, 3.0);
    let xml: string;
    if (prop.kind === 'door' && openedDoorIds.has(prop.id)) {
      const openFrame = Math.max(2, Math.min(endFrame, Math.round(endFrame * 0.42)));
      const closedXml = prop.assetUrl
        ? importImageLayer(`Prop_${prop.id}_Closed`, prop.assetUrl, ps, px, py)
        : rectLayer(`Prop_${prop.id}_Closed`, prop.tintHex ?? '#8B5E3C', px - 0.24 * ps, py + 0.48 * ps, px + 0.24 * ps, py - 0.48 * ps);
      const openXml = `${rectLayer(`Prop_${prop.id}_OpenOpening`, '#0F172A', px - 0.22 * ps, py + 0.46 * ps, px + 0.22 * ps, py - 0.46 * ps)}${rectLayer(`Prop_${prop.id}_OpenLeaf`, prop.tintHex ?? '#A16207', px + 0.12 * ps, py + 0.46 * ps, px + 0.26 * ps, py - 0.46 * ps)}`;
      xml = `<layer type="switch" active="true" version="0.1" desc="${xmlEscape(`DoorStateSwitch_${prop.id}`)}"><param name="layer_name"><animated type="string"><waypoint time="0f" before="constant" after="constant"><string>door_closed</string></waypoint><waypoint time="${openFrame}f" before="constant" after="constant"><string>door_open</string></waypoint></animated></param><param name="canvas"><canvas><layer type="group" active="true" version="0.1" desc="door_closed"><param name="canvas"><canvas>${closedXml}</canvas></param></layer><layer type="group" active="true" version="0.1" desc="door_open"><param name="canvas"><canvas>${openXml}</canvas></param></layer></canvas></param></layer>`;
    } else {
      xml = prop.assetUrl
        ? importImageLayer(`Prop_${prop.id}`, prop.assetUrl, ps, px, py)
        : rectLayer(`Prop_${prop.id}_${prop.kind}`, prop.tintHex ?? '#64748B', px - 0.2 * ps, py + 0.2 * ps, px + 0.2 * ps, py - 0.2 * ps);
    }
    propBucket[plane].push(xml);
  }

  const depths = resolveParallaxDepths(scene.environmentSpec?.parallaxDepths);
  const plane0 = buildParallaxPlaneXml('Plane_0_Sky', camSamples, depths.sky, env.skyXml, false, false);
  const plane1 = buildParallaxPlaneXml('Plane_1_FarBg', camSamples, depths.far, `${env.farXml}\n${propBucket.far.join('\n')}`, true, true);
  const plane2 = buildParallaxPlaneXml('Plane_2_MidBg', camSamples, depths.mid, `${env.midXml}\n${propBucket.mid.join('\n')}`, true, true);
  const plane3 = buildParallaxPlaneXml(
    'Plane_3_Actors',
    camSamples,
    depths.actors,
    `${env.actorGroundXml}\n${propBucket.actors.join('\n')}\n${shadowLayers.join('\n')}\n${characterLayers.join('\n')}`,
    true,
    true,
  );
  const plane4 = buildParallaxPlaneXml('Plane_4_Foreground', camSamples, depths.foreground, `${env.fgXml}\n${propBucket.foreground.join('\n')}`, true, true);

  const weatherXml = buildWeatherEffectsXml({
    weather: scene.environmentSpec?.weather,
    intensity: scene.environmentSpec?.weatherIntensity,
    endFrame,
    indoor: isIndoorScene(scene),
    fogHex: resolveLightingPreset(scene.timeOfDay).fogHex,
  });

  const safeTitle = xmlEscape(scene.title || scene.id);
  const safeDesc = xmlEscape(scene.actionSummary || scene.backgroundDescription || scene.title);

  return `<?xml version="1.0" encoding="UTF-8"?>
<canvas version="1.0" width="${width}" height="${height}" xres="2834.645752" yres="2834.645752"
        view-box="-4.0 2.25 4.0 -2.25" antialias="1" fps="${fps.toFixed(6)}"
        begin-time="0f" end-time="${endFrame}f" bgcolor="0.070000 0.086000 0.110000 1.000000">
  <name>${safeTitle}</name>
  <desc>${safeDesc}</desc>
  <layer type="group" active="true" version="0.1" desc="CameraRig_v2">
    <param name="canvas"><canvas>
      ${plane0}
      ${plane1}
      ${plane2}
      ${plane3}
      ${plane4}
      ${weatherXml}
      ${env.gradeXml}
    </canvas></param>
  </layer>
</canvas>
`;
}

/**
 * Compiles a structured Episode SceneSpec into a Synfig Studio (.sif) XML animation.
 * Preserves full backward compatibility with synfig-rig-v1 while enabling synfig-rig-v2
 * (2-bone IK motionSolver, 5-plane parallax, indoor/outdoor templates, 8-viseme switch)
 * whenever selected via scene/character/placement rigVersion or options.
 */
export function compileSceneToSynfigXml(
  scene: SceneSpec,
  characters: CharacterDesign[],
  options: CompileSceneOptions = {},
): string {
  const version = resolveRigCompilerVersion(scene, characters, options);
  if (version === RIG_COMPILER_VERSION_V2) {
    return compileSceneToSynfigXmlV2(scene, characters, options);
  }
  return compileSceneToSynfigXmlV1(scene, characters, options);
}
