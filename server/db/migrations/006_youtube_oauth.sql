-- Migration 006: YouTube OAuth 2.0 encrypted refresh-token connections
-- Strictly additive migration: creates youtube_connections table only; preserves all existing data.
-- Access tokens are never stored permanently in the database.

CREATE TABLE IF NOT EXISTS youtube_connections (
  owner_user_id TEXT PRIMARY KEY,
  encrypted_refresh_token TEXT NOT NULL,
  channel_id TEXT NULL,
  channel_title TEXT NULL,
  scope TEXT NOT NULL DEFAULT '',
  token_type TEXT NOT NULL DEFAULT 'Bearer',
  connected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_youtube_connections_updated_at
  ON youtube_connections (updated_at DESC);
