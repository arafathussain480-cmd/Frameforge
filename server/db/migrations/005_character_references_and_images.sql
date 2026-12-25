-- Migration 005: Persistent Character References, Cinematic Scene Images & Thumbnail Studio
-- Strictly additive & idempotent. Reuses existing usage_ledger and media_assets tables.
-- Binary image files must NEVER be stored in PostgreSQL; store Cloudinary metadata only.

CREATE TABLE IF NOT EXISTS character_profiles (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  canonical_appearance TEXT NOT NULL DEFAULT '',
  facial_structure TEXT NOT NULL DEFAULT '',
  age_appearance TEXT NOT NULL DEFAULT '',
  hairstyle TEXT NOT NULL DEFAULT '',
  eye_description TEXT NOT NULL DEFAULT '',
  fixed_clothing TEXT NOT NULL DEFAULT '',
  accessories TEXT NOT NULL DEFAULT '',
  visual_features TEXT NOT NULL DEFAULT '',
  voice_id TEXT NOT NULL DEFAULT 'Kore',
  primary_reference_id TEXT NULL,
  style_mode TEXT NOT NULL DEFAULT 'realistic_cinematic' CHECK (style_mode IN ('realistic_cinematic', '2d_cartoon')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_character_profiles_owner_updated
  ON character_profiles (owner_user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS character_references (
  id TEXT PRIMARY KEY,
  character_id TEXT NOT NULL REFERENCES character_profiles(id) ON DELETE RESTRICT,
  owner_user_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT 'Canonical Reference',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  cloudinary_asset_id TEXT NULL,
  cloudinary_public_id TEXT NOT NULL,
  secure_url TEXT NOT NULL,
  checksum_sha256 TEXT NOT NULL,
  content_type TEXT NOT NULL,
  width INT NOT NULL,
  height INT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
  source TEXT NOT NULL DEFAULT 'upload' CHECK (source IN ('upload', 'flux_generated')),
  prompt_used TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_at TIMESTAMPTZ NULL,
  approved_by TEXT NULL
);

CREATE INDEX IF NOT EXISTS idx_character_references_char_status
  ON character_references (character_id, status, is_primary DESC);

CREATE TABLE IF NOT EXISTS character_episode_links (
  character_id TEXT NOT NULL REFERENCES character_profiles(id) ON DELETE RESTRICT,
  reference_id TEXT NOT NULL REFERENCES character_references(id) ON DELETE RESTRICT,
  production_run_id TEXT NOT NULL,
  shot_id TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (reference_id, production_run_id)
);

CREATE TABLE IF NOT EXISTS thumbnail_assets (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  production_run_id TEXT NULL,
  style TEXT NOT NULL DEFAULT 'realistic_cinematic' CHECK (style IN ('realistic_cinematic', '2d_cartoon')),
  concept_json JSONB NOT NULL,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  background_public_id TEXT NULL,
  background_asset_id TEXT NULL,
  background_url TEXT NULL,
  background_checksum_sha256 TEXT NULL,
  composited_public_id TEXT NULL,
  composited_asset_id TEXT NULL,
  composited_url TEXT NULL,
  composited_checksum_sha256 TEXT NULL,
  composited_svg TEXT NULL,
  headline_text TEXT NOT NULL DEFAULT '',
  brand_label TEXT NOT NULL DEFAULT 'FRAMEFORGE',
  width INT NULL,
  height INT NULL,
  size_bytes BIGINT NOT NULL DEFAULT 0,
  usage_request_id TEXT NULL,
  status TEXT NOT NULL CHECK (status IN ('planned', 'generating', 'awaiting_approval', 'approved', 'rejected', 'failed', 'blocked_quota', 'blocked_not_configured')),
  approval_status TEXT NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  approved_by TEXT NULL,
  approved_at TIMESTAMPTZ NULL,
  error_message TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_thumbnail_assets_owner_created
  ON thumbnail_assets (owner_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_thumbnail_assets_run
  ON thumbnail_assets (production_run_id) WHERE production_run_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS image_quota_settings (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  budget_verified BOOLEAN NOT NULL DEFAULT FALSE,
  daily_request_limit INT NOT NULL DEFAULT 0 CHECK (daily_request_limit >= 0),
  monthly_request_limit INT NOT NULL DEFAULT 0 CHECK (monthly_request_limit >= 0),
  max_concurrent_requests INT NOT NULL DEFAULT 1 CHECK (max_concurrent_requests BETWEEN 1 AND 8),
  max_retries INT NOT NULL DEFAULT 2 CHECK (max_retries BETWEEN 0 AND 4),
  verified_note TEXT NOT NULL DEFAULT '',
  verified_by TEXT NULL,
  verified_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO image_quota_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
