-- Migration 013: Persist Voice Provider, Speechify Model, and Speechify Language settings in platform_settings.
-- Strictly additive & idempotent.

ALTER TABLE platform_settings
  ADD COLUMN IF NOT EXISTS voice_preferred_provider TEXT NOT NULL DEFAULT 'auto'
    CHECK (voice_preferred_provider IN ('auto', 'mithi-v2-flash', 'mithi-tiny', 'speechify'));

ALTER TABLE platform_settings
  ADD COLUMN IF NOT EXISTS speechify_model TEXT NOT NULL DEFAULT 'simba-3.5'
    CHECK (speechify_model IN ('simba-3.5', 'simba-english', 'simba-multilingual'));

ALTER TABLE platform_settings
  ADD COLUMN IF NOT EXISTS speechify_language TEXT NOT NULL DEFAULT 'bn-BD'
    CHECK (speechify_language IN ('bn-BD', 'bn'));
