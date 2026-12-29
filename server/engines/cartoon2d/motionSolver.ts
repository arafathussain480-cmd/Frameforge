import type {
  CharacterAction,
  CharacterActionBeat,
  CharacterDesign,
  CharacterExpression,
  CharacterViewAngle,
  GazeTarget,
  LocomotionGait,
  SceneCharacterPlacement,
  WalkStyle,
} from './types.ts';

export type FootGaitPhase =
  | 'stance_heel_strike'
  | 'stance_mid_plant'
  | 'stance_toe_off'
  | 'swing'
  | 'airborne'
  | 'planted_idle';

export interface WalkStyleModifiers {
  strideMultiplier: number;
  stepLiftMultiplier: number;
  bobMultiplier: number;
  armSwingMultiplier: number;
  forwardLeanDeg: number;
  headStabilizeFactor: number;
}

export function resolveWalkStyleModifiers(
  style: WalkStyle | undefined,
  expression: CharacterExpression,
  heightScale: number,
): WalkStyleModifiers {
  const effective: WalkStyle =
    style ??
    (heightScale < 0.84
      ? 'child_energetic'
      : expression === 'sad'
        ? 'tired'
        : expression === 'afraid'
          ? 'stealth'
          : expression === 'excited' || expression === 'angry'
            ? 'hurried'
            : expression === 'happy'
              ? 'confident'
              : 'normal');
  switch (effective) {
    case 'child_energetic':
      return { strideMultiplier: 1.04, stepLiftMultiplier: 1.24, bobMultiplier: 1.32, armSwingMultiplier: 1.22, forwardLeanDeg: 1.8, headStabilizeFactor: 0.7 };
    case 'elder_cautious':
      return { strideMultiplier: 0.78, stepLiftMultiplier: 0.72, bobMultiplier: 0.65, armSwingMultiplier: 0.62, forwardLeanDeg: 3.4, headStabilizeFactor: 0.86 };
    case 'confident':
      return { strideMultiplier: 1.08, stepLiftMultiplier: 1.08, bobMultiplier: 1.06, armSwingMultiplier: 1.15, forwardLeanDeg: -0.6, headStabilizeFactor: 0.84 };
    case 'tired':
      return { strideMultiplier: 0.84, stepLiftMultiplier: 0.68, bobMultiplier: 0.78, armSwingMultiplier: 0.58, forwardLeanDeg: 4.2, headStabilizeFactor: 0.62 };
    case 'stealth':
      return { strideMultiplier: 0.82, stepLiftMultiplier: 0.9, bobMultiplier: 0.48, armSwingMultiplier: 0.5, forwardLeanDeg: 5.2, headStabilizeFactor: 0.94 };
    case 'hurried':
      return { strideMultiplier: 1.12, stepLiftMultiplier: 1.18, bobMultiplier: 1.2, armSwingMultiplier: 1.28, forwardLeanDeg: 4.0, headStabilizeFactor: 0.76 };
    case 'normal':
    default:
      return { strideMultiplier: 1.0, stepLiftMultiplier: 1.0, bobMultiplier: 1.0, armSwingMultiplier: 1.0, forwardLeanDeg: 0, headStabilizeFactor: 0.8 };
  }
}

export interface Vec2 {
  x: number;
  y: number;
}

export interface TwoBoneIkResult {
  root: Vec2;
  mid: Vec2;
  end: Vec2;
  /** World-space upper bone rotation in degrees CCW from straight-down (0, -1). */
  upperAngleDeg: number;
  /** Joint-local lower bone rotation in degrees CCW relative to the upper bone. */
  lowerAngleDeg: number;
  /** World-space lower bone rotation in degrees CCW from straight-down (0, -1). */
  lowerWorldAngleDeg: number;
  reachDistance: number;
  clamped: boolean;
}

export interface RigDimensions {
  hipOffsetX: number;
  hipOffsetY: number;
  shoulderOffsetX: number;
  shoulderOffsetY: number;
  upperArmLength: number;
  lowerArmLength: number;
  upperLegLength: number;
  lowerLegLength: number;
  footLength: number;
  footHeight: number;
  headOffsetY: number;
  shadowRadiusX: number;
  shadowRadiusY: number;
}

export const DEFAULT_GROUND_Y = -1.2;
export const VELOCITY_STOP_EPS = 0.02;

export const DEFAULT_RIG_DIMENSIONS: Readonly<RigDimensions> = {
  hipOffsetX: 0.13,
  hipOffsetY: -0.28,
  shoulderOffsetX: 0.30,
  shoulderOffsetY: 0.25,
  upperArmLength: 0.27,
  lowerArmLength: 0.25,
  upperLegLength: 0.34,
  lowerLegLength: 0.34,
  footLength: 0.18,
  footHeight: 0.065,
  headOffsetY: 0.62,
  shadowRadiusX: 0.48,
  shadowRadiusY: 0.11,
};

export interface CharacterFramePose {
  frame: number;
  timeSeconds: number;
  /** World-space torso root origin (used for character rig transform). */
  rootWorld: Vec2;
  /** Horizontal world velocity in world units/second. */
  velocityX: number;
  facing: 'left' | 'right';
  dir: 1 | -1;
  hScale: number;
  bScale: number;
  gait: LocomotionGait;
  action: CharacterAction | LocomotionGait | 'turn' | 'sit' | 'react' | 'interact';
  expression: CharacterExpression;
  /** Smooth 0..1 locomotion activity (0 when stopped). */
  locomotionWeight: number;
  isGroundedLeft: boolean;
  isGroundedRight: boolean;
  /** World-space foot target positions (ankle/sole contact reference). */
  leftFootWorld: Vec2;
  rightFootWorld: Vec2;
  leftFootAngleDeg: number;
  rightFootAngleDeg: number;
  /** Ground-pinned contact shadow (independent of vertical bounce/jump). */
  shadowWorld: Vec2;
  shadowScaleX: number;
  shadowScaleY: number;
  shadowAlpha: number;
  /** Local-space articulated 2-bone IK limbs (facing-right local frame). */
  leftLegIk: TwoBoneIkResult;
  rightLegIk: TwoBoneIkResult;
  leftArmIk: TwoBoneIkResult;
  rightArmIk: TwoBoneIkResult;
  /** Secondary motion & breathing channels. */
  torsoOffsetY: number;
  torsoTiltDeg: number;
  pelvisShiftX: number;
  squashScaleX: number;
  squashScaleY: number;
  headTiltDeg: number;
  hairSwayDeg: number;
  hairSwayTipDeg: number;
  garmentSwayDeg: number;
  garmentSwayTipDeg: number;
  activeView: CharacterViewAngle;
  /** Pupil offset inside eye bounds (clamped). */
  gazeOffset: Vec2;
  /** 1.0 = open, 0.08 = closed blink. */
  eyeOpenScaleY: number;
  /** Optional Phase H natural biomechanics telemetry & secondary rotation channels. */
  leftGaitPhase?: FootGaitPhase;
  rightGaitPhase?: FootGaitPhase;
  pelvisRollDeg?: number;
  spineTwistDeg?: number;
  shoulderTiltDeg?: number;
  headStabilizedY?: number;
  walkStyleApplied?: WalkStyle;
}

