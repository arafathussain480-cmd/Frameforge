import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { estimateDialogueDurationSeconds, generateLipSyncCues } from './lipSync.ts';
import { validateAndRepairEpisodeContinuity } from './continuityValidator.ts';
import { buildSceneAudioCues } from './sceneAudioDirector.ts';
import {
  DEFAULT_CARTOON_LANGUAGE,
  buildScriptLanguageInstruction,
  normalizeVoiceLanguage,
  type SupportedVoiceLanguage,
} from '../voiceLanguage.ts';
import { resolveGeminiFallbackModel, runFreeTierChain } from '../fallback/freeTierChain.ts';
import {
  callOpenRouterChatJson,
  normalizeOpenRouterKey,
  parseAndValidateJsonObject,
  redactOpenRouterSecrets,
  resolveOpenRouterModelChain,
} from '../fallback/openRouterClient.ts';
import type {
  BackgroundPreset,
  CameraMoveType,
  CharacterAction,
  CharacterDesign,
  CharacterExpression,
  EpisodeManifest,
  MusicCue,
  RigCompilerVersion,
  SceneSpec,
  SceneTransitionType,
  VoiceId,
} from './types.ts';

function normalizeGeminiKey(raw?: string): string {
  let cleaned = (raw ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  if (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

let cachedAiKey = normalizeGeminiKey(process.env.GEMINI_API_KEY);
// Shared server-side Gemini client for free-tier-eligible story/script planning.
let ai = new GoogleGenAI({
  apiKey: cachedAiKey || undefined,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

function getAiClient(): GoogleGenAI {
  const currentKey = normalizeGeminiKey(process.env.GEMINI_API_KEY);
  if (currentKey !== cachedAiKey) {
    cachedAiKey = currentKey;
    ai = new GoogleGenAI({
      apiKey: currentKey || undefined,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return ai;
}

const VALID_BACKGROUNDS = new Set<BackgroundPreset>([
  'studio_dusk',
  'sunny_park',
  'cozy_room',
  'night_street',
  'classroom',
  'mountain_path',
]);
const VALID_EXPRESSIONS = new Set<CharacterExpression>([
  'neutral',
  'happy',
  'sad',
  'angry',
  'surprised',
  'afraid',
  'confused',
  'excited',
  'thinking',
]);
const VALID_ACTIONS = new Set<CharacterAction>([
  'idle',
  'walk_in_left',
  'walk_in_right',
  'wave',
  'talk',
  'point',
  'celebrate',
  'exit_left',
  'exit_right',
]);
const VALID_CAMERA_MOVES = new Set<CameraMoveType>([
  'static',
  'pan_left',
  'pan_right',
  'zoom_in',
  'zoom_out',
  'shake',
]);
const VALID_TRANSITIONS = new Set<SceneTransitionType>([
  'cut',
  'fade',
  'wipeleft',
  'wiperight',
  'dissolve',
]);
const VALID_VOICES: VoiceId[] = ['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr'];

export interface PlanEpisodeInput {
  prompt: string;
  genre?: string;
  audience?: string;
  language?: SupportedVoiceLanguage;
  targetDurationSeconds?: number; // Default 600s (10 minutes)
  sceneCount?: number;
  width?: number;
  height?: number;
  fps?: number;
  /** Production default is synfig-rig-v1; set to synfig-rig-v2 (or FRAMEFORGE_ENABLE_RIG_V2=true) to opt in. */
  rigCompilerVersion?: RigCompilerVersion;
}

const EPISODE_PLAN_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    synopsis: { type: 'string' },
    storyArc: {
      type: 'object',
      properties: {
        hook: { type: 'string' },
        setup: { type: 'string' },
        conflict: { type: 'string' },
        climax: { type: 'string' },
        resolution: { type: 'string' },
      },
      required: ['hook', 'setup', 'conflict', 'climax', 'resolution'],
    },
    characters: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          role: { type: 'string' },
          description: { type: 'string' },
          personality: { type: 'string' },
          voiceId: { type: 'string' },
          voiceStyle: { type: 'string' },
          heightScale: { type: 'number' },
          buildScale: { type: 'number' },
          appearance: {
            type: 'object',
            properties: {
              faceShape: { type: 'string', enum: ['oval', 'round', 'square', 'heart', 'long'] },
              hairStyle: { type: 'string', enum: ['short_spiky', 'bob', 'long_wavy', 'ponytail', 'curly', 'bun', 'side_part', 'bald'] },
              eyeShape: { type: 'string', enum: ['almond', 'round', 'wide', 'sharp', 'droopy'] },
              eyeColorHex: { type: 'string' },
              eyebrowShape: { type: 'string', enum: ['soft_arc', 'straight', 'thick_angled', 'raised_thin'] },
              clothingStyle: { type: 'string', enum: ['tshirt_jeans', 'kurta_pajama', 'jacket_pants', 'dress', 'school_uniform', 'hoodie'] },
              shoeStyle: { type: 'string', enum: ['sneakers', 'boots', 'sandals', 'loafers'] },
              shoeColorHex: { type: 'string' },
              accessories: { type: 'array', items: { type: 'string', enum: ['glasses', 'hat', 'scarf', 'backpack', 'earrings', 'watch', 'headband'] } },
              headToBodyRatio: { type: 'number' },
              shoulderWidthRatio: { type: 'number' },
            },
          },
          palette: {
            type: 'object',
            properties: {
              skinHex: { type: 'string' },
              hairHex: { type: 'string' },
              shirtHex: { type: 'string' },
              pantsHex: { type: 'string' },
              accentHex: { type: 'string' },
            },
            required: ['skinHex', 'hairHex', 'shirtHex', 'pantsHex', 'accentHex'],
          },
        },
        required: ['id', 'name', 'role', 'description', 'personality', 'voiceId', 'voiceStyle', 'palette'],
      },
    },
    scenes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          durationSeconds: { type: 'number' },
          backgroundPreset: { type: 'string' },
          backgroundDescription: { type: 'string' },
          timeOfDay: { type: 'string' },
          cameraMove: { type: 'string' },
          transitionOut: { type: 'string' },
          actionSummary: { type: 'string' },
          characters: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                characterId: { type: 'string' },
                positionX: { type: 'number' },
                facing: { type: 'string' },
                expression: { type: 'string' },
                action: { type: 'string' },
              },
              required: ['characterId', 'positionX', 'facing', 'expression', 'action'],
            },
          },
          dialogue: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                speakerId: { type: 'string' },
                text: { type: 'string' },
                emotion: { type: 'string' },
              },
              required: ['speakerId', 'text', 'emotion'],
            },
          },
          musicMood: { type: 'string' },
          sfxTag: { type: 'string' },
          environmentSpec: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['indoor', 'outdoor'] },
              environmentType: { type: 'string', enum: ['village', 'city', 'street', 'house', 'bedroom', 'school', 'classroom', 'office', 'hospital', 'market', 'park', 'forest', 'mountain', 'river', 'beach', 'camp', 'studio_dusk'] },
              weather: { type: 'string', enum: ['none', 'clouds', 'rain', 'snow', 'fog', 'wind', 'falling_leaves', 'dust_motes'] },
              lightingTintHex: { type: 'string' },
              ambientIntensity: { type: 'number' },
              props: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    kind: { type: 'string' },
                    positionX: { type: 'number' },
                    positionY: { type: 'number' },
                    scale: { type: 'number' },
                    plane: { type: 'string', enum: ['far', 'mid', 'actors', 'foreground'] },
                    state: { type: 'string', enum: ['default', 'open', 'closed'] },
                    tintHex: { type: 'string' },
                    heldByCharacterId: { type: 'string' },
                  },
                  required: ['id', 'kind', 'positionX'],
                },
              },
            },
          },
        },
        required: ['title', 'durationSeconds', 'backgroundPreset', 'backgroundDescription', 'timeOfDay', 'cameraMove', 'transitionOut', 'actionSummary', 'characters', 'dialogue', 'environmentSpec'],
      },
    },
  },
  required: ['title', 'synopsis', 'storyArc', 'characters', 'scenes'],
};

