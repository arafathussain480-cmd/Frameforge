import type {
  AnimalAction,
  AnimalActionBeat,
  AnimalDesign,
  AnimalExpression,
  CharacterViewAngle,
  SceneAnimalPlacement,
} from '../types.ts';
import {
  DEFAULT_GROUND_Y,
  clamp,
  smoothstep,
  solveTwoBoneIk,
  type TwoBoneIkResult,
  type Vec2,
} from '../motionSolver.ts';
import {
  ANIMAL_SPECIES_CATALOG,
  normalizeSpeciesAction,
} from './animalSpeciesCatalog.ts';

export interface AnimalFramePose {
  frame: number;
  timeSeconds: number;
  rootWorld: Vec2;
  velocityX: number;
  velocityY: number;
  facing: 'left' | 'right';
  view: CharacterViewAngle;
  action: AnimalAction;
  expression: AnimalExpression;
  /** Ground-pinned contact shadow (scales down & softens during flight or jumps). */
  shadowWorld: Vec2;
  shadowScaleX: number;
  shadowAlpha: number;
  /** Secondary body/limb animation channels (degrees). */
  bodyPitchDeg: number;
  bodyBobY: number;
  headTiltDeg: number;
  tailWagDeg: number;
  earPerkDeg: number;
  wingFlapDeg: number;
  swimUndulationDeg: number;
  eyeOpenScaleY: number;
  /** Leg swing/IK targets (quadrupeds & biped birds). */
  frontLegIk: TwoBoneIkResult | null;
  backLegIk: TwoBoneIkResult | null;
  frontFootWorldY: number;
  backFootWorldY: number;
  grounded: boolean;
  /** Zero foot-sliding telemetry: horizontal velocity during planted idle/stop frames. */
  isStationary: boolean;
  /** Phase H species-differentiated gait biomechanics. */
  gaitPattern: AnimalGaitPattern;
  neckCounterPitchDeg: number;
  spineFlexDeg: number;
  weightShiftY: number;
}

export type AnimalGaitPattern =
  | 'lateral_4beat'
  | 'diagonal_trot'
  | 'gallop_bound'
  | 'stalk_crouch'
  | 'biped_bird'
  | 'wing_flight'
  | 'aquatic_s_curve'
  | 'insect_flutter';

export interface SolvedAnimalMotion {
  animalId: string;
  species: AnimalDesign['species'];
  archetype: string;
  fps: number;
  endFrame: number;
  frames: AnimalFramePose[];
  normalizedActions: Array<{ from: AnimalAction; to: AnimalAction; reason: string }>;
  safetyWarnings: string[];
}

function activeBeatAtTime(
  beats: AnimalActionBeat[],
  timeSeconds: number,
): AnimalActionBeat | null {
  for (let i = beats.length - 1; i >= 0; i--) {
    const b = beats[i];
    if (timeSeconds >= b.startOffsetSeconds && timeSeconds <= b.startOffsetSeconds + b.durationSeconds) {
      return b;
    }
  }
  return null;
}

/**
 * Computes deterministic, species-safe animal animation frames using existing
 * `solveTwoBoneIk` and `smoothstep` helpers from `motionSolver.ts`.
 * Enforces natural acceleration/deceleration, zero foot sliding, and species-specific
 * limb/wing/tail/fin articulation.
 */
