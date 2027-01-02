-- Migration 012: Auto voice casting metadata for characters (role, story topic, language, emotion, casting JSON).
-- Strictly additive & idempotent.

ALTER TABLE character_profiles
  ADD COLUMN IF NOT EXISTS role TEXT NULL
    CHECK (role IS NULL OR role IN ('hero', 'villain', 'mother', 'child', 'narrator'));

ALTER TABLE character_profiles
  ADD COLUMN IF NOT EXISTS story_topic TEXT NULL;

ALTER TABLE character_profiles
  ADD COLUMN IF NOT EXISTS voice_language TEXT NOT NULL DEFAULT 'bn-BD';

ALTER TABLE character_profiles
  ADD COLUMN IF NOT EXISTS voice_emotion TEXT NULL;

ALTER TABLE character_profiles
  ADD COLUMN IF NOT EXISTS voice_casting_json JSONB NULL;