function sanitizeHex(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toUpperCase() : fallback;
}

function normalizeManifest(
  raw: Record<string, unknown>,
  input: PlanEpisodeInput,
): EpisodeManifest {
  const targetDurationSeconds = Math.max(15, Math.min(1800, Math.round(input.targetDurationSeconds ?? 600)));
  const fps = input.fps ?? 24;
  const width = input.width ?? 1280;
  const height = input.height ?? 720;
  const defaultRigVersion: RigCompilerVersion =
    input.rigCompilerVersion === 'synfig-rig-v2' ||
    (input.rigCompilerVersion !== 'synfig-rig-v1' &&
      process.env.FRAMEFORGE_ENABLE_RIG_V2 === 'true')
      ? 'synfig-rig-v2'
      : 'synfig-rig-v1';

  const rawChars = Array.isArray(raw.characters) ? raw.characters : [];
  const characters: CharacterDesign[] = rawChars.slice(0, 8).map((c, idx) => {
    const obj = (c ?? {}) as Record<string, unknown>;
    const pal = (obj.palette ?? {}) as Record<string, unknown>;
    const rawVoice = String(obj.voiceId ?? '').trim() as VoiceId;
    const voiceId = VALID_VOICES.includes(rawVoice) ? rawVoice : VALID_VOICES[idx % VALID_VOICES.length];
    return {
      id: String(obj.id ?? `char_${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || `char_${idx + 1}`,
      name: String(obj.name ?? `Character ${idx + 1}`).slice(0, 60),
      role: String(obj.role ?? 'supporting').slice(0, 40),
      description: String(obj.description ?? '').slice(0, 300),
      personality: String(obj.personality ?? '').slice(0, 200),
      voiceId,
      voiceStyle: String(obj.voiceStyle ?? 'Expressive animated character').slice(0, 120),
      heightScale: Math.max(0.7, Math.min(1.25, Number(obj.heightScale ?? 1) || 1)),
      buildScale: Math.max(0.8, Math.min(1.25, Number(obj.buildScale ?? 1) || 1)),
      palette: {
        skinHex: sanitizeHex(pal.skinHex, '#F1C7A3'),
        hairHex: sanitizeHex(pal.hairHex, '#1F2937'),
        shirtHex: sanitizeHex(pal.shirtHex, idx % 2 === 0 ? '#3B82F6' : '#10B981'),
        pantsHex: sanitizeHex(pal.pantsHex, '#334155'),
        accentHex: sanitizeHex(pal.accentHex, '#F59E0B'),
      },
      // Production default is synfig-rig-v1; synfig-rig-v2 stays opt-in until visual QA passes.
      rigVersion: defaultRigVersion,
      ...(typeof obj.characterProfileId === 'string' && obj.characterProfileId.trim()
        ? { characterProfileId: obj.characterProfileId.trim().slice(0, 64) }
        : {}),
      ...(typeof obj.preferredView === 'string' &&
      ['front', 'three_quarter', 'profile', 'back'].includes(obj.preferredView)
        ? { preferredView: obj.preferredView as CharacterDesign['preferredView'] }
        : {}),
      ...(obj.appearance && typeof obj.appearance === 'object'
        ? { appearance: obj.appearance as CharacterDesign['appearance'] }
        : {}),
    };
  });

  const validCharIds = new Set(characters.map((c) => c.id));
  const rawScenes = Array.isArray(raw.scenes) ? raw.scenes : [];

  const scenes: SceneSpec[] = rawScenes.slice(0, 40).map((s, idx) => {
    const obj = (s ?? {}) as Record<string, unknown>;
    const rawBg = String(obj.backgroundPreset ?? 'studio_dusk') as BackgroundPreset;
    const rawCam = String(obj.cameraMove ?? 'static') as CameraMoveType;
    const rawTrans = String(obj.transitionOut ?? 'fade') as SceneTransitionType;
    const rawTime = String(obj.timeOfDay ?? 'day');
    const timeOfDay = (
      ['morning', 'day', 'afternoon', 'sunset', 'dusk', 'night'].includes(rawTime) ? rawTime : 'day'
    ) as SceneSpec['timeOfDay'];

    const placementsRaw = Array.isArray(obj.characters) ? obj.characters : [];
    const placements = placementsRaw
      .map((p, pIdx) => {
        const po = (p ?? {}) as Record<string, unknown>;
        const charId = String(po.characterId ?? '');
        if (!validCharIds.has(charId)) return null;
        const expr = String(po.expression ?? 'neutral') as CharacterExpression;
        const act = String(po.action ?? 'talk') as CharacterAction;
        return {
          characterId: charId,
          positionX: Math.max(-3.0, Math.min(3.0, Number(po.positionX ?? (pIdx === 0 ? -1.1 : 1.1)))),
          facing: (po.facing === 'left' ? 'left' : 'right') as 'left' | 'right',
          expression: VALID_EXPRESSIONS.has(expr) ? expr : 'neutral',
          action: VALID_ACTIONS.has(act) ? act : 'talk',
          ...(typeof po.endPositionX === 'number'
            ? { endPositionX: Math.max(-3.5, Math.min(3.5, po.endPositionX)) }
            : {}),
          ...(typeof po.gait === 'string' && ['stand', 'walk', 'run', 'jump'].includes(po.gait)
            ? { gait: po.gait as SceneSpec['characters'][number]['gait'] }
            : {}),
          ...(po.rigVersion === 'synfig-rig-v1' || po.rigVersion === 'synfig-rig-v2'
            ? { rigVersion: po.rigVersion as SceneSpec['characters'][number]['rigVersion'] }
            : {}),
          ...(Array.isArray(po.beats) && po.beats.length > 0
            ? { beats: po.beats as SceneSpec['characters'][number]['beats'] }
            : {}),
          ...(po.gaze && typeof po.gaze === 'object'
            ? { gaze: po.gaze as SceneSpec['characters'][number]['gaze'] }
            : {}),
          ...(po.interaction && typeof po.interaction === 'object'
            ? { interaction: po.interaction as SceneSpec['characters'][number]['interaction'] }
            : {}),
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    const dialogueRaw = Array.isArray(obj.dialogue) ? obj.dialogue : [];
    let cursorSec = 0.5;
    const dialogue = dialogueRaw.slice(0, 24).map((d, dIdx) => {
      const doj = (d ?? {}) as Record<string, unknown>;
      const text = String(doj.text ?? '').trim().slice(0, 400);
      const rawSpeaker = String(doj.speakerId ?? 'narrator');
      const speakerId = rawSpeaker === 'narrator' || validCharIds.has(rawSpeaker) ? rawSpeaker : (characters[0]?.id ?? 'narrator');
      const expr = String(doj.emotion ?? 'neutral') as CharacterExpression;
      const estimatedDurationSeconds = estimateDialogueDurationSeconds(text || '...');
      const line = {
        id: `sc${idx + 1}_dl${dIdx + 1}`,
        speakerId,
        text,
        emotion: VALID_EXPRESSIONS.has(expr) ? expr : 'neutral',
        startOffsetSeconds: Number(cursorSec.toFixed(2)),
        estimatedDurationSeconds,
      };
      cursorSec += estimatedDurationSeconds + 0.35;
      return line;
    }).filter((l) => l.text.length > 0);

    const requestedDur = Math.max(4, Math.min(120, Number(obj.durationSeconds ?? 20) || 20));
    const durationSeconds = Math.max(requestedDur, Number((cursorSec + 0.6).toFixed(2)));
    const moodRaw = String(obj.musicMood ?? 'calm');
    const mood = (['upbeat', 'calm', 'mysterious', 'dramatic', 'comedic', 'resolution'].includes(moodRaw)
      ? moodRaw
      : 'calm') as MusicCue['mood'];
    const sfxRaw = String(obj.sfxTag ?? '').trim();
    const sfxTag = (['whoosh', 'pop', 'ding', 'footsteps', 'applause', 'chime', 'thunder'].includes(sfxRaw)
      ? sfxRaw
      : null) as MusicCue['sfxTag'];

    const scene: SceneSpec = {
      id: `scene_${String(idx + 1).padStart(2, '0')}`,
      index: idx + 1,
      title: String(obj.title ?? `Scene ${idx + 1}`).slice(0, 100),
      durationSeconds,
      backgroundPreset: VALID_BACKGROUNDS.has(rawBg) ? rawBg : 'studio_dusk',
      backgroundDescription: String(obj.backgroundDescription ?? '').slice(0, 240),
      timeOfDay,
      cameraMove: VALID_CAMERA_MOVES.has(rawCam) ? rawCam : 'static',
      transitionOut: VALID_TRANSITIONS.has(rawTrans) ? rawTrans : 'fade',
      transitionDurationSeconds: rawTrans === 'cut' ? 0 : 0.45,
      characters: placements,
      dialogue,
      musicCues: buildSceneAudioCues({
        mood,
        sfxTag,
        durationSeconds,
        backgroundDescription: String(obj.backgroundDescription ?? ''),
        actionSummary: String(obj.actionSummary ?? ''),
        environmentType: String(((obj.environmentSpec ?? {}) as Record<string, unknown>).environmentType ?? rawBg),
        weather: String(((obj.environmentSpec ?? {}) as Record<string, unknown>).weather ?? 'none'),
        timeOfDay,
        actions: placements.map((placement) => placement.action),
        dialogue: dialogue.map((line) => ({ text: line.text, emotion: line.emotion })),
      }),
      actionSummary: String(obj.actionSummary ?? '').slice(0, 320),
      rigCompilerVersion: defaultRigVersion,
      ...(obj.environmentSpec && typeof obj.environmentSpec === 'object'
        ? { environmentSpec: obj.environmentSpec as SceneSpec['environmentSpec'] }
        : {}),
    };

    scene.lipSyncCues = generateLipSyncCues(scene.dialogue, fps);
    return scene;
  });

  const totalPlannedDurationSeconds = Number(
    scenes.reduce((acc, s) => acc + s.durationSeconds, 0).toFixed(2),
  );
  const arc = (raw.storyArc ?? {}) as Record<string, unknown>;

  const baseManifest: EpisodeManifest = {
    schemaVersion: 1,
    id: `ep_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    title: String(raw.title ?? 'Untitled 2D Episode').slice(0, 120),
    synopsis: String(raw.synopsis ?? '').slice(0, 800),
    genre: (input.genre ?? 'family-adventure').slice(0, 60),
    audience: (input.audience ?? 'general').slice(0, 60),
    language: normalizeVoiceLanguage(input.language ?? DEFAULT_CARTOON_LANGUAGE, '2d_cartoon'),
    fps,
    width,
    height,
    targetDurationSeconds,
    totalPlannedDurationSeconds: Number(
      scenes.reduce((acc, s) => acc + s.durationSeconds, 0).toFixed(2),
    ),
    characters,
    scenes,
    storyArc: {
      hook: String(arc.hook ?? ''),
      setup: String(arc.setup ?? ''),
      conflict: String(arc.conflict ?? ''),
      climax: String(arc.climax ?? ''),
      resolution: String(arc.resolution ?? ''),
    },
    engine: 'synfig',
    secondaryEngineEvaluated: {
      name: 'OpenToonz',
      adopted: false,
      rationale: 'Synfig CLI provides headless XML-driven vector rig compilation (.sif) and proven Linux CI compatibility with smaller apt footprint than OpenToonz.',
    },
    createdAt: new Date().toISOString(),
  };

  const { manifest: repaired } = validateAndRepairEpisodeContinuity(baseManifest, { applyRepairs: true });
  for (const scene of repaired.scenes) {
    scene.lipSyncCues = generateLipSyncCues(scene.dialogue, repaired.fps);
  }
  repaired.totalPlannedDurationSeconds = Number(
    repaired.scenes.reduce((acc, s) => acc + s.durationSeconds, 0).toFixed(2),
  );
  return repaired;
}

export interface PlanEpisodeOptions {
  enforceQuota?: boolean;
  openRouterFetch?: typeof fetch;
  openRouterApiKey?: string;
  geminiClientOverride?: Pick<GoogleGenAI, 'interactions'>;
  timeoutMs?: number;
}

/**
 * Uses server-side Gemini (`gemini-helium` -> `secondaryGemini`) as primary when configured,
 * and falls back independently to verified $0/$0 OpenRouter free models (separate quota bucket).
 * Never fakes output if all configured free providers fail.
 */
export async function planCartoonEpisodeWithAi(
  input: PlanEpisodeInput,
  options: PlanEpisodeOptions = {},
): Promise<EpisodeManifest> {
  const apiKey = normalizeGeminiKey(process.env.GEMINI_API_KEY);
  const openRouterKey = normalizeOpenRouterKey(options.openRouterApiKey ?? process.env.OPENROUTER_API_KEY);
  const hasGemini = Boolean(apiKey || options.geminiClientOverride);
  const hasOpenRouter = Boolean(openRouterKey);

  if (!hasGemini && !hasOpenRouter) {
    throw new Error('Neither GEMINI_API_KEY nor OPENROUTER_API_KEY is configured on the server.');
  }

  const targetSec = Math.max(15, Math.min(1800, Math.round(input.targetDurationSeconds ?? 600)));
  const sceneCount = input.sceneCount ?? Math.max(2, Math.min(24, Math.round(targetSec / 35)));
  const language = normalizeVoiceLanguage(input.language ?? DEFAULT_CARTOON_LANGUAGE, '2d_cartoon');
  const languageInstruction = buildScriptLanguageInstruction(language, '2d_cartoon');

  const systemInstruction = [
    'You are the showrunner and animation director for FrameForge, a 2D vector cartoon production engine powered by Synfig Studio.',
    'Produce structured JSON for an original animated episode with consistent recurring characters, clear visual staging, natural dialogue, expressions, limb actions, camera moves, transitions, and audio mood cues.',
    languageInstruction,
    'Allowed backgroundPreset values: studio_dusk, sunny_park, cozy_room, night_street, classroom, mountain_path.',
    'Allowed expression values: neutral, happy, sad, angry, surprised, thinking.',
    'Allowed action values: idle, walk_in_left, walk_in_right, wave, talk, point, celebrate, exit_left, exit_right.',
    'Allowed cameraMove values: static, pan_left, pan_right, zoom_in, zoom_out, shake.',
    'Allowed transitionOut values: cut, fade, wipeleft, wiperight, dissolve.',
    'Allowed voiceId values: Puck, Charon, Kore, Fenrir, Zephyr.',
    'Allowed musicMood values: upbeat, calm, mysterious, dramatic, comedic, resolution.',
    'Allowed sfxTag values: whoosh, pop, ding, footsteps, applause, chime, thunder, or empty string.',
    'VISUAL QUALITY REQUIREMENT: design premium hand-crafted cinematic 2D characters, never primitive stick figures or flat rectangles. Give every recurring character a distinctive, age-appropriate face shape, expressive large eyes, shaped brows, nose, ears, detailed hairstyle, layered clothing with collars/seams/folds/patterns, natural skin/hair/fabric colors, properly proportioned torso, shoulders, elbows, wrists, hands, hips, knees, ankles and shoes. Populate the structured appearance fields (faceShape, hairStyle, eyeShape, eyebrowShape, clothingStyle, shoeStyle, accessories) to match each character story, age, culture and role; do not leave all characters with the same generic design. Keep the same face, outfit, palette, body proportions and accessories in every scene.',
    'ENVIRONMENT DIRECTION: every scene must describe a specific story-relevant place with foreground, midground and distant background details, natural light, atmospheric depth, ground contact, local architecture, vegetation, weather and meaningful props. For Bangladeshi village stories prefer authentic homesteads, tin/bamboo/mud houses, courtyards, ponds, paddy fields, bamboo groves, banana/palm trees, fences, paths, boats and village market details only when relevant to the scene; do not repeat one generic backdrop.',
    'Include animals and small environmental life only when the story location and action call for them (for example cows, goats, chickens, ducks, dogs, cats, birds, butterflies or fish); give each a clear story purpose, correct scale, placement and interaction, and do not add random decorative animals.',
    'Stage scenes like a professional animated film: varied wide/medium/close framing, clear silhouettes, believable character-to-prop interaction, grounded feet, readable expressions and action continuity. Keep positionX between -2.6 and 2.6 so characters stay inside the 16:9 frame, place every speaker on stage in their scene, keep character IDs consistent across scenes, and maintain logical facing/spatial continuity from scene to scene.',
  ].join(' ');

  const userPrompt = [
    `Story prompt: ${input.prompt.trim().slice(0, 1200)}`,
    `Genre: ${input.genre ?? 'family-adventure'}`,
    `Audience: ${input.audience ?? 'general'}`,
    `Selected episode language: ${language === 'en-US' ? 'English (en-US)' : 'Bangla (bn-BD / বাংলা)'}`,
    `Target duration: ${targetSec} seconds across ${sceneCount} scenes (average ~${Math.round(targetSec / sceneCount)}s per scene).`,
    'Ensure character IDs in scenes exactly match character IDs defined in the characters array.',
  ].join('\n');

  const validateEpisodeObject = (parsed: Record<string, unknown>): EpisodeManifest => {
    const manifest = normalizeManifest(parsed, input);
    if (manifest.scenes.length === 0 || manifest.characters.length === 0) {
      throw new Error('AI planner did not generate usable characters and scenes.');
    }
    return manifest;
  };

  const client = options.geminiClientOverride ?? getAiClient();
  const primaryModel = 'gemini-helium';
  const secondaryModel = resolveGeminiFallbackModel();
  const openRouterModels = resolveOpenRouterModelChain();

  const geminiCandidates = [
    {
      id: 'gemini-primary',
      label: `Primary Gemini (${primaryModel})`,
      provider: 'google-gemini-api',
      model: primaryModel,
      requiresPaidCredits: false,
      quotaCategory: 'gemini_planning' as const,
      available: hasGemini,
      unavailableReason: hasGemini ? undefined : 'GEMINI_API_KEY not configured.',
      execute: async (): Promise<EpisodeManifest> => {
        const resp = await client.interactions.create({
          model: primaryModel,
          system_instruction: systemInstruction,
          input: userPrompt,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: EPISODE_PLAN_SCHEMA,
          },
          store: false,
        });
        return parseAndValidateJsonObject(resp.output_text, `Gemini (${primaryModel})`, validateEpisodeObject);
      },
    },
    ...(secondaryModel && secondaryModel !== primaryModel
      ? [
          {
            id: 'gemini-secondary',
            label: `Secondary Gemini (${secondaryModel})`,
            provider: 'google-gemini-api',
            model: secondaryModel,
            requiresPaidCredits: false,
            quotaCategory: 'gemini_planning' as const,
            available: hasGemini,
            unavailableReason: hasGemini ? undefined : 'GEMINI_API_KEY not configured.',
            execute: async (): Promise<EpisodeManifest> => {
              const resp = await client.interactions.create({
                model: secondaryModel,
                system_instruction: systemInstruction,
                input: userPrompt,
                response_format: {
                  type: 'text',
                  mime_type: 'application/json',
                  schema: EPISODE_PLAN_SCHEMA,
                },
                store: false,
              });
              return parseAndValidateJsonObject(resp.output_text, `Gemini (${secondaryModel})`, validateEpisodeObject);
            },
          },
        ]
      : []),
  ];

  const openRouterCandidates = openRouterModels.map((modelId, idx) => ({
    id: `openrouter-${idx + 1}`,
    label: `OpenRouter Free (${modelId})`,
    provider: 'openrouter-free',
    model: modelId,
    requiresPaidCredits: false,
    quotaCategory: 'openrouter_planning' as const,
    available: hasOpenRouter,
    unavailableReason: hasOpenRouter ? undefined : 'OPENROUTER_API_KEY not configured.',
    execute: async (): Promise<EpisodeManifest> => {
      const res = await callOpenRouterChatJson<EpisodeManifest>({
        model: modelId,
        systemInstruction,
        userPrompt,
        schemaHint: EPISODE_PLAN_SCHEMA,
        label: `OpenRouter (${modelId})`,
        apiKey: openRouterKey,
        timeoutMs: options.timeoutMs,
        fetchImpl: options.openRouterFetch,
        validator: validateEpisodeObject,
      });
      return res.value;
    },
  }));

  const chainRes = await runFreeTierChain<EpisodeManifest>({
    job: 'story_script',
    candidates: [...geminiCandidates, ...openRouterCandidates],
    enforceQuota: options.enforceQuota !== false,
  });

  if (!chainRes.ok || !chainRes.value) {
    throw new Error(
      redactOpenRouterSecrets(
        chainRes.error ?? 'AI planner failed across all free models.',
        openRouterKey || apiKey,
      ),
    );
  }

  return chainRes.value;
}