export interface SolvedCharacterMotion {
  characterId: string;
  fps: number;
  endFrame: number;
  groundY: number;
  frames: CharacterFramePose[];
}

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(t: number): number {
  const u = clamp(t, 0, 1);
  return u * u * (3 - 2 * u);
}

/**
 * Synfig CCW rotation convention from straight-down rest vector (0, -1):
 *   x =  L * sin(theta)
 *   y = -L * cos(theta)
 * Inverse:
 *   theta = atan2(dx, -dy)
 */
export function vectorToDownAngleDeg(dx: number, dy: number): number {
  return (Math.atan2(dx, -dy) * 180) / Math.PI;
}

/** Forward kinematics helper matching Synfig CCW rotation from straight-down (0, -1). */
export function forwardKinematicsFromDown(
  root: Vec2,
  len1: number,
  upperAngleDeg: number,
  len2: number,
  lowerLocalAngleDeg: number,
): { mid: Vec2; end: Vec2 } {
  const a1 = (upperAngleDeg * Math.PI) / 180;
  const a2 = ((upperAngleDeg + lowerLocalAngleDeg) * Math.PI) / 180;
  const mid: Vec2 = {
    x: root.x + len1 * Math.sin(a1),
    y: root.y - len1 * Math.cos(a1),
  };
  const end: Vec2 = {
    x: mid.x + len2 * Math.sin(a2),
    y: mid.y - len2 * Math.cos(a2),
  };
  return { mid, end };
}

/**
 * Deterministic analytical two-bone IK solver in 2D (Y-up coordinate system).
 * Returns world joint positions and Synfig-compatible joint angles relative to (0, -1).
 */
export function solveTwoBoneIk(
  root: Vec2,
  target: Vec2,
  len1Raw: number,
  len2Raw: number,
  bendDirection: 1 | -1 = 1,
): TwoBoneIkResult {
  const len1 = Math.max(0.01, len1Raw);
  const len2 = Math.max(0.01, len2Raw);
  const dx = target.x - root.x;
  const dy = target.y - root.y;
  const rawDist = Math.hypot(dx, dy);

  const minReach = Math.max(0.005, Math.abs(len1 - len2) + 0.005);
  const maxReach = (len1 + len2) * 0.999;
  const clamped = rawDist < minReach || rawDist > maxReach || !Number.isFinite(rawDist);
  const d = clamp(Number.isFinite(rawDist) ? rawDist : len1, minReach, maxReach);

  // Base direction angle from root toward target (avoid 0/0 when coincident).
  const dirAngle = rawDist > 1e-6 ? Math.atan2(dx, -dy) : 0;

  // Law of cosines for interior shoulder/hip angle alpha.
  const cosAlpha = clamp((len1 * len1 + d * d - len2 * len2) / (2 * len1 * d), -1, 1);
  const alpha = Math.acos(cosAlpha);

  // Bend direction: +1 bends joint forward/CCW (knees bend forward in facing-right frame).
  const upperRad = dirAngle + bendDirection * alpha;
  const mid: Vec2 = {
    x: root.x + len1 * Math.sin(upperRad),
    y: root.y - len1 * Math.cos(upperRad),
  };

  // Clamped end point along target ray.
  const endTarget: Vec2 = {
    x: root.x + d * Math.sin(dirAngle),
    y: root.y - d * Math.cos(dirAngle),
  };
  const lowerWorldRad = Math.atan2(endTarget.x - mid.x, -(endTarget.y - mid.y));
  const upperAngleDeg = (upperRad * 180) / Math.PI;
  const lowerWorldAngleDeg = (lowerWorldRad * 180) / Math.PI;

  // Normalize relative joint bend to [-180, 180].
  let lowerAngleDeg = lowerWorldAngleDeg - upperAngleDeg;
  while (lowerAngleDeg > 180) lowerAngleDeg -= 360;
  while (lowerAngleDeg < -180) lowerAngleDeg += 360;

  return {
    root: { x: root.x, y: root.y },
    mid,
    end: endTarget,
    upperAngleDeg,
    lowerAngleDeg,
    lowerWorldAngleDeg,
    reachDistance: d,
    clamped,
  };
}

interface TrajectorySample {
  x: number;
  vx: number;
  cumDist: number;
  facing: 'left' | 'right';
  turnScaleX: number;
  gait: LocomotionGait;
  action: CharacterAction | LocomotionGait | 'turn' | 'sit' | 'react' | 'interact';
  expression: CharacterExpression;
  gaze: GazeTarget | undefined;
  activeView: CharacterViewAngle;
  jumpProgress: number | null; // 0..1 when jumping
  sitWeight: number;
  segmentProgress: number; // 0..1 within active segment
}

interface NormalizedSegment {
  startSec: number;
  endSec: number;
  startX: number;
  endX: number;
  facing: 'left' | 'right';
  prevFacing: 'left' | 'right';
  gait: LocomotionGait;
  action: CharacterAction | LocomotionGait | 'turn' | 'sit' | 'react' | 'interact';
  expression: CharacterExpression;
  gaze: GazeTarget | undefined;
  view: CharacterViewAngle;
}

function defaultGaitForAction(
  action: CharacterAction | LocomotionGait | 'turn' | 'sit' | 'react' | 'interact',
  explicitGait?: LocomotionGait,
): LocomotionGait {
  if (explicitGait) return explicitGait;
  if (action === 'run') return 'run';
  if (action === 'jump') return 'jump';
  if (
    action === 'walk' ||
    action === 'walk_in_left' ||
    action === 'walk_in_right' ||
    action === 'exit_left' ||
    action === 'exit_right'
  ) {
    return 'walk';
  }
  return 'stand';
}

