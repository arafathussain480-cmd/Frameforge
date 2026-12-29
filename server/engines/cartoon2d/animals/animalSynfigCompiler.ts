import type {
  AnimalDesign,
  SceneAnimalPlacement,
  SceneSpec,
} from '../types.ts';
import { DEFAULT_GROUND_Y, clamp } from '../motionSolver.ts';
import { ANIMAL_SPECIES_CATALOG } from './animalSpeciesCatalog.ts';
import { solveAnimalMotion, type SolvedAnimalMotion } from './animalMotionSolver.ts';
import { resolveImportableAssetPath } from '../svgRasterizer.ts';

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
  const safe = /^[0-9a-fA-F]{6}$/.test(clean) ? clean : '64748B';
  return {
    r: (parseInt(safe.slice(0, 2), 16) / 255).toFixed(3),
    g: (parseInt(safe.slice(2, 4), 16) / 255).toFixed(3),
    b: (parseInt(safe.slice(4, 6), 16) / 255).toFixed(3),
  };
}

function animalShadowLayer(
  desc: string,
  motion: SolvedAnimalMotion,
  baseRadiusX: number,
  sampleStep: number,
): string {
  const offsetWaypoints: string[] = [];
  const scaleWaypoints: string[] = [];
  const alphaWaypoints: string[] = [];

  for (let i = 0; i < motion.frames.length; i += sampleStep) {
    const f = motion.frames[i];
    offsetWaypoints.push(
      `<waypoint time="${f.frame}f" before="linear" after="linear"><vector><x>${f.shadowWorld.x.toFixed(3)}</x><y>${f.shadowWorld.y.toFixed(3)}</y></vector></waypoint>`,
    );
    scaleWaypoints.push(
      `<waypoint time="${f.frame}f" before="linear" after="linear"><vector><x>${(baseRadiusX * f.shadowScaleX).toFixed(3)}</x><y>${(0.08 * f.shadowScaleX).toFixed(3)}</y></vector></waypoint>`,
    );
    alphaWaypoints.push(
      `<waypoint time="${f.frame}f" before="linear" after="linear"><real value="${f.shadowAlpha.toFixed(3)}"/></waypoint>`,
    );
  }
  const last = motion.frames[motion.frames.length - 1];
  if (last && (motion.frames.length - 1) % sampleStep !== 0) {
    offsetWaypoints.push(
      `<waypoint time="${last.frame}f" before="linear" after="linear"><vector><x>${last.shadowWorld.x.toFixed(3)}</x><y>${last.shadowWorld.y.toFixed(3)}</y></vector></waypoint>`,
    );
  }

  return `<layer type="group" active="true" version="0.1" desc="${xmlEscape(desc)}">
    <param name="amount"><animated type="real">${alphaWaypoints.join('')}</animated></param>
    <param name="transformation"><composite type="transformation">
      <offset><animated type="vector">${offsetWaypoints.join('')}</animated></offset>
      <angle><angle value="0.0"/></angle>
      <skew_angle><angle value="0.0"/></skew_angle>
      <scale><animated type="vector">${scaleWaypoints.join('')}</animated></scale>
    </composite></param>
    <param name="canvas"><canvas>
      <layer type="circle" active="true" version="0.2" desc="${xmlEscape(`${desc}_Ellipse`)}">
        <param name="color"><color><r>0.030</r><g>0.040</g><b>0.060</b><a>1.000</a></color></param>
        <param name="radius"><real value="0.450"/></param>
        <param name="origin"><vector><x>0.000</x><y>0.000</y></vector></param>
      </layer>
    </canvas></param>
  </layer>`;
}

