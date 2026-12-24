-- FrameForge Production Foundation — Additive Migration 002 (Neon compatible)
-- Strictly additive & idempotent: does NOT alter, truncate, or drop any Phase 2.4 table.
-- Stores metadata, manifests, checksums, and usage ledgers only — NEVER binary video/audio blobs.

CREATE TABLE IF NOT EXISTS media_assets (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NULL REFERENCES users(id) ON DELETE SET NULL,
  job_id TEXT NULL REFERENCES jobs(id) ON DELETE SET NULL,
  artifact_id TEXT NULL REFERENCES artifacts(id) ON DELETE SET NULL,
  storage_provider TEXT NOT NULL CHECK (storage_provider IN ('local', 'cloudinary')),
  storage_key TEXT NOT NULL,
  public_url TEXT NULL,
  content_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
  checksum_sha256 TEXT NOT NULL,
  verified_at TIMESTAMPTZ NULL,
  etag TEXT NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  retain_indefinitely BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_media_assets_owner_created ON media_assets (owner_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_media_assets_job_id ON media_assets (job_id) WHERE job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_media_assets_checksum ON media_assets (checksum_sha256);

CREATE TABLE IF NOT EXISTS episode_projects (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NULL REFERENCES users(id) ON DELETE SET NULL,
  mode TEXT NOT NULL CHECK (mode IN ('2d_cartoon', 'realistic_cinematic')),
  title TEXT NOT NULL,
  synopsis TEXT NOT NULL DEFAULT '',
  target_duration_seconds INT NOT NULL CHECK (target_duration_seconds > 0),
  status TEXT NOT NULL CHECK (
    status IN ('draft', 'planned', 'assets_ready', 'rendering', 'completed', 'failed', 'blocked')
  ),
  manifest_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  linked_job_id TEXT NULL REFERENCES jobs(id) ON DELETE SET NULL,
  estimated_cost_usd NUMERIC(12, 4) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_episode_projects_owner_mode ON episode_projects (owner_user_id, mode, created_at DESC);

CREATE TABLE IF NOT EXISTS publish_targets (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NULL REFERENCES users(id) ON DELETE SET NULL,
  media_asset_id TEXT NULL REFERENCES media_assets(id) ON DELETE SET NULL,
  platform TEXT NOT NULL CHECK (platform IN ('youtube', 'manual_package')),
  owner_authorized BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL CHECK (
    status IN ('draft', 'validated', 'awaiting_authorization', 'queued', 'uploading', 'published', 'failed', 'blocked')
  ),
  external_post_id TEXT NULL,
  external_post_url TEXT NULL,
  retry_count INT NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  max_retries INT NOT NULL DEFAULT 3 CHECK (max_retries >= 0),
  validation_errors_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_publish_targets_owner_status ON publish_targets (owner_user_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS usage_ledger (
  id BIGSERIAL PRIMARY KEY,
  actor_user_id TEXT NULL,
  job_id TEXT NULL REFERENCES jobs(id) ON DELETE SET NULL,
  pipeline_mode TEXT NOT NULL CHECK (pipeline_mode IN ('2d_cartoon', 'realistic_cinematic', 'storage', 'publishing')),
  provider TEXT NOT NULL,
  operation TEXT NOT NULL,
  units NUMERIC(14, 4) NOT NULL DEFAULT 0,
  unit_type TEXT NOT NULL,
  estimated_cost_usd NUMERIC(12, 4) NOT NULL DEFAULT 0,
  is_free_tier BOOLEAN NOT NULL DEFAULT TRUE,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_usage_ledger_created_at ON usage_ledger (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_ledger_mode_provider ON usage_ledger (pipeline_mode, provider, created_at DESC);
