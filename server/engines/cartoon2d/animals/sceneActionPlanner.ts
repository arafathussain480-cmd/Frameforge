import type {
  AnimalActionBeat,
  AnimalDesign,
  CharacterActionBeat,
  EpisodeManifest,
  HumanAnimalInteractionKind,
  SceneAnimalPlacement,
  SceneInteractionEvent,
  SceneSpec,
} from '../types.ts';
import { clamp } from '../motionSolver.ts';
import { ANIMAL_SPECIES_CATALOG } from './animalSpeciesCatalog.ts';
import {
  computeAnimalIdentityHash,
  detectAnimalsFromStory,
} from './animalDetector.ts';

export interface SceneActionPlanResult {
  scene: SceneSpec;
  animalsUsed: AnimalDesign[];
  interactions: SceneInteractionEvent[];
  continuityNotes: string[];
  safetyNotes: string[];
}

export interface EpisodeActionPlanResult {
  manifest: EpisodeManifest;
  animalCount: number;
  interactionCount: number;
  continuityNotes: string[];
  safetyNotes: string[];
}

function defaultAnimalX(idx: number, hasHumans: boolean, archetype: string): number {
  if (archetype === 'biped_bird' || archetype === 'insect') {
    const slots = [2.45, 1.85, -2.2, 2.75, -1.65];
    return slots[idx % slots.length];
  }
  const slots = hasHumans ? [1.35, 2.15, -1.85, 0.45, 2.6] : [-1.2, 1.35, -2.15, 0.35, 2.15];
  return slots[idx % slots.length];
}

function findTreePerchAnchor(scene: SceneSpec): { x: number; yOffset: number } {
  const tree = (scene.environmentSpec?.props ?? []).find((p) => p.kind === 'tree');
  if (tree) {
    return {
      x: clamp(tree.positionX, -2.8, 2.8),
      yOffset: 1.15 * clamp(tree.scale ?? 1, 0.7, 1.4),
    };
  }
  return { x: 1.55, yOffset: 1.25 };
}

/**
 * Generates coordinated human + animal action beats, facing, gaze, spatial paths,
 * and scene-to-scene continuity for a single SceneSpec.
 */