function buildSegments(
  placement: SceneCharacterPlacement,
  durationSeconds: number,
): NormalizedSegment[] {
  const safeDur = Math.max(0.5, durationSeconds);
  const baseX = clamp(placement.positionX, -3.2, 3.2);

  if (Array.isArray(placement.beats) && placement.beats.length > 0) {
    const sorted = placement.beats
      .slice()
      .sort((a, b) => a.startOffsetSeconds - b.startOffsetSeconds);
    const segments: NormalizedSegment[] = [];
    let curX = baseX;
    let curFacing: 'left' | 'right' = placement.facing;
    let curExpr: CharacterExpression = placement.expression;
    let curGaze: GazeTarget | undefined = placement.gaze;
    let curView: CharacterViewAngle = placement.view ?? 'three_quarter';

    // Fill leading idle gap if first beat starts after t=0.
    if (sorted[0].startOffsetSeconds > 0.01) {
      const firstEnd = Math.min(safeDur, sorted[0].startOffsetSeconds);
      segments.push({
        startSec: 0,
        endSec: firstEnd,
        startX: curX,
        endX: curX,
        facing: curFacing,
        prevFacing: curFacing,
        gait: 'stand',
        action: 'idle',
        expression: curExpr,
        gaze: curGaze,
        view: curView,
      });
    }

    for (const beat of sorted) {
      const startSec = clamp(beat.startOffsetSeconds, 0, safeDur);
      const endSec = clamp(startSec + Math.max(0.1, beat.durationSeconds), startSec, safeDur);
      if (endSec <= startSec) continue;

      // Fill any gap between previous beat and this beat with a standing hold.
      const prevEnd = segments.length > 0 ? segments[segments.length - 1].endSec : 0;
      if (startSec > prevEnd + 0.01) {
        segments.push({
          startSec: prevEnd,
          endSec: startSec,
          startX: curX,
          endX: curX,
          facing: curFacing,
          prevFacing: curFacing,
          gait: 'stand',
          action: 'idle',
          expression: curExpr,
          gaze: curGaze,
          view: curView,
        });
      }

      const targetX = typeof beat.targetX === 'number' && Number.isFinite(beat.targetX)
        ? clamp(beat.targetX, -4.8, 4.8)
        : beat.action === 'exit_left'
          ? -4.8
          : beat.action === 'exit_right'
            ? 4.8
            : curX;
      const moveDx = targetX - curX;
      const nextFacing = beat.targetFacing
        ? beat.targetFacing
        : Math.abs(moveDx) > 0.05
          ? (moveDx >= 0 ? 'right' : 'left')
          : curFacing;
      const gait = defaultGaitForAction(
        beat.action,
        Math.abs(moveDx) > 0.05 && beat.action !== 'run' && beat.action !== 'jump'
          ? 'walk'
          : undefined,
      );
      curExpr = beat.expression ?? curExpr;
      curGaze = beat.gaze ?? curGaze;
      curView = beat.targetView ?? curView;

      segments.push({
        startSec,
        endSec,
        startX: curX,
        endX: targetX,
        facing: nextFacing,
        prevFacing: curFacing,
        gait,
        action: beat.action,
        expression: curExpr,
        gaze: curGaze,
        view: curView,
      });

      curX = targetX;
      curFacing = nextFacing;
    }

    const lastEnd = segments.length > 0 ? segments[segments.length - 1].endSec : 0;
    if (lastEnd < safeDur - 0.001) {
      segments.push({
        startSec: lastEnd,
        endSec: safeDur,
        startX: curX,
        endX: curX,
        facing: curFacing,
        prevFacing: curFacing,
        gait: 'stand',
        action: 'idle',
        expression: curExpr,
        gaze: curGaze,
        view: curView,
      });
    }
    return segments;
  }

  // Legacy single-action placement compatibility (with natural stop after walk-in).
  const hasExplicitEndX =
    typeof placement.endPositionX === 'number' && Number.isFinite(placement.endPositionX);
  const startX =
    placement.action === 'walk_in_left'
      ? -4.4
      : placement.action === 'walk_in_right'
        ? 4.4
        : baseX;
  const endX = hasExplicitEndX
    ? clamp(placement.endPositionX as number, -4.8, 4.8)
    : placement.action === 'exit_left'
      ? -4.8
      : placement.action === 'exit_right'
        ? 4.8
        : baseX;
  const isWalkAction =
    placement.action === 'walk_in_left' ||
    placement.action === 'walk_in_right' ||
    placement.action === 'exit_left' ||
    placement.action === 'exit_right' ||
    Math.abs(endX - startX) > 0.05;

  const baseView: CharacterViewAngle = placement.view ?? 'three_quarter';
  if (placement.gait === 'jump') {
    return [
      {
        startSec: 0,
        endSec: safeDur,
        startX,
        endX,
        facing: placement.facing,
        prevFacing: placement.facing,
        gait: 'jump',
        action: placement.action,
        expression: placement.expression,
        gaze: placement.gaze,
        view: baseView,
      },
    ];
  }

  if (
    placement.action === 'walk_in_left' ||
    placement.action === 'walk_in_right'
  ) {
    // Finish walking in cleanly at ~65% of scene duration, then STOP and hold idle/facing.
    const arriveSec = Math.min(safeDur * 0.65, Math.max(0.8, Math.abs(endX - startX) / 1.45));
    const walkFacing = endX >= startX ? 'right' : 'left';
    const walkSeg: NormalizedSegment = {
      startSec: 0,
      endSec: arriveSec,
      startX,
      endX,
      facing: walkFacing,
      prevFacing: walkFacing,
      gait: placement.gait === 'run' ? 'run' : 'walk',
      action: placement.action,
      expression: placement.expression,
      gaze: placement.gaze,
      view: baseView,
    };
    if (arriveSec >= safeDur - 0.05) return [walkSeg];
    return [
      walkSeg,
      {
        startSec: arriveSec,
        endSec: safeDur,
        startX: endX,
        endX,
        facing: placement.facing,
        prevFacing: walkFacing,
        gait: 'stand',
        action: 'idle',
        expression: placement.expression,
        gaze: placement.gaze,
        view: baseView,
      },
    ];
  }

  const soloFacing = isWalkAction && !hasExplicitEndX ? (endX >= startX ? 'right' : 'left') : placement.facing;
  return [
    {
      startSec: 0,
      endSec: safeDur,
      startX,
      endX,
      facing: soloFacing,
      prevFacing: soloFacing,
      gait: isWalkAction ? defaultGaitForAction(placement.action, placement.gait) : 'stand',
      action: placement.action,
      expression: placement.expression,
      gaze: placement.gaze,
      view: baseView,
    },
  ];
}

