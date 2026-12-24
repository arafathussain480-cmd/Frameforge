-- Migration 003: Facebook Page OAuth connections and multi-destination publishing jobs.
-- Strictly additive migration: creates new tables only, preserves all existing data and schema.

CREATE TABLE IF NOT EXISTS facebook_connections (
  owner_user_id TEXT PRIMARY KEY,
  encrypted_user_token TEXT NOT NULL,
  token_type TEXT NOT NULL DEFAULT 'bearer',
  expires_at TIMESTAMPTZ,
  selected_page_id TEXT,
  pages_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  connected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS publish_jobs (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  owner_user_id TEXT NOT NULL,
  artifact_id TEXT,
  video_url TEXT NOT NULL,
  storage_provider TEXT NOT NULL DEFAULT 'cloudinary' CHECK (storage_provider IN ('cloudinary', 'local')),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  caption TEXT NOT NULL DEFAULT '',
  hashtags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  thumbnail_url TEXT,
  scheduled_publish_time TIMESTAMPTZ,
  facebook_page_id TEXT,
  destinations_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  results_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  overall_status TEXT NOT NULL DEFAULT 'pending' CHECK (overall_status IN ('pending', 'completed', 'partial_failed', 'failed')),
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  owner_authorized BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_publish_jobs_owner_created ON publish_jobs (owner_user_id, created_at DESC);