export function solveAnimalMotion(input: {
  placement: SceneAnimalPlacement;
  design: AnimalDesign;
  durationSeconds: number;
  fps: number;
  groundY?: number;
  animalIndex?: number;
}): SolvedAnimalMotion {
  const { placement, design, durationSeconds, animalIndex = 0 } = input;
  const fps = Math.max(12, Math.round(input.fps || 24));
  const endFrame = Math.max(12, Math.round(durationSeconds * fps) - 1);
  const groundY = Number.isFinite(input.groundY) ? (input.groundY as number) : DEFAULT_GROUND_Y;
  const spec = ANIMAL_SPECIES_CATALOG[design.species];
  const scale = clamp(design.heightScale || spec.relativeHeightToHuman, 0.08, 2.0);
  const legLenUpper = spec.archetype === 'aquatic' || spec.archetype === 'insect' ? 0 : 0.24 * scale * (spec.anatomy.limbLengthRatio || 0.5);
  const legLenLower = legLenUpper * 0.96;
  const restingBodyOffsetY = spec.archetype === 'quadruped'
    ? 0.34 * scale + (legLenUpper + legLenLower) * 0.65
    : spec.archetype === 'biped_bird'
      ? 0.28 * scale + (legLenUpper + legLenLower) * 0.58
      : 0.2 * scale;

  const normalizedActions: Array<{ from: AnimalAction; to: AnimalAction; reason: string }> = [];
  const safetyWarnings: string[] = [];

  const normBase = normalizeSpeciesAction(design.species, placement.action);
  if (normBase.adjusted && normBase.reason) {
    normalizedActions.push({ from: placement.action, to: normBase.action, reason: normBase.reason });
    safetyWarnings.push(normBase.reason);
  }

  const beats: AnimalActionBeat[] = (placement.beats ?? []).map((b) => {
    const n = normalizeSpeciesAction(design.species, b.action);
    if (n.adjusted && n.reason) {
      normalizedActions.push({ from: b.action, to: n.action, reason: n.reason });
      safetyWarnings.push(n.reason);
      return { ...b, action: n.action, normalizedFromAction: b.action };
    }
    return b;
  });

  // Fallback implicit motion segment when no explicit beats exist.
  const effectiveBeats: AnimalActionBeat[] =
    beats.length > 0
      ? beats
      : [
          {
            startOffsetSeconds: 0,
            durationSeconds,
            action: normBase.action,
            targetX: placement.endPositionX ?? placement.positionX,
            targetY: placement.endPositionYOffset ?? placement.positionYOffset ?? spec.defaultElevationOffset,
            targetFacing: placement.facing,
            targetView: placement.view ?? design.preferredView ?? 'profile',
            expression: placement.expression,
          },
        ];

  const baseElevation = placement.positionYOffset ?? spec.defaultElevationOffset;
  let curX = placement.positionX;
  let curElev = baseElevation;
  let curFacing: 'left' | 'right' = placement.facing;
  const phaseSeed = (animalIndex + 1) * 1.37;

  // Precompute beat segment start coordinates for smooth, deterministic interpolation without jumps.
  const segStarts: Array<{ beat: AnimalActionBeat; startX: number; startElev: number; endX: number; endElev: number }> = [];
  const sorted = [...effectiveBeats].sort((a, b) => a.startOffsetSeconds - b.startOffsetSeconds);
  for (const beat of sorted) {
    const endX = beat.targetX !== undefined ? clamp(beat.targetX, -3.6, 3.6) : curX;
    const endElev = beat.targetY !== undefined ? beat.targetY : curElev;
    segStarts.push({ beat, startX: curX, startElev: curElev, endX, endElev });
    curX = endX;
    curElev = endElev;
  }

  const frames: AnimalFramePose[] = [];
  let prevX = placement.positionX;
  let prevElev = baseElevation;

  for (let frame = 0; frame <= endFrame; frame++) {
    const timeSeconds = frame / fps;
    const activeBeat = activeBeatAtTime(sorted, timeSeconds);
    const seg = segStarts.find((s) => s.beat === activeBeat);
    const action = activeBeat?.action ?? normBase.action;
    const expression = activeBeat?.expression ?? placement.expression;
    const view = activeBeat?.targetView ?? placement.view ?? design.preferredView ?? 'profile';

    let x = prevX;
    let elev = prevElev;
    if (seg) {
      const localT = clamp((timeSeconds - seg.beat.startOffsetSeconds) / Math.max(0.05, seg.beat.durationSeconds), 0, 1);
      // Natural acceleration/deceleration curve via smoothstep.
      const eased = smoothstep(localT);
      x = seg.startX + (seg.endX - seg.startX) * eased;
      elev = seg.startElev + (seg.endElev - seg.startElev) * eased;

      // Species-appropriate arc during jump, hop, pounce, fly, or land.
      if (action === 'jump' || action === 'hop' || action === 'pounce') {
        const jumpPeak = Math.min(spec.maxJumpHeight, action === 'hop' ? 0.22 : spec.maxJumpHeight);
        elev = Math.max(0, elev + Math.sin(localT * Math.PI) * jumpPeak);
      } else if (action === 'land') {
        // Gentle decelerating flare descent onto perch/ground.
        const flare = Math.sin(localT * Math.PI) * 0.08;
        elev = seg.startElev + (seg.endElev - seg.startElev) * smoothstep(localT) + flare;
      } else if (action === 'fly') {
        elev += Math.sin(timeSeconds * (spec.archetype === 'insect' ? 8.5 : 3.2) + phaseSeed) * 0.06;
      }

      if (seg.beat.targetFacing) {
        curFacing = seg.beat.targetFacing;
      } else if (Math.abs(seg.endX - seg.startX) > 0.04) {
        curFacing = seg.endX > seg.startX ? 'right' : 'left';
      }
    } else if (sorted.length > 0 && timeSeconds > sorted[sorted.length - 1].startOffsetSeconds + sorted[sorted.length - 1].durationSeconds) {
      const last = segStarts[segStarts.length - 1];
      x = last.endX;
      elev = last.endElev;
    }

    const dt = 1 / fps;
    const velocityX = frame === 0 ? 0 : (x - prevX) / dt;
    const velocityY = frame === 0 ? 0 : (elev - prevElev) / dt;
    prevX = x;
    prevElev = elev;

    const speed = Math.hypot(velocityX, velocityY);
    const isMoving = speed > 0.03;
    const isAirborne = elev > 0.08 && (spec.archetype === 'biped_bird' || spec.archetype === 'insect' || action === 'jump' || action === 'pounce' || action === 'hop');
    const grounded = !isAirborne && spec.archetype !== 'aquatic' && spec.archetype !== 'insect';
    const isStationary = !isMoving && (action === 'idle' || action === 'stand' || action === 'stop' || action === 'sit' || action === 'lie_down' || action === 'sleep' || action === 'perch');

    // Phase H: Select genuinely species-differentiated gait pattern (never one generic walk).
    const isHeavy = spec.species === 'cow' || spec.species === 'elephant' || spec.species === 'bear';
    const isStalker = spec.species === 'tiger' || spec.species === 'lion' || spec.species === 'fox' || spec.species === 'cat';
    const gaitPattern: AnimalGaitPattern =
      spec.archetype === 'aquatic'
        ? 'aquatic_s_curve'
        : spec.archetype === 'insect'
          ? 'insect_flutter'
          : action === 'fly' || action === 'land'
            ? 'wing_flight'
            : spec.archetype === 'biped_bird'
              ? 'biped_bird'
              : (action === 'run' || action === 'flee' || action === 'pounce')
                ? 'gallop_bound'
                : isStalker && (expression === 'alert' || expression === 'aggressive' || action === 'approach')
                  ? 'stalk_crouch'
                  : isHeavy
                    ? 'lateral_4beat'
                    : 'diagonal_trot';

    // Species-specific stride / wing / swim / secondary motion frequencies.
    const strideFreq =
      gaitPattern === 'gallop_bound'
        ? 3.8 + spec.runSpeed * 0.68
        : gaitPattern === 'lateral_4beat'
          ? 1.45 + spec.walkSpeed * 0.6
          : gaitPattern === 'stalk_crouch'
            ? 1.7 + spec.walkSpeed * 0.55
            : 2.2 + spec.walkSpeed * 0.72;
    const stridePhase = timeSeconds * Math.PI * 2 * strideFreq + phaseSeed;
    const breath = Math.sin(timeSeconds * 1.9 + phaseSeed);

    let bodyBobY = breath * 0.012 * scale;
    let bodyPitchDeg = 0;
    let headTiltDeg = Math.sin(timeSeconds * 1.1 + phaseSeed) * 2.5;
    let neckCounterPitchDeg = -bodyPitchDeg * 0.6;
    let spineFlexDeg = 0;
    let weightShiftY = 0;
    let tailWagDeg = Math.sin(timeSeconds * 2.6 + phaseSeed) * 8;
    let earPerkDeg = Math.sin(timeSeconds * 1.8 + phaseSeed) * 4;
    let wingFlapDeg = 0;
    let swimUndulationDeg = 0;

    // Quadruped limb phase offset by gait pattern.
    let backLegPhaseOffset = Math.PI; // default diagonal trot
    if (gaitPattern === 'lateral_4beat') backLegPhaseOffset = Math.PI * 0.5;
    else if (gaitPattern === 'gallop_bound') backLegPhaseOffset = Math.PI * 0.85;
    else if (gaitPattern === 'stalk_crouch') backLegPhaseOffset = Math.PI * 0.65;

    if (action === 'sit') {
      bodyBobY = -0.1 * scale;
      bodyPitchDeg = -14;
      neckCounterPitchDeg = 10;
    } else if (action === 'lie_down' || action === 'sleep') {
      bodyBobY = -0.22 * scale;
      headTiltDeg = action === 'sleep' ? -12 + breath * 1.8 : -4;
      tailWagDeg = breath * 3;
    } else if (action === 'graze' || action === 'eat' || action === 'drink') {
      headTiltDeg = -28 + Math.sin(timeSeconds * 4.5 + phaseSeed) * 7;
      neckCounterPitchDeg = -22 + Math.sin(timeSeconds * 2.2 + phaseSeed) * 4;
      bodyPitchDeg = 6;
      tailWagDeg = Math.sin(timeSeconds * 3.1 + phaseSeed) * 14;
    } else if (action === 'react' && !isMoving) {
      headTiltDeg = 8;
      earPerkDeg = 18;
      tailWagDeg = spec.species === 'dog' ? Math.sin(timeSeconds * 10) * 26 : 10;
    } else if (action === 'fly') {
      // Asymmetric wingbeat: brisk powerful downstroke (0..0.42), softer recovery upstroke (0.42..1.0).
      const flapHz = spec.archetype === 'insect' ? 22 : spec.species === 'eagle' ? 2.6 : 5.8;
      const u = ((timeSeconds * flapHz + phaseSeed) % 1 + 1) % 1;
      const amp = spec.archetype === 'insect' ? 42 : 52;
      wingFlapDeg = u < 0.42 ? Math.cos((u / 0.42) * Math.PI) * amp : -Math.cos(((u - 0.42) / 0.58) * Math.PI) * amp;
      bodyPitchDeg = clamp(velocityY * 14 + (u < 0.42 ? 2.5 : -2.0), -22, 22);
      bodyBobY += (u < 0.42 ? 0.03 : -0.02) * scale;
      neckCounterPitchDeg = -bodyPitchDeg * 0.72;
    } else if (action === 'land') {
      wingFlapDeg = Math.sin(timeSeconds * 18 + phaseSeed) * 32;
      bodyPitchDeg = 18;
      tailWagDeg = -22; // Tail rudder flares downward to brake
      neckCounterPitchDeg = -12;
    } else if (action === 'swim' || action === 'dive') {
      const swimHz = action === 'dive' ? 3.8 : 2.5;
      swimUndulationDeg = Math.sin(timeSeconds * Math.PI * 2 * swimHz + phaseSeed) * 14;
      // Head-to-tail S-curve lag for realistic aquatic propulsion.
      tailWagDeg = Math.sin(timeSeconds * Math.PI * 2 * swimHz - 1.15 + phaseSeed) * 26;
      spineFlexDeg = Math.sin(timeSeconds * Math.PI * 2 * swimHz - 0.55 + phaseSeed) * 10;
      bodyPitchDeg = clamp(velocityY * 22, -28, 28);
      neckCounterPitchDeg = -swimUndulationDeg * 0.45;
    } else if (isMoving && spec.archetype === 'quadruped') {
      if (gaitPattern === 'stalk_crouch') {
        // Lowered stealth shoulders, stabilized head, sinuous spine & balancing tail.
        bodyBobY = -0.08 * scale + Math.abs(Math.sin(stridePhase)) * 0.012 * scale;
        weightShiftY = -0.06 * scale;
        bodyPitchDeg = 4.5 + Math.sin(stridePhase) * 1.5;
        neckCounterPitchDeg = -bodyPitchDeg * 0.9;
        headTiltDeg = -2.0; // Head stays level locked on prey
        spineFlexDeg = Math.sin(stridePhase) * 4.5;
        tailWagDeg = Math.sin(stridePhase * 0.8) * 12;
      } else if (gaitPattern === 'gallop_bound') {
        bodyBobY = Math.abs(Math.sin(stridePhase)) * 0.065 * scale;
        spineFlexDeg = Math.sin(stridePhase) * 11.5;
        bodyPitchDeg = Math.cos(stridePhase) * 8.5;
        neckCounterPitchDeg = -bodyPitchDeg * 0.65;
        tailWagDeg = Math.sin(stridePhase + 0.5) * 20;
      } else if (gaitPattern === 'lateral_4beat') {
        weightShiftY = -Math.abs(Math.cos(stridePhase)) * 0.018 * scale;
        bodyBobY = Math.abs(Math.sin(stridePhase)) * 0.02 * scale;
        bodyPitchDeg = Math.sin(stridePhase) * 2.4;
        neckCounterPitchDeg = -bodyPitchDeg * 0.55 + Math.sin(stridePhase - 0.5) * 2.0;
        tailWagDeg = Math.sin(timeSeconds * 2.4 + phaseSeed) * 14;
      } else {
        // Diagonal trot
        bodyBobY = Math.abs(Math.sin(stridePhase)) * 0.03 * scale;
        bodyPitchDeg = Math.sin(stridePhase) * 3.2;
        neckCounterPitchDeg = -bodyPitchDeg * 0.6;
        spineFlexDeg = Math.sin(stridePhase) * 3.0;
        tailWagDeg = Math.sin(stridePhase + 0.6) * 16;
      }
    }

    // Overlay expressive ear/tail cues cleanly without overriding species gait biomechanics.
    if (expression === 'alert') {
      earPerkDeg = Math.max(earPerkDeg, 16);
    } else if (expression === 'happy') {
      tailWagDeg = Math.sin(timeSeconds * (spec.species === 'dog' ? 11.5 : 5.2)) * 28;
      if (!isMoving) bodyBobY += Math.abs(Math.sin(timeSeconds * 4.2)) * 0.025 * scale;
    } else if (expression === 'afraid') {
      earPerkDeg = -18;
      tailWagDeg = action === 'land' ? tailWagDeg : -16;
      if (!isMoving) bodyBobY -= 0.04 * scale;
    }

    // Two-bone IK legs (grounded quadrupeds & biped birds). Zero sliding when stationary.
    let frontLegIk: TwoBoneIkResult | null = null;
    let backLegIk: TwoBoneIkResult | null = null;
    let frontFootWorldY = groundY + Math.max(0, elev);
    let backFootWorldY = groundY + Math.max(0, elev);

    const rootY = groundY + elev + restingBodyOffsetY + bodyBobY;
    if (legLenUpper > 0.01) {
      const swingAmp = isMoving && grounded
        ? Math.min(0.18 * scale, (gaitPattern === 'gallop_bound' ? 0.17 : gaitPattern === 'lateral_4beat' ? 0.095 : 0.12) * scale)
        : 0;
      const liftAmp = isMoving && grounded ? (gaitPattern === 'stalk_crouch' ? 0.048 : 0.082) * scale : 0;
      const fTargetLocal: Vec2 = {
        x: Math.sin(stridePhase) * swingAmp,
        y: -(legLenUpper + legLenLower) * 0.88 + Math.max(0, Math.cos(stridePhase)) * liftAmp,
      };
      const bTargetLocal: Vec2 = {
        x: Math.sin(stridePhase + backLegPhaseOffset) * swingAmp,
        y: -(legLenUpper + legLenLower) * 0.88 + Math.max(0, Math.cos(stridePhase + backLegPhaseOffset)) * liftAmp,
      };
      frontLegIk = solveTwoBoneIk({ x: 0, y: 0 }, fTargetLocal, legLenUpper, legLenLower, spec.anatomy.kneeBendDir);
      backLegIk = solveTwoBoneIk({ x: 0, y: 0 }, bTargetLocal, legLenUpper, legLenLower, spec.anatomy.kneeBendDir);

      // Pin foot Y strictly >= groundY when grounded (no sinking into ground!).
      frontFootWorldY = Math.max(groundY, groundY + elev + Math.max(0, Math.cos(stridePhase)) * liftAmp);
      backFootWorldY = Math.max(groundY, groundY + elev + Math.max(0, Math.cos(stridePhase + backLegPhaseOffset)) * liftAmp);
    }

    // Periodic natural blink cycle (~ every 3.8s, staggered per animal).
    const blinkCycle = (timeSeconds + phaseSeed) % 3.8;
    const eyeOpenScaleY =
      action === 'sleep' || expression === 'sleeping'
        ? 0.08
        : blinkCycle > 3.64
          ? 0.12
          : 1.0;

    // Ground-pinned contact shadow softens & shrinks as animal flies/jumps higher.
    const shadowHeight = Math.max(0, elev);
    const shadowScaleX = clamp(1.0 - shadowHeight * 0.28, 0.32, 1.05);
    const shadowAlpha = clamp((spec.archetype === 'aquatic' ? 0.16 : 0.34) * (1 - shadowHeight * 0.32), 0.08, 0.36);

    frames.push({
      frame,
      timeSeconds,
      rootWorld: { x, y: rootY },
      velocityX,
      velocityY,
      facing: curFacing,
      view,
      action,
      expression,
      shadowWorld: { x, y: groundY },
      shadowScaleX,
      shadowAlpha,
      bodyPitchDeg,
      bodyBobY,
      headTiltDeg,
      tailWagDeg,
      earPerkDeg,
      wingFlapDeg,
      swimUndulationDeg,
      eyeOpenScaleY,
      frontLegIk,
      backLegIk,
      frontFootWorldY,
      backFootWorldY,
      grounded,
      isStationary,
      gaitPattern,
      neckCounterPitchDeg,
      spineFlexDeg,
      weightShiftY,
    });
  }

  return {
    animalId: design.id,
    species: design.species,
    archetype: spec.archetype,
    fps,
    endFrame,
    frames,
    normalizedActions,
    safetyWarnings,
  };
}