function animatedPartGroup(
  desc: string,
  filename: string | undefined,
  fallbackHex: string,
  baseScale: number,
  angleWaypoints: string,
  pivotX = 0,
  pivotY = 0,
): string {
  const rgb = hexToRgb(fallbackHex);
  const resolvedFile = filename ? resolveImportableAssetPath(filename) : undefined;
  const content = resolvedFile
    ? `<layer type="import" active="true" version="0.1" desc="${xmlEscape(`${desc}_Img`)}"><param name="tl"><vector><x>-1.000</x><y>1.000</y></vector></param><param name="br"><vector><x>1.000</x><y>-1.000</y></vector></param><param name="c"><integer value="1"/></param><param name="filename"><string>${xmlEscape(resolvedFile)}</string></param><param name="time_offset"><time value="0s"/></param><param name="use_cairo"><bool value="false"/></param></layer>`
    : `<layer type="circle" active="true" version="0.2" desc="${xmlEscape(`${desc}_Shape`)}"><param name="color"><color><r>${rgb.r}</r><g>${rgb.g}</g><b>${rgb.b}</b><a>1.000</a></color></param><param name="radius"><real value="0.180"/></param><param name="origin"><vector><x>0.000</x><y>0.000</y></vector></param></layer>`;
  return `<layer type="group" active="true" version="0.1" desc="${xmlEscape(desc)}">
    <param name="transformation"><composite type="transformation">
      <offset><vector><x>${pivotX.toFixed(3)}</x><y>${pivotY.toFixed(3)}</y></vector></offset>
      <angle><animated type="angle">${angleWaypoints}</animated></angle>
      <skew_angle><angle value="0.0"/></skew_angle>
      <scale><vector><x>${baseScale.toFixed(3)}</x><y>${baseScale.toFixed(3)}</y></vector></scale>
    </composite></param>
    <param name="canvas"><canvas>${content}</canvas></param>
  </layer>`;
}

export interface CompiledAnimalLayerBundle {
  animalId: string;
  species: AnimalDesign['species'];
  plane: 'mid' | 'actors' | 'foreground';
  shadowXml: string;
  animalXml: string;
  motion: SolvedAnimalMotion;
}

/**
 * Compiles one animal placement into Synfig v2 XML layers with ground-pinned
 * contact shadow, animated root motion, facing flip, tail/ear/wing/limb articulation,
 * and reusable layered SVG asset references.
 */
