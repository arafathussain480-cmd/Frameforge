import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { CinematicShotPlan } from './types.ts';

const execFileAsync = promisify(execFile);

export type CinematicMotionProfileId =
  | 'zoom_in'
  | 'zoom_out'
  | 'pan_left'
  | 'pan_right'
  | 'tilt_up'
  | 'tilt_down'
  | 'diagonal_tl_br'
  | 'diagonal_tr_bl'
  | 'subject_focus'
  | 'wide_establish'
  | 'closeup_drift'
  | 'slow_emotional'
  | 'mystery_reveal'
  | 'action_push';

export type CinematicTransitionType = 'cut' | 'fade' | 'dissolve' | 'smoothleft';

export type ParallaxMode = 'layered_parallax' | 'ken_burns_flat';

export type MovementIntensity = 'subtle' | 'balanced' | 'dynamic';

export interface MovementProfileSpec {
  id: CinematicMotionProfileId;
  label: string;
  description: string;
  zoomStart: number;
  zoomEnd: number;
  panXStart: number; // 0..1 normalized viewport anchor
  panXEnd: number;
  panYStart: number;
  panYEnd: number;
  recommendedFor: string[];
}

export interface ShotLayerAssets {
  backgroundPath: string;
  midgroundPath?: string | null;
  foregroundPath?: string | null;
}

export interface ShotMovementPlan {
  shotId: string;
  profileId: CinematicMotionProfileId;
  profileLabel: string;
  intensity: MovementIntensity;
  zoomStart: number;
  zoomEnd: number;
  panXStart: number;
  panXEnd: number;
  panYStart: number;
  panYEnd: number;
  durationSeconds: number;
  transitionOut: CinematicTransitionType;
  transitionDurationSeconds: number;
  parallaxMode: ParallaxMode;
  parallaxHonestyNote: string;
  sourceCameraHint: string;
}

