import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApp } from '../server.ts';
import { createSessionForUser, createStoreUser, SESSION_COOKIE_NAME } from '../server/auth.ts';
import { FileRepository } from '../server/db/fileRepository.ts';
import { CharacterReferenceStore } from '../server/engines/cinematic/characterStore.ts';
import {
  computeAutoVoiceCasting,
  detectAgeGroup,
  detectTopicEmotion,
  normalizeCharacterRole,
} from '../server/engines/voice/autoVoiceCasting.ts';
import type { SpeechifyBanglaVoice } from '../server/engines/voice/speechifyTts.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const SAMPLE_VOICES: SpeechifyBanglaVoice[] = [
  { id: 'bn_male_rafiq', display_name: 'Rafiq', gender: 'male', locale: 'bn-BD' },
  { id: 'bn_male_tanvir', display_name: 'Tanvir', gender: 'male', locale: 'bn-BD' },
  { id: 'bn_female_tania', display_name: 'Tania', gender: 'female', locale: 'bn-BD' },
  { id: 'bn_female_farhana', display_name: 'Farhana', gender: 'female', locale: 'bn-BD' },
  { id: 'en_male_david', display_name: 'David', gender: 'male', locale: 'en-US' },
  { id: 'en_female_claire', display_name: 'Claire', gender: 'female', locale: 'en-US' },
];

test('Topic emotion detection and speed presets match required values (EN & BN)', () => {
  const cases: Array<{ topic: string; emotion: string; speed: number }> = [
    { topic: 'A sad farewell story', emotion: 'sad', speed: 0.9 },
    { topic: 'একটি দুঃখের বিদায় কাহিনী', emotion: 'sad', speed: 0.9 },
    { topic: 'Funny village comedy', emotion: 'funny', speed: 1.0 },
    { topic: 'হাসির মজার গল্প', emotion: 'funny', speed: 1.0 },
    { topic: 'Islamic calm moral lesson', emotion: 'islamic_calm', speed: 0.92 },
    { topic: 'ইসলামিক শান্ত নৈতিক শিক্ষা', emotion: 'islamic_calm', speed: 0.92 },
    { topic: 'Horror ghost mystery at night', emotion: 'horror', speed: 0.88 },
    { topic: 'ভৌতিক ভূতের ভয়ংকর গল্প', emotion: 'horror', speed: 0.88 },
    { topic: 'Everyday office slice of life', emotion: 'neutral', speed: 0.95 },
  ];

  for (const c of cases) {
    assert.equal(detectTopicEmotion(c.topic), c.emotion, `Emotion mismatch for "${c.topic}"`);
    const result = computeAutoVoiceCasting({
      storyTopic: c.topic,
      language: 'bn-BD',
      gender: 'male',
      age: '30',
      role: 'hero',
      availableVoices: SAMPLE_VOICES,
    });
    assert.equal(result.topicEmotion, c.emotion);
    assert.equal(result.speechifySpeed, c.speed, `Speed mismatch for "${c.topic}"`);
    assert.equal(result.speechifyVoiceId, 'bn_male_rafiq');
  }
});

test('Role, age (ASCII & Bangla digits), gender, and language casting work deterministically', () => {
  // Mother infers female even if gender omitted
  const mother = computeAutoVoiceCasting({
    storyTopic: 'Islamic calm family story',
    language: 'bn-BD',
    role: 'mother',
    age: '৪০ বছর',
    availableVoices: SAMPLE_VOICES,
  });
  assert.equal(mother.role, 'mother');
  assert.equal(mother.gender, 'female');
  assert.equal(mother.speechifyVoiceId, 'bn_female_tania');
  assert.equal(mother.speechifySpeed, 0.92);
  assert.equal(mother.casting.inferredAgeGroup, 'adult');

  // Child with Bangla digit age
  assert.equal(detectAgeGroup('৮ বছর'), 'child');
  assert.equal(detectAgeGroup('10 years old'), 'child');
  assert.equal(detectAgeGroup('72'), 'elderly');
  const child = computeAutoVoiceCasting({
    storyTopic: 'Funny school adventure',
    language: 'bn-BD',
    gender: 'boy',
    age: '৮ বছর',
    role: 'child',
    availableVoices: SAMPLE_VOICES,
  });
  assert.equal(child.gender, 'boy');
  assert.equal(child.speechifySpeed, 1.0);
  assert.ok(child.speechifyPitch > 1.5, `Expected higher child pitch, got ${child.speechifyPitch}`);

  // Villain gets deeper pitch than hero
  const hero = computeAutoVoiceCasting({
    storyTopic: 'Horror night',
    language: 'en-US',
    gender: 'male',
    role: 'hero',
    availableVoices: SAMPLE_VOICES,
  });
  const villain = computeAutoVoiceCasting({
    storyTopic: 'Horror night',
    language: 'en-US',
    gender: 'male',
    role: 'villain',
    availableVoices: SAMPLE_VOICES,
    avoidVoiceIds: hero.speechifyVoiceId ? [hero.speechifyVoiceId] : [],
  });
  assert.equal(hero.speechifyVoiceId, 'en_male_david');
  assert.equal(villain.role, 'villain');
  assert.equal(villain.speechifySpeed, 0.88);
  assert.ok(villain.speechifyPitch < hero.speechifyPitch, 'Villain pitch should be deeper than hero');

  // Narrator elderly adjustment trims speed slightly and deepens pitch
  const narrator = computeAutoVoiceCasting({
    storyTopic: 'Sad village memory',
    language: 'en-US',
    gender: 'female',
    age: '70',
    role: 'narrator',
    availableVoices: SAMPLE_VOICES,
  });
  assert.equal(narrator.role, 'narrator');
  assert.equal(narrator.speechifyVoiceId, 'en_female_claire');
  assert.equal(narrator.casting.inferredAgeGroup, 'elderly');
  assert.equal(narrator.speechifySpeed, 0.87);
  assert.equal(normalizeCharacterRole(undefined, 'Grandpa storyteller'), 'narrator');
});