function evaluateSegmentAt(
  seg: NormalizedSegment,
  t: number,
  interaction?: SceneCharacterPlacement['interaction'],
): Omit<TrajectorySample, 'cumDist'> {
  const segDur = Math.max(0.05, seg.endSec - seg.startSec);
  const u = clamp((t - seg.startSec) / segDur, 0, 1);
  const dx = seg.endX - seg.startX;

  let x = seg.startX;
  let vx = 0;
  if (Math.abs(dx) > 1e-4) {
    // Smooth eased-in/eased-out linear cruise so velocity cleanly hits 0 at segment ends.
    const s = smoothstep(u);
    const dsdu = 6 * u * (1 - u);
    x = seg.startX + dx * s;
    vx = (dx * dsdu) / segDur;
  }

  // Smooth horizontal turn anticipation across facing switches or explicit 'turn' beats
  const facingChanged = seg.prevFacing !== seg.facing;
  let activeFacing: 'left' | 'right' = seg.facing;
  let turnScaleX = 1.0;
  if (seg.action === 'turn' || facingChanged) {
    const turnDur = Math.min(0.32, segDur * 0.5);
    const localElapsed = t - seg.startSec;
    if (localElapsed <= turnDur) {
      const turnU = clamp(localElapsed / Math.max(0.05, turnDur), 0, 1);
      activeFacing = turnU < 0.5 ? seg.prevFacing : seg.facing;
      turnScaleX = Math.max(0.30, Math.abs(Math.cos(turnU * Math.PI)));
    }
  }

  const jumpProgress = seg.gait === 'jump' ? u : null;
  const isSit = seg.action === 'sit' || (interaction?.kind === 'sit' && Math.abs(dx) <= 1e-4);
  const sitWeight = isSit ? smoothstep(Math.min(1, u * 4)) : 0;

  return {
    x,
    vx,
    facing: activeFacing,
    turnScaleX,
    gait: seg.gait,
    action: seg.action,
    expression: seg.expression,
    gaze: seg.gaze,
    activeView: seg.view,
    jumpProgress,
    sitWeight,
    segmentProgress: u,
  };
}

function resolveGazeOffset(
  gaze: GazeTarget | undefined,
  dir: 1 | -1,
  selfX: number,
  allPlacements: SceneCharacterPlacement[],
): Vec2 {
  const maxX = 0.024;
  const maxY = 0.015;
  if (!gaze) {
    return { x: 0.008, y: 0.002 }; // Slight forward-facing natural gaze in local frame.
  }
  switch (gaze.mode) {
    case 'camera':
      return { x: 0, y: 0.002 };
    case 'left':
      return { x: -maxX * dir, y: 0 };
    case 'right':
      return { x: maxX * dir, y: 0 };
    case 'up':
      return { x: 0.004, y: maxY };
    case 'down':
      return { x: 0.004, y: -maxY };
    case 'point': {
      const tx = typeof gaze.x === 'number' ? gaze.x : 0;
      const ty = typeof gaze.y === 'number' ? gaze.y : 0;
      return {
        x: clamp(tx * maxX, -maxX, maxX),
        y: clamp(ty * maxY, -maxY, maxY),
      };
    }
    case 'character': {
      const partner = allPlacements.find((p) => p.characterId === gaze.targetCharacterId);
      if (!partner) return { x: 0.008, y: 0.002 };
      const deltaWorldX = partner.positionX - selfX;
      return {
        x: clamp((deltaWorldX * dir) * 0.015, -maxX, maxX),
        y: 0.002,
      };
    }
    default:
      return { x: 0.006, y: 0 };
  }
}

function computeBlinkScale(frame: number, fps: number, charSeed: number): number {
  const period = Math.max(48, Math.round(fps * (3.1 + (charSeed % 5) * 0.25)));
  const offset = Math.round(fps * (0.8 + (charSeed % 7) * 0.35));
  const phase = (frame + offset) % period;
  if (phase === 0 || phase === 4) return 0.55;
  if (phase === 1 || phase === 3) return 0.22;
  if (phase === 2) return 0.08;
  return 1.0;
}

/**
 * Deterministic, frame-accurate kinematic solver for a 2D cartoon character.
 * Guarantees:
 *   - Ground-pinned feet during stance phases (zero foot sliding / drift <= 0.005)
 *   - Zero walk-cycle leg swing when horizontal velocity is 0
 *   - Contra-lateral (opposite) swing across BOTH arms and legs
 *   - Ground-pinned contact shadow detached from vertical bounce/jump
 *   - Lagged deterministic secondary motion for head, hair, and clothing
 */