export const MOVEMENT_PROFILE_CATALOG: MovementProfileSpec[] = [
  {
    id: 'zoom_in',
    label: 'Slow Zoom In',
    description: 'Smooth forward push drawing attention toward the frame center.',
    zoomStart: 1.0,
    zoomEnd: 1.12,
    panXStart: 0.5,
    panXEnd: 0.5,
    panYStart: 0.5,
    panYEnd: 0.46,
    recommendedFor: ['dialogue', 'focus', 'drama'],
  },
  {
    id: 'zoom_out',
    label: 'Slow Zoom Out',
    description: 'Gradual pull-back revealing surrounding environment context.',
    zoomStart: 1.12,
    zoomEnd: 1.0,
    panXStart: 0.5,
    panXEnd: 0.5,
    panYStart: 0.48,
    panYEnd: 0.5,
    recommendedFor: ['resolution', 'ending', 'reveal'],
  },
  {
    id: 'pan_left',
    label: 'Pan Left',
    description: 'Steady horizontal camera drift from right to left.',
    zoomStart: 1.1,
    zoomEnd: 1.1,
    panXStart: 0.85,
    panXEnd: 0.15,
    panYStart: 0.5,
    panYEnd: 0.5,
    recommendedFor: ['landscape', 'travel', 'tracking'],
  },
  {
    id: 'pan_right',
    label: 'Pan Right',
    description: 'Steady horizontal camera drift from left to right.',
    zoomStart: 1.1,
    zoomEnd: 1.1,
    panXStart: 0.15,
    panXEnd: 0.85,
    panYStart: 0.5,
    panYEnd: 0.5,
    recommendedFor: ['establishing', 'street', 'horizon'],
  },
  {
    id: 'tilt_up',
    label: 'Tilt Up',
    description: 'Vertical rise from foreground ground level toward sky or face.',
    zoomStart: 1.12,
    zoomEnd: 1.1,
    panXStart: 0.5,
    panXEnd: 0.5,
    panYStart: 0.85,
    panYEnd: 0.15,
    recommendedFor: ['architecture', 'hero', 'reveal'],
  },
  {
    id: 'tilt_down',
    label: 'Tilt Down',
    description: 'Vertical descent from sky or canopy onto the scene subject.',
    zoomStart: 1.12,
    zoomEnd: 1.1,
    panXStart: 0.5,
    panXEnd: 0.5,
    panYStart: 0.15,
    panYEnd: 0.85,
    recommendedFor: ['intro', 'establishing', 'mood'],
  },
  {
    id: 'diagonal_tl_br',
    label: 'Diagonal Drift (TL→BR)',
    description: 'Gentle diagonal glide from upper-left to lower-right.',
    zoomStart: 1.08,
    zoomEnd: 1.14,
    panXStart: 0.2,
    panXEnd: 0.8,
    panYStart: 0.22,
    panYEnd: 0.78,
    recommendedFor: ['atmosphere', 'montage'],
  },
  {
    id: 'diagonal_tr_bl',
    label: 'Diagonal Drift (TR→BL)',
    description: 'Gentle diagonal glide from upper-right to lower-left.',
    zoomStart: 1.08,
    zoomEnd: 1.14,
    panXStart: 0.8,
    panXEnd: 0.2,
    panYStart: 0.22,
    panYEnd: 0.78,
    recommendedFor: ['atmosphere', 'transition'],
  },
  {
    id: 'subject_focus',
    label: 'Subject Focus Push',
    description: 'Centered push favoring upper-middle portrait framing.',
    zoomStart: 1.02,
    zoomEnd: 1.15,
    panXStart: 0.5,
    panXEnd: 0.5,
    panYStart: 0.42,
    panYEnd: 0.34,
    recommendedFor: ['portrait', 'character', 'speech'],
  },
  {
    id: 'wide_establish',
    label: 'Wide Establishing Drift',
    description: 'Ultra-gentle wide push with slight horizontal breathing room.',
    zoomStart: 1.0,
    zoomEnd: 1.06,
    panXStart: 0.42,
    panXEnd: 0.58,
    panYStart: 0.5,
    panYEnd: 0.5,
    recommendedFor: ['opening', 'wide', 'location'],
  },
  {
    id: 'closeup_drift',
    label: 'Close-Up Micro Drift',
    description: 'Subtle intimate float suitable for expressive faces.',
    zoomStart: 1.04,
    zoomEnd: 1.08,
    panXStart: 0.46,
    panXEnd: 0.54,
    panYStart: 0.38,
    panYEnd: 0.36,
    recommendedFor: ['closeup', 'emotion', 'reaction'],
  },
  {
    id: 'slow_emotional',
    label: 'Slow Emotional Hold',
    description: 'Very restrained inward drift preserving quiet dramatic weight.',
    zoomStart: 1.0,
    zoomEnd: 1.05,
    panXStart: 0.5,
    panXEnd: 0.5,
    panYStart: 0.45,
    panYEnd: 0.4,
    recommendedFor: ['sad', 'grief', 'reflection', 'emotional'],
  },
  {
    id: 'mystery_reveal',
    label: 'Mystery Reveal Pull',
    description: 'Pulls slowly outward from a tight detail into wider context.',
    zoomStart: 1.18,
    zoomEnd: 1.02,
    panXStart: 0.62,
    panXEnd: 0.5,
    panYStart: 0.44,
    panYEnd: 0.5,
    recommendedFor: ['mystery', 'night', 'shadow', 'suspense'],
  },
  {
    id: 'action_push',
    label: 'Dynamic Action Push',
    description: 'Faster forward push giving energy to urgent moments.',
    zoomStart: 1.0,
    zoomEnd: 1.2,
    panXStart: 0.48,
    panXEnd: 0.52,
    panYStart: 0.5,
    panYEnd: 0.45,
    recommendedFor: ['action', 'chase', 'anger', 'climax'],
  },
];

const PROFILE_BY_ID = new Map<CinematicMotionProfileId, MovementProfileSpec>(
  MOVEMENT_PROFILE_CATALOG.map((p) => [p.id, p]),
);

const FLAT_IMAGE_HONESTY_NOTE =
  'Flat single image provided — using honest Ken Burns still-image animation (zoom/pan). True layered parallax requires separate foreground/midground/background PNG assets or masks.';

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function makeEven(n: number, min = 128, max = 1920): number {
  const clamped = clamp(Math.round(n), min, max);
  return clamped % 2 === 0 ? clamped : clamped - 1;
}

function scaleZoomDelta(spec: MovementProfileSpec, intensity: MovementIntensity): { zoomStart: number; zoomEnd: number } {
  const factor = intensity === 'subtle' ? 0.55 : intensity === 'dynamic' ? 1.25 : 1.0;
  const zs = 1 + (spec.zoomStart - 1) * factor;
  const ze = 1 + (spec.zoomEnd - 1) * factor;
  return {
    zoomStart: Number(clamp(zs, 1.0, 1.32).toFixed(4)),
    zoomEnd: Number(clamp(ze, 1.0, 1.32).toFixed(4)),
  };
}

export function getMovementProfile(id: CinematicMotionProfileId): MovementProfileSpec {
  return PROFILE_BY_ID.get(id) ?? MOVEMENT_PROFILE_CATALOG[0];
}

export function listMovementProfiles(): MovementProfileSpec[] {
  return MOVEMENT_PROFILE_CATALOG;
}

/**
 * Selects a cinematic motion profile and transition from Gemini shot metadata
 * (cameraMovement, cameraLens, lighting, subjectAction, dialogueText) while
 * minimizing immediate repeats across consecutive shots.
 */
