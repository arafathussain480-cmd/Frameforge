export type CharacterExpression =
  | 'neutral'
  | 'happy'
  | 'sad'
  | 'angry'
  | 'surprised'
  | 'afraid'
  | 'confused'
  | 'excited'
  | 'thinking';

export type CharacterAction =
  | 'idle'
  | 'walk_in_left'
  | 'walk_in_right'
  | 'wave'
  | 'talk'
  | 'point'
  | 'celebrate'
  | 'exit_left'
  | 'exit_right';

export type MouthViseme = 'closed' | 'ah' | 'ee' | 'oh' | 'oo' | 'fv' | 'mbp' | 'wide';

export type BackgroundPreset =
  | 'studio_dusk'
  | 'sunny_park'
  | 'cozy_room'
  | 'night_street'
  | 'classroom'
  | 'mountain_path';

export type EnvironmentType =
  | 'village'
  | 'city'
  | 'street'
  | 'house'
  | 'bedroom'
  | 'school'
  | 'classroom'
  | 'office'
  | 'hospital'
  | 'market'
  | 'park'
  | 'forest'
  | 'mountain'
  | 'river'
  | 'beach'
  | 'camp'
  | 'studio_dusk';

export type TimeOfDayPreset = 'morning' | 'day' | 'afternoon' | 'sunset' | 'dusk' | 'night';

export type WeatherEffectType =
  | 'none'
  | 'clouds'
  | 'rain'
  | 'snow'
  | 'fog'
  | 'wind'
  | 'falling_leaves'
  | 'dust_motes';

export type PropKind =
  | 'chair'
  | 'table'
  | 'door'
  | 'window'
  | 'bed'
  | 'car'
  | 'tree'
  | 'building'
  | 'book'
  | 'phone'
  | 'bag'
  | 'food'
  | 'lamp_post'
  | 'bench'
  | 'sofa'
  | 'desk'
  | 'signboard'
  | 'campfire';

export type PropInteractionKind =
  | 'pick_up'
  | 'sit'
  | 'stand_near'
  | 'open_door'
  | 'point'
  | 'hold';

export type CameraMoveType = 'static' | 'pan_left' | 'pan_right' | 'zoom_in' | 'zoom_out' | 'shake';

export type CameraFramingPreset =
  | 'wide_establishing'
  | 'medium'
  | 'close_up'
  | 'over_the_shoulder'
  | 'rule_of_thirds';

export type SceneTransitionType = 'cut' | 'fade' | 'wipeleft' | 'wiperight' | 'dissolve';

export type VoiceId = 'Puck' | 'Charon' | 'Kore' | 'Fenrir' | 'Zephyr';

export type RigCompilerVersion = 'synfig-rig-v1' | 'synfig-rig-v2';

export type CharacterViewAngle = 'front' | 'three_quarter' | 'profile' | 'back';

export type LocomotionGait = 'stand' | 'walk' | 'run' | 'jump';

export type WalkStyle =
  | 'normal'
  | 'child_energetic'
  | 'elder_cautious'
  | 'confident'
  | 'tired'
  | 'stealth'
  | 'hurried';

export type CharacterFaceShape = 'oval' | 'round' | 'square' | 'heart' | 'long';
export type CharacterHairStyle =
  | 'short_spiky'
  | 'bob'
  | 'long_wavy'
  | 'ponytail'
  | 'curly'
  | 'bun'
  | 'side_part'
  | 'bald';
export type CharacterEyeShape = 'almond' | 'round' | 'wide' | 'sharp' | 'droopy';
export type CharacterEyebrowShape = 'soft_arc' | 'straight' | 'thick_angled' | 'raised_thin';
export type CharacterClothingStyle =
  | 'tshirt_jeans'
  | 'kurta_pajama'
  | 'jacket_pants'
  | 'dress'
  | 'school_uniform'
  | 'hoodie';
export type CharacterShoeStyle = 'sneakers' | 'boots' | 'sandals' | 'loafers';
export type CharacterAccessoryKind =
  | 'glasses'
  | 'hat'
  | 'scarf'
  | 'backpack'
  | 'earrings'
  | 'watch'
  | 'headband';

export interface CharacterAppearanceSpec {
  faceShape?: CharacterFaceShape;
  hairStyle?: CharacterHairStyle;
  eyeShape?: CharacterEyeShape;
  eyeColorHex?: string;
  eyebrowShape?: CharacterEyebrowShape;
  clothingStyle?: CharacterClothingStyle;
  shoeStyle?: CharacterShoeStyle;
  shoeColorHex?: string;
  accessories?: CharacterAccessoryKind[];
  headToBodyRatio?: number;
  shoulderWidthRatio?: number;
}

export interface GazeTarget {
  mode: 'camera' | 'left' | 'right' | 'up' | 'down' | 'character' | 'point';
  targetCharacterId?: string;
  x?: number;
  y?: number;
}

