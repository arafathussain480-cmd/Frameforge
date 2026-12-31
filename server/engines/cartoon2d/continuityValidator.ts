import type {
  BackgroundPreset,
  CharacterDesign,
  EnvironmentPropSpec,
  EnvironmentType,
  EpisodeManifest,
  PropKind,
  SceneCharacterPlacement,
  SceneSpec,
  TimeOfDayPreset,
  VoiceId,
} from './types.ts';
import {
  DEFAULT_PARALLAX_DEPTHS,
  INDOOR_ENVIRONMENT_TYPES,
  computeEnvironmentPackHash,
  resolveEnvironmentTypeFromScene,
} from './environments/environmentSchema.ts';
import { computeCharacterIdentityHash, sanitizeHexColor } from './rigs/rig-v2/characterRigSchema.ts';
import { computeAnimalIdentityHash } from './animals/animalDetector.ts';
import { normalizeSpeciesAction } from './animals/animalSpeciesCatalog.ts';

export interface ContinuityIssue {
  code:
    | 'empty_characters'
    | 'empty_scenes'
    | 'duplicate_character_id'
    | 'missing_speaker_placement'
    | 'orphan_placement_character'
    | 'duplicate_scene_placement'
    | 'spatial_jump_repaired'
    | 'exit_reentry_adjusted'
    | 'facing_gaze_aligned'
    | 'orphan_prop_interaction'
    | 'duplicate_prop_holder'
    | 'held_prop_carried'
    | 'door_state_propagated'
    | 'environment_spec_synced'
    | 'environment_identity_hash_mismatch'
    | 'orphan_camera_target'
    | 'dialogue_timing_clamped'
    | 'transition_clamped'
    | 'lipsync_cue_clamped'
    | 'identity_hash_mismatch'
    | 'animal_identity_hash_mismatch'
    | 'orphan_animal_placement'
    | 'unsafe_animal_behavior_repaired';
  sceneId: string | null;
  severity: 'error' | 'warning' | 'repaired';
  message: string;
}

export interface ContinuityValidationReport {
  passed: boolean;
  checkedAt: string;
  sceneCount: number;
  characterCount: number;
  issueCount: number;
  repairCount: number;
  issues: ContinuityIssue[];
  warnings: string[];
  errors: string[];
  summary: string;
}

const VALID_VOICES = new Set<VoiceId>(['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr']);