export function selectMotionProfileForShot(
  shot: Pick<CinematicShotPlan, 'id' | 'index' | 'durationSeconds' | 'cameraMovement' | 'cameraLens' | 'lighting' | 'subjectAction' | 'dialogueText'>,
  options: {
    previousProfile?: CinematicMotionProfileId | null;
    intensity?: MovementIntensity;
    isFirstShot?: boolean;
    isLastShot?: boolean;
    layers?: ShotLayerAssets | null;
  } = {},
): ShotMovementPlan {
  const intensity = options.intensity ?? 'balanced';
  const combined = [
    shot.cameraMovement,
    shot.cameraLens,
    shot.lighting,
    shot.subjectAction,
    shot.dialogueText,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  let picked: CinematicMotionProfileId = 'zoom_in';

  if (options.isFirstShot && !/close[- ]?up|macro|tight/.test(combined)) {
    picked = 'wide_establish';
  } else if (/tilt\s*up|crane\s*up|look\s*up|low\s*angle/.test(combined)) {
    picked = 'tilt_up';
  } else if (/tilt\s*down|crane\s*down|overhead|bird/.test(combined)) {
    picked = 'tilt_down';
  } else if (/pan\s*left|track\s*left|left\s*to\s*right\s*reverse/.test(combined)) {
    picked = 'pan_left';
  } else if (/pan\s*right|track\s*right|tracking/.test(combined)) {
    picked = 'pan_right';
  } else if (/pull\s*(back|out)|dolly\s*out|zoom\s*out/.test(combined)) {
    picked = options.isLastShot ? 'zoom_out' : 'mystery_reveal';
  } else if (/mystery|shadow|fog|dark|night|secret|whisper|রহস্য|অন্ধকার/.test(combined)) {
    picked = 'mystery_reveal';
  } else if (/sad|cry|grief|lonely|quiet|tear|memory|দুঃখ|কান্না|নীরব|স্মৃতি/.test(combined)) {
    picked = 'slow_emotional';
  } else if (/run|chase|urgent|shout|fight|angry|storm|দৌড়|রাগ|ঝড়|দ্রুত/.test(combined)) {
    picked = 'action_push';
  } else if (/close[- ]?up|portrait|85mm|face|eyes|reaction/.test(combined)) {
    picked = 'closeup_drift';
  } else if (/50mm|speak|dialogue|talk|conversation/.test(combined)) {
    picked = 'subject_focus';
  } else if (/diagonal|drift|glide/.test(combined)) {
    picked = shot.index % 2 === 0 ? 'diagonal_tr_bl' : 'diagonal_tl_br';
  } else if (options.isLastShot) {
    picked = 'zoom_out';
  } else {
    const cycle: CinematicMotionProfileId[] = [
      'zoom_in',
      'pan_right',
      'subject_focus',
      'pan_left',
      'diagonal_tl_br',
      'zoom_out',
    ];
    picked = cycle[(Math.max(1, shot.index) - 1) % cycle.length];
  }

  // Avoid repeating the exact same motion on back-to-back shots.
  if (options.previousProfile && picked === options.previousProfile) {
    const fallbacks: Record<CinematicMotionProfileId, CinematicMotionProfileId> = {
      zoom_in: 'pan_right',
      zoom_out: 'diagonal_tr_bl',
      pan_left: 'zoom_in',
      pan_right: 'subject_focus',
      tilt_up: 'pan_right',
      tilt_down: 'zoom_in',
      diagonal_tl_br: 'diagonal_tr_bl',
      diagonal_tr_bl: 'pan_left',
      subject_focus: 'closeup_drift',
      wide_establish: 'pan_right',
      closeup_drift: 'slow_emotional',
      slow_emotional: 'zoom_out',
      mystery_reveal: 'tilt_up',
      action_push: 'pan_left',
    };
    picked = fallbacks[picked];
  }

  const spec = getMovementProfile(picked);
  const { zoomStart, zoomEnd } = scaleZoomDelta(spec, intensity);

  // Restrained emotion-sensitive transitions (avoid flashy gimmicks).
  let transitionOut: CinematicTransitionType = 'fade';
  let transitionDurationSeconds = 0.45;
  if (options.isLastShot) {
    transitionOut = 'cut';
    transitionDurationSeconds = 0;
  } else if (picked === 'action_push') {
    transitionOut = 'cut';
    transitionDurationSeconds = 0;
  } else if (picked === 'slow_emotional' || picked === 'mystery_reveal') {
    transitionOut = 'dissolve';
    transitionDurationSeconds = 0.7;
  } else if (picked === 'pan_left' || picked === 'pan_right') {
    transitionOut = 'smoothleft';
    transitionDurationSeconds = 0.45;
  }

  const safeDur = clamp(Number(shot.durationSeconds) || 4, 0.5, 120);
  if (transitionDurationSeconds > safeDur * 0.35) {
    transitionDurationSeconds = Number((safeDur * 0.25).toFixed(2));
    if (transitionDurationSeconds < 0.2) {
      transitionOut = 'cut';
      transitionDurationSeconds = 0;
    }
  }

  const hasTrueLayers = countValidLayerFiles(options.layers) >= 2;
  return {
    shotId: shot.id,
    profileId: spec.id,
    profileLabel: spec.label,
    intensity,
    zoomStart,
    zoomEnd,
    panXStart: spec.panXStart,
    panXEnd: spec.panXEnd,
    panYStart: spec.panYStart,
    panYEnd: spec.panYEnd,
    durationSeconds: safeDur,
    transitionOut,
    transitionDurationSeconds,
    parallaxMode: hasTrueLayers ? 'layered_parallax' : 'ken_burns_flat',
    parallaxHonestyNote: hasTrueLayers
      ? 'True layered parallax enabled from distinct foreground/midground/background image layers.'
      : FLAT_IMAGE_HONESTY_NOTE,
    sourceCameraHint: shot.cameraMovement || 'auto',
  };
}

export function buildShotMovementPlan(
  shots: CinematicShotPlan[],
  options: {
    intensity?: MovementIntensity;
    layersByShotId?: Record<string, ShotLayerAssets | null | undefined>;
  } = {},
): ShotMovementPlan[] {
  const plan: ShotMovementPlan[] = [];
  let prev: CinematicMotionProfileId | null = null;
  for (let i = 0; i < shots.length; i += 1) {
    const shot = shots[i];
    const item = selectMotionProfileForShot(shot, {
      previousProfile: prev,
      intensity: options.intensity ?? 'balanced',
      isFirstShot: i === 0,
      isLastShot: i === shots.length - 1,
      layers: options.layersByShotId?.[shot.id] ?? null,
    });
    plan.push(item);
    prev = item.profileId;
  }
  return plan;
}

export function countValidLayerFiles(layers?: ShotLayerAssets | null): number {
  if (!layers) return 0;
  const candidates = [layers.backgroundPath, layers.midgroundPath, layers.foregroundPath]
    .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    .map((p) => path.resolve(p));
  const uniqueExisting = new Set<string>();
  for (const p of candidates) {
    if (fs.existsSync(p) && fs.statSync(p).size > 0) {
      uniqueExisting.add(p);
    }
  }
  return uniqueExisting.size;
}

/**
 * Builds a deterministic, border-free FFmpeg Ken Burns filter graph for a single flat image.
 * Pre-scales to a bounded working canvas to reduce integer-pixel zoompan jitter and avoid
 * excessive RAM use on small Linux runners.
 */
export function buildKenBurnsFilterGraph(input: {
  width: number;
  height: number;
  fps: number;
  plan: ShotMovementPlan;
}): {
  mode: 'ken_burns_flat';
  filter: string;
  totalFrames: number;
  width: number;
  height: number;
  fps: number;
  honestyNote: string;
} {
  const width = makeEven(input.width);
  const height = makeEven(input.height);
  const fps = clamp(Math.round(input.fps), 12, 60);
  const duration = clamp(Number(input.plan.durationSeconds) || 4, 0.5, 120);
  const totalFrames = Math.max(1, Math.round(duration * fps));
  const denom = Math.max(1, totalFrames - 1);

  const z0 = clamp(input.plan.zoomStart, 1.0, 1.35);
  const z1 = clamp(input.plan.zoomEnd, 1.0, 1.35);
  const px0 = clamp(input.plan.panXStart, 0, 1);
  const px1 = clamp(input.plan.panXEnd, 0, 1);
  const py0 = clamp(input.plan.panYStart, 0, 1);
  const py1 = clamp(input.plan.panYEnd, 0, 1);

  // Bounded 2x oversample max 2560px wide for smooth sub-pixel panning without blowing RAM.
  const oversampleScale = Math.min(2, 2560 / width);
  const workW = makeEven(width * oversampleScale, width, 2560);
  const workH = makeEven(height * oversampleScale, height, 1440);

  // Smooth cosine ease-in-out progress: p = 0.5 - 0.5*cos(PI*on/denom)
  const progressExpr = `(0.5-0.5*cos(PI*on/${denom}))`;
  const zExpr = `${z0.toFixed(4)}+(${(z1 - z0).toFixed(4)})*${progressExpr}`;
  const xExpr = `(iw-iw/zoom)*(${px0.toFixed(4)}+(${(px1 - px0).toFixed(4)})*${progressExpr})`;
  const yExpr = `(ih-ih/zoom)*(${py0.toFixed(4)}+(${(py1 - py0).toFixed(4)})*${progressExpr})`;

  const filter = [
    `scale=${workW}:${workH}:force_original_aspect_ratio=increase`,
    `crop=${workW}:${workH}`,
    `zoompan=z='${zExpr}':x='${xExpr}':y='${yExpr}':d=${totalFrames}:s=${width}x${height}:fps=${fps}`,
    `trim=duration=${duration.toFixed(3)}`,
    'setpts=PTS-STARTPTS',
    'setsar=1',
    'format=yuv420p',
  ].join(',');

  return {
    mode: 'ken_burns_flat',
    filter,
    totalFrames,
    width,
    height,
    fps,
    honestyNote: FLAT_IMAGE_HONESTY_NOTE,
  };
}

/**
 * Builds an FFmpeg filter graph for TRUE layered parallax ONLY when >= 2 distinct
 * layer files exist on disk (e.g. background + midground/foreground PNGs with alpha).
 * If only a single flattened image is supplied, it honestly falls back to Ken Burns.
 */
export function buildLayeredParallaxFilterGraph(input: {
  width: number;
  height: number;
  fps: number;
  plan: ShotMovementPlan;
  layers?: ShotLayerAssets | null;
}): {
  mode: ParallaxMode;
  inputPaths: string[];
  filterComplex: string;
  outputLabel: string;
  totalFrames: number;
  honestyNote: string;
} {
  const width = makeEven(input.width);
  const height = makeEven(input.height);
  const fps = clamp(Math.round(input.fps), 12, 60);
  const duration = clamp(Number(input.plan.durationSeconds) || 4, 0.5, 120);
  const totalFrames = Math.max(1, Math.round(duration * fps));
  const denom = Math.max(1, totalFrames - 1);

  const orderedLayers: Array<{ path: string; speedMultiplier: number; zoomMultiplier: number; label: string }> = [];
  if (input.layers?.backgroundPath && fs.existsSync(input.layers.backgroundPath)) {
    orderedLayers.push({ path: path.resolve(input.layers.backgroundPath), speedMultiplier: 0.3, zoomMultiplier: 0.4, label: 'bg' });
  }
  if (input.layers?.midgroundPath && fs.existsSync(input.layers.midgroundPath)) {
    const resolved = path.resolve(input.layers.midgroundPath);
    if (!orderedLayers.some((l) => l.path === resolved)) {
      orderedLayers.push({ path: resolved, speedMultiplier: 0.7, zoomMultiplier: 0.8, label: 'mid' });
    }
  }
  if (input.layers?.foregroundPath && fs.existsSync(input.layers.foregroundPath)) {
    const resolved = path.resolve(input.layers.foregroundPath);
    if (!orderedLayers.some((l) => l.path === resolved)) {
      orderedLayers.push({ path: resolved, speedMultiplier: 1.15, zoomMultiplier: 1.2, label: 'fg' });
    }
  }

  if (orderedLayers.length < 2) {
    const kb = buildKenBurnsFilterGraph({ width, height, fps, plan: input.plan });
    const singlePath = orderedLayers[0]?.path ?? input.layers?.backgroundPath ?? '';
    return {
      mode: 'ken_burns_flat',
      inputPaths: singlePath ? [singlePath] : [],
      filterComplex: `[0:v]${kb.filter}[outv]`,
      outputLabel: '[outv]',
      totalFrames: kb.totalFrames,
      honestyNote: FLAT_IMAGE_HONESTY_NOTE,
    };
  }

  const progressExpr = `(0.5-0.5*cos(PI*on/${denom}))`;
  const parts: string[] = [];
  const baseWorkW = makeEven(width * 1.25, width, 2400);
  const baseWorkH = makeEven(height * 1.25, height, 1350);
  const dxBase = (input.plan.panXEnd - input.plan.panXStart) * 0.6;
  const dyBase = (input.plan.panYEnd - input.plan.panYStart) * 0.4;
  const dzBase = input.plan.zoomEnd - input.plan.zoomStart;

  orderedLayers.forEach((layer, idx) => {
    const z0 = clamp(1.0 + (input.plan.zoomStart - 1.0) * layer.zoomMultiplier, 1.0, 1.35);
    const z1 = clamp(z0 + dzBase * layer.zoomMultiplier, 1.0, 1.35);
    const px0 = clamp(0.5 - (dxBase * layer.speedMultiplier) / 2, 0.05, 0.95);
    const px1 = clamp(0.5 + (dxBase * layer.speedMultiplier) / 2, 0.05, 0.95);
    const py0 = clamp(0.5 - (dyBase * layer.speedMultiplier) / 2, 0.05, 0.95);
    const py1 = clamp(0.5 + (dyBase * layer.speedMultiplier) / 2, 0.05, 0.95);
    const zExpr = `${z0.toFixed(4)}+(${(z1 - z0).toFixed(4)})*${progressExpr}`;
    const xExpr = `(iw-iw/zoom)*(${px0.toFixed(4)}+(${(px1 - px0).toFixed(4)})*${progressExpr})`;
    const yExpr = `(ih-ih/zoom)*(${py0.toFixed(4)}+(${(py1 - py0).toFixed(4)})*${progressExpr})`;
    const fmt = idx === 0 ? 'yuv420p' : 'yuva420p';
    parts.push(
      `[${idx}:v]scale=${baseWorkW}:${baseWorkH}:force_original_aspect_ratio=increase,crop=${baseWorkW}:${baseWorkH},format=${fmt},zoompan=z='${zExpr}':x='${xExpr}':y='${yExpr}':d=${totalFrames}:s=${width}x${height}:fps=${fps},trim=duration=${duration.toFixed(3)},setpts=PTS-STARTPTS[${layer.label}]`,
    );
  });

  let currentLabel = `[${orderedLayers[0].label}]`;
  for (let i = 1; i < orderedLayers.length; i += 1) {
    const nextLabel = `[${orderedLayers[i].label}]`;
    const outLabel = i === orderedLayers.length - 1 ? '[comp]' : `[ov${i}]`;
    parts.push(`${currentLabel}${nextLabel}overlay=0:0:shortest=1:format=auto${outLabel}`);
    currentLabel = outLabel;
  }
  parts.push(`${currentLabel}setsar=1,format=yuv420p[outv]`);

  return {
    mode: 'layered_parallax',
    inputPaths: orderedLayers.map((l) => l.path),
    filterComplex: parts.join(';'),
    outputLabel: '[outv]',
    totalFrames,
    honestyNote: `True layered parallax applied across ${orderedLayers.length} distinct layer assets (bg/mid/fg differential motion).`,
  };
}

/**
 * Renders a single animated shot clip MP4 from a still image (or true layer PNGs) via FFmpeg.
 */
export async function renderCinematicShotClip(input: {
  imagePath: string;
  layers?: ShotLayerAssets | null;
  outputMp4Path: string;
  width: number;
  height: number;
  fps: number;
  plan: ShotMovementPlan;
  threads?: number;
  crf?: number;
  /** Skip re-rendering if outputMp4Path already exists and looks valid. */
  skipIfValidExisting?: boolean;
}): Promise<{
  ok: boolean;
  outputMp4Path: string;
  mode: ParallaxMode;
  honestyNote: string;
  sizeBytes: number;
  reused?: boolean;
  error: string | null;
}> {
  if (input.skipIfValidExisting && fs.existsSync(input.outputMp4Path)) {
    const existingSize = fs.statSync(input.outputMp4Path).size;
    if (existingSize >= 2048) {
      const hasLayersExisting = countValidLayerFiles(input.layers) >= 2;
      return {
        ok: true,
        outputMp4Path: input.outputMp4Path,
        mode: hasLayersExisting ? 'layered_parallax' : 'ken_burns_flat',
        honestyNote: hasLayersExisting
          ? 'Reused validated layered parallax clip.'
          : FLAT_IMAGE_HONESTY_NOTE,
        sizeBytes: existingSize,
        reused: true,
        error: null,
      };
    }
  }

  const resolvedImage = path.resolve(input.imagePath);
  if (!fs.existsSync(resolvedImage)) {
    return {
      ok: false,
      outputMp4Path: input.outputMp4Path,
      mode: 'ken_burns_flat',
      honestyNote: FLAT_IMAGE_HONESTY_NOTE,
      sizeBytes: 0,
      error: `Source image not found: ${path.basename(resolvedImage)}`,
    };
  }

  fs.mkdirSync(path.dirname(input.outputMp4Path), { recursive: true });
  const threads = clamp(Math.round(input.threads ?? 2), 1, 4);
  const crf = clamp(Math.round(input.crf ?? 23), 18, 30);

  const hasLayers = countValidLayerFiles(input.layers) >= 2;
  let args: string[];
  let mode: ParallaxMode;
  let honestyNote: string;

  if (hasLayers && input.layers) {
    const graph = buildLayeredParallaxFilterGraph({
      width: input.width,
      height: input.height,
      fps: input.fps,
      plan: input.plan,
      layers: input.layers,
    });
    mode = graph.mode;
    honestyNote = graph.honestyNote;
    const inputArgs: string[] = [];
    for (const p of graph.inputPaths) {
      inputArgs.push('-i', p);
    }
    args = [
      '-y',
      ...inputArgs,
      '-filter_complex',
      graph.filterComplex,
      '-map',
      graph.outputLabel,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      String(crf),
      '-pix_fmt',
      'yuv420p',
      '-r',
      String(clamp(Math.round(input.fps), 12, 60)),
      '-threads',
      String(threads),
      '-movflags',
      '+faststart',
      '-an',
      input.outputMp4Path,
    ];
  } else {
    const kb = buildKenBurnsFilterGraph({
      width: input.width,
      height: input.height,
      fps: input.fps,
      plan: input.plan,
    });
    mode = kb.mode;
    honestyNote = kb.honestyNote;
    args = [
      '-y',
      '-i',
      resolvedImage,
      '-vf',
      kb.filter,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      String(crf),
      '-pix_fmt',
      'yuv420p',
      '-r',
      String(kb.fps),
      '-threads',
      String(threads),
      '-movflags',
      '+faststart',
      '-an',
      input.outputMp4Path,
    ];
  }

  try {
    await execFileAsync('ffmpeg', args, { timeout: 120_000, maxBuffer: 2 * 1024 * 1024 });
    const sizeBytes = fs.existsSync(input.outputMp4Path) ? fs.statSync(input.outputMp4Path).size : 0;
    if (sizeBytes < 1024) {
      return {
        ok: false,
        outputMp4Path: input.outputMp4Path,
        mode,
        honestyNote,
        sizeBytes,
        error: 'FFmpeg produced an empty or corrupted shot MP4.',
      };
    }
    return {
      ok: true,
      outputMp4Path: input.outputMp4Path,
      mode,
      honestyNote,
      sizeBytes,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      outputMp4Path: input.outputMp4Path,
      mode,
      honestyNote,
      sizeBytes: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function computeExpectedAssembledDuration(
  segments: Array<{ durationSeconds: number; transitionOut: CinematicTransitionType; transitionDurationSeconds: number }>,
): number {
  let total = 0;
  for (let i = 0; i < segments.length; i += 1) {
    const segDur = Math.max(0.5, segments[i].durationSeconds);
    total += segDur;
    if (i < segments.length - 1 && segments[i].transitionOut !== 'cut' && segments[i].transitionDurationSeconds >= 0.15) {
      const nextDur = Math.max(0.5, segments[i + 1].durationSeconds);
      total -= Math.max(0.15, Math.min(segments[i].transitionDurationSeconds, segDur * 0.35, nextDur * 0.35));
    }
  }
  return Number(Math.max(0.5, total).toFixed(3));
}

export interface SegmentTimelineOffset {
  index: number;
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  overlapAfterSeconds: number;
}

/**
 * Computes exact per-shot timeline start/end offsets matching assembleCinematicEpisode()
 * xfade overlap math so subtitles remain locked to the final assembled MP4 timeline.
 */
export function computeTimelineOffsets(
  segments: Array<{ durationSeconds: number; transitionOut: CinematicTransitionType; transitionDurationSeconds: number }>,
): SegmentTimelineOffset[] {
  const offsets: SegmentTimelineOffset[] = [];
  const usesAnyXfade = segments
    .slice(0, -1)
    .some((s) => s.transitionOut !== 'cut' && s.transitionDurationSeconds >= 0.15);

  let cursor = 0;
  for (let i = 0; i < segments.length; i += 1) {
    const dur = Math.max(0.5, segments[i].durationSeconds);
    let overlapAfter = 0;
    if (usesAnyXfade && i < segments.length - 1) {
      const nextDur = Math.max(0.5, segments[i + 1].durationSeconds);
      overlapAfter =
        segments[i].transitionOut === 'cut'
          ? 0.05
          : Math.max(0.15, Math.min(segments[i].transitionDurationSeconds, dur * 0.35, nextDur * 0.35));
    }
    const startSeconds = Number(cursor.toFixed(3));
    const endSeconds = Number((cursor + dur).toFixed(3));
    offsets.push({
      index: i,
      startSeconds,
      endSeconds,
      durationSeconds: dur,
      overlapAfterSeconds: Number(overlapAfter.toFixed(3)),
    });
    cursor = Math.max(0, cursor + dur - overlapAfter);
  }
  return offsets;
}

/**
 * Assembles multiple animated shot MP4 clips with restrained xfade/concat transitions
 * and optionally muxes a pre-mixed WAV audio track locked to the exact episode duration.
 */
export async function assembleCinematicEpisode(input: {
  segments: Array<{
    clipPath: string;
    durationSeconds: number;
    transitionOut: CinematicTransitionType;
    transitionDurationSeconds: number;
  }>;
  audioWavPath?: string | null;
  outputMp4Path: string;
  width: number;
  height: number;
  fps: number;
  threads?: number;
  crf?: number;
}): Promise<{
  ok: boolean;
  outputMp4Path: string;
  expectedDurationSeconds: number;
  sizeBytes: number;
  error: string | null;
}> {
  if (input.segments.length === 0) {
    return {
      ok: false,
      outputMp4Path: input.outputMp4Path,
      expectedDurationSeconds: 0,
      sizeBytes: 0,
      error: 'No animated shot clips provided for cinematic assembly.',
    };
  }
  for (const seg of input.segments) {
    if (!fs.existsSync(seg.clipPath)) {
      return {
        ok: false,
        outputMp4Path: input.outputMp4Path,
        expectedDurationSeconds: 0,
        sizeBytes: 0,
        error: `Missing shot clip: ${path.basename(seg.clipPath)}`,
      };
    }
  }

  fs.mkdirSync(path.dirname(input.outputMp4Path), { recursive: true });
  const width = makeEven(input.width);
  const height = makeEven(input.height);
  const fps = clamp(Math.round(input.fps), 12, 60);
  const threads = clamp(Math.round(input.threads ?? 2), 1, 4);
  const crf = clamp(Math.round(input.crf ?? 23), 18, 30);
  const expectedDurationSeconds = computeExpectedAssembledDuration(input.segments);

  const inputArgs: string[] = [];
  for (const seg of input.segments) {
    inputArgs.push('-i', path.resolve(seg.clipPath));
  }
  const hasAudio = Boolean(input.audioWavPath && fs.existsSync(input.audioWavPath));
  if (hasAudio && input.audioWavPath) {
    inputArgs.push('-i', path.resolve(input.audioWavPath));
  }

  const filters: string[] = [];
  for (let i = 0; i < input.segments.length; i += 1) {
    filters.push(
      `[${i}:v]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=${fps},setsar=1,format=yuv420p,setpts=PTS-STARTPTS[v${i}]`,
    );
  }

  let videoOutLabel = '[v0]';
  if (input.segments.length > 1) {
    const usesAnyXfade = input.segments
      .slice(0, -1)
      .some((s) => s.transitionOut !== 'cut' && s.transitionDurationSeconds >= 0.15);

    if (!usesAnyXfade) {
      const concatInputs = input.segments.map((_, i) => `[v${i}]`).join('');
      filters.push(`${concatInputs}concat=n=${input.segments.length}:v=1:a=0[vout]`);
      videoOutLabel = '[vout]';
    } else {
      let runningLabel = '[v0]';
      let timelineCursor = input.segments[0].durationSeconds;
      for (let i = 0; i < input.segments.length - 1; i += 1) {
        const seg = input.segments[i];
        const nextLabel = `[v${i + 1}]`;
        const isLastJoin = i === input.segments.length - 2;
        const outLabel = isLastJoin ? '[vout]' : `[vx${i}]`;
        const xfadeType =
          seg.transitionOut === 'dissolve'
            ? 'dissolve'
            : seg.transitionOut === 'smoothleft'
              ? 'smoothleft'
              : 'fade';
        const transDur =
          seg.transitionOut === 'cut'
            ? 0.05
            : Math.max(0.15, Math.min(seg.transitionDurationSeconds, seg.durationSeconds * 0.35, input.segments[i + 1].durationSeconds * 0.35));
        const offset = Math.max(0.05, Number((timelineCursor - transDur).toFixed(3)));
        filters.push(
          `${runningLabel}${nextLabel}xfade=transition=${xfadeType}:duration=${transDur.toFixed(3)}:offset=${offset.toFixed(3)}${outLabel}`,
        );
        runningLabel = outLabel;
        timelineCursor = offset + input.segments[i + 1].durationSeconds;
      }
      videoOutLabel = '[vout]';
    }
  }

  const args: string[] = [
    '-y',
    ...inputArgs,
    '-filter_complex',
    filters.join(';'),
    '-map',
    videoOutLabel,
  ];

  if (hasAudio) {
    const audioIdx = input.segments.length;
    args.push('-map', `${audioIdx}:a:0`, '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2', '-shortest');
  } else {
    args.push('-an');
  }

  args.push(
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    String(crf),
    '-pix_fmt',
    'yuv420p',
    '-r',
    String(fps),
    '-threads',
    String(threads),
    '-movflags',
    '+faststart',
    input.outputMp4Path,
  );

  try {
    await execFileAsync('ffmpeg', args, { timeout: 300_000, maxBuffer: 4 * 1024 * 1024 });
    const sizeBytes = fs.existsSync(input.outputMp4Path) ? fs.statSync(input.outputMp4Path).size : 0;
    if (sizeBytes < 1024) {
      return {
        ok: false,
        outputMp4Path: input.outputMp4Path,
        expectedDurationSeconds,
        sizeBytes,
        error: 'Assembled cinematic MP4 is too small or corrupt.',
      };
    }
    return {
      ok: true,
      outputMp4Path: input.outputMp4Path,
      expectedDurationSeconds,
      sizeBytes,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      outputMp4Path: input.outputMp4Path,
      expectedDurationSeconds,
      sizeBytes: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
