import type { EpisodeManifest, LipSyncCue, MouthViseme } from '../../server/engines/cartoon2d/types.ts';

const ALL_EIGHT_VISEMES: readonly MouthViseme[] = [
  'closed',
  'mbp',
  'fv',
  'oo',
  'oh',
  'ee',
  'wide',
  'ah',
] as const;

function buildSequentialVisemeCues(speakerId: string, fps: number, framesPerViseme = 12): LipSyncCue[] {
  return ALL_EIGHT_VISEMES.map((viseme, idx) => {
    const startFrame = idx * framesPerViseme;
    const endFrame = startFrame + framesPerViseme;
    const opennessByViseme: Record<MouthViseme, number> = {
      closed: 0.0,
      mbp: 0.06,
      fv: 0.25,
      oo: 0.42,
      oh: 0.62,
      ee: 0.48,
      wide: 0.80,
      ah: 0.95,
    };
    return {
      speakerId,
      startFrame,
      endFrame,
      viseme,
      openness: opennessByViseme[viseme],
    };
  });
}

/**
 * Isolated deterministic diagnostic episode for real Synfig CLI rendering of synfig-rig-v2.
 * Covers:
 * - One fully articulated character (Aria)
 * - Standing, walking, stopping, turning, running, jumping
 * - Opposite arm and leg swing during walk/run
 * - Multiple facial expressions (neutral, happy, surprised, thinking, angry, sad)
 * - All eight mouth visemes (closed, mbp, fv, oo, oh, ee, wide, ah)
 * - Indoor (cozy_room, classroom) and outdoor (Bangladeshi village, mountain_path, night_street, studio_dusk)
 * - Five parallax planes (Plane_0_Sky .. Plane_4_Foreground)
 * - Camera pan_right, pan_left, zoom_in, zoom_out, shake, and static+target tracking
 * - Morning, day, dusk, and night lighting
 *
 * Explicitly opts into synfig-rig-v2 without modifying production defaults.
 */