export function planSceneAnimalInteractions(input: {
  scene: SceneSpec;
  animals: AnimalDesign[];
  hintedInteractions?: HumanAnimalInteractionKind[];
  previousAnimalState?: Map<string, { x: number; yOffset: number; facing: 'left' | 'right' }>;
}): SceneActionPlanResult {
  const { scene, animals, previousAnimalState } = input;
  const duration = Math.max(2.0, scene.durationSeconds || 5.0);
  const continuityNotes: string[] = [];
  const safetyNotes: string[] = [];
  const interactions: SceneInteractionEvent[] = [];

  if (animals.length === 0) {
    return {
      scene,
      animalsUsed: [],
      interactions: [],
      continuityNotes: ['No animals present in scene; human scene left untouched.'],
      safetyNotes: [],
    };
  }

  const nextHumans = scene.characters.map((c) => ({
    ...c,
    beats: c.beats ? [...c.beats] : ([] as CharacterActionBeat[]),
  }));
  const existingPlacementsById = new Map((scene.animals ?? []).map((p) => [p.animalId, p]));
  const nextAnimals: SceneAnimalPlacement[] = [];

  const hinted = input.hintedInteractions && input.hintedInteractions.length > 0
    ? input.hintedInteractions
    : (['observe_wildlife'] as HumanAnimalInteractionKind[]);

  // Initialize animal placements cleanly, preserving prior scene state for continuity.
  animals.forEach((design, idx) => {
    const spec = ANIMAL_SPECIES_CATALOG[design.species];
    const existing = existingPlacementsById.get(design.id);
    const prev = previousAnimalState?.get(design.id);

    const startX = existing?.positionX ?? prev?.x ?? defaultAnimalX(idx, nextHumans.length > 0, spec.archetype);
    const startYOffset = existing?.positionYOffset ?? prev?.yOffset ?? spec.defaultElevationOffset;
    const facing: 'left' | 'right' =
      existing?.facing ??
      prev?.facing ??
      (nextHumans.length > 0 ? (startX > nextHumans[0].positionX ? 'left' : 'right') : idx % 2 === 0 ? 'right' : 'left');

    if (prev && !existing) {
      continuityNotes.push(`Carried '${design.id}' (${design.species}) from previous scene at x=${prev.x.toFixed(2)}.`);
    }

    nextAnimals.push({
      animalId: design.id,
      species: design.species,
      positionX: clamp(startX, -3.2, 3.2),
      positionYOffset: startYOffset,
      facing,
      view: existing?.view ?? design.preferredView ?? 'profile',
      expression: existing?.expression ?? 'neutral',
      action: existing?.action ?? spec.fallbackIdleAction,
      plane: existing?.plane ?? (spec.archetype === 'insect' ? 'foreground' : 'actors'),
      assetPackHash: design.identityHash ?? computeAnimalIdentityHash(design),
      beats: existing?.beats ? [...existing.beats] : [],
    });
  });

  const primaryHuman = nextHumans[0];
  const pushHumanBeat = (hIdx: number, beat: CharacterActionBeat) => {
    const h = nextHumans[hIdx];
    if (!h) return;
    h.beats = [...(h.beats ?? []), beat];
  };
  const pushAnimalBeat = (aPlacement: SceneAnimalPlacement, beat: AnimalActionBeat) => {
    aPlacement.beats = [...(aPlacement.beats ?? []), beat];
  };

  // Determine the dominant coordinated choreography per scene.
  const hasKind = (k: HumanAnimalInteractionKind) => hinted.includes(k);
  const predator = nextAnimals.find((a) => ANIMAL_SPECIES_CATALOG[a.species].defaultRole === 'wild_predator');
  const prey = nextAnimals.find((a) => ANIMAL_SPECIES_CATALOG[a.species].defaultRole === 'wild_prey');
  const birds = nextAnimals.filter((a) => ANIMAL_SPECIES_CATALOG[a.species].category === 'bird');
  const aquatic = nextAnimals.filter((a) => ANIMAL_SPECIES_CATALOG[a.species].archetype === 'aquatic');

  // 1) Predator–prey forest choreography (e.g. tiger & deer)
  if (hasKind('predator_prey_tension') && predator && prey) {
    const predStartX = -1.65;
    const preyStartX = 1.25;
    predator.positionX = predStartX;
    predator.facing = 'right';
    prey.positionX = preyStartX;
    prey.facing = 'left';

    const tTrigger = Number((duration * 0.22).toFixed(2));
    const responseDelay = 0.45;
    const approachTargetX = -0.35;
    const fleeTargetX = 2.85;

    pushAnimalBeat(predator, {
      id: `${scene.id}_${predator.animalId}_stalk`,
      startOffsetSeconds: 0,
      durationSeconds: tTrigger + 1.1,
      action: 'walk',
      targetX: -1.1,
      targetFacing: 'right',
      expression: 'alert',
      gazeTargetId: prey.animalId,
    });
    pushAnimalBeat(predator, {
      id: `${scene.id}_${predator.animalId}_approach`,
      startOffsetSeconds: tTrigger + 1.1,
      durationSeconds: Math.max(0.9, duration - (tTrigger + 1.1)),
      action: 'run',
      targetX: approachTargetX,
      targetFacing: 'right',
      expression: 'aggressive',
      gazeTargetId: prey.animalId,
    });

    pushAnimalBeat(prey, {
      id: `${scene.id}_${prey.animalId}_graze`,
      startOffsetSeconds: 0,
      durationSeconds: tTrigger + responseDelay,
      action: 'graze',
      targetX: preyStartX,
      targetFacing: 'left',
      expression: 'neutral',
    });
    pushAnimalBeat(prey, {
      id: `${scene.id}_${prey.animalId}_alert`,
      startOffsetSeconds: tTrigger + responseDelay,
      durationSeconds: 0.55,
      action: 'react',
      targetX: preyStartX,
      targetFacing: 'left',
      expression: 'alert',
      gazeTargetId: predator.animalId,
    });
    pushAnimalBeat(prey, {
      id: `${scene.id}_${prey.animalId}_flee`,
      startOffsetSeconds: tTrigger + responseDelay + 0.55,
      durationSeconds: Math.max(0.9, duration - (tTrigger + responseDelay + 0.55)),
      action: 'flee',
      targetX: fleeTargetX,
      targetFacing: 'right',
      expression: 'afraid',
    });

    interactions.push({
      id: `${scene.id}_ix_predator_prey`,
      kind: 'predator_prey_tension',
      initiatorType: 'animal',
      initiatorId: predator.animalId,
      responderType: 'animal',
      responderId: prey.animalId,
      startOffsetSeconds: tTrigger,
      responseDelaySeconds: responseDelay,
      durationSeconds: Number((duration - tTrigger).toFixed(2)),
      targetX: fleeTargetX,
      description: `${predator.species} stalks toward ${prey.species}; ${prey.species} alerts and flees safely with realistic separation.`,
      safetyValidated: true,
    });
    safetyNotes.push(`Maintained safe separation between '${predator.species}' and '${prey.species}' (no impossible overlap).`);
  }

  // 2) Birds flying & landing in a village tree
  if (hasKind('flock_land_perch') && birds.length > 0) {
    const perch = findTreePerchAnchor(scene);
    birds.forEach((b, idx) => {
      const startX = idx % 2 === 0 ? -2.75 - idx * 0.25 : 2.85 + idx * 0.2;
      const startY = 1.95 + idx * 0.28;
      const perchSlotX = perch.x + (idx - (birds.length - 1) / 2) * 0.36;
      const perchSlotY = perch.yOffset + (idx % 2) * 0.14;
      const flyDur = Number((duration * (0.48 + idx * 0.06)).toFixed(2));
      const landDur = 0.65;
      const perchDur = Math.max(0.6, Number((duration - flyDur - landDur).toFixed(2)));
      const facing: 'left' | 'right' = perchSlotX >= startX ? 'right' : 'left';

      b.positionX = clamp(startX, -3.2, 3.2);
      b.positionYOffset = startY;
      b.facing = facing;
      b.action = 'fly';
      b.beats = [
        {
          id: `${scene.id}_${b.animalId}_fly`,
          startOffsetSeconds: 0,
          durationSeconds: flyDur,
          action: 'fly',
          targetX: clamp(perchSlotX + (facing === 'right' ? -0.35 : 0.35), -2.8, 2.8),
          targetY: perchSlotY + 0.32,
          targetFacing: facing,
          expression: 'neutral',
        },
        {
          id: `${scene.id}_${b.animalId}_land`,
          startOffsetSeconds: flyDur,
          durationSeconds: landDur,
          action: 'land',
          targetX: clamp(perchSlotX, -2.8, 2.8),
          targetY: perchSlotY,
          targetFacing: facing,
          expression: 'alert',
        },
        {
          id: `${scene.id}_${b.animalId}_perch`,
          startOffsetSeconds: Number((flyDur + landDur).toFixed(2)),
          durationSeconds: perchDur,
          action: 'perch',
          targetX: clamp(perchSlotX, -2.8, 2.8),
          targetY: perchSlotY,
          targetFacing: idx % 2 === 0 ? 'right' : 'left',
          expression: 'happy',
        },
      ];

      interactions.push({
        id: `${scene.id}_ix_flock_${idx}`,
        kind: 'flock_land_perch',
        initiatorType: 'animal',
        initiatorId: b.animalId,
        responderType: 'animal',
        responderId: b.animalId,
        startOffsetSeconds: 0,
        responseDelaySeconds: Number((idx * 0.18).toFixed(2)),
        durationSeconds: duration,
        targetX: perchSlotX,
        targetYOffset: perchSlotY,
        description: `${b.species} flies in, flares to decelerate, and perches on tree branch anchor.`,
        safetyValidated: true,
      });
    });
  }

  // 3) Human–animal interactions (feeding, calling, approaching livestock, petting, startled, frightened)
  const interactiveAnimals = nextAnimals.filter((a) => {
    const spec = ANIMAL_SPECIES_CATALOG[a.species];
    if (hasKind('predator_prey_tension') && (a === predator || a === prey)) return false;
    if (hasKind('flock_land_perch') && birds.includes(a)) return false;
    return spec.archetype !== 'insect';
  });

  if (primaryHuman && interactiveAnimals.length > 0) {
    const animal = interactiveAnimals[0];
    const spec = ANIMAL_SPECIES_CATALOG[animal.species];
    const hX = primaryHuman.positionX;
    const aX = animal.positionX;
    const humanToAnimalDir: 'left' | 'right' = aX >= hX ? 'right' : 'left';
    const animalToHumanDir: 'left' | 'right' = hX >= aX ? 'right' : 'left';
    const safeMeetDist = spec.defaultRole === 'wild_predator' ? 1.85 : spec.species === 'cow' || spec.species === 'horse' ? 1.05 : 0.72;
    const targetAnimalX = clamp(
      hX + (humanToAnimalDir === 'right' ? safeMeetDist : -safeMeetDist),
      -2.8,
      2.8,
    );

    if (hasKind('walk_beside_companion')) {
      const walkDir: 'left' | 'right' = hX <= 0 ? 'right' : 'left';
      const travelDist = Math.min(2.1, Math.max(1.2, duration * (spec.species === 'cow' || spec.species === 'elephant' ? 0.38 : 0.56)));
      const companionOffset = spec.species === 'cow' || spec.species === 'horse' ? 1.15 : spec.species === 'elephant' ? 1.65 : 0.78;
      const humanEndX = clamp(hX + (walkDir === 'right' ? travelDist : -travelDist), -2.4, 2.4);
      const animalStartX = clamp(hX + (walkDir === 'right' ? companionOffset : -companionOffset), -2.8, 2.8);
      const animalEndX = clamp(humanEndX + (walkDir === 'right' ? companionOffset : -companionOffset), -2.8, 2.8);

      pushHumanBeat(0, {
        id: `${scene.id}_human_walk_beside`,
        startOffsetSeconds: 0,
        durationSeconds: duration,
        action: 'walk',
        targetX: humanEndX,
        targetFacing: walkDir,
        expression: 'happy',
        gaze: { mode: 'point', x: animalEndX, y: -0.95 },
      });

      animal.positionX = animalStartX;
      animal.facing = walkDir;
      animal.action = 'walk';
      animal.beats = [
        {
          id: `${scene.id}_${animal.animalId}_walk_beside`,
          startOffsetSeconds: 0.08,
          durationSeconds: Math.max(0.8, duration - 0.08),
          action: 'walk',
          targetX: animalEndX,
          targetFacing: walkDir,
          expression: spec.species === 'dog' ? 'happy' : 'neutral',
          gazeTargetId: primaryHuman.characterId,
        },
      ];

      interactions.push({
        id: `${scene.id}_ix_walk_beside`,
        kind: 'walk_beside_companion',
        initiatorType: 'human',
        initiatorId: primaryHuman.characterId,
        responderType: 'animal',
        responderId: animal.animalId,
        startOffsetSeconds: 0,
        responseDelaySeconds: 0.08,
        durationSeconds: duration,
        targetX: animalEndX,
        description: `Human and ${animal.species} walk side by side in synchronized pace with safe personal distance (${companionOffset.toFixed(2)} units).`,
        safetyValidated: true,
      });
    } else if (hasKind('offer_food_and_feed')) {
      const tOffer = Number((duration * 0.12).toFixed(2));
      const delay = 0.4;
      const approachDur = Math.max(0.8, Number((duration * 0.36).toFixed(2)));
      const eatStart = Number((tOffer + delay + approachDur).toFixed(2));
      const eatDur = Math.max(0.8, Number((duration - eatStart).toFixed(2)));

      pushHumanBeat(0, {
        id: `${scene.id}_human_offer_food`,
        startOffsetSeconds: tOffer,
        durationSeconds: Math.max(1.2, duration - tOffer),
        action: 'interact',
        targetX: hX,
        targetFacing: humanToAnimalDir,
        expression: 'happy',
        gaze: { mode: 'point', x: targetAnimalX, y: -0.9 },
      });

      animal.facing = animalToHumanDir;
      animal.beats = [
        {
          id: `${scene.id}_${animal.animalId}_notice`,
          startOffsetSeconds: 0,
          durationSeconds: tOffer + delay,
          action: 'look_around',
          targetX: aX,
          targetFacing: animalToHumanDir,
          expression: 'alert',
        },
        {
          id: `${scene.id}_${animal.animalId}_approach_food`,
          startOffsetSeconds: tOffer + delay,
          durationSeconds: approachDur,
          action: 'approach',
          targetX: targetAnimalX,
          targetFacing: animalToHumanDir,
          expression: 'happy',
        },
        {
          id: `${scene.id}_${animal.animalId}_eat`,
          startOffsetSeconds: eatStart,
          durationSeconds: eatDur,
          action: 'eat',
          targetX: targetAnimalX,
          targetFacing: animalToHumanDir,
          expression: 'eating',
        },
      ];

      interactions.push({
        id: `${scene.id}_ix_offer_food`,
        kind: 'offer_food_and_feed',
        initiatorType: 'human',
        initiatorId: primaryHuman.characterId,
        responderType: 'animal',
        responderId: animal.animalId,
        startOffsetSeconds: tOffer,
        responseDelaySeconds: delay,
        durationSeconds: Number((duration - tOffer).toFixed(2)),
        targetX: targetAnimalX,
        description: `Human offers food; ${animal.species} notices, approaches calmly, and eats at safe contact distance.`,
        safetyValidated: true,
      });
    } else if (hasKind('call_and_approach')) {
      const tCall = Number((duration * 0.1).toFixed(2));
      const delay = 0.35;
      const runDur = Math.max(0.8, Number((duration * 0.42).toFixed(2)));
      const greetStart = Number((tCall + delay + runDur).toFixed(2));

      pushHumanBeat(0, {
        id: `${scene.id}_human_call`,
        startOffsetSeconds: tCall,
        durationSeconds: 1.4,
        action: 'wave',
        targetX: hX,
        targetFacing: humanToAnimalDir,
        expression: 'excited',
        gaze: { mode: 'point', x: aX, y: -1.0 },
      });
      pushHumanBeat(0, {
        id: `${scene.id}_human_greet`,
        startOffsetSeconds: greetStart,
        durationSeconds: Math.max(0.6, duration - greetStart),
        action: 'react',
        targetX: hX,
        targetFacing: humanToAnimalDir,
        expression: 'happy',
        gaze: { mode: 'point', x: targetAnimalX, y: -1.0 },
      });

      animal.facing = animalToHumanDir;
      animal.beats = [
        {
          id: `${scene.id}_${animal.animalId}_hear`,
          startOffsetSeconds: 0,
          durationSeconds: tCall + delay,
          action: 'react',
          targetX: aX,
          targetFacing: animalToHumanDir,
          expression: 'alert',
        },
        {
          id: `${scene.id}_${animal.animalId}_approach`,
          startOffsetSeconds: tCall + delay,
          durationSeconds: runDur,
          action: spec.allowedActions.includes('run') && spec.species === 'dog' ? 'run' : 'approach',
          targetX: targetAnimalX,
          targetFacing: animalToHumanDir,
          expression: 'happy',
        },
        {
          id: `${scene.id}_${animal.animalId}_happy`,
          startOffsetSeconds: greetStart,
          durationSeconds: Math.max(0.5, duration - greetStart),
          action: spec.allowedActions.includes('sit') ? 'sit' : 'stand',
          targetX: targetAnimalX,
          targetFacing: animalToHumanDir,
          expression: 'happy',
        },
      ];

      interactions.push({
        id: `${scene.id}_ix_call_approach`,
        kind: 'call_and_approach',
        initiatorType: 'human',
        initiatorId: primaryHuman.characterId,
        responderType: 'animal',
        responderId: animal.animalId,
        startOffsetSeconds: tCall,
        responseDelaySeconds: delay,
        durationSeconds: Number((duration - tCall).toFixed(2)),
        targetX: targetAnimalX,
        description: `Human calls ${animal.species}; animal perks ears, turns, approaches, and greets happily.`,
        safetyValidated: true,
      });
    } else if (hasKind('gentle_pet')) {
      if (!spec.canBePetted) {
        safetyNotes.push(`Safety blocked petting wild/non-pettable species '${animal.species}'; converted to cautious observation.`);
        pushHumanBeat(0, {
          id: `${scene.id}_human_observe_safe`,
          startOffsetSeconds: 0,
          durationSeconds: duration,
          action: 'stand' as any,
          targetFacing: humanToAnimalDir,
          expression: 'surprised',
        });
        interactions.push({
          id: `${scene.id}_ix_observe_safe`,
          kind: 'observe_wildlife',
          initiatorType: 'human',
          initiatorId: primaryHuman.characterId,
          responderType: 'animal',
          responderId: animal.animalId,
          startOffsetSeconds: 0,
          responseDelaySeconds: 0.3,
          durationSeconds: duration,
          description: `Blocked unsafe petting of '${animal.species}'; human observes safely from a distance.`,
          safetyValidated: true,
        });
      } else {
        pushHumanBeat(0, {
          id: `${scene.id}_human_pet`,
          startOffsetSeconds: 0.3,
          durationSeconds: Math.max(1.2, duration - 0.3),
          action: 'interact',
          targetX: clamp(aX - (animalToHumanDir === 'right' ? -safeMeetDist : safeMeetDist), -2.6, 2.6),
          targetFacing: humanToAnimalDir,
          expression: 'happy',
        });
        animal.beats = [
          {
            id: `${scene.id}_${animal.animalId}_pet_react`,
            startOffsetSeconds: 0.65,
            durationSeconds: Math.max(1.0, duration - 0.65),
            action: spec.allowedActions.includes('sit') ? 'sit' : 'stand',
            targetX: aX,
            targetFacing: animalToHumanDir,
            expression: 'happy',
          },
        ];
        interactions.push({
          id: `${scene.id}_ix_gentle_pet`,
          kind: 'gentle_pet',
          initiatorType: 'human',
          initiatorId: primaryHuman.characterId,
          responderType: 'animal',
          responderId: animal.animalId,
          startOffsetSeconds: 0.3,
          responseDelaySeconds: 0.35,
          durationSeconds: Number((duration - 0.3).toFixed(2)),
          targetX: aX,
          description: `Human gently pets ${animal.species}; animal settles and responds warmly.`,
          safetyValidated: true,
        });
      }
    } else if (hasKind('frightened_reaction')) {
      const responseAction = spec.fleesWhenStartled ? 'flee' : spec.defaultRole === 'wild_predator' ? 'react' : 'look_around';
      pushHumanBeat(0, {
        id: `${scene.id}_human_afraid`,
        startOffsetSeconds: 0.2,
        durationSeconds: Math.max(1.0, duration - 0.2),
        action: 'react',
        targetX: clamp(hX + (humanToAnimalDir === 'right' ? -0.5 : 0.5), -2.9, 2.9),
        targetFacing: humanToAnimalDir,
        expression: 'afraid',
      });
      animal.beats = [
        {
          id: `${scene.id}_${animal.animalId}_fright_response`,
          startOffsetSeconds: 0.55,
          durationSeconds: Math.max(0.8, duration - 0.55),
          action: responseAction,
          targetX: responseAction === 'flee' ? clamp(aX + (animalToHumanDir === 'right' ? -1.4 : 1.4), -3.0, 3.0) : aX,
          targetFacing: responseAction === 'flee' ? (animalToHumanDir === 'right' ? 'left' : 'right') : animalToHumanDir,
          expression: spec.fleesWhenStartled ? 'afraid' : 'alert',
        },
      ];
      interactions.push({
        id: `${scene.id}_ix_fright`,
        kind: 'frightened_reaction',
        initiatorType: 'human',
        initiatorId: primaryHuman.characterId,
        responderType: 'animal',
        responderId: animal.animalId,
        startOffsetSeconds: 0.2,
        responseDelaySeconds: 0.35,
        durationSeconds: Number((duration - 0.2).toFixed(2)),
        description: `Human reacts in fear; ${animal.species} responds appropriately (${responseAction}).`,
        safetyValidated: true,
      });
    } else if (hasKind('startle_and_flee')) {
      pushHumanBeat(0, {
        id: `${scene.id}_human_approach_startle`,
        startOffsetSeconds: 0,
        durationSeconds: duration * 0.55,
        action: 'walk',
        targetX: targetAnimalX,
        targetFacing: humanToAnimalDir,
        expression: 'neutral',
      });
      const escapeAction = spec.allowedActions.includes('fly') ? 'fly' : 'flee';
      animal.beats = [
        {
          id: `${scene.id}_${animal.animalId}_alert`,
          startOffsetSeconds: 0,
          durationSeconds: duration * 0.35,
          action: 'react',
          targetX: aX,
          targetFacing: animalToHumanDir,
          expression: 'alert',
        },
        {
          id: `${scene.id}_${animal.animalId}_escape`,
          startOffsetSeconds: duration * 0.35,
          durationSeconds: duration * 0.65,
          action: escapeAction,
          targetX: clamp(aX + (humanToAnimalDir === 'right' ? 1.85 : -1.85), -3.1, 3.1),
          targetY: escapeAction === 'fly' ? 1.85 : 0,
          targetFacing: humanToAnimalDir,
          expression: 'afraid',
        },
      ];
      interactions.push({
        id: `${scene.id}_ix_startle_flee`,
        kind: 'startle_and_flee',
        initiatorType: 'human',
        initiatorId: primaryHuman.characterId,
        responderType: 'animal',
        responderId: animal.animalId,
        startOffsetSeconds: 0,
        responseDelaySeconds: Number((duration * 0.35).toFixed(2)),
        durationSeconds: duration,
        description: `Human approaches; ${animal.species} startles and escapes (${escapeAction}).`,
        safetyValidated: true,
      });
    } else if (hasKind('farmer_approach_livestock')) {
      const stopX = clamp(aX - (humanToAnimalDir === 'right' ? safeMeetDist : -safeMeetDist), -2.5, 2.5);
      pushHumanBeat(0, {
        id: `${scene.id}_farmer_walk`,
        startOffsetSeconds: 0,
        durationSeconds: duration * 0.55,
        action: 'walk',
        targetX: stopX,
        targetFacing: humanToAnimalDir,
        expression: 'happy',
      });
      animal.beats = [
        {
          id: `${scene.id}_${animal.animalId}_graze`,
          startOffsetSeconds: 0,
          durationSeconds: duration * 0.32,
          action: spec.allowedActions.includes('graze') ? 'graze' : 'stand',
          targetX: aX,
          targetFacing: animalToHumanDir,
          expression: 'neutral',
        },
        {
          id: `${scene.id}_${animal.animalId}_turn_to_farmer`,
          startOffsetSeconds: duration * 0.32,
          durationSeconds: duration * 0.68,
          action: 'turn',
          targetX: aX,
          targetFacing: animalToHumanDir,
          expression: 'alert',
        },
      ];
      interactions.push({
        id: `${scene.id}_ix_farmer_approach`,
        kind: 'farmer_approach_livestock',
        initiatorType: 'human',
        initiatorId: primaryHuman.characterId,
        responderType: 'animal',
        responderId: animal.animalId,
        startOffsetSeconds: 0,
        responseDelaySeconds: Number((duration * 0.32).toFixed(2)),
        durationSeconds: duration,
        targetX: stopX,
        description: `Farmer walks toward ${animal.species}; livestock raises head and turns toward the farmer.`,
        safetyValidated: true,
      });
    }
  }

  // Ensure aquatic animals always keep swimming smoothly if no interaction replaced their beats.
  for (const aq of aquatic) {
    if ((aq.beats?.length ?? 0) === 0) {
      aq.action = 'swim';
      aq.beats = [
        {
          id: `${scene.id}_${aq.animalId}_swim`,
          startOffsetSeconds: 0,
          durationSeconds: duration,
          action: 'swim',
          targetX: clamp(aq.positionX + (aq.facing === 'right' ? 1.4 : -1.4), -2.8, 2.8),
          targetY: aq.positionYOffset ?? -0.35,
          targetFacing: aq.facing,
          expression: 'neutral',
        },
      ];
    }
  }

  // Record final positions for continuity into the next scene.
  if (previousAnimalState) {
    for (const a of nextAnimals) {
      const lastBeat = a.beats && a.beats.length > 0 ? a.beats[a.beats.length - 1] : null;
      previousAnimalState.set(a.animalId, {
        x: lastBeat?.targetX ?? a.positionX,
        yOffset: lastBeat?.targetY ?? a.positionYOffset ?? 0,
        facing: lastBeat?.targetFacing ?? a.facing,
      });
    }
  }

  return {
    scene: {
      ...scene,
      characters: nextHumans,
      animals: nextAnimals,
      interactions: [...(scene.interactions ?? []), ...interactions],
    },
    animalsUsed: animals,
    interactions,
    continuityNotes,
    safetyNotes,
  };
}