export interface CharacterPropInteraction {
  propId: string;
  kind: PropInteractionKind;
  hand?: 'left' | 'right';
}

export interface CharacterActionBeat {
  id?: string;
  startOffsetSeconds: number;
  durationSeconds: number;
  action: CharacterAction | LocomotionGait | 'turn' | 'sit' | 'react' | 'interact';
  targetX?: number;
  targetFacing?: 'left' | 'right';
  targetView?: CharacterViewAngle;
  expression?: CharacterExpression;
  gaze?: GazeTarget;
  propInteraction?: CharacterPropInteraction;
}

export interface CharacterRigAssetPack {
  packId?: string;
  version?: string;
  hash?: string;
  /** Optional mapped local paths or HTTPS URLs for Phase 2 layered artwork parts. */
  partUrls?: Record<string, string>;
  /** Per-view part maps (`front` | `three_quarter` | `profile` | `back`). */
  views?: Partial<Record<CharacterViewAngle, Record<string, string>>>;
  /** Optional per-expression facial artwork overrides. */
  expressions?: Partial<Record<CharacterExpression, Record<string, string>>>;
  /** Optional per-viseme mouth artwork paths/URLs mapped to all 8 visemes. */
  visemes?: Partial<Record<MouthViseme, string>>;
  /** Complete SDXL full-body reference artwork; retained separately from articulated parts. */
  fullBodyImagePath?: string;
  fullBodyImageUrl?: string;
  fullBodyChecksumSha256?: string;
  /** True only when the cached PNG was decoded and transparent pixels were verified. */
  fullBodyHasTransparentPixels?: boolean;
  /** Set only when full-body PNG alpha pixels were verified; safe candidate for cutout animation. */
  fullBodyCutoutImagePath?: string;
  fullBodyCutoutImageUrl?: string;
}

export interface EnvironmentPropSpec {
  id: string;
  kind: PropKind | string;
  positionX: number;
  positionY?: number;
  scale?: number;
  plane?: 'far' | 'mid' | 'actors' | 'foreground';
  state?: 'default' | 'open' | 'closed';
  tintHex?: string;
  assetUrl?: string;
  heldByCharacterId?: string;
}

export interface ParallaxDepthConfig {
  sky?: number;
  far?: number;
  mid?: number;
  actors?: number;
  foreground?: number;
}

export interface EnvironmentSpec {
  kind?: 'indoor' | 'outdoor';
  environmentType?: EnvironmentType;
  packId?: string;
  packVersion?: string;
  packHash?: string;
  templateId?: string;
  lightingTintHex?: string;
  ambientIntensity?: number; // 0.0 - 1.0
  groundY?: number; // Synfig world Y where character feet plant
  weather?: WeatherEffectType;
  weatherIntensity?: number; // 0.0 - 1.0
  parallaxDepths?: ParallaxDepthConfig;
  props?: EnvironmentPropSpec[];
  layerAssetUrls?: {
    sky?: string;
    far?: string;
    mid?: string;
    ground?: string;
    foreground?: string;
  };
}

export interface CharacterPalette {
  skinHex: string;
  hairHex: string;
  shirtHex: string;
  pantsHex: string;
  accentHex: string;
}

export interface CharacterDesign {
  id: string;
  /** Optional link to the shared FrameForge Character Library (CharacterProfile.id). */
  characterProfileId?: string;
  name: string;
  role: string;
  description: string;
  personality: string;
  voiceId: VoiceId;
  voiceStyle: string;
  heightScale: number; // 0.7 - 1.25
  buildScale: number; // 0.8 - 1.25
  palette: CharacterPalette;
  rigVersion: string;
  /** Optional Phase 2 structured appearance customization (persisted across scenes/episodes). */
  appearance?: CharacterAppearanceSpec;
  /** Optional Phase 1A/2 view hint for v2 rig compilation. */
  preferredView?: CharacterViewAngle;
  /** Optional Phase 2 external artwork pack metadata and part references. */
  rigAssetPack?: CharacterRigAssetPack;
}

export interface DialogueLine {
  id: string;
  speakerId: string; // CharacterDesign.id or 'narrator'
  text: string;
  emotion: CharacterExpression;
  startOffsetSeconds: number;
  estimatedDurationSeconds: number;
  actualDurationSeconds?: number;
  audioFilePath?: string;
  /** Optional signed HTTPS or Cloudinary URL for pre-rendered Mithi WAV audio. */
  audioUrl?: string;
  /** Optional voice segment id used to map back to run checkpoints. */
  voiceSegmentId?: string;
}

export interface LipSyncCue {
  speakerId: string;
  startFrame: number;
  endFrame: number;
  viseme: MouthViseme;
  openness: number; // 0.0 - 1.0
}