export function createRigV2VerificationManifest(): EpisodeManifest {
  const fps = 24;
  const width = 640;
  const height = 360;

  return {
    schemaVersion: 1,
    id: 'diag_rig_v2_verification',
    title: 'FrameForge synfig-rig-v2 Isolated Render Verification',
    synopsis: 'Deterministic diagnostic episode testing Phase 1A synfig-rig-v2 under real Synfig CLI rendering.',
    genre: 'diagnostic',
    audience: 'engineering',
    language: 'en-US',
    fps,
    width,
    height,
    targetDurationSeconds: 24,
    totalPlannedDurationSeconds: 24,
    engine: 'synfig',
    secondaryEngineEvaluated: {
      name: 'OpenToonz',
      adopted: false,
      rationale: 'Preserved Synfig CLI renderer for Phase 1A verification.',
    },
    rigCompilerVersion: 'synfig-rig-v2',
    createdAt: '2026-12-28T00:00:00.000Z',
    storyArc: {
      hook: 'Diagnostic locomotion & turn check',
      setup: 'All eight visemes close-up check',
      conflict: 'Indoor dusk & camera shake check',
      climax: 'Outdoor night & run-stop-jump check',
      resolution: 'Automated artifact & frame capture',
    },
    characters: [
      {
        id: 'aria',
        name: 'Aria',
        role: 'diagnostic_actor',
        description: 'Single articulated test character with high-contrast outfit for visual inspection',
        personality: 'Expressive',
        voiceId: 'Kore',
        voiceStyle: 'Clear',
        heightScale: 1.0,
        buildScale: 1.0,
        palette: {
          skinHex: '#F3C8A4',
          hairHex: '#1E293B',
          shirtHex: '#2563EB',
          pantsHex: '#0F172A',
          accentHex: '#F59E0B',
        },
        rigVersion: 'synfig-rig-v2',
        preferredView: 'three_quarter',
      },
    ],
    scenes: [
      {
        id: 'v2_scene_01_locomotion_morning',
        index: 1,
        title: 'Bangladeshi Village Morning: Stand, Walk, Stop, Turn',
        durationSeconds: 5,
        backgroundPreset: 'sunny_park',
        backgroundDescription: 'Bangladeshi village homestead beside green paddy fields, tin-roof houses, palms and a pond in warm morning light.',
        timeOfDay: 'morning',
        cameraMove: 'pan_right',
        transitionOut: 'fade',
        transitionDurationSeconds: 0.3,
        rigCompilerVersion: 'synfig-rig-v2',
        environmentSpec: { kind: 'outdoor', environmentType: 'village', weather: 'none' },
        actionSummary: 'Aria stands, walks right with opposite arm/leg swing, stops, turns left, and waves through a Bangladeshi village courtyard.',
        dialogue: [],
        musicCues: [{ mood: 'upbeat', intensity: 0.25, startOffsetSeconds: 0, durationSeconds: 5 }],
        characters: [
          {
            characterId: 'aria',
            positionX: -1.5,
            facing: 'right',
            expression: 'happy',
            action: 'idle',
            view: 'three_quarter',
            rigVersion: 'synfig-rig-v2',
            gaze: { mode: 'camera' },
            beats: [
              {
                id: 'stand_start',
                startOffsetSeconds: 0.0,
                durationSeconds: 0.8,
                action: 'stand',
                expression: 'happy',
                gaze: { mode: 'camera' },
              },
              {
                id: 'walk_right',
                startOffsetSeconds: 0.8,
                durationSeconds: 2.2,
                action: 'walk',
                targetX: 1.1,
                targetFacing: 'right',
                expression: 'neutral',
                gaze: { mode: 'right' },
              },
              {
                id: 'stop_hold',
                startOffsetSeconds: 3.0,
                durationSeconds: 0.9,
                action: 'stand',
                expression: 'surprised',
                gaze: { mode: 'right' },
              },
              {
                id: 'turn_wave',
                startOffsetSeconds: 3.9,
                durationSeconds: 1.1,
                action: 'wave',
                targetFacing: 'left',
                expression: 'happy',
                gaze: { mode: 'left' },
              },
            ],
          },
        ],
      },
      {
        id: 'v2_scene_02_visemes_day',
        index: 2,
        title: 'Outdoor Day: All Eight Mouth Visemes',
        durationSeconds: 4,
        backgroundPreset: 'mountain_path',
        backgroundDescription: 'Outdoor mountain path in bright daytime lighting for mouth viseme clarity.',
        timeOfDay: 'day',
        cameraMove: 'zoom_in',
        transitionOut: 'fade',
        transitionDurationSeconds: 0.3,
        rigCompilerVersion: 'synfig-rig-v2',
        actionSummary: 'Aria faces front and cycles cleanly through all 8 mouth visemes (12 frames each).',
        dialogue: [],
        musicCues: [{ mood: 'calm', intensity: 0.2, startOffsetSeconds: 0, durationSeconds: 4 }],
        lipSyncCues: buildSequentialVisemeCues('aria', fps, 12),
        characters: [
          {
            characterId: 'aria',
            positionX: 0.0,
            facing: 'right',
            expression: 'neutral',
            action: 'talk',
            view: 'front',
            rigVersion: 'synfig-rig-v2',
            gaze: { mode: 'camera' },
            beats: [
              {
                id: 'expr_neutral',
                startOffsetSeconds: 0.0,
                durationSeconds: 2.0,
                action: 'talk',
                expression: 'neutral',
                gaze: { mode: 'camera' },
              },
              {
                id: 'expr_happy',
                startOffsetSeconds: 2.0,
                durationSeconds: 2.0,
                action: 'talk',
                expression: 'happy',
                gaze: { mode: 'camera' },
              },
            ],
          },
        ],
      },
      {
        id: 'v2_scene_03_indoor_dusk',
        index: 3,
        title: 'Indoor Cozy Room: Dusk & Pan Left',
        durationSeconds: 4,
        backgroundPreset: 'cozy_room',
        backgroundDescription: 'Indoor cozy living room with bookshelf, sofa, window light, and curtains.',
        timeOfDay: 'dusk',
        cameraMove: 'pan_left',
        transitionOut: 'fade',
        transitionDurationSeconds: 0.3,
        rigCompilerVersion: 'synfig-rig-v2',
        environmentSpec: { kind: 'indoor' },
        actionSummary: 'Aria walks left indoors at dusk, stops, and reacts thoughtfully.',
        dialogue: [],
        musicCues: [{ mood: 'mysterious', intensity: 0.25, startOffsetSeconds: 0, durationSeconds: 4 }],
        lipSyncCues: [
          { speakerId: 'aria', startFrame: 48, endFrame: 60, viseme: 'ee', openness: 0.45 },
          { speakerId: 'aria', startFrame: 60, endFrame: 72, viseme: 'oh', openness: 0.65 },
          { speakerId: 'aria', startFrame: 72, endFrame: 84, viseme: 'ah', openness: 0.9 },
          { speakerId: 'aria', startFrame: 84, endFrame: 95, viseme: 'closed', openness: 0.0 },
        ],
        characters: [
          {
            characterId: 'aria',
            positionX: 1.2,
            facing: 'left',
            expression: 'thinking',
            action: 'idle',
            view: 'three_quarter',
            rigVersion: 'synfig-rig-v2',
            gaze: { mode: 'left' },
            beats: [
              {
                id: 'walk_left_indoor',
                startOffsetSeconds: 0.0,
                durationSeconds: 1.8,
                action: 'walk',
                targetX: -0.7,
                targetFacing: 'left',
                expression: 'thinking',
                gaze: { mode: 'left' },
              },
              {
                id: 'stop_think_talk',
                startOffsetSeconds: 1.8,
                durationSeconds: 2.2,
                action: 'talk',
                expression: 'thinking',
                gaze: { mode: 'up' },
              },
            ],
          },
        ],
      },
      {
        id: 'v2_scene_04_indoor_classroom_shake',
        index: 4,
        title: 'Indoor Classroom: Camera Shake & Angry Expression',
        durationSeconds: 3,
        backgroundPreset: 'classroom',
        backgroundDescription: 'Indoor classroom with chalkboard, desk, window, and curtains under camera shake.',
        timeOfDay: 'day',
        cameraMove: 'shake',
        cameraShakeIntensity: 0.85,
        transitionOut: 'fade',
        transitionDurationSeconds: 0.25,
        rigCompilerVersion: 'synfig-rig-v2',
        environmentSpec: { kind: 'indoor' },
        actionSummary: 'Aria points firmly during a damped camera shake test.',
        dialogue: [],
        musicCues: [{ mood: 'dramatic', intensity: 0.35, startOffsetSeconds: 0, durationSeconds: 3 }],
        lipSyncCues: [
          { speakerId: 'aria', startFrame: 10, endFrame: 24, viseme: 'ah', openness: 0.92 },
          { speakerId: 'aria', startFrame: 24, endFrame: 36, viseme: 'mbp', openness: 0.05 },
          { speakerId: 'aria', startFrame: 36, endFrame: 52, viseme: 'wide', openness: 0.82 },
        ],
        characters: [
          {
            characterId: 'aria',
            positionX: -0.4,
            facing: 'right',
            expression: 'angry',
            action: 'point',
            view: 'three_quarter',
            rigVersion: 'synfig-rig-v2',
            gaze: { mode: 'right' },
          },
        ],
      },
      {
        id: 'v2_scene_05_outdoor_night',
        index: 5,
        title: 'Outdoor Night Street: Night Lighting, Profile & Zoom Out',
        durationSeconds: 4,
        backgroundPreset: 'night_street',
        backgroundDescription: 'Outdoor city skyline and lamp posts under night sky with stars.',
        timeOfDay: 'night',
        cameraMove: 'zoom_out',
        transitionOut: 'fade',
        transitionDurationSeconds: 0.3,
        rigCompilerVersion: 'synfig-rig-v2',
        actionSummary: 'Aria walks right in profile under night street lighting with a sad expression.',
        dialogue: [],
        musicCues: [{ mood: 'calm', intensity: 0.22, startOffsetSeconds: 0, durationSeconds: 4 }],
        characters: [
          {
            characterId: 'aria',
            positionX: -1.4,
            facing: 'right',
            expression: 'sad',
            action: 'idle',
            view: 'profile',
            rigVersion: 'synfig-rig-v2',
            gaze: { mode: 'down' },
            beats: [
              {
                id: 'walk_night',
                startOffsetSeconds: 0.0,
                durationSeconds: 2.6,
                action: 'walk',
                targetX: 0.6,
                targetFacing: 'right',
                expression: 'sad',
                gaze: { mode: 'down' },
              },
              {
                id: 'stop_night',
                startOffsetSeconds: 2.6,
                durationSeconds: 1.4,
                action: 'stand',
                expression: 'sad',
                gaze: { mode: 'camera' },
              },
            ],
          },
        ],
      },
      {
        id: 'v2_scene_06_run_jump_dusk',
        index: 6,
        title: 'Outdoor Dusk: Run, Stop, Jump & Target Tracking',
        durationSeconds: 4,
        backgroundPreset: 'studio_dusk',
        backgroundDescription: 'Outdoor dusk studio scene testing running gait, airborne jump shadow pinning, and camera tracking.',
        timeOfDay: 'dusk',
        cameraMove: 'static',
        cameraTargetCharacterId: 'aria',
        transitionOut: 'cut',
        transitionDurationSeconds: 0,
        rigCompilerVersion: 'synfig-rig-v2',
        actionSummary: 'Aria runs right, stops briefly, jumps with ground-pinned shadow, and lands.',
        dialogue: [],
        musicCues: [{ mood: 'resolution', intensity: 0.25, startOffsetSeconds: 0, durationSeconds: 4 }],
        characters: [
          {
            characterId: 'aria',
            positionX: -1.6,
            facing: 'right',
            expression: 'happy',
            action: 'idle',
            view: 'three_quarter',
            rigVersion: 'synfig-rig-v2',
            gaze: { mode: 'right' },
            beats: [
              {
                id: 'run_right',
                startOffsetSeconds: 0.0,
                durationSeconds: 1.8,
                action: 'run',
                targetX: 0.4,
                targetFacing: 'right',
                expression: 'happy',
                gaze: { mode: 'right' },
              },
              {
                id: 'stop_before_jump',
                startOffsetSeconds: 1.8,
                durationSeconds: 0.5,
                action: 'stand',
                expression: 'surprised',
                gaze: { mode: 'up' },
              },
              {
                id: 'jump_up',
                startOffsetSeconds: 2.3,
                durationSeconds: 1.2,
                action: 'jump',
                expression: 'happy',
                gaze: { mode: 'up' },
              },
              {
                id: 'land_celebrate',
                startOffsetSeconds: 3.5,
                durationSeconds: 0.5,
                action: 'celebrate',
                expression: 'happy',
                gaze: { mode: 'camera' },
              },
            ],
          },
        ],
      },
    ],
  };
}