export function compileAnimalLayerV2(input: {
  placement: SceneAnimalPlacement;
  design: AnimalDesign;
  durationSeconds: number;
  fps: number;
  groundY?: number;
  animalIndex?: number;
}): CompiledAnimalLayerBundle {
  const { placement, design, durationSeconds, fps, animalIndex = 0 } = input;
  const spec = ANIMAL_SPECIES_CATALOG[design.species];
  const motion = solveAnimalMotion({
    placement,
    design,
    durationSeconds,
    fps,
    groundY: input.groundY ?? DEFAULT_GROUND_Y,
    animalIndex,
  });

  const sampleStep = Math.max(1, Math.floor(fps / 6)); // ~6 keyframes/sec (smooth & compact XML)
  const scale = clamp(design.heightScale || spec.relativeHeightToHuman, 0.1, 2.0);
  const viewKey = placement.view ?? design.preferredView ?? 'profile';
  const packParts = design.rigAssetPack?.views?.[viewKey] ?? design.rigAssetPack?.views?.profile ?? {};

  const rootPosWp: string[] = [];
  const rootScaleWp: string[] = [];
  const rootAngleWp: string[] = [];
  const tailWp: string[] = [];
  const earWp: string[] = [];
  const wingWp: string[] = [];
  const headWp: string[] = [];
  const frontLegWp: string[] = [];
  const backLegWp: string[] = [];
  const blinkWp: string[] = [];

  for (let i = 0; i < motion.frames.length; i++) {
    const f = motion.frames[i];
    if (i % sampleStep !== 0 && i !== motion.frames.length - 1) continue;
    const dir = f.facing === 'right' ? 1 : -1;
    rootPosWp.push(
      `<waypoint time="${f.frame}f" before="linear" after="linear"><vector><x>${f.rootWorld.x.toFixed(3)}</x><y>${f.rootWorld.y.toFixed(3)}</y></vector></waypoint>`,
    );
    rootScaleWp.push(
      `<waypoint time="${f.frame}f" before="constant" after="constant"><vector><x>${(dir * scale).toFixed(3)}</x><y>${scale.toFixed(3)}</y></vector></waypoint>`,
    );
    rootAngleWp.push(
      `<waypoint time="${f.frame}f" before="linear" after="linear"><angle value="${(f.bodyPitchDeg + f.swimUndulationDeg).toFixed(2)}"/></waypoint>`,
    );
    tailWp.push(
      `<waypoint time="${f.frame}f" before="linear" after="linear"><angle value="${f.tailWagDeg.toFixed(2)}"/></waypoint>`,
    );
    earWp.push(
      `<waypoint time="${f.frame}f" before="linear" after="linear"><angle value="${f.earPerkDeg.toFixed(2)}"/></waypoint>`,
    );
    wingWp.push(
      `<waypoint time="${f.frame}f" before="linear" after="linear"><angle value="${f.wingFlapDeg.toFixed(2)}"/></waypoint>`,
    );
    headWp.push(
      `<waypoint time="${f.frame}f" before="linear" after="linear"><angle value="${(f.headTiltDeg + f.neckCounterPitchDeg).toFixed(2)}"/></waypoint>`,
    );
    frontLegWp.push(
      `<waypoint time="${f.frame}f" before="linear" after="linear"><angle value="${(f.frontLegIk?.upperAngleDeg ?? 0).toFixed(2)}"/></waypoint>`,
    );
    backLegWp.push(
      `<waypoint time="${f.frame}f" before="linear" after="linear"><angle value="${(f.backLegIk?.upperAngleDeg ?? 0).toFixed(2)}"/></waypoint>`,
    );
    blinkWp.push(
      `<waypoint time="${f.frame}f" before="linear" after="linear"><vector><x>1.000</x><y>${f.eyeOpenScaleY.toFixed(3)}</y></vector></waypoint>`,
    );
  }

  const eyeUrl = design.rigAssetPack?.expressions?.[placement.expression]?.eyes ?? packParts.eyes;
  const lidUrl = design.rigAssetPack?.expressions?.[placement.expression]?.eyelids ?? packParts.eyelids;
  const mouthUrl = design.rigAssetPack?.expressions?.[placement.expression]?.mouth ?? packParts.mouth;

  const layers: string[] = [];
  if (spec.anatomy.tailLengthRatio > 0) {
    layers.push(animatedPartGroup(`Animal_${design.id}_Tail`, packParts.tail, design.palette.markingHex, 0.85, tailWp.join('')));
  }
  if (spec.archetype === 'quadruped' || spec.archetype === 'biped_bird') {
    layers.push(animatedPartGroup(`Animal_${design.id}_BackLimbFar`, packParts.back_limb_far, design.palette.secondaryHex, 0.85, backLegWp.join('')));
    layers.push(animatedPartGroup(`Animal_${design.id}_FrontLimbFar`, packParts.front_limb_far, design.palette.secondaryHex, 0.85, frontLegWp.join('')));
  }
  if (spec.archetype === 'biped_bird' || spec.archetype === 'insect' || spec.archetype === 'aquatic') {
    layers.push(animatedPartGroup(`Animal_${design.id}_WingFar`, packParts.wing_far, design.palette.secondaryHex, 0.85, wingWp.join('')));
  }
  layers.push(animatedPartGroup(`Animal_${design.id}_Torso`, packParts.torso, design.palette.primaryHex, 0.85, `<waypoint time="0f" before="linear" after="linear"><angle value="0.0"/></waypoint>`));
  if (spec.archetype === 'quadruped' || spec.archetype === 'biped_bird') {
    layers.push(animatedPartGroup(`Animal_${design.id}_BackLimbNear`, packParts.back_limb_near, design.palette.primaryHex, 0.85, backLegWp.join('')));
    layers.push(animatedPartGroup(`Animal_${design.id}_FrontLimbNear`, packParts.front_limb_near, design.palette.primaryHex, 0.85, frontLegWp.join('')));
  }
  layers.push(animatedPartGroup(`Animal_${design.id}_Head`, packParts.neck_head, design.palette.primaryHex, 0.85, headWp.join('')));
  if (spec.anatomy.earShape !== 'none') {
    layers.push(animatedPartGroup(`Animal_${design.id}_Ears`, packParts.ear_feature, design.palette.markingHex, 0.85, earWp.join('')));
  }
  if (spec.archetype === 'biped_bird' || spec.archetype === 'insect' || spec.archetype === 'aquatic') {
    layers.push(animatedPartGroup(`Animal_${design.id}_WingNear`, packParts.wing_near, design.palette.primaryHex, 0.85, wingWp.join('')));
  }
  // Blink-scaled eyes + expression eyelids & mouth.
  layers.push(`<layer type="group" active="true" version="0.1" desc="${xmlEscape(`Animal_${design.id}_Eyes`)}">
    <param name="transformation"><composite type="transformation">
      <offset><vector><x>0.000</x><y>0.000</y></vector></offset>
      <angle><angle value="0.0"/></angle>
      <skew_angle><angle value="0.0"/></skew_angle>
      <scale><animated type="vector">${blinkWp.join('')}</animated></scale>
    </composite></param>
    <param name="canvas"><canvas>${eyeUrl ? `<layer type="import" active="true" version="0.1" desc="${xmlEscape(`Animal_${design.id}_Eyes_Img`)}"><param name="tl"><vector><x>-1.000</x><y>1.000</y></vector></param><param name="br"><vector><x>1.000</x><y>-1.000</y></vector></param><param name="c"><integer value="1"/></param><param name="filename"><string>${xmlEscape(resolveImportableAssetPath(eyeUrl))}</string></param><param name="time_offset"><time value="0s"/></param><param name="use_cairo"><bool value="false"/></param></layer>` : ''}</canvas></param>
  </layer>`);
  if (lidUrl) {
    layers.push(animatedPartGroup(`Animal_${design.id}_Eyelids`, lidUrl, design.palette.markingHex, 0.85, headWp.join('')));
  }
  if (mouthUrl) {
    layers.push(animatedPartGroup(`Animal_${design.id}_Mouth`, mouthUrl, design.palette.accentHex, 0.85, headWp.join('')));
  }

  const shadowXml = animalShadowLayer(`AnimalShadow_${design.id}`, motion, Math.max(0.28, scale * 0.65), sampleStep);
  const animalXml = `<layer type="group" active="true" version="0.1" desc="${xmlEscape(`AnimalRigV2_${design.id}_${design.species}`)}">
    <param name="transformation"><composite type="transformation">
      <offset><animated type="vector">${rootPosWp.join('')}</animated></offset>
      <angle><animated type="angle">${rootAngleWp.join('')}</animated></angle>
      <skew_angle><angle value="0.0"/></skew_angle>
      <scale><animated type="vector">${rootScaleWp.join('')}</animated></scale>
    </composite></param>
    <param name="canvas"><canvas>
      ${layers.join('\n')}
    </canvas></param>
  </layer>`;

  return {
    animalId: design.id,
    species: design.species,
    plane: placement.plane ?? (spec.archetype === 'insect' ? 'foreground' : 'actors'),
    shadowXml,
    animalXml,
    motion,
  };
}