export interface SceneCharacterPlacement {
  characterId: string;
  positionX: number; // Synfig world units: -3.2 .. 3.2
  facing: 'left' | 'right';
  expression: CharacterExpression;
  action: CharacterAction;
  /** Optional v2 fields (ignored by synfig-rig-v1). */
  view?: CharacterViewAngle;
  endPositionX?: number;
  gait?: LocomotionGait;
  /** Optional Phase H walk personality style (ignored by synfig-rig-v1). */
  walkStyle?: WalkStyle;
  gaze?: GazeTarget;
  beats?: CharacterActionBeat[];
  interaction?: CharacterPropInteraction;
  rigVersion?: RigCompilerVersion;
  assetPackHash?: string;
}

export interface MusicCue {
  mood: 'upbeat' | 'calm' | 'mysterious' | 'dramatic' | 'comedic' | 'resolution';
  intensity: number; // 0.0 - 1.0
  startOffsetSeconds: number;
  durationSeconds: number;
  sfxTag?: 'whoosh' | 'pop' | 'ding' | 'footsteps' | 'applause' | 'chime' | 'thunder' | 'birds' | 'water' | 'rain' | 'crowd' | 'crickets' | 'door' | 'splash' | 'fire_crackle' | 'wind' | null;
}

export interface SceneSpec {
  id: string;
  index: number;
  title: string;
  durationSeconds: number;
  backgroundPreset: BackgroundPreset;
  backgroundDescription: string;
  timeOfDay: TimeOfDayPreset;
  cameraMove: CameraMoveType;
  transitionOut: SceneTransitionType;
  transitionDurationSeconds: number;
  characters: SceneCharacterPlacement[];
  dialogue: DialogueLine[];
  musicCues: MusicCue[];
  actionSummary: string;
  lipSyncCues?: LipSyncCue[];
  /** Optional v2 compiler/camera/environment configuration (ignored by synfig-rig-v1). */
  rigCompilerVersion?: RigCompilerVersion;
  assetPackHash?: string;
  cameraTargetCharacterId?: string;
  cameraShakeIntensity?: number; // 0.0 - 1.0
  cameraFraming?: CameraFramingPreset;
  cameraHandheldDrift?: number; // 0.0 - 1.0 subtle organic drift
  environmentSpec?: EnvironmentSpec;
  /** Optional Phase G animal placements and coordinated human–animal interactions. */
  animals?: SceneAnimalPlacement[];
  interactions?: SceneInteractionEvent[];
}

export interface EpisodeManifest {
  schemaVersion: 1;
  id: string;
  title: string;
  synopsis: string;
  genre: string;
  audience: string;
  language?: 'bn-BD' | 'en-US';
  fps: number;
  width: number;
  height: number;
  targetDurationSeconds: number;
  totalPlannedDurationSeconds: number;
  characters: CharacterDesign[];
  /** Optional Phase G episode-level animal designs for cross-scene identity consistency. */
  animals?: AnimalDesign[];
  scenes: SceneSpec[];
  storyArc: {
    hook: string;
    setup: string;
    conflict: string;
    climax: string;
    resolution: string;
  };
  engine: 'synfig';
  secondaryEngineEvaluated: {
    name: 'OpenToonz';
    adopted: false;
    rationale: string;
  };
  /** Optional episode-level v2 compiler/asset-pack versioning (ignored by synfig-rig-v1). */
  rigCompilerVersion?: RigCompilerVersion;
  assetPackHash?: string;
  /** Optional channel subtitle/logo preferences synced to remote GitHub Actions renders. */
  mediaSettings?: {
    subtitles: {
      enabled: boolean;
      style: 'word_highlight' | 'full_line';
      textSize: 'small' | 'medium' | 'large';
    };
    logo: {
      enabled: boolean;
      position: 'top_right' | 'top_left' | 'bottom_right' | 'bottom_left';
      size: 'small' | 'medium' | 'large';
      opacity: number;
      circularCrop?: boolean;
      logoUrl?: string | null;
      filename?: string | null;
      mimeType?: 'image/png' | 'image/jpeg' | 'image/webp' | null;
    };
  };
  createdAt: string;
}