test('POST /api/characters auto-casts distinct native voices and PATCH records manual override', async () => {
  const tmpDir = makeTempDir('ff-autocast-test-');
  const charStore = new CharacterReferenceStore({
    filePath: path.join(tmpDir, 'characters.json'),
    usePostgres: false,
  });
  const repo = new FileRepository();

  const user = await createStoreUser(
    {
      email: `autocast_${Date.now()}@test.local`,
      password: 'StrongTestPassword!123',
      role: 'admin',
    },
    repo,
  );
  const session = await createSessionForUser(
    {
      id: user.id,
      email: user.email,
      role: user.role,
      source: 'store',
    },
    repo,
  );
  const authCookie = `${SESSION_COOKIE_NAME}=${session.rawToken}`;

  const mockFetch: typeof fetch = async (url) => {
    if (String(url).split('?')[0].endsWith('/v1/voices')) {
      return new Response(JSON.stringify(SAMPLE_VOICES), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('Unexpected call', { status: 500 });
  };

  const app = createApp({
    repoOverride: repo,
    characterStoreOverride: charStore,
    speechifyOptionsOverride: {
      apiKey: 'test-speechify-secret-key',
      fetchFn: mockFetch,
      cacheDir: path.join(tmpDir, 'cache'),
      usageFilePath: path.join(tmpDir, 'usage.json'),
      usePostgresOverride: false,
    },
  });

  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const createCharacter = async (payload: Record<string, unknown>) => {
      const res = await fetch(`${baseUrl}/api/characters`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: authCookie,
          Origin: baseUrl,
          'X-CSRF-Token': session.csrfToken,
        },
        body: JSON.stringify(payload),
      });
      assert.equal(res.status, 201);
      return (await res.json()) as {
        character: {
          id: string;
          role: string;
          storyTopic: string;
          voiceLanguage: string;
          voiceEmotion: string;
          speechifyVoiceId: string | null;
          speechifySpeed: number;
          speechifyPitch: number;
          voiceCasting: {
            autoAssigned: boolean;
            manualOverride: boolean;
            role: string;
            topicEmotion: string;
            speed: number;
            pitch: number;
            language: string;
          } | null;
        };
      };
    };

    // 1. Hero in Islamic calm Bangla story
    const heroRes = await createCharacter({
      name: 'Tariq',
      styleMode: '2d_cartoon',
      role: 'hero',
      gender: 'male',
      storyTopic: 'Islamic calm Ramadan story',
      language: 'bn-BD',
      immutableTraits: { ageAppearance: '28' },
    });
    assert.equal(heroRes.character.speechifyVoiceId, 'bn_male_rafiq');
    assert.equal(heroRes.character.speechifySpeed, 0.92);
    assert.equal(heroRes.character.voiceEmotion, 'islamic_calm');
    assert.equal(heroRes.character.voiceCasting?.autoAssigned, true);
    assert.equal(heroRes.character.voiceCasting?.manualOverride, false);

    // 2. Second male (villain) in horror story gets a DIFFERENT native Bangla male voice
    const villainRes = await createCharacter({
      name: 'Jafar',
      styleMode: '2d_cartoon',
      role: 'villain',
      gender: 'male',
      storyTopic: 'Horror haunted house',
      language: 'bn-BD',
      immutableTraits: { ageAppearance: '45' },
    });
    assert.equal(villainRes.character.speechifyVoiceId, 'bn_male_tanvir');
    assert.notEqual(villainRes.character.speechifyVoiceId, heroRes.character.speechifyVoiceId);
    assert.equal(villainRes.character.speechifySpeed, 0.88);
    assert.equal(villainRes.character.voiceEmotion, 'horror');
    assert.equal(villainRes.character.voiceCasting?.manualOverride, false);

    // 3. Manual override via PATCH /api/characters/:id/voice preserves character consistency & sets manualOverride
    const patchRes = await fetch(`${baseUrl}/api/characters/${heroRes.character.id}/voice`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: authCookie,
        Origin: baseUrl,
        'X-CSRF-Token': session.csrfToken,
      },
      body: JSON.stringify({
        role: 'narrator',
        speechifyVoiceId: 'bn_male_tanvir',
        speechifySpeed: 0.98,
        speechifyPitch: -0.8,
      }),
    });
    assert.equal(patchRes.status, 200);
    const patched = (await patchRes.json()) as {
      character: {
        role: string;
        speechifyVoiceId: string;
        speechifySpeed: number;
        speechifyPitch: number;
        voiceCasting: { manualOverride: boolean; role: string; speed: number; pitch: number };
      };
    };
    assert.equal(patched.character.role, 'narrator');
    assert.equal(patched.character.speechifyVoiceId, 'bn_male_tanvir');
    assert.equal(patched.character.speechifySpeed, 0.98);
    assert.equal(patched.character.speechifyPitch, -0.8);
    assert.equal(patched.character.voiceCasting.manualOverride, true);
    assert.equal(patched.character.voiceCasting.role, 'narrator');

    // Confirm frontend files still keep SPEECHIFY_API_KEY server-only and avoid browser speechSynthesis
    for (const rel of [
      'src/components/CharacterLibraryPanel.tsx',
      'src/components/CharacterVoiceSection.tsx',
    ]) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf-8');
      assert.ok(!content.includes('SPEECHIFY_API_KEY'), `${rel} must never reference SPEECHIFY_API_KEY`);
      assert.ok(!content.includes('speechSynthesis'), `${rel} must never fall back to speechSynthesis`);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