/**
 * Small isolated legacy synfig-rig-v1 compatibility fixture.
 * Confirms the preserved v1 fallback still parses and renders cleanly under Synfig CLI.
 */
export function createRigV1CompatibilityManifest(): EpisodeManifest {
  const fps = 24;
  const width = 640;
  const height = 360;

  return {
    schemaVersion: 1,
    id: 'diag_rig_v1_compat',
    title: 'FrameForge synfig-rig-v1 Legacy Compatibility Fixture',
    synopsis: 'Small deterministic legacy v1 render fixture confirming fallback compatibility.',
    genre: 'diagnostic',
    audience: 'engineering',
    language: 'en-US',
    fps,
    width,
    height,
    targetDurationSeconds: 6,
    totalPlannedDurationSeconds: 6,
    engine: 'synfig',
    secondaryEngineEvaluated: {
      name: 'OpenToonz',
      adopted: false,
      rationale: 'Preserved Synfig CLI renderer.',
    },
    rigCompilerVersion: 'synfig-rig-v1',
    createdAt: '2026-12-28T00:00:00.000Z',
    storyArc: {
      hook: 'Legacy walk-in',
      setup: 'Legacy talk',
      conflict: 'None',
      climax: 'None',
      resolution: 'Compatibility check',
    },
    characters: [
      {
        id: 'mira_v1',
        name: 'Mira',
        role: 'legacy_actor',
        description: 'Legacy v1 compatibility actor',
        personality: 'Optimistic',
        voiceId: 'Kore',
        voiceStyle: 'Warm',
        heightScale: 1.0,
        buildScale: 1.0,
        palette: {
          skinHex: '#F1C7A3',
          hairHex: '#1F2937',
          shirtHex: '#3B82F6',
          pantsHex: '#1E293B',
          accentHex: '#F59E0B',
        },
        rigVersion: 'synfig-rig-v1',
      },
    ],
    scenes: [
      {
        id: 'v1_scene_01_park',
        index: 1,
        title: 'Legacy v1 Walk-In',
        durationSeconds: 3,
        backgroundPreset: 'sunny_park',
        backgroundDescription: 'Legacy v1 sunny park.',
        timeOfDay: 'day',
        cameraMove: 'pan_right',
        transitionOut: 'fade',
        transitionDurationSeconds: 0.3,
        rigCompilerVersion: 'synfig-rig-v1',
        actionSummary: 'Legacy walk_in_left check.',
        dialogue: [],
        musicCues: [{ mood: 'upbeat', intensity: 0.25, startOffsetSeconds: 0, durationSeconds: 3 }],
        characters: [
          {
            characterId: 'mira_v1',
            positionX: -0.4,
            facing: 'right',
            expression: 'happy',
            action: 'walk_in_left',
            rigVersion: 'synfig-rig-v1',
          },
        ],
      },
      {
        id: 'v1_scene_02_dusk',
        index: 2,
        title: 'Legacy v1 Talk',
        durationSeconds: 3,
        backgroundPreset: 'studio_dusk',
        backgroundDescription: 'Legacy v1 studio dusk.',
        timeOfDay: 'dusk',
        cameraMove: 'zoom_in',
        transitionOut: 'cut',
        transitionDurationSeconds: 0,
        rigCompilerVersion: 'synfig-rig-v1',
        actionSummary: 'Legacy talk and mouth scale check.',
        dialogue: [],
        musicCues: [{ mood: 'resolution', intensity: 0.25, startOffsetSeconds: 0, durationSeconds: 3 }],
        lipSyncCues: [
          { speakerId: 'mira_v1', startFrame: 8, endFrame: 20, viseme: 'ah', openness: 0.8 },
          { speakerId: 'mira_v1', startFrame: 24, endFrame: 36, viseme: 'oo', openness: 0.5 },
          { speakerId: 'mira_v1', startFrame: 40, endFrame: 52, viseme: 'ee', openness: 0.6 },
        ],
        characters: [
          {
            characterId: 'mira_v1',
            positionX: 0.0,
            facing: 'right',
            expression: 'thinking',
            action: 'talk',
            rigVersion: 'synfig-rig-v1',
          },
        ],
      },
    ],
  };
}