export interface QualityValidationReport {
  valid: boolean;
  filePath: string;
  sizeBytes: number;
  checksumSha256: string | null;
  hasVideo: boolean;
  hasAudio: boolean;
  videoCodec: string | null;
  audioCodec: string | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  videoDurationSeconds: number | null;
  audioDurationSeconds: number | null;
  avDriftSeconds: number | null;
  errors: string[];
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Phase G: Intelligent Animal & Human–Animal Interaction Types (Optional)
// ---------------------------------------------------------------------------

export type AnimalCategory = 'domestic' | 'wild' | 'bird' | 'aquatic' | 'insect';

export type AnimalArchetype = 'quadruped' | 'biped_bird' | 'aquatic' | 'insect';

export type AnimalSpecies =
  // Domestic (7)
  | 'dog'
  | 'cat'
  | 'cow'
  | 'goat'
  | 'sheep'
  | 'chicken'
  | 'horse'
  // Wild (7)
  | 'tiger'
  | 'lion'
  | 'elephant'
  | 'deer'
  | 'monkey'
  | 'bear'
  | 'fox'
  // Birds (5)
  | 'parrot'
  | 'crow'
  | 'eagle'
  | 'duck'
  | 'peacock'
  // Aquatic (4)
  | 'fish'
  | 'turtle'
  | 'dolphin'
  | 'whale'
  // Insects & others (3)
  | 'butterfly'
  | 'bee'
  | 'rabbit';

export type AnimalRole =
  | 'companion'
  | 'livestock'
  | 'wild_predator'
  | 'wild_prey'
  | 'wildlife'
  | 'ambient';

export type AnimalExpression =
  | 'neutral'
  | 'alert'
  | 'happy'
  | 'afraid'
  | 'aggressive'
  | 'eating'
  | 'sleeping';

export type AnimalAction =
  | 'idle'
  | 'stand'
  | 'walk'
  | 'run'
  | 'jump'
  | 'turn'
  | 'stop'
  | 'sit'
  | 'lie_down'
  | 'sleep'
  | 'look_around'
  | 'graze'
  | 'drink'
  | 'eat'
  | 'approach'
  | 'retreat'
  | 'flee'
  | 'react'
  | 'fly'
  | 'land'
  | 'hop'
  | 'perch'
  | 'swim'
  | 'dive'
  | 'pounce';

export type AnimalCoatPattern =
  | 'solid'
  | 'spotted'
  | 'striped'
  | 'patched'
  | 'iridescent'
  | 'feathered'
  | 'scaled'
  | 'woolly';

export interface AnimalPalette {
  primaryHex: string;
  secondaryHex: string;
  markingHex: string;
  accentHex: string;
  eyeHex: string;
}

export interface AnimalRigAssetPack {
  packId: string;
  version: string;
  hash: string;
  species: AnimalSpecies;
  views: Partial<Record<CharacterViewAngle, Record<string, string>>>;
  expressions: Partial<Record<AnimalExpression, Record<string, string>>>;
}

export interface AnimalDesign {
  id: string;
  species: AnimalSpecies;
  name: string;
  role: AnimalRole;
  description: string;
  /** Consistent visual identity height ratio relative to a standard human (e.g. cow ~0.88, dog ~0.34, tiger ~0.62). */
  heightScale: number;
  buildScale: number;
  pattern: AnimalCoatPattern;
  palette: AnimalPalette;
  preferredView?: CharacterViewAngle;
  identityHash?: string;
  rigAssetPack?: AnimalRigAssetPack;
}

export interface AnimalActionBeat {
  id?: string;
  startOffsetSeconds: number;
  durationSeconds: number;
  action: AnimalAction;
  targetX?: number;
  targetY?: number;
  targetFacing?: 'left' | 'right';
  targetView?: CharacterViewAngle;
  expression?: AnimalExpression;
  gazeTargetId?: string;
  /** Optional safe fallback record when an anatomically invalid action was normalized. */
  normalizedFromAction?: AnimalAction;
}

export interface SceneAnimalPlacement {
  animalId: string;
  species: AnimalSpecies;
  positionX: number;
  /** Offset relative to scene groundY (0 = grounded; >0 = airborne/perched; <0 = underwater). */
  positionYOffset?: number;
  endPositionX?: number;
  endPositionYOffset?: number;
  facing: 'left' | 'right';
  view?: CharacterViewAngle;
  expression: AnimalExpression;
  action: AnimalAction;
  targetId?: string;
  beats?: AnimalActionBeat[];
  plane?: 'mid' | 'actors' | 'foreground';
  assetPackHash?: string;
}

export type HumanAnimalInteractionKind =
  | 'call_and_approach'
  | 'offer_food_and_feed'
  | 'farmer_approach_livestock'
  | 'walk_beside_companion'
  | 'startle_and_flee'
  | 'predator_prey_tension'
  | 'gentle_pet'
  | 'frightened_reaction'
  | 'flock_land_perch'
  | 'observe_wildlife';

export interface SceneInteractionEvent {
  id: string;
  kind: HumanAnimalInteractionKind;
  initiatorType: 'human' | 'animal';
  initiatorId: string;
  responderType: 'human' | 'animal';
  responderId: string;
  startOffsetSeconds: number;
  responseDelaySeconds: number;
  durationSeconds: number;
  targetX?: number;
  targetYOffset?: number;
  description: string;
  safetyValidated: boolean;
}