function clampNum(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function inferPropKindFromId(propId: string): PropKind {
  const lower = propId.toLowerCase();
  const known: PropKind[] = [
    'chair',
    'table',
    'desk',
    'door',
    'window',
    'bed',
    'sofa',
    'car',
    'tree',
    'building',
    'book',
    'phone',
    'bag',
    'food',
    'lamp_post',
    'bench',
    'signboard',
    'campfire',
  ];
  for (const k of known) {
    if (lower.includes(k)) return k;
  }
  return 'bag';
}

function inferTimeOfDayFromPreset(preset: BackgroundPreset, explicit?: TimeOfDayPreset): TimeOfDayPreset {
  if (explicit) return explicit;
  if (preset === 'night_street') return 'night';
  if (preset === 'studio_dusk') return 'dusk';
  return 'day';
}

function defaultStageSlotX(index: number, total: number): number {
  if (total <= 1) return -0.8;
  const slots = [-1.45, 1.35, -0.35, 0.45, -2.1, 2.05];
  return slots[index % slots.length];
}

function locationKey(scene: SceneSpec): string {
  const envType = scene.environmentSpec?.environmentType ?? scene.backgroundPreset;
  return `${scene.backgroundPreset}:${envType}`;
}

/**
 * Validates and repairs story-to-scene continuity across an entire 2D cartoon
 * EpisodeManifest without changing schemaVersion 1 or removing existing fields.
 */
export function validateAndRepairEpisodeContinuity(
  inputManifest: EpisodeManifest,
  options: { applyRepairs?: boolean } = {},
): { manifest: EpisodeManifest; report: ContinuityValidationReport } {
  const applyRepairs = options.applyRepairs !== false;
  const manifest = structuredClone(inputManifest);
  const issues: ContinuityIssue[] = [];

  const pushIssue = (issue: ContinuityIssue) => {
    issues.push(issue);
  };

  // 1. Character registry consistency & palette normalization
  if (!Array.isArray(manifest.characters) || manifest.characters.length === 0) {
    pushIssue({
      code: 'empty_characters',
      sceneId: null,
      severity: applyRepairs ? 'repaired' : 'error',
      message: 'Episode manifest had no characters; inserted fallback lead character.',
    });
    if (applyRepairs) {
      manifest.characters = [
        {
          id: 'char_lead',
          name: 'Hero',
          role: 'lead',
          description: 'Animated series protagonist',
          personality: 'Curious and kind',
          voiceId: 'Kore',
          voiceStyle: 'Warm expressive cartoon lead',
          heightScale: 1.0,
          buildScale: 1.0,
          rigVersion: 'synfig-rig-v1',
          palette: {
            skinHex: '#F1C7A3',
            hairHex: '#1F2937',
            shirtHex: '#2563EB',
            pantsHex: '#1E293B',
            accentHex: '#F59E0B',
          },
        },
      ];
    }
  }

  const seenCharIds = new Set<string>();
  const dedupedChars: CharacterDesign[] = [];
  for (const ch of manifest.characters) {
    const cleanId = (ch.id || `char_${dedupedChars.length + 1}`).trim();
    if (seenCharIds.has(cleanId)) {
      pushIssue({
        code: 'duplicate_character_id',
        sceneId: null,
        severity: applyRepairs ? 'repaired' : 'warning',
        message: `Duplicate character ID "${cleanId}" removed while keeping first canonical design.`,
      });
      if (applyRepairs) continue;
    }
    seenCharIds.add(cleanId);
    const fixed: CharacterDesign = {
      ...ch,
      id: cleanId,
      voiceId: VALID_VOICES.has(ch.voiceId) ? ch.voiceId : 'Kore',
      heightScale: clampNum(ch.heightScale ?? 1.0, 0.7, 1.25),
      buildScale: clampNum(ch.buildScale ?? 1.0, 0.8, 1.25),
      palette: {
        skinHex: sanitizeHexColor(ch.palette?.skinHex, '#F1C7A3'),
        hairHex: sanitizeHexColor(ch.palette?.hairHex, '#1F2937'),
        shirtHex: sanitizeHexColor(ch.palette?.shirtHex, '#2563EB'),
        pantsHex: sanitizeHexColor(ch.palette?.pantsHex, '#1E293B'),
        accentHex: sanitizeHexColor(ch.palette?.accentHex, '#F59E0B'),
      },
    };
    dedupedChars.push(fixed);
  }
  if (applyRepairs) {
    manifest.characters = dedupedChars;
  }
  const validCharIds = new Set(manifest.characters.map((c) => c.id));

  if (!Array.isArray(manifest.scenes) || manifest.scenes.length === 0) {
    pushIssue({
      code: 'empty_scenes',
      sceneId: null,
      severity: 'error',
      message: 'Episode manifest contains zero scenes.',
    });
    const errors = issues.filter((i) => i.severity === 'error').map((i) => i.message);
    return {
      manifest,
      report: {
        passed: false,
        checkedAt: new Date().toISOString(),
        sceneCount: 0,
        characterCount: manifest.characters.length,
        issueCount: issues.length,
        repairCount: 0,
        issues,
        warnings: [],
        errors,
        summary: 'Continuity check failed: episode has no scenes.',
      },
    };
  }

  // Track cross-scene character positions, exits, carried props, and door states per location
  interface PrevCharState {
    endX: number;
    exitedSide: 'left' | 'right' | null;
    locationKey: string;
    heldProp: EnvironmentPropSpec | null;
  }
  const prevCharStates = new Map<string, PrevCharState>();
  const locationDoorState = new Map<string, 'open' | 'closed'>();

  for (let sIdx = 0; sIdx < manifest.scenes.length; sIdx += 1) {
    const scene = manifest.scenes[sIdx];
    if (applyRepairs) {
      scene.index = sIdx + 1;
      scene.durationSeconds = clampNum(scene.durationSeconds || 5, 1.5, 120);
      scene.timeOfDay = inferTimeOfDayFromPreset(scene.backgroundPreset, scene.timeOfDay);
    }

    // 2. Sync EnvironmentSpec with BackgroundPreset & Phase 3 schema
    const resolvedEnvType: EnvironmentType = resolveEnvironmentTypeFromScene(scene);
    const resolvedKind: 'indoor' | 'outdoor' =
      scene.environmentSpec?.kind ??
      (INDOOR_ENVIRONMENT_TYPES.has(resolvedEnvType) ? 'indoor' : 'outdoor');
    if (
      !scene.environmentSpec ||
      scene.environmentSpec.environmentType !== resolvedEnvType ||
      scene.environmentSpec.kind !== resolvedKind
    ) {
      pushIssue({
        code: 'environment_spec_synced',
        sceneId: scene.id,
        severity: applyRepairs ? 'repaired' : 'warning',
        message: `Scene ${scene.id} environmentSpec synced to ${resolvedEnvType} (${resolvedKind}).`,
      });
      if (applyRepairs) {
        scene.environmentSpec = {
          ...(scene.environmentSpec ?? {}),
          kind: resolvedKind,
          environmentType: resolvedEnvType,
          parallaxDepths: scene.environmentSpec?.parallaxDepths ?? { ...DEFAULT_PARALLAX_DEPTHS },
          props: scene.environmentSpec?.props ?? [],
        };
      }
    }

    // 2b. Enforce environment artwork identity across scenes. A stale pack hash
    // must never reuse artwork generated for another location, lighting, or weather.
    const expectedEnvironmentHash = computeEnvironmentPackHash({
      environmentType: resolvedEnvType,
      timeOfDay: scene.timeOfDay ?? inferTimeOfDayFromPreset(scene.backgroundPreset),
      weather: scene.environmentSpec?.weather ?? 'none',
      lightingTintHex: scene.environmentSpec?.lightingTintHex,
    });
    const currentEnvironmentHash = scene.environmentSpec?.packHash;
    if (currentEnvironmentHash && currentEnvironmentHash !== expectedEnvironmentHash) {
      pushIssue({
        code: 'environment_identity_hash_mismatch',
        sceneId: scene.id,
        severity: applyRepairs ? 'repaired' : 'warning',
        message: `Invalidated stale environment artwork identity for scene ${scene.id}; canonical environment hash restored.`,
      });
      if (applyRepairs && scene.environmentSpec) {
        scene.environmentSpec.packHash = expectedEnvironmentHash;
        scene.environmentSpec.packId = undefined;
        scene.environmentSpec.layerAssetUrls = undefined;
      }
    } else if (applyRepairs && scene.environmentSpec && !currentEnvironmentHash) {
      scene.environmentSpec.packHash = expectedEnvironmentHash;
    }

    // 3. Deduplicate & validate placements + resolve spatial continuity across scenes
    const scenePlacementsRaw = Array.isArray(scene.characters) ? scene.characters : [];
    const seenInScene = new Set<string>();
    const cleanPlacements: SceneCharacterPlacement[] = [];
    const curLocKey = locationKey(scene);

    for (const p of scenePlacementsRaw) {
      if (!validCharIds.has(p.characterId)) {
        pushIssue({
          code: 'orphan_placement_character',
          sceneId: scene.id,
          severity: applyRepairs ? 'repaired' : 'error',
          message: `Removed placement referencing unknown character "${p.characterId}" in ${scene.id}.`,
        });
        if (applyRepairs) continue;
      }
      if (seenInScene.has(p.characterId)) {
        pushIssue({
          code: 'duplicate_scene_placement',
          sceneId: scene.id,
          severity: applyRepairs ? 'repaired' : 'warning',
          message: `Duplicate placement for character "${p.characterId}" in ${scene.id} consolidated.`,
        });
        if (applyRepairs) continue;
      }
      seenInScene.add(p.characterId);

      const placement: SceneCharacterPlacement = { ...p };
      placement.positionX = clampNum(placement.positionX ?? 0, -2.8, 2.8);
      if (typeof placement.endPositionX === 'number') {
        placement.endPositionX = clampNum(placement.endPositionX, -3.8, 3.8);
      }

      const prev = prevCharStates.get(placement.characterId);
      if (prev) {
        // If character exited left/right in previous scene and stays standing idle without entry action, convert to smooth walk-in from that side.
        if (
          prev.exitedSide &&
          placement.action !== 'walk_in_left' &&
          placement.action !== 'walk_in_right' &&
          Math.abs(placement.positionX) < 2.5
        ) {
          pushIssue({
            code: 'exit_reentry_adjusted',
            sceneId: scene.id,
            severity: applyRepairs ? 'repaired' : 'warning',
            message: `Adjusted ${placement.characterId} entry in ${scene.id} after exiting ${prev.exitedSide} in previous scene.`,
          });
          if (applyRepairs) {
            placement.action = prev.exitedSide === 'left' ? 'walk_in_right' : 'walk_in_left';
          }
        } else if (
          prev.locationKey === curLocKey &&
          prev.exitedSide === null &&
          placement.action !== 'walk_in_left' &&
          placement.action !== 'walk_in_right' &&
          Math.abs(placement.positionX - prev.endX) > 2.2
        ) {
          // Same location cut: smooth sudden teleport into a walk transition from prior position.
          pushIssue({
            code: 'spatial_jump_repaired',
            sceneId: scene.id,
            severity: applyRepairs ? 'repaired' : 'warning',
            message: `Repaired spatial jump for ${placement.characterId} in ${scene.id} (${prev.endX.toFixed(2)} -> ${placement.positionX.toFixed(2)}).`,
          });
          if (applyRepairs) {
            placement.endPositionX = placement.endPositionX ?? placement.positionX;
            placement.positionX = clampNum(prev.endX, -2.8, 2.8);
            if (placement.action === 'idle' || placement.action === 'talk') {
              placement.gait = placement.gait ?? 'walk';
            }
          }
        }
      }

      cleanPlacements.push(placement);
    }

    // 4. Dialogue speaker coverage & timing bounds
    const dialogue = Array.isArray(scene.dialogue) ? scene.dialogue : [];
    for (const line of dialogue) {
      if (line.speakerId && line.speakerId !== 'narrator') {
        if (!validCharIds.has(line.speakerId)) {
          // Unknown speaker ID in manifest: assign to first character or mark error
          pushIssue({
            code: 'missing_speaker_placement',
            sceneId: scene.id,
            severity: applyRepairs ? 'repaired' : 'error',
            message: `Dialogue line "${line.id}" referenced unknown speaker "${line.speakerId}" in ${scene.id}.`,
          });
          if (applyRepairs && manifest.characters[0]) {
            line.speakerId = manifest.characters[0].id;
          }
        }
        if (validCharIds.has(line.speakerId) && !cleanPlacements.some((p) => p.characterId === line.speakerId)) {
          pushIssue({
            code: 'missing_speaker_placement',
            sceneId: scene.id,
            severity: applyRepairs ? 'repaired' : 'error',
            message: `Speaker "${line.speakerId}" had dialogue in ${scene.id} without stage placement; auto-placed on stage.`,
          });
          if (applyRepairs) {
            const autoX = defaultStageSlotX(cleanPlacements.length, cleanPlacements.length + 1);
            cleanPlacements.push({
              characterId: line.speakerId,
              positionX: autoX,
              facing: autoX <= 0 ? 'right' : 'left',
              expression: 'neutral',
              action: 'talk',
            });
          }
        }
      }

      const dur = Math.max(0.5, line.actualDurationSeconds ?? line.estimatedDurationSeconds ?? 2.0);
      const maxStart = Math.max(0, scene.durationSeconds - 0.5);
      if (line.startOffsetSeconds < 0 || line.startOffsetSeconds > maxStart) {
        pushIssue({
          code: 'dialogue_timing_clamped',
          sceneId: scene.id,
          severity: applyRepairs ? 'repaired' : 'warning',
          message: `Clamped dialogue line "${line.id}" startOffsetSeconds within ${scene.id} (${scene.durationSeconds}s).`,
        });
        if (applyRepairs) {
          line.startOffsetSeconds = clampNum(line.startOffsetSeconds, 0, maxStart);
          if (line.startOffsetSeconds + dur > scene.durationSeconds) {
            line.estimatedDurationSeconds = Number(
              Math.max(0.5, scene.durationSeconds - line.startOffsetSeconds).toFixed(2),
            );
          }
        }
      }
    }

    // 5. Mutual facing & partner eye gaze for multi-character dialogue scenes
    if (cleanPlacements.length >= 2) {
      const sortedByX = cleanPlacements.slice().sort((a, b) => a.positionX - b.positionX);
      for (let i = 0; i < sortedByX.length; i += 1) {
        const self = sortedByX[i];
        const partner = i === 0 ? sortedByX[sortedByX.length - 1] : sortedByX[0];
        const isStationaryDialogue =
          self.action !== 'walk_in_left' &&
          self.action !== 'walk_in_right' &&
          self.action !== 'exit_left' &&
          self.action !== 'exit_right';
        if (isStationaryDialogue && !self.gaze && dialogue.length > 0) {
          if (applyRepairs) {
            self.gaze = { mode: 'character', targetCharacterId: partner.characterId };
          }
        }
        // If two stationary characters face the exact same side while facing away from partner during conversation, turn toward partner
        const expectedFacing: 'left' | 'right' = self.positionX <= partner.positionX ? 'right' : 'left';
        if (
          isStationaryDialogue &&
          cleanPlacements.length === 2 &&
          dialogue.some((d) => d.speakerId === self.characterId || d.speakerId === partner.characterId) &&
          self.facing !== expectedFacing &&
          cleanPlacements.every((x) => x.facing === self.facing)
        ) {
          pushIssue({
            code: 'facing_gaze_aligned',
            sceneId: scene.id,
            severity: applyRepairs ? 'repaired' : 'warning',
            message: `Aligned facing for "${self.characterId}" toward partner "${partner.characterId}" in ${scene.id}.`,
          });
          if (applyRepairs) {
            self.facing = expectedFacing;
          }
        }
      }
    }

    if (applyRepairs) {
      scene.characters = cleanPlacements;
    }

    // 6. Prop consistency & anti-duplication + carry state + door state continuity
    const props = scene.environmentSpec?.props ?? [];
    const propById = new Map(props.map((p) => [p.id, p]));
    const claimedHeldPropIds = new Set<string>();

    // Restore carried props from previous scene when character has 'hold' interaction or held prop omitted
    for (const placement of cleanPlacements) {
      const prev = prevCharStates.get(placement.characterId);
      if (
        applyRepairs &&
        prev?.heldProp &&
        (!placement.interaction || (placement.interaction.kind === 'hold' && !propById.has(placement.interaction.propId)))
      ) {
        if (placement.interaction?.kind === 'hold' && !propById.has(placement.interaction.propId)) {
          const carried: EnvironmentPropSpec = {
            ...structuredClone(prev.heldProp),
            id: placement.interaction.propId,
            heldByCharacterId: placement.characterId,
          };
          props.push(carried);
          propById.set(carried.id, carried);
          pushIssue({
            code: 'held_prop_carried',
            sceneId: scene.id,
            severity: 'repaired',
            message: `Carried held prop "${carried.id}" forward for ${placement.characterId} in ${scene.id}.`,
          });
        }
      }
    }

    for (const placement of cleanPlacements) {
      const inter = placement.interaction;
      if (!inter) continue;
      let prop = propById.get(inter.propId);
      if (!prop) {
        pushIssue({
          code: 'orphan_prop_interaction',
          sceneId: scene.id,
          severity: applyRepairs ? 'repaired' : 'warning',
          message: `Character "${placement.characterId}" interaction referenced missing prop "${inter.propId}" in ${scene.id}.`,
        });
        if (applyRepairs) {
          const inferredKind = inferPropKindFromId(inter.propId);
          prop = {
            id: inter.propId,
            kind: inferredKind,
            positionX: clampNum(placement.positionX + (placement.facing === 'left' ? -0.45 : 0.45), -3.2, 3.2),
            plane: 'actors',
            heldByCharacterId: inter.kind === 'hold' || inter.kind === 'pick_up' ? placement.characterId : undefined,
          };
          props.push(prop);
          propById.set(prop.id, prop);
        } else {
          continue;
        }
      }

      if (inter.kind === 'hold' || inter.kind === 'pick_up') {
        if (claimedHeldPropIds.has(prop.id)) {
          pushIssue({
            code: 'duplicate_prop_holder',
            sceneId: scene.id,
            severity: applyRepairs ? 'repaired' : 'warning',
            message: `Prop "${prop.id}" was claimed by multiple characters in ${scene.id}; dropped duplicate interaction.`,
          });
          if (applyRepairs) {
            delete placement.interaction;
          }
          continue;
        }
        claimedHeldPropIds.add(prop.id);
        if (applyRepairs) {
          prop.heldByCharacterId = placement.characterId;
        }
      } else if (inter.kind === 'open_door') {
        if (applyRepairs) {
          prop.state = 'open';
          locationDoorState.set(curLocKey, 'open');
        }
      }
    }

    // Propagate previously opened door state in same location if door has default state
    if (applyRepairs && locationDoorState.get(curLocKey) === 'open') {
      for (const prop of props) {
        if (prop.kind === 'door' && (!prop.state || prop.state === 'default')) {
          prop.state = 'open';
          pushIssue({
            code: 'door_state_propagated',
            sceneId: scene.id,
            severity: 'repaired',
            message: `Maintained open door state for "${prop.id}" in ${scene.id}.`,
          });
        }
      }
    }

    if (applyRepairs && scene.environmentSpec) {
      scene.environmentSpec.props = props;
    }

    // 7. Camera target & transition sanity
    if (
      scene.cameraTargetCharacterId &&
      !cleanPlacements.some((p) => p.characterId === scene.cameraTargetCharacterId)
    ) {
      pushIssue({
        code: 'orphan_camera_target',
        sceneId: scene.id,
        severity: applyRepairs ? 'repaired' : 'warning',
        message: `Cleared cameraTargetCharacterId "${scene.cameraTargetCharacterId}" absent from ${scene.id}.`,
      });
      if (applyRepairs) {
        delete scene.cameraTargetCharacterId;
      }
    }

    const maxTrans = Math.max(0, Number((scene.durationSeconds * 0.4).toFixed(2)));
    if ((scene.transitionDurationSeconds ?? 0) > maxTrans) {
      pushIssue({
        code: 'transition_clamped',
        sceneId: scene.id,
        severity: applyRepairs ? 'repaired' : 'warning',
        message: `Clamped ${scene.id} transitionDurationSeconds to <= ${maxTrans}s.`,
      });
      if (applyRepairs) {
        scene.transitionDurationSeconds = maxTrans;
      }
    }

    // 7b. Validate v2 lip-sync cue frame bounds & character identity hash consistency
    const sceneEndFrame = Math.max(12, Math.round(scene.durationSeconds * (manifest.fps || 24)) - 1);
    if (Array.isArray(scene.lipSyncCues) && scene.lipSyncCues.length > 0) {
      let clampedCount = 0;
      for (const cue of scene.lipSyncCues) {
        if (cue.startFrame < 0 || cue.endFrame > sceneEndFrame + 1 || cue.endFrame < cue.startFrame) {
          clampedCount += 1;
          if (applyRepairs) {
            cue.startFrame = Math.max(0, Math.min(sceneEndFrame, Math.round(cue.startFrame)));
            cue.endFrame = Math.max(cue.startFrame, Math.min(sceneEndFrame + 1, Math.round(cue.endFrame)));
          }
        }
      }
      if (clampedCount > 0) {
        pushIssue({
          code: 'lipsync_cue_clamped',
          sceneId: scene.id,
          severity: applyRepairs ? 'repaired' : 'warning',
          message: `Clamped ${clampedCount} out-of-range lipSyncCue(s) to 0..${sceneEndFrame + 1} in ${scene.id}.`,
        });
      }
    }

    for (const p of cleanPlacements) {
      const design = manifest.characters.find((c) => c.id === p.characterId);
      if (design && p.assetPackHash && p.rigVersion === 'synfig-rig-v2') {
        const expectedHash = design.rigAssetPack?.hash ?? computeCharacterIdentityHash(design);
        if (expectedHash && p.assetPackHash !== expectedHash) {
          pushIssue({
            code: 'identity_hash_mismatch',
            sceneId: scene.id,
            severity: applyRepairs ? 'repaired' : 'warning',
            message: `Synced assetPackHash for "${p.characterId}" in ${scene.id} to canonical identity hash.`,
          });
          if (applyRepairs) {
            p.assetPackHash = expectedHash;
          }
        }
      }
    }

    // Record outgoing scene character states for Scene N+1 continuity
    for (const p of cleanPlacements) {
      const endX =
        p.action === 'exit_left'
          ? -3.5
          : p.action === 'exit_right'
            ? 3.5
            : typeof p.endPositionX === 'number'
              ? p.endPositionX
              : p.beats && p.beats.length > 0 && typeof p.beats[p.beats.length - 1].targetX === 'number'
                ? (p.beats[p.beats.length - 1].targetX as number)
                : p.positionX;
      const exitedSide = p.action === 'exit_left' ? 'left' : p.action === 'exit_right' ? 'right' : null;
      const heldProp =
        p.interaction && (p.interaction.kind === 'hold' || p.interaction.kind === 'pick_up')
          ? propById.get(p.interaction.propId) ?? null
          : null;
      prevCharStates.set(p.characterId, {
        endX,
        exitedSide,
        locationKey: curLocKey,
        heldProp: heldProp ? structuredClone(heldProp) : null,
      });
    }

    // Phase G: Optional animal placement, identity hash, and species-safety validation.
    if (Array.isArray(scene.animals) && scene.animals.length > 0) {
      const animalById = new Map((manifest.animals ?? []).map((a) => [a.id, a]));
      scene.animals = scene.animals.filter((ap) => {
        const design = animalById.get(ap.animalId);
        if (!design) {
          pushIssue({
            code: 'orphan_animal_placement',
            sceneId: scene.id,
            severity: applyRepairs ? 'repaired' : 'warning',
            message: `Removed orphan animal placement "${ap.animalId}" in ${scene.id}.`,
          });
          return !applyRepairs;
        }
        const expectedHash = design.rigAssetPack?.hash ?? design.identityHash ?? computeAnimalIdentityHash(design);
        if (ap.assetPackHash && ap.assetPackHash !== expectedHash) {
          pushIssue({
            code: 'animal_identity_hash_mismatch',
            sceneId: scene.id,
            severity: applyRepairs ? 'repaired' : 'warning',
            message: `Synced assetPackHash for animal "${ap.animalId}" in ${scene.id}.`,
          });
          if (applyRepairs) ap.assetPackHash = expectedHash;
        }
        const normBase = normalizeSpeciesAction(design.species, ap.action);
        if (normBase.adjusted) {
          pushIssue({
            code: 'unsafe_animal_behavior_repaired',
            sceneId: scene.id,
            severity: applyRepairs ? 'repaired' : 'warning',
            message: normBase.reason ?? `Normalized unsafe action "${ap.action}" for "${design.species}".`,
          });
          if (applyRepairs) ap.action = normBase.action;
        }
        if (Array.isArray(ap.beats)) {
          for (const beat of ap.beats) {
            const normBeat = normalizeSpeciesAction(design.species, beat.action);
            if (normBeat.adjusted) {
              pushIssue({
                code: 'unsafe_animal_behavior_repaired',
                sceneId: scene.id,
                severity: applyRepairs ? 'repaired' : 'warning',
                message: normBeat.reason ?? `Normalized unsafe beat action "${beat.action}" for "${design.species}".`,
              });
              if (applyRepairs) {
                beat.normalizedFromAction = beat.action;
                beat.action = normBeat.action;
              }
            }
          }
        }
        return true;
      });
    }
  }

  const errors = issues.filter((i) => i.severity === 'error').map((i) => i.message);
  const warnings = issues.filter((i) => i.severity === 'warning').map((i) => i.message);
  const repairCount = issues.filter((i) => i.severity === 'repaired').length;
  const passed = errors.length === 0;

  return {
    manifest,
    report: {
      passed,
      checkedAt: new Date().toISOString(),
      sceneCount: manifest.scenes.length,
      characterCount: manifest.characters.length,
      issueCount: issues.length,
      repairCount,
      issues,
      warnings,
      errors,
      summary: passed
        ? repairCount > 0
          ? `Continuity verified across ${manifest.scenes.length} scene(s) with ${repairCount} automatic repair(s).`
          : `Continuity verified cleanly across ${manifest.scenes.length} scene(s).`
        : `Continuity check failed (${errors.length} error(s)): ${errors[0]}`,
    },
  };
}
