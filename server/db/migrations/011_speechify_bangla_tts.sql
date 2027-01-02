-- Migration 011: Speechify Bangladeshi Bangla TTS character voice settings, usage guard, and cache metadata.
-- Strictly additive & idempotent. API key stays exclusively in server-side env (SPEECHIFY_API_KEY).

ALTER TABLE character_profiles
  ADD COLUMN IF NOT EXISTS gender TEXT NULL CHECK (gender IS NULL OR gender IN ('boy', 'girl', 'male', 'female', 'neutral'));

ALTER TABLE character_profiles
  ADD COLUMN IF NOT EXISTS speechify_voice_id TEXT NULL;

ALTER TABLE character_profiles
  ADD COLUMN IF NOT EXISTS speechify_speed NUMERIC(4, 2) NOT NULL DEFAULT 0.95
    CHECK (speechify_speed >= 0.80 AND speechify_speed <= 1.10);

ALTER TABLE character_profiles
  ADD COLUMN IF NOT EXISTS speechify_pitch NUMERIC(4, 2) NOT NULL DEFAULT 0.00
    CHECK (speechify_pitch >= -4.00 AND speechify_pitch <= 4.00);

CREATE TABLE IF NOT EXISTS speechify_usage_monthly (
  month_utc TEXT PRIMARY KEY,
  characters_used BIGINT NOT NULL DEFAULT 0 CHECK (characters_used >= 0),
  request_count INT NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  cache_hit_count INT NOT NULL DEFAULT 0 CHECK (cache_hit_count >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS speechify_tts_cache (
  cache_key TEXT PRIMARY KEY,
  voice_id TEXT NOT NULL,
  speed NUMERIC(4, 2) NOT NULL,
  language_used TEXT NOT NULL,
  char_count INT NOT NULL CHECK (char_count >= 0),
  audio_file_name TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_speechify_tts_cache_voice
  ON speechify_tts_cache (voice_id, created_at DESC);
