-- Migration 014: Persistent Bangla Pronunciation Dictionary (audio-only speech overrides).
-- Strictly additive & idempotent.

CREATE TABLE IF NOT EXISTS bangla_pronunciation_dictionary (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NULL,
  source_word TEXT NOT NULL,
  spoken_replacement TEXT NOT NULL,
  match_case BOOLEAN NOT NULL DEFAULT FALSE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_bangla_pronunciation_enabled
  ON bangla_pronunciation_dictionary (enabled, source_word);