export function solveCharacterMotion(params: {
  placement: SceneCharacterPlacement;
  design: CharacterDesign;
  durationSeconds: number;
  fps: number;
  groundY?: number;
  scenePlacements?: SceneCharacterPlacement[];
  characterIndex?: number;
  dimensions?: RigDimensions;
}): SolvedCharacterMotion {
  const dims = params.dimensions ?? DEFAULT_RIG_DIMENSIONS;
  const fps = Math.max(12, Math.round(params.fps || 24));
  const endFrame = Math.max(12, Math.round(params.durationSeconds * fps) - 1);
  const totalSec = endFrame / fps;
  const groundY = Number.isFinite(params.groundY) ? (params.groundY as number) : DEFAULT_GROUND_Y;
  const hScale = clamp(params.design.heightScale, 0.7, 1.25);
  const bScale = clamp(params.design.buildScale, 0.8, 1.25);
  const charSeed = Math.max(1, (params.characterIndex ?? 0) + 1) * 17;
  const allPlacements = params.scenePlacements ?? [params.placement];

  const segments = buildSegments(params.placement, totalSec);

  // 1. Sample trajectory across all frames and integrate cumulative arc length.
  const samples: TrajectorySample[] = [];
  let cumDist = 0;
  for (let f = 0; f <= endFrame; f += 1) {
    const t = f / fps;
    const seg = segments.find((s) => t >= s.startSec && t <= s.endSec) ?? segments[segments.length - 1];
    const base = evaluateSegmentAt(seg, t, params.placement.interaction);
    if (f > 0) {
      cumDist += Math.abs(base.x - samples[f - 1].x);
    }
    samples.push({ ...base, cumDist });
  }

  // Helper to look up world X at a given cumulative arc distance (for exact pinned stance anchors).
  const rootXAtArcDist = (targetDist: number): number => {
    const dClamped = clamp(targetDist, 0, cumDist);
    for (let i = 1; i < samples.length; i += 1) {
      if (samples[i].cumDist >= dClamped) {
        const span = samples[i].cumDist - samples[i - 1].cumDist;
        if (span < 1e-6) return samples[i].x;
        const u = (dClamped - samples[i - 1].cumDist) / span;
        return lerp(samples[i - 1].x, samples[i].x, u);
      }
    }
    return samples[samples.length - 1].x;
  };

  // Determine neutral standing hip/root height (slight relaxed knee bend gives generous IK reach headroom).
  const legLenWorld = (dims.upperLegLength + dims.lowerLegLength) * hScale;
  const standingHipHeight = legLenWorld * 0.90;
  const baseRootY = groundY + standingHipHeight - dims.hipOffsetY * hScale;
  const stanceHalfSpreadX = dims.hipOffsetX * 0.95 * bScale;

  // Phase H: Walk-style biomechanics modifiers (kept within IK reach ceiling).
  const styleMods = resolveWalkStyleModifiers(params.placement.walkStyle, params.placement.expression, hScale);
  const appliedWalkStyle: WalkStyle =
    params.placement.walkStyle ??
    (hScale < 0.84
      ? 'child_energetic'
      : params.placement.expression === 'sad'
        ? 'tired'
        : params.placement.expression === 'afraid'
          ? 'stealth'
          : params.placement.expression === 'excited' || params.placement.expression === 'angry'
            ? 'hurried'
            : params.placement.expression === 'happy'
              ? 'confident'
              : 'normal');

  // Step geometry kept strictly within leg reach so pinned feet NEVER exceed IK max reach.
  const walkHalfStride = clamp(0.30 * hScale * styleMods.strideMultiplier, 0.21 * hScale, 0.35 * hScale);
  const runHalfStride = clamp(0.38 * hScale * Math.min(1.08, styleMods.strideMultiplier), 0.29 * hScale, 0.42 * hScale);

  const frames: CharacterFramePose[] = [];
  let smoothLocoWeight = 0;
  let stopFootLeftX: number | null = null;
  let stopFootRightX: number | null = null;
  let prevWasMoving = false;
  let prevLeftFootX = samples[0].x - stanceHalfSpreadX * (samples[0].facing === 'left' ? -1 : 1);
  let prevRightFootX = samples[0].x + stanceHalfSpreadX * (samples[0].facing === 'left' ? -1 : 1);
  let prevGroundedLeft = true;
  let prevGroundedRight = true;

  for (let f = 0; f <= endFrame; f += 1) {
    const t = f / fps;
    const s = samples[f];
    const dir: 1 | -1 = s.facing === 'left' ? -1 : 1;
    const absVx = Math.abs(s.vx);
    const isMoving = absVx >= VELOCITY_STOP_EPS && s.gait !== 'jump';
    if (isMoving) {
      stopFootLeftX = null;
      stopFootRightX = null;
    } else if (prevWasMoving) {
      // Lock the planted foot at its exact touchdown X and settle the swinging foot cleanly in its hip lane.
      stopFootLeftX = prevGroundedLeft ? prevLeftFootX : s.x - stanceHalfSpreadX * dir;
      stopFootRightX = prevGroundedRight ? prevRightFootX : s.x + stanceHalfSpreadX * dir;
    }

    const activeGait: LocomotionGait =
      s.gait === 'jump'
        ? 'jump'
        : isMoving
          ? s.gait === 'run'
            ? 'run'
            : 'walk'
          : 'stand';

    // Smooth locomotion blend for arm/torso secondary energy; legs strictly pin when stopped.
    const targetLocoWeight = activeGait === 'walk' || activeGait === 'run' ? 1 : 0;
    smoothLocoWeight = lerp(smoothLocoWeight, targetLocoWeight, isMoving ? 0.35 : 0.45);
    if (!isMoving && smoothLocoWeight < 0.02) smoothLocoWeight = 0;

    const halfStride = activeGait === 'run' ? runHalfStride : walkHalfStride;
    const stepLift = (activeGait === 'run' ? 0.21 : 0.12) * hScale * styleMods.stepLiftMultiplier;

    // 2. Foot placement (world-space) with strict stance ground pinning.
    let leftFootWorld: Vec2;
    let rightFootWorld: Vec2;
    let isGroundedLeft = true;
    let isGroundedRight = true;
    let leftFootAngleDeg = 0;
    let rightFootAngleDeg = 0;
    let leftGaitPhase: FootGaitPhase = 'planted_idle';
    let rightGaitPhase: FootGaitPhase = 'planted_idle';
    let bodyBounceY = 0;
    let jumpAirNorm = 0;
    let squashScaleX = 1;
    let squashScaleY = 1;

    if (activeGait === 'jump' && s.jumpProgress !== null) {
      const u = s.jumpProgress;
      if (u < 0.16) {
        // Anticipation crouch (feet stay pinned to groundY).
        const c = smoothstep(u / 0.16);
        bodyBounceY = -0.14 * hScale * c;
        squashScaleX = 1 + 0.08 * c;
        squashScaleY = 1 - 0.08 * c;
      } else if (u <= 0.84) {
        // Ballistic airborne arc.
        const airU = (u - 0.16) / 0.68;
        const arc = 4 * airU * (1 - airU);
        const jumpHeight = 0.62 * hScale;
        bodyBounceY = arc * jumpHeight;
        jumpAirNorm = arc;
        isGroundedLeft = false;
        isGroundedRight = false;
        squashScaleX = 1 - 0.05 * arc;
        squashScaleY = 1 + 0.06 * arc;
      } else {
        // Landing settle & recovery crouch (feet firmly back on groundY).
        const recU = (u - 0.84) / 0.16;
        const damp = Math.sin(recU * Math.PI);
        bodyBounceY = -0.11 * hScale * damp;
        squashScaleX = 1 + 0.07 * damp;
        squashScaleY = 1 - 0.07 * damp;
      }

      const tuck = jumpAirNorm * 0.14 * hScale;
      leftFootWorld = {
        x: s.x - stanceHalfSpreadX * dir,
        y: groundY + bodyBounceY * 0.86 + tuck,
      };
      rightFootWorld = {
        x: s.x + stanceHalfSpreadX * dir,
        y: groundY + bodyBounceY * 0.86 + tuck * 0.7,
      };
      if (jumpAirNorm === 0) {
        leftFootWorld.y = groundY;
        rightFootWorld.y = groundY;
      } else {
        leftFootAngleDeg = -14 * jumpAirNorm;
        rightFootAngleDeg = -10 * jumpAirNorm;
        leftGaitPhase = 'airborne';
        rightGaitPhase = 'airborne';
      }
    } else if (isMoving) {
      // Arc-length locked step cycle: planted foot is strictly stationary at groundY in its hip lane.
      const stepIndex = Math.floor(s.cumDist / halfStride);
      const stepU = clamp((s.cumDist - stepIndex * halfStride) / halfStride, 0, 1);

      const leftIsStance = stepIndex % 2 === 0;
      const laneOffsetFor = (isLeft: boolean): number => (isLeft ? -1 : 1) * stanceHalfSpreadX * dir;
      const anchorForStep = (k: number, isLeft: boolean): number => {
        const lane = laneOffsetFor(isLeft);
        if (k <= 0) return rootXAtArcDist(0) + lane;
        const maxAnchorDist = Math.min(cumDist, (k + 0.5) * halfStride);
        return rootXAtArcDist(maxAnchorDist) + lane;
      };

      const curAnchorX = anchorForStep(stepIndex, leftIsStance);
      // Swing foot lifts off from its OWN previous stance anchor (stepIndex - 2), or frame-0 standing lane.
      const prevAnchorX =
        stepIndex < 2
          ? rootXAtArcDist(0) + laneOffsetFor(!leftIsStance)
          : anchorForStep(stepIndex - 2, !leftIsStance);
      const nextAnchorX = anchorForStep(stepIndex + 1, !leftIsStance);

      // Gentle swing trajectory between previous stance anchor and next landing anchor.
      const swingU = smoothstep(stepU);
      const swingX = lerp(prevAnchorX, nextAnchorX, swingU);
      const swingY = groundY + Math.sin(stepU * Math.PI) * stepLift;
      // Heel-strike -> flat-foot -> toe-roll stance angle while keeping stance ankle strictly ground-pinned.
      const stanceRoll =
        stepU < 0.22
          ? lerp(-11, 0, stepU / 0.22)
          : stepU > 0.78
            ? lerp(0, 12, (stepU - 0.78) / 0.22)
            : 0;
      const swingPitch = (stepU - 0.5) * 28; // Heel-up on lift, toe-up before strike.

      const stancePhase: FootGaitPhase =
        stepU < 0.22
          ? 'stance_heel_strike'
          : stepU > 0.78
            ? 'stance_toe_off'
            : 'stance_mid_plant';

      if (leftIsStance) {
        leftFootWorld = { x: curAnchorX, y: groundY };
        rightFootWorld = { x: swingX, y: swingY };
        isGroundedLeft = true;
        isGroundedRight = false;
        leftFootAngleDeg = stanceRoll;
        rightFootAngleDeg = swingPitch;
        leftGaitPhase = stancePhase;
        rightGaitPhase = 'swing';
      } else {
        rightFootWorld = { x: curAnchorX, y: groundY };
        leftFootWorld = { x: swingX, y: swingY };
        isGroundedLeft = false;
        isGroundedRight = true;
        leftFootAngleDeg = swingPitch;
        rightFootAngleDeg = stanceRoll;
        leftGaitPhase = 'swing';
        rightGaitPhase = stancePhase;
      }

      const walkBobAmp = (activeGait === 'run' ? 0.048 : 0.028) * hScale * styleMods.bobMultiplier;
      bodyBounceY = Math.sin(stepU * Math.PI) * walkBobAmp;
    } else {
      // STOPPED: Feet strictly planted on groundY (preserving planted anchor after walk); zero leg swing!
      leftFootWorld = { x: stopFootLeftX ?? (s.x - stanceHalfSpreadX * dir), y: groundY };
      rightFootWorld = { x: stopFootRightX ?? (s.x + stanceHalfSpreadX * dir), y: groundY };
      isGroundedLeft = true;
      isGroundedRight = true;
      if (s.sitWeight > 0) {
        bodyBounceY = -0.22 * hScale * s.sitWeight;
        leftFootWorld.x += dir * 0.22 * hScale * s.sitWeight;
        rightFootWorld.x += dir * 0.22 * hScale * s.sitWeight;
      } else if (s.action === 'celebrate') {
        const hop = Math.abs(Math.sin(t * Math.PI * 2.5));
        bodyBounceY = hop * 0.06 * hScale;
      }
    }

    prevWasMoving = isMoving;
    prevLeftFootX = leftFootWorld.x;
    prevRightFootX = rightFootWorld.x;
    prevGroundedLeft = isGroundedLeft;
    prevGroundedRight = isGroundedRight;

    // 3. Breathing & subtle alive body motion + exact reach-safe root height clamping.
    const breathPhase = t * Math.PI * 2 * 0.35 + (charSeed % 11) * 0.3;
    const breathY = (Math.sin(breathPhase) * 0.01 + 0.003) * (1 - jumpAirNorm * 0.8);
    let rootY = baseRootY + bodyBounceY + breathY * 0.4 * hScale;

    // Guarantee grounded stance feet remain strictly within local 2-bone IK reach (zero drift).
    const maxLocalLegReach = (dims.upperLegLength + dims.lowerLegLength) * 0.985;
    const hipL: Vec2 = { x: -dims.hipOffsetX, y: dims.hipOffsetY };
    const hipR: Vec2 = { x: dims.hipOffsetX, y: dims.hipOffsetY };
    const clampRootForFoot = (footW: Vec2, hipLocal: Vec2): void => {
      const dxLocal = (footW.x - s.x) / (dir * bScale) - hipLocal.x;
      if (Math.abs(dxLocal) < maxLocalLegReach) {
        const maxDyLocal = Math.sqrt(Math.max(0.01, maxLocalLegReach * maxLocalLegReach - dxLocal * dxLocal));
        const maxRootY = footW.y - (hipLocal.y - maxDyLocal) * hScale;
        if (rootY > maxRootY) rootY = maxRootY;
      }
    };
    if (isGroundedLeft) clampRootForFoot(leftFootWorld, hipL);
    if (isGroundedRight) clampRootForFoot(rightFootWorld, hipR);

    const rootWorld: Vec2 = {
      x: s.x,
      y: rootY,
    };

    // 4. Convert world foot anchors into character local facing-right frame & solve 2-bone IK.

    const leftFootLocal: Vec2 = {
      x: (leftFootWorld.x - rootWorld.x) / (dir * bScale),
      y: (leftFootWorld.y - rootWorld.y) / hScale,
    };
    const rightFootLocal: Vec2 = {
      x: (rightFootWorld.x - rootWorld.x) / (dir * bScale),
      y: (rightFootWorld.y - rootWorld.y) / hScale,
    };

    // Knee bends forward (+1 in facing-right frame).
    const leftLegIk = solveTwoBoneIk(
      hipL,
      leftFootLocal,
      dims.upperLegLength,
      dims.lowerLegLength,
      1,
    );
    const rightLegIk = solveTwoBoneIk(
      hipR,
      rightFootLocal,
      dims.upperLegLength,
      dims.lowerLegLength,
      1,
    );

    // 5. Contra-lateral arm swing: opposite each leg!
    // Positive strideDiff means LEFT foot is ahead of RIGHT foot -> RIGHT arm swings FORWARD (+X).
    const strideDiff = leftFootLocal.x - rightFootLocal.x;
    const maxArmSwingX = (activeGait === 'run' ? 0.34 : 0.25) * styleMods.armSwingMultiplier;
    const normSwing = isMoving
      ? clamp(strideDiff / Math.max(0.08, (halfStride / bScale) * 1.1), -1, 1)
      : 0;

    const shoulderL: Vec2 = { x: -dims.shoulderOffsetX, y: dims.shoulderOffsetY };
    const shoulderR: Vec2 = { x: dims.shoulderOffsetX, y: dims.shoulderOffsetY };

    // Natural hanging rest targets for both hands.
    let leftHandTarget: Vec2 = {
      x: shoulderL.x - 0.04,
      y: shoulderL.y - (dims.upperArmLength + dims.lowerArmLength) * 0.86,
    };
    let rightHandTarget: Vec2 = {
      x: shoulderR.x + 0.04,
      y: shoulderR.y - (dims.upperArmLength + dims.lowerArmLength) * 0.86,
    };

    if (isMoving) {
      const rSwing = normSwing * maxArmSwingX; // + when left leg forward
      const lSwing = -normSwing * maxArmSwingX; // - when left leg forward
      const elbowLift = activeGait === 'run' ? 0.14 : 0.06;
      leftHandTarget = {
        x: shoulderL.x + lSwing,
        y: shoulderL.y - 0.38 + Math.abs(lSwing) * 0.35 + elbowLift,
      };
      rightHandTarget = {
        x: shoulderR.x + rSwing,
        y: shoulderR.y - 0.38 + Math.abs(rSwing) * 0.35 + elbowLift,
      };
    }

    // Expressive upper-body action & prop interaction overrides (articulated across BOTH arms).
    const interaction = params.placement.interaction;
    if (interaction?.kind === 'pick_up') {
      const pu = clamp(t / Math.max(0.4, totalSec * 0.45), 0, 1);
      const lift = smoothstep(pu);
      const reachHand: Vec2 = {
        x: (interaction.hand === 'left' ? shoulderL.x : shoulderR.x) + lerp(0.32, 0.22, lift),
        y: (interaction.hand === 'left' ? shoulderL.y : shoulderR.y) + lerp(-0.46, -0.20, lift),
      };
      if (interaction.hand === 'left') leftHandTarget = reachHand;
      else rightHandTarget = reachHand;
      bodyBounceY -= Math.sin(pu * Math.PI) * 0.14 * hScale;
    } else if (interaction?.kind === 'hold') {
      const carryHand: Vec2 = {
        x: (interaction.hand === 'left' ? shoulderL.x : shoulderR.x) + 0.22,
        y: (interaction.hand === 'left' ? shoulderL.y : shoulderR.y) - 0.18 + Math.sin(breathPhase) * 0.015,
      };
      if (interaction.hand === 'left') leftHandTarget = carryHand;
      else rightHandTarget = carryHand;
    } else if (interaction?.kind === 'open_door') {
      const reachPulse = Math.sin(clamp(t / Math.max(0.5, totalSec * 0.7), 0, 1) * Math.PI);
      const doorHand: Vec2 = {
        x: (interaction.hand === 'left' ? shoulderL.x : shoulderR.x) + 0.18 + reachPulse * 0.26,
        y: (interaction.hand === 'left' ? shoulderL.y : shoulderR.y) - 0.22 + reachPulse * 0.18,
      };
      if (interaction.hand === 'left') leftHandTarget = doorHand;
      else rightHandTarget = doorHand;
    } else if (s.sitWeight > 0 && !isMoving) {
      // Relaxed seated hands resting near lap/knees
      leftHandTarget = {
        x: shoulderL.x + 0.16 * s.sitWeight,
        y: shoulderL.y - 0.42 + Math.sin(breathPhase) * 0.01,
      };
      rightHandTarget = {
        x: shoulderR.x + 0.18 * s.sitWeight,
        y: shoulderR.y - 0.42 + Math.sin(breathPhase) * 0.01,
      };
    }

    if (s.action === 'wave') {
      const waveOsc = Math.sin(t * Math.PI * 3.6);
      rightHandTarget = {
        x: shoulderR.x + 0.26 + waveOsc * 0.12,
        y: shoulderR.y + 0.34 + Math.cos(t * Math.PI * 3.6) * 0.03,
      };
      if (!isMoving && interaction?.kind !== 'hold') {
        leftHandTarget = {
          x: shoulderL.x - 0.08 + Math.sin(breathPhase) * 0.02,
          y: shoulderL.y - 0.42,
        };
      }
    } else if (s.action === 'celebrate') {
      const pump = Math.sin(t * Math.PI * 4.0) * 0.07;
      leftHandTarget = { x: shoulderL.x - 0.20, y: shoulderL.y + 0.38 + pump };
      rightHandTarget = { x: shoulderR.x + 0.20, y: shoulderR.y + 0.38 - pump };
    } else if (s.action === 'point' || interaction?.kind === 'point') {
      rightHandTarget = { x: shoulderR.x + 0.46, y: shoulderR.y + 0.08 };
      if (!isMoving && interaction?.kind !== 'hold') {
        leftHandTarget = { x: shoulderL.x - 0.09, y: shoulderL.y - 0.41 };
      }
    } else if (s.action === 'talk' || s.action === 'react' || s.action === 'interact') {
      const g1 = Math.sin(t * Math.PI * 2.2) * 0.08;
      const g2 = Math.cos(t * Math.PI * 1.7) * 0.06;
      if (interaction?.kind !== 'hold' || interaction.hand === 'left') {
        rightHandTarget = {
          x: shoulderR.x + 0.20 + g1,
          y: shoulderR.y - 0.16 + g2,
        };
      }
      if (!isMoving && (interaction?.kind !== 'hold' || interaction.hand === 'right')) {
        leftHandTarget = {
          x: shoulderL.x - 0.06 - g2 * 0.5,
          y: shoulderL.y - 0.32 + Math.abs(g1) * 0.4,
        };
      }
    } else if (!isMoving && !interaction && s.sitWeight === 0) {
      // Subtle breathing sway on hanging hands when idle.
      leftHandTarget.x += Math.sin(breathPhase) * 0.015;
      rightHandTarget.x -= Math.sin(breathPhase) * 0.015;
    }

    // Apply smooth turn scale factor to root squash/turnX
    if (s.turnScaleX < 0.999) {
      squashScaleX *= s.turnScaleX;
    }

    // Elbows bend backward (-1 in facing-right frame).
    const leftArmIk = solveTwoBoneIk(
      shoulderL,
      leftHandTarget,
      dims.upperArmLength,
      dims.lowerArmLength,
      -1,
    );
    const rightArmIk = solveTwoBoneIk(
      shoulderR,
      rightHandTarget,
      dims.upperArmLength,
      dims.lowerArmLength,
      -1,
    );

    // 6. Ground-pinned contact shadow (NEVER lifted by body bounce or jump).
    const bodyHeightAboveGround = Math.max(0, bodyBounceY);
    const normAir = clamp(bodyHeightAboveGround / Math.max(0.2, 0.7 * hScale), 0, 1);
    const shadowWorld: Vec2 = { x: s.x, y: groundY };
    const shadowScaleX = (1 - 0.34 * normAir) * bScale;
    const shadowScaleY = (1 - 0.25 * normAir) * bScale;
    const shadowAlpha = clamp(0.42 * (1 - 0.45 * normAir), 0.16, 0.42);

    // 7. Lagged deterministic 2-segment secondary motion (head, hair root+tip, garment root+tip) + pelvis weight shift.
    const lagHead = samples[Math.max(0, f - Math.round(fps * 0.06))];
    const lagHair = samples[Math.max(0, f - Math.round(fps * 0.12))];
    const lagHairTip = samples[Math.max(0, f - Math.round(fps * 0.20))];
    const lagCoat = samples[Math.max(0, f - Math.round(fps * 0.16))];
    const lagCoatTip = samples[Math.max(0, f - Math.round(fps * 0.24))];

    // Subtle lateral weight shift, pelvis roll, spine counter-twist & shoulder counter-tilt.
    const stanceFootX = isMoving ? (isGroundedLeft ? leftFootWorld.x : rightFootWorld.x) : s.x;
    const pelvisShiftX = isMoving ? clamp((stanceFootX - s.x) * 0.09, -0.028, 0.028) : 0;
    const pelvisRollDeg = isMoving ? clamp((isGroundedLeft ? -1 : 1) * (activeGait === 'run' ? 4.4 : 2.8) * styleMods.bobMultiplier, -6, 6) : 0;
    const spineTwistDeg = isMoving ? clamp(normSwing * (activeGait === 'run' ? 9.5 : 5.5) * styleMods.armSwingMultiplier, -12, 12) : 0;
    const shoulderTiltDeg = -pelvisRollDeg * 0.82;

    const torsoTiltDeg = clamp(
      -(s.vx * dir) * 2.3 + (isMoving ? styleMods.forwardLeanDeg : 0) + Math.sin(breathPhase) * 0.45,
      -8.5,
      9.5,
    );
    // Active head stabilization partially cancels torso pitch/bounce so eyes stay level on target.
    const headCounterPitch = -torsoTiltDeg * styleMods.headStabilizeFactor * 0.45;
    const headStabilizedY = -bodyBounceY * styleMods.headStabilizeFactor * 0.4;
    const headTiltDeg = clamp(
      -(lagHead.vx * dir) * 1.1 + headCounterPitch + Math.sin(breathPhase * 0.8) * 1.2,
      -8.5,
      8.5,
    );
    const hairSwayDeg = clamp(
      -(lagHair.vx * dir) * 3.4 + (isMoving ? Math.sin(t * Math.PI * 3.5) * 3.2 : Math.sin(breathPhase) * 0.9),
      -14,
      14,
    );
    const hairSwayTipDeg = clamp(
      -(lagHairTip.vx * dir) * 4.4 + (isMoving ? Math.sin(t * Math.PI * 3.5 - 0.85) * 4.8 : Math.sin(breathPhase - 0.6) * 1.3),
      -18,
      18,
    );
    const garmentSwayDeg = clamp(
      -(lagCoat.vx * dir) * 4.5 + (isMoving ? Math.sin(t * Math.PI * 3.5 - 0.5) * 4.4 : Math.sin(breathPhase) * 1.3),
      -18,
      18,
    );
    const garmentSwayTipDeg = clamp(
      -(lagCoatTip.vx * dir) * 5.6 + (isMoving ? Math.sin(t * Math.PI * 3.5 - 1.15) * 6.0 : Math.sin(breathPhase - 0.75) * 1.8),
      -22,
      22,
    );

    const gazeOffset = resolveGazeOffset(s.gaze, dir, s.x, allPlacements);
    const eyeOpenScaleY = computeBlinkScale(f, fps, charSeed);

    frames.push({
      frame: f,
      timeSeconds: t,
      rootWorld,
      velocityX: s.vx,
      facing: s.facing,
      dir,
      hScale,
      bScale,
      gait: activeGait,
      action: s.action,
      expression: s.expression,
      locomotionWeight: smoothLocoWeight,
      isGroundedLeft,
      isGroundedRight,
      leftFootWorld,
      rightFootWorld,
      leftFootAngleDeg,
      rightFootAngleDeg,
      shadowWorld,
      shadowScaleX,
      shadowScaleY,
      shadowAlpha,
      leftLegIk,
      rightLegIk,
      leftArmIk,
      rightArmIk,
      torsoOffsetY: breathY,
      torsoTiltDeg,
      pelvisShiftX,
      squashScaleX,
      squashScaleY,
      headTiltDeg,
      hairSwayDeg,
      hairSwayTipDeg,
      garmentSwayDeg,
      garmentSwayTipDeg,
      activeView: s.activeView,
      gazeOffset,
      eyeOpenScaleY,
      leftGaitPhase,
      rightGaitPhase,
      pelvisRollDeg,
      spineTwistDeg,
      shoulderTiltDeg,
      headStabilizedY,
      walkStyleApplied: appliedWalkStyle,
    });
  }

  return {
    characterId: params.design.id,
    fps,
    endFrame,
    groundY,
    frames,
  };
}
