import fs from 'node:fs';
import path from 'node:path';
import { generateLipSyncCues } from '../server/engines/cartoon2d/lipSync.ts';
import { compileSceneToSynfigXml } from '../server/engines/cartoon2d/rigCompiler.ts';
import type {
  CharacterDesign,
  DialogueLine,
  EpisodeManifest,
  SceneSpec,
} from '../server/engines/cartoon2d/types.ts';

const FPS = 24;
const WIDTH = 640;
const HEIGHT = 360;

const CHARACTERS: CharacterDesign[] = [
  {
    id: 'mira',
    name: 'Mira',
    role: 'lead',
    description: 'Curious young inventor wearing a blue jacket and amber scarf.',
    personality: 'Optimistic, energetic, and resourceful.',
    voiceId: 'Kore',
    voiceStyle: 'Bright, curious, clear youthful lead',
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
  {
    id: 'leo',
    name: 'Leo',
    role: 'co-lead',
    description: 'Thoughtful engineer in a green sweater with a slate collar.',
    personality: 'Calm, analytical, and supportive.',
    voiceId: 'Puck',
    voiceStyle: 'Warm, grounded, reassuring friend',
    heightScale: 1.06,
    buildScale: 1.02,
    palette: {
      skinHex: '#D9A982',
      hairHex: '#451A03',
      shirtHex: '#10B981',
      pantsHex: '#334155',
      accentHex: '#E2E8F0',
    },
    rigVersion: 'synfig-rig-v1',
  },
  {
    id: 'tara',
    name: 'Tara',
    role: 'mentor',
    description: 'Observatory guide in a plum coat with a cyan pin.',
    personality: 'Witty, observant, and encouraging.',
    voiceId: 'Zephyr',
    voiceStyle: 'Crisp, expressive mentor voice',
    heightScale: 1.12,
    buildScale: 0.96,
    palette: {
      skinHex: '#C68B59',
      hairHex: '#111827',
      shirtHex: '#7C3AED',
      pantsHex: '#1E293B',
      accentHex: '#22D3EE',
    },
    rigVersion: 'synfig-rig-v1',
  },
];

function makeDialogue(
  scenePrefix: string,
  entries: Array<{ speakerId: string; text: string; emotion: DialogueLine['emotion']; start: number; dur: number }>,
): DialogueLine[] {
  return entries.map((e, i) => ({
    id: `${scenePrefix}_d${i + 1}`,
    speakerId: e.speakerId,
    text: e.text,
    emotion: e.emotion,
    startOffsetSeconds: e.start,
    estimatedDurationSeconds: e.dur,
  }));
}

// 15 scenes totaling 606.0s; 14 xfade transitions sum to 6.00s overlap → exact 600.000s (14,400 frames @ 24 FPS).
const RAW_SCENES: Array<Omit<SceneSpec, 'lipSyncCues'>> = [
  {
    id: 'scene_01',
    index: 1,
    title: 'Morning at Sunridge Park',
    durationSeconds: 36,
    backgroundPreset: 'sunny_park',
    backgroundDescription: 'Bright morning park with rolling green hills and drifting clouds.',
    timeOfDay: 'morning',
    cameraMove: 'pan_right',
    transitionOut: 'fade',
    transitionDurationSeconds: 0.45,
    characters: [
      { characterId: 'mira', positionX: -1.4, facing: 'right', expression: 'happy', action: 'walk_in_left' },
      { characterId: 'leo', positionX: 1.2, facing: 'left', expression: 'neutral', action: 'wave' },
    ],
    dialogue: makeDialogue('s01', [
      { speakerId: 'mira', text: 'Leo! Did you see the old lighthouse lantern flicker last night?', emotion: 'surprised', start: 2.0, dur: 4.5 },
      { speakerId: 'leo', text: 'I thought I imagined it. The ridge tower has been dark for years.', emotion: 'thinking', start: 8.0, dur: 4.8 },
      { speakerId: 'mira', text: 'It pulsed three times, paused, and flashed again. Like a signal.', emotion: 'happy', start: 15.0, dur: 5.0 },
      { speakerId: 'leo', text: 'Then we should check Tara’s notebook before anyone else walks up there.', emotion: 'neutral', start: 22.0, dur: 5.2 },
      { speakerId: 'mira', text: 'Race you to the lab!', emotion: 'happy', start: 29.0, dur: 2.8 },
    ]),
    musicCues: [{ mood: 'upbeat', intensity: 0.4, startOffsetSeconds: 0, durationSeconds: 36, sfxTag: 'chime' }],
    actionSummary: 'Mira walks into Sunridge Park, greets Leo, and shares what she saw on the ridge.',
  },
  {
    id: 'scene_02',
    index: 2,
    title: 'The Pattern in the Notes',
    durationSeconds: 42,
    backgroundPreset: 'classroom',
    backgroundDescription: 'Sunlit workshop classroom with chalkboards and drafting tables.',
    timeOfDay: 'day',
    cameraMove: 'zoom_in',
    transitionOut: 'dissolve',
    transitionDurationSeconds: 0.45,
    characters: [
      { characterId: 'mira', positionX: -1.6, facing: 'right', expression: 'thinking', action: 'point' },
      { characterId: 'leo', positionX: 0.0, facing: 'right', expression: 'neutral', action: 'talk' },
      { characterId: 'tara', positionX: 1.7, facing: 'left', expression: 'happy', action: 'wave' },
    ],
    dialogue: makeDialogue('s02', [
      { speakerId: 'tara', text: 'You two are early. What mystery brought you in before the bell?', emotion: 'happy', start: 1.8, dur: 4.6 },
      { speakerId: 'mira', text: 'Three short flashes, then a long beam toward the valley.', emotion: 'surprised', start: 8.2, dur: 4.4 },
      { speakerId: 'tara', text: 'That is the old weather-beacon calibration code.', emotion: 'thinking', start: 14.5, dur: 4.5 },
      { speakerId: 'leo', text: 'Why would a decommissioned beacon wake up on its own?', emotion: 'thinking', start: 21.0, dur: 4.6 },
      { speakerId: 'tara', text: 'Unless the solar capacitor recharged after yesterday’s storm.', emotion: 'neutral', start: 27.5, dur: 5.0 },
      { speakerId: 'mira', text: 'Or someone is testing a mirror relay from the trail!', emotion: 'happy', start: 34.5, dur: 4.2 },
    ]),
    musicCues: [{ mood: 'calm', intensity: 0.35, startOffsetSeconds: 0, durationSeconds: 42, sfxTag: 'ding' }],
    actionSummary: 'Mira points to her sketch while Tara identifies the beacon pattern.',
  },
  {
    id: 'scene_03',
    index: 3,
    title: 'Packing the Relay Kit',
    durationSeconds: 38,
    backgroundPreset: 'cozy_room',
    backgroundDescription: 'Warm cozy attic workshop lit with amber lanterns.',
    timeOfDay: 'day',
    cameraMove: 'pan_left',
    transitionOut: 'wipeleft',
    transitionDurationSeconds: 0.45,
    characters: [
      { characterId: 'mira', positionX: -1.1, facing: 'right', expression: 'happy', action: 'talk' },
      { characterId: 'leo', positionX: 1.2, facing: 'left', expression: 'thinking', action: 'point' },
    ],
    dialogue: makeDialogue('s03', [
      { speakerId: 'leo', text: 'Compass, spare lens, copper wire, and one stubborn flashlight.', emotion: 'neutral', start: 2.0, dur: 5.0 },
      { speakerId: 'mira', text: 'Don’t forget the sound recorder. If it clicks, we want proof.', emotion: 'happy', start: 9.0, dur: 4.8 },
      { speakerId: 'leo', text: 'I calibrated the battery pack. We have enough light for the climb back.', emotion: 'neutral', start: 16.0, dur: 5.2 },
      { speakerId: 'mira', text: 'Good. We leave before the clouds roll past the ridge.', emotion: 'thinking', start: 24.0, dur: 4.6 },
      { speakerId: 'leo', text: 'Ready when you are, captain.', emotion: 'happy', start: 31.0, dur: 3.0 },
    ]),
    musicCues: [{ mood: 'upbeat', intensity: 0.38, startOffsetSeconds: 0, durationSeconds: 38, sfxTag: 'pop' }],
    actionSummary: 'Mira and Leo prepare tools and recorders in their warm workshop.',
  },
  {
    id: 'scene_04',
    index: 4,
    title: 'The Trail Ascent',
    durationSeconds: 44,
    backgroundPreset: 'mountain_path',
    backgroundDescription: 'Blue-sky mountain trail overlooking pine ridges and drifting clouds.',
    timeOfDay: 'day',
    cameraMove: 'pan_right',
    transitionOut: 'fade',
    transitionDurationSeconds: 0.45,
    characters: [
      { characterId: 'mira', positionX: -1.5, facing: 'right', expression: 'happy', action: 'walk_in_left' },
      { characterId: 'leo', positionX: -0.2, facing: 'right', expression: 'neutral', action: 'walk_in_left' },
      { characterId: 'tara', positionX: 1.5, facing: 'left', expression: 'happy', action: 'point' },
    ],
    dialogue: makeDialogue('s04', [
      { speakerId: 'tara', text: 'Stay on the stone markers. The wind picks up near the bend.', emotion: 'neutral', start: 2.5, dur: 4.8 },
      { speakerId: 'leo', text: 'My legs already vote for inventing a bicycle elevator.', emotion: 'happy', start: 9.5, dur: 4.5 },
      { speakerId: 'mira', text: 'Look up there! The glass dome just caught the sunlight.', emotion: 'surprised', start: 16.5, dur: 4.6 },
      { speakerId: 'tara', text: 'Notice the shutter isn’t stuck. Someone greased the hinge recently.', emotion: 'thinking', start: 24.0, dur: 5.2 },
      { speakerId: 'leo', text: 'Wait—so it wasn’t just the storm?', emotion: 'surprised', start: 32.0, dur: 3.6 },
      { speakerId: 'mira', text: 'Let’s find out before dusk.', emotion: 'happy', start: 37.5, dur: 3.2 },
    ]),
    musicCues: [{ mood: 'upbeat', intensity: 0.45, startOffsetSeconds: 0, durationSeconds: 44, sfxTag: 'footsteps' }],
    actionSummary: 'All three characters climb the mountain trail toward the ridge tower.',
  },
  {
    id: 'scene_05',
    index: 5,
    title: 'First Close Look',
    durationSeconds: 40,
    backgroundPreset: 'mountain_path',
    backgroundDescription: 'Upper mountain overlook just beneath the weathered beacon tower.',
    timeOfDay: 'day',
    cameraMove: 'zoom_in',
    transitionOut: 'dissolve',
    transitionDurationSeconds: 0.45,
    characters: [
      { characterId: 'mira', positionX: -1.1, facing: 'right', expression: 'thinking', action: 'point' },
      { characterId: 'leo', positionX: 1.0, facing: 'left', expression: 'surprised', action: 'talk' },
    ],
    dialogue: makeDialogue('s05', [
      { speakerId: 'mira', text: 'Fresh paint on the bracket, and a tiny mirror bolted beside it.', emotion: 'thinking', start: 2.0, dur: 5.0 },
      { speakerId: 'leo', text: 'Whoever placed this wanted the flash aimed straight at Sunridge Park.', emotion: 'surprised', start: 9.0, dur: 5.2 },
      { speakerId: 'mira', text: 'Could it be an automated bird-counter or a prank?', emotion: 'thinking', start: 17.0, dur: 4.5 },
      { speakerId: 'leo', text: 'Let’s trace the cable down to the junction box.', emotion: 'neutral', start: 24.0, dur: 4.2 },
      { speakerId: 'mira', text: 'Stay quiet for a second—do you hear that hum?', emotion: 'surprised', start: 31.0, dur: 4.5 },
    ]),
    musicCues: [{ mood: 'mysterious', intensity: 0.42, startOffsetSeconds: 0, durationSeconds: 40, sfxTag: 'whoosh' }],
    actionSummary: 'Mira inspects a newly bolted mirror while Leo traces a hidden cable.',
  },
  {
    id: 'scene_06',
    index: 6,
    title: 'The Dusk Studio Signal',
    durationSeconds: 42,
    backgroundPreset: 'studio_dusk',
    backgroundDescription: 'Twilight control room with glowing console accents.',
    timeOfDay: 'dusk',
    cameraMove: 'zoom_out',
    transitionOut: 'fade',
    transitionDurationSeconds: 0.45,
    characters: [
      { characterId: 'tara', positionX: -1.4, facing: 'right', expression: 'thinking', action: 'talk' },
      { characterId: 'mira', positionX: 0.2, facing: 'left', expression: 'surprised', action: 'point' },
      { characterId: 'leo', positionX: 1.6, facing: 'left', expression: 'neutral', action: 'idle' },
    ],
    dialogue: makeDialogue('s06', [
      { speakerId: 'tara', text: 'I found the circuit diagram in the town archive.', emotion: 'neutral', start: 2.0, dur: 4.4 },
      { speakerId: 'mira', text: 'It has a timer relay! Every night at eight it sends a test pulse.', emotion: 'surprised', start: 8.5, dur: 5.2 },
      { speakerId: 'leo', text: 'Wait—why is the return wire disconnected?', emotion: 'thinking', start: 16.0, dur: 4.0 },
      { speakerId: 'tara', text: 'Because the ridge lantern was only half of a two-station pair.', emotion: 'thinking', start: 22.5, dur: 5.2 },
      { speakerId: 'mira', text: 'If the partner lamp is missing, the signal never stops searching.', emotion: 'sad', start: 30.0, dur: 5.4 },
      { speakerId: 'leo', text: 'Then it is stuck in an infinite loop.', emotion: 'neutral', start: 36.8, dur: 3.4 },
    ]),
    musicCues: [{ mood: 'mysterious', intensity: 0.46, startOffsetSeconds: 0, durationSeconds: 42, sfxTag: 'ding' }],
    actionSummary: 'Tara reveals the twin-station diagram as the team understands the looping signal.',
  },
  {
    id: 'scene_07',
    index: 7,
    title: 'A Sudden Shadow',
    durationSeconds: 38,
    backgroundPreset: 'night_street',
    backgroundDescription: 'Quiet night lane lit by amber streetlamps and deep blue sky.',
    timeOfDay: 'night',
    cameraMove: 'pan_left',
    transitionOut: 'wiperight',
    transitionDurationSeconds: 0.45,
    characters: [
      { characterId: 'mira', positionX: -1.3, facing: 'right', expression: 'angry', action: 'talk' },
      { characterId: 'leo', positionX: 1.1, facing: 'left', expression: 'sad', action: 'idle' },
    ],
    dialogue: makeDialogue('s07', [
      { speakerId: 'leo', text: 'The council might shut down the whole tower if it distracts drivers.', emotion: 'sad', start: 2.0, dur: 5.2 },
      { speakerId: 'mira', text: 'We can’t let them scrap a landmark that just wants its partner back.', emotion: 'angry', start: 9.2, dur: 5.4 },
      { speakerId: 'leo', text: 'We only have two hours before the eight o’clock pulse.', emotion: 'thinking', start: 17.0, dur: 4.5 },
      { speakerId: 'mira', text: 'Then we build the reply beacon right here.', emotion: 'happy', start: 24.0, dur: 4.2 },
      { speakerId: 'leo', text: 'With one flashlight and a spare mirror? You’re serious, aren’t you?', emotion: 'surprised', start: 30.0, dur: 5.0 },
    ]),
    musicCues: [{ mood: 'dramatic', intensity: 0.5, startOffsetSeconds: 0, durationSeconds: 38, sfxTag: 'thunder' }],
    actionSummary: 'Mira and Leo debate under streetlamps as the deadline closes in.',
  },
  {
    id: 'scene_08',
    index: 8,
    title: 'Rebuilding the Reply Lamp',
    durationSeconds: 44,
    backgroundPreset: 'cozy_room',
    backgroundDescription: 'Late-evening attic workshop buzzing with bright ideas.',
    timeOfDay: 'night',
    cameraMove: 'zoom_in',
    transitionOut: 'fade',
    transitionDurationSeconds: 0.45,
    characters: [
      { characterId: 'mira', positionX: -1.5, facing: 'right', expression: 'happy', action: 'point' },
      { characterId: 'leo', positionX: 0.0, facing: 'left', expression: 'thinking', action: 'talk' },
      { characterId: 'tara', positionX: 1.5, facing: 'left', expression: 'neutral', action: 'talk' },
    ],
    dialogue: makeDialogue('s08', [
      { speakerId: 'mira', text: 'Tilt the parabolic lens twelve degrees north.', emotion: 'happy', start: 2.0, dur: 4.0 },
      { speakerId: 'leo', text: 'Soldered and steady. Now the blink cadence needs to match.', emotion: 'thinking', start: 8.5, dur: 4.8 },
      { speakerId: 'tara', text: 'Three short, one long—wait a half beat—then steady glow.', emotion: 'neutral', start: 15.8, dur: 5.0 },
      { speakerId: 'mira', text: 'Let’s test the switch on three. One, two, three!', emotion: 'happy', start: 23.0, dur: 4.4 },
      { speakerId: 'leo', text: 'The lamp flickered… and went dark again.', emotion: 'sad', start: 30.0, dur: 4.2 },
      { speakerId: 'tara', text: 'Loose ground lead. Swap the amber clip and try again.', emotion: 'thinking', start: 36.2, dur: 4.8 },
    ]),
    musicCues: [{ mood: 'dramatic', intensity: 0.48, startOffsetSeconds: 0, durationSeconds: 44, sfxTag: 'pop' }],
    actionSummary: 'The trio races to align and test the homemade reply beacon.',
  },
  {
    id: 'scene_09',
    index: 9,
    title: 'The Second Test',
    durationSeconds: 38,
    backgroundPreset: 'studio_dusk',
    backgroundDescription: 'Evening studio testing rig with drifting dusk haze.',
    timeOfDay: 'dusk',
    cameraMove: 'pan_right',
    transitionOut: 'dissolve',
    transitionDurationSeconds: 0.45,
    characters: [
      { characterId: 'mira', positionX: -1.1, facing: 'right', expression: 'surprised', action: 'celebrate' },
      { characterId: 'leo', positionX: 1.1, facing: 'left', expression: 'happy', action: 'wave' },
    ],
    dialogue: makeDialogue('s09', [
      { speakerId: 'leo', text: 'Voltage is locked at five point zero. Ready?', emotion: 'thinking', start: 2.0, dur: 4.0 },
      { speakerId: 'mira', text: 'Flip it!', emotion: 'surprised', start: 8.0, dur: 2.0 },
      { speakerId: 'leo', text: 'Crisp pulse! Three shorts, one long—right on the frame!', emotion: 'happy', start: 12.5, dur: 5.0 },
      { speakerId: 'mira', text: 'It actually works! Look how clean that beam is.', emotion: 'happy', start: 20.0, dur: 4.5 },
      { speakerId: 'leo', text: 'Grab your coat. We still have to beat the clock to the park.', emotion: 'happy', start: 27.0, dur: 4.8 },
    ]),
    musicCues: [{ mood: 'comedic', intensity: 0.44, startOffsetSeconds: 0, durationSeconds: 38, sfxTag: 'chime' }],
    actionSummary: 'The reply lamp passes its pulse test and Mira celebrates.',
  },
  {
    id: 'scene_10',
    index: 10,
    title: 'Sprint Through the Pines',
    durationSeconds: 42,
    backgroundPreset: 'night_street',
    backgroundDescription: 'Moonlit lane leading from the workshop toward Sunridge Park.',
    timeOfDay: 'night',
    cameraMove: 'pan_right',
    transitionOut: 'wipeleft',
    transitionDurationSeconds: 0.45,
    characters: [
      { characterId: 'mira', positionX: -1.6, facing: 'right', expression: 'surprised', action: 'walk_in_left' },
      { characterId: 'leo', positionX: -0.2, facing: 'right', expression: 'angry', action: 'walk_in_left' },
      { characterId: 'tara', positionX: 1.4, facing: 'left', expression: 'happy', action: 'wave' },
    ],
    dialogue: makeDialogue('s10', [
      { speakerId: 'mira', text: 'Seven fifty-six! Four minutes left!', emotion: 'surprised', start: 2.0, dur: 3.8 },
      { speakerId: 'leo', text: 'Try not to bounce the mirror! I only have one spare bolt!', emotion: 'angry', start: 8.0, dur: 4.8 },
      { speakerId: 'tara', text: 'Over here! I cleared the tripod spot beside the bench!', emotion: 'happy', start: 15.5, dur: 4.8 },
      { speakerId: 'mira', text: 'The wind is howling—help me anchor the legs.', emotion: 'thinking', start: 23.0, dur: 4.5 },
      { speakerId: 'tara', text: 'Two minutes until eight. Aim straight at the ridge dome.', emotion: 'neutral', start: 30.0, dur: 4.8 },
      { speakerId: 'leo', text: 'Locked and aimed!', emotion: 'happy', start: 36.5, dur: 2.5 },
    ]),
    musicCues: [{ mood: 'dramatic', intensity: 0.56, startOffsetSeconds: 0, durationSeconds: 42, sfxTag: 'footsteps' }],
    actionSummary: 'The friends rush into position with minutes to spare before the pulse.',
  },
  {
    id: 'scene_11',
    index: 11,
    title: 'Holding the Line',
    durationSeconds: 40,
    backgroundPreset: 'night_street',
    backgroundDescription: 'High ridge viewpoint under crisp night clouds and stars.',
    timeOfDay: 'night',
    cameraMove: 'zoom_in',
    transitionOut: 'fade',
    transitionDurationSeconds: 0.30,
    characters: [
      { characterId: 'mira', positionX: -1.2, facing: 'right', expression: 'thinking', action: 'point' },
      { characterId: 'leo', positionX: 0.3, facing: 'right', expression: 'surprised', action: 'talk' },
      { characterId: 'tara', positionX: 1.6, facing: 'left', expression: 'neutral', action: 'idle' },
    ],
    dialogue: makeDialogue('s11', [
      { speakerId: 'tara', text: 'Ten seconds… listen closely.', emotion: 'neutral', start: 2.5, dur: 3.4 },
      { speakerId: 'mira', text: 'Wait—the ridge is dark. Did the battery die up there?', emotion: 'sad', start: 8.5, dur: 4.8 },
      { speakerId: 'leo', text: 'There! First flash! Right on cue!', emotion: 'surprised', start: 16.0, dur: 3.8 },
      { speakerId: 'mira', text: 'Second flash… third flash… sending reply now!', emotion: 'happy', start: 22.0, dur: 4.6 },
      { speakerId: 'tara', text: 'Hold the mirror steady until the long beam clears.', emotion: 'thinking', start: 29.0, dur: 4.8 },
      { speakerId: 'leo', text: 'Come on… answer us…', emotion: 'surprised', start: 35.0, dur: 3.0 },
    ]),
    musicCues: [{ mood: 'dramatic', intensity: 0.62, startOffsetSeconds: 0, durationSeconds: 40, sfxTag: 'whoosh' }],
    actionSummary: 'The ridge lantern flashes and Mira triggers the synchronized reply beam.',
  },
  {
    id: 'scene_12',
    index: 12,
    title: 'The Answer Across the Valley',
    durationSeconds: 42,
    backgroundPreset: 'studio_dusk',
    backgroundDescription: 'Glowing horizon as the synchronized lanterns lock into calm amber light.',
    timeOfDay: 'dusk',
    cameraMove: 'zoom_out',
    transitionOut: 'dissolve',
    transitionDurationSeconds: 0.30,
    characters: [
      { characterId: 'mira', positionX: -1.4, facing: 'right', expression: 'happy', action: 'celebrate' },
      { characterId: 'leo', positionX: 0.0, facing: 'right', expression: 'happy', action: 'celebrate' },
      { characterId: 'tara', positionX: 1.4, facing: 'left', expression: 'happy', action: 'wave' },
    ],
    dialogue: makeDialogue('s12', [
      { speakerId: 'mira', text: 'It stopped blinking! It’s glowing warm and steady!', emotion: 'happy', start: 2.0, dur: 4.6 },
      { speakerId: 'leo', text: 'Handshake confirmed! The relay recognized our partner signal.', emotion: 'happy', start: 9.0, dur: 5.0 },
      { speakerId: 'tara', text: 'For the first time in twelve years, both lamps are speaking the same rhythm.', emotion: 'happy', start: 16.5, dur: 5.6 },
      { speakerId: 'mira', text: 'We didn’t have to turn it off—we just had to answer.', emotion: 'happy', start: 25.0, dur: 4.8 },
      { speakerId: 'leo', text: 'That might be the best line of debugging we’ve ever done.', emotion: 'happy', start: 32.5, dur: 4.8 },
    ]),
    musicCues: [{ mood: 'resolution', intensity: 0.55, startOffsetSeconds: 0, durationSeconds: 42, sfxTag: 'chime' }],
    actionSummary: 'The twin beacons synchronize in a warm steady glow and everyone celebrates.',
  },
  {
    id: 'scene_13',
    index: 13,
    title: 'Showing the Blueprint',
    durationSeconds: 40,
    backgroundPreset: 'classroom',
    backgroundDescription: 'Morning classroom where the friends present their restored relay notes.',
    timeOfDay: 'morning',
    cameraMove: 'pan_left',
    transitionOut: 'fade',
    transitionDurationSeconds: 0.45,
    characters: [
      { characterId: 'tara', positionX: -1.5, facing: 'right', expression: 'happy', action: 'talk' },
      { characterId: 'mira', positionX: 0.1, facing: 'left', expression: 'happy', action: 'point' },
      { characterId: 'leo', positionX: 1.5, facing: 'left', expression: 'neutral', action: 'wave' },
    ],
    dialogue: makeDialogue('s13', [
      { speakerId: 'tara', text: 'The town committee loved the solar calibration chart.', emotion: 'happy', start: 2.0, dur: 4.6 },
      { speakerId: 'mira', text: 'They’re keeping the beacon as a community weather marker!', emotion: 'happy', start: 9.0, dur: 4.8 },
      { speakerId: 'leo', text: 'And I’m wiring a proper weatherproof enclosure so it never drifts again.', emotion: 'neutral', start: 16.5, dur: 5.4 },
      { speakerId: 'tara', text: 'Great science listens before it dismantles.', emotion: 'happy', start: 25.0, dur: 4.2 },
      { speakerId: 'mira', text: 'Next project: charting the valley wind currents!', emotion: 'happy', start: 31.5, dur: 4.5 },
    ]),
    musicCues: [{ mood: 'upbeat', intensity: 0.4, startOffsetSeconds: 0, durationSeconds: 40, sfxTag: 'ding' }],
    actionSummary: 'Tara announces the beacon will be preserved as a weather marker.',
  },
  {
    id: 'scene_14',
    index: 14,
    title: 'Back on the Ridge Trail',
    durationSeconds: 40,
    backgroundPreset: 'mountain_path',
    backgroundDescription: 'Clear daytime ridge trail with bright sky and rolling clouds.',
    timeOfDay: 'day',
    cameraMove: 'static',
    transitionOut: 'fade',
    transitionDurationSeconds: 0.45,
    characters: [
      { characterId: 'mira', positionX: -1.0, facing: 'right', expression: 'happy', action: 'wave' },
      { characterId: 'leo', positionX: 1.0, facing: 'left', expression: 'happy', action: 'talk' },
    ],
    dialogue: makeDialogue('s14', [
      { speakerId: 'leo', text: 'Look at that view. Not a single misplaced mirror anywhere.', emotion: 'happy', start: 2.5, dur: 4.8 },
      { speakerId: 'mira', text: 'Still feels like the ridge wanted us to climb up and say hello.', emotion: 'happy', start: 10.0, dur: 5.2 },
      { speakerId: 'leo', text: 'Think we’ll spot another mystery next weekend?', emotion: 'thinking', start: 18.0, dur: 4.4 },
      { speakerId: 'mira', text: 'I’ll pack the extra batteries just in case.', emotion: 'happy', start: 25.0, dur: 4.0 },
      { speakerId: 'leo', text: 'Deal. Let’s head back to the park.', emotion: 'happy', start: 31.5, dur: 3.8 },
    ]),
    musicCues: [{ mood: 'calm', intensity: 0.35, startOffsetSeconds: 0, durationSeconds: 40, sfxTag: 'chime' }],
    actionSummary: 'Mira and Leo reflect on the adventure along the clear mountain trail.',
  },
  {
    id: 'scene_15',
    index: 15,
    title: 'Lanterns Over Sunridge',
    durationSeconds: 40,
    backgroundPreset: 'sunny_park',
    backgroundDescription: 'Sunridge Park bathed in golden light as both characters wave goodbye.',
    timeOfDay: 'day',
    cameraMove: 'zoom_out',
    transitionOut: 'cut',
    transitionDurationSeconds: 0,
    characters: [
      { characterId: 'mira', positionX: -1.3, facing: 'right', expression: 'happy', action: 'celebrate' },
      { characterId: 'leo', positionX: 0.0, facing: 'right', expression: 'happy', action: 'wave' },
      { characterId: 'tara', positionX: 1.3, facing: 'left', expression: 'happy', action: 'wave' },
    ],
    dialogue: makeDialogue('s15', [
      { speakerId: 'tara', text: 'Every good signal starts with someone paying attention.', emotion: 'happy', start: 2.5, dur: 4.8 },
      { speakerId: 'mira', text: 'Thanks for watching the climb with us!', emotion: 'happy', start: 10.0, dur: 3.8 },
      { speakerId: 'leo', text: 'Keep your lanterns bright and your notebooks open.', emotion: 'happy', start: 16.5, dur: 4.4 },
      { speakerId: 'mira', text: 'See you on the next trail!', emotion: 'happy', start: 24.0, dur: 3.2 },
    ]),
    musicCues: [{ mood: 'resolution', intensity: 0.42, startOffsetSeconds: 0, durationSeconds: 40, sfxTag: 'chime' }],
    actionSummary: 'All three characters wave together in Sunridge Park for the closing shot.',
  },
];

const scenes: SceneSpec[] = RAW_SCENES.map((s) => ({
  ...s,
  lipSyncCues: generateLipSyncCues(s.dialogue, FPS),
}));

const rawDurationSeconds = scenes.reduce((sum, s) => sum + s.durationSeconds, 0);
const transitionOverlapSeconds = scenes
  .slice(0, -1)
  .reduce((sum, s) => sum + (s.transitionOut === 'cut' ? 0.05 : s.transitionDurationSeconds), 0);
const finalDurationSeconds = Number((rawDurationSeconds - transitionOverlapSeconds).toFixed(3));

const manifest: EpisodeManifest = {
  schemaVersion: 1,
  id: 'benchmark_10min_lantern_signal',
  title: 'The Lantern Signal (10-Minute Benchmark)',
  synopsis: 'Mira, Leo, and Tara investigate a mysterious blinking ridge lantern and build a synchronized reply beacon before the eight o’clock pulse.',
  genre: 'Adventure / Mystery',
  audience: 'All Ages',
  fps: FPS,
  width: WIDTH,
  height: HEIGHT,
  targetDurationSeconds: 600,
  totalPlannedDurationSeconds: finalDurationSeconds,
  characters: CHARACTERS,
  scenes,
  storyArc: {
    hook: 'Mira spots an abandoned ridge lantern pulsing three times in the dark.',
    setup: 'Tara identifies the old twin-station weather calibration signal.',
    conflict: 'The council may scrap the looping beacon unless its partner reply is restored before 8:00 PM.',
    climax: 'The trio races through the night to transmit the matching cadence.',
    resolution: 'Both beacons lock into a warm steady glow and the tower is preserved.',
  },
  engine: 'synfig',
  secondaryEngineEvaluated: {
    name: 'OpenToonz',
    adopted: false,
    rationale: 'Synfig CLI runs cleanly headlessly on Ubuntu GitHub Actions runners with deterministic XML scene rigs.',
  },
  createdAt: new Date().toISOString(),
};

const outPath = path.resolve(process.cwd(), 'manifests/benchmark-10min-2d.json');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8');

// Verify every single scene compiles cleanly through the real Synfig XML compiler.
let totalXmlBytes = 0;
let totalRenderedFrames = 0;
let totalLipSyncCues = 0;
let totalDialogueLines = 0;

for (const scene of manifest.scenes) {
  const xml = compileSceneToSynfigXml(scene, manifest.characters, {
    width: manifest.width,
    height: manifest.height,
    fps: manifest.fps,
  });
  if (!xml.includes('<canvas version="1.0"')) {
    throw new Error(`Scene ${scene.id} failed to compile valid Synfig XML.`);
  }
  totalXmlBytes += Buffer.byteLength(xml, 'utf-8');
  totalRenderedFrames += Math.round(scene.durationSeconds * manifest.fps);
  totalLipSyncCues += scene.lipSyncCues?.length ?? 0;
  totalDialogueLines += scene.dialogue.length;
}

console.log(JSON.stringify({
  manifestPath: 'manifests/benchmark-10min-2d.json',
  sceneCount: manifest.scenes.length,
  characterCount: manifest.characters.length,
  resolution: `${WIDTH}x${HEIGHT}`,
  fps: FPS,
  rawSceneDurationSeconds: rawDurationSeconds,
  transitionOverlapSeconds: Number(transitionOverlapSeconds.toFixed(3)),
  finalOutputDurationSeconds: finalDurationSeconds,
  rawSynfigFrames: totalRenderedFrames,
  finalOutputFramesAt24Fps: Math.round(finalDurationSeconds * FPS),
  totalDialogueLines,
  totalLipSyncCues,
  totalCompiledSifBytes: totalXmlBytes,
  manifestBytes: fs.statSync(outPath).size,
}, null, 2));