/**
 * Full episode-level Phase G planner:
 * - Detects animals ONLY when the story actually calls for them.
 * - Preserves deterministic animal identity hashes across scenes.
 * - Coordinates humans & animals across every scene with continuity tracking.
 */
export function planEpisodeAnimalInteractions(inputManifest: EpisodeManifest): EpisodeActionPlanResult {
  const detection = detectAnimalsFromStory({
    title: inputManifest.title,
    synopsis: inputManifest.synopsis,
    scenes: inputManifest.scenes,
  });

  if (!detection.hasAnimals && (!inputManifest.animals || inputManifest.animals.length === 0)) {
    return {
      manifest: inputManifest,
      animalCount: 0,
      interactionCount: 0,
      continuityNotes: [detection.reasoning],
      safetyNotes: [],
    };
  }

  // Preserve pre-supplied EpisodeManifest.animals when provided, else use detected animals.
  const animals = (inputManifest.animals && inputManifest.animals.length > 0 ? inputManifest.animals : detection.animals).map(
    (a) => ({
      ...a,
      identityHash: a.identityHash ?? computeAnimalIdentityHash(a),
    }),
  );

  const prevState = new Map<string, { x: number; yOffset: number; facing: 'left' | 'right' }>();
  const continuityNotes: string[] = [detection.reasoning];
  const safetyNotes: string[] = [];
  let interactionCount = 0;

  const updatedScenes = inputManifest.scenes.map((scene) => {
    const hints = detection.interactionHintsByScene[scene.id] ?? [];
    const sceneSpecies = new Set(
      detection.detected.filter((d) => d.sceneIds.includes(scene.id)).map((d) => d.species),
    );
    const sceneAnimals =
      sceneSpecies.size > 0
        ? animals.filter((a) => sceneSpecies.has(a.species))
        : (scene.animals?.length ?? 0) > 0
          ? animals.filter((a) => scene.animals!.some((p) => p.animalId === a.id))
          : [];

    if (sceneAnimals.length === 0) return scene;

    const planned = planSceneAnimalInteractions({
      scene,
      animals: sceneAnimals,
      hintedInteractions: hints,
      previousAnimalState: prevState,
    });
    continuityNotes.push(...planned.continuityNotes);
    safetyNotes.push(...planned.safetyNotes);
    interactionCount += planned.interactions.length;
    return planned.scene;
  });

  return {
    manifest: {
      ...inputManifest,
      animals,
      scenes: updatedScenes,
    },
    animalCount: animals.length,
    interactionCount,
    continuityNotes,
    safetyNotes,
  };
}
