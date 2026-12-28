export type CharacterExpression =
  | 'neutral'
  | 'happy'
  | 'sad'
  | 'angry'
  | 'surprised'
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

export type CameraMoveType = 'static' | 'pan_left' | 'pan_right' | 'zoom_in' | 'zoom_out' | 'shake';

export type SceneTransitionType = 'cut' | 'fade' | 'wipeleft' | 'wiperight' | 'dissolve';

export type VoiceId = 'Puck' | 'Charon' | 'Kore' | 'Fenrir' | 'Zephyr';

export interface CharacterPalette {
  skinHex: string;
  hairHex: string;
  shirtHex: string;
  pantsHex: string;
  accentHex: string;
}

export interface CharacterDesign {
  id: string;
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
}

export interface MusicCue {
  mood: 'upbeat' | 'calm' | 'mysterious' | 'dramatic' | 'comedic' | 'resolution';
  intensity: number; // 0.0 - 1.0
  startOffsetSeconds: number;
  durationSeconds: number;
  sfxTag?: 'whoosh' | 'pop' | 'ding' | 'footsteps' | 'applause' | 'chime' | 'thunder' | null;
}

export interface SceneSpec {
  id: string;
  index: number;
  title: string;
  durationSeconds: number;
  backgroundPreset: BackgroundPreset;
  backgroundDescription: string;
  timeOfDay: 'morning' | 'day' | 'dusk' | 'night';
  cameraMove: CameraMoveType;
  transitionOut: SceneTransitionType;
  transitionDurationSeconds: number;
  characters: SceneCharacterPlacement[];
  dialogue: DialogueLine[];
  musicCues: MusicCue[];
  actionSummary: string;
  lipSyncCues?: LipSyncCue[];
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