/**
 * Compiles all animals present in a SceneSpec into Synfig v2 shadow + actor layers.
 * Returns empty arrays for human-only scenes (zero overhead & zero XML drift).
 */
export function compileSceneAnimalsForSynfigV2(
  scene: SceneSpec,
  animals: AnimalDesign[] | undefined,
  options: { fps: number; groundY: number },
): {
  shadowLayers: string[];
  midLayers: string[];
  actorLayers: string[];
  foregroundLayers: string[];
  motions: SolvedAnimalMotion[];
} {
  const placements = scene.animals ?? [];
  if (placements.length === 0 || !animals || animals.length === 0) {
    return { shadowLayers: [], midLayers: [], actorLayers: [], foregroundLayers: [], motions: [] };
  }
  const byId = new Map(animals.map((a) => [a.id, a]));
  const shadowLayers: string[] = [];
  const midLayers: string[] = [];
  const actorLayers: string[] = [];
  const foregroundLayers: string[] = [];
  const motions: SolvedAnimalMotion[] = [];

  placements.forEach((placement, idx) => {
    const design = byId.get(placement.animalId);
    if (!design) return;
    const compiled = compileAnimalLayerV2({
      placement,
      design,
      durationSeconds: scene.durationSeconds,
      fps: options.fps,
      groundY: options.groundY,
      animalIndex: idx,
    });
    shadowLayers.push(compiled.shadowXml);
    if (compiled.plane === 'mid') midLayers.push(compiled.animalXml);
    else if (compiled.plane === 'foreground') foregroundLayers.push(compiled.animalXml);
    else actorLayers.push(compiled.animalXml);
    motions.push(compiled.motion);
  });

  return { shadowLayers, midLayers, actorLayers, foregroundLayers, motions };
}
