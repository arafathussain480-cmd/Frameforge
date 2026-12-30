-- Migration 007: Reusable SDXL artwork library metadata.
-- Image bytes stay in Cloudinary; PostgreSQL stores searchable metadata only.
CREATE TABLE IF NOT EXISTS cartoon_artwork_assets (
  id TEXT PRIMARY KEY,
  asset_hash TEXT NOT NULL UNIQUE,
  asset_kind TEXT NOT NULL CHECK (asset_kind IN ('character_reference','character_expression','character_pose','environment_background','story_prop','animal_reference')),
  provider_id TEXT NOT NULL DEFAULT 'sdxl-comfyui',
  model_id TEXT NOT NULL DEFAULT 'sdxl-base-1.0',
  cloudinary_public_id TEXT NOT NULL UNIQUE,
  secure_url TEXT NOT NULL,
  checksum_sha256 TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'image/png',
  width INT NOT NULL CHECK (width > 0),
  height INT NOT NULL CHECK (height > 0),
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  prompt TEXT NOT NULL DEFAULT '',
  character_identity_key TEXT NULL,
  environment_type TEXT NULL,
  time_of_day TEXT NULL,
  weather TEXT NULL,
  tags TEXT[] NOT NULL DEFAULT '{}',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  approval_status TEXT NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('pending','approved','rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_cartoon_artwork_kind_approved
  ON cartoon_artwork_assets (asset_kind, approval_status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cartoon_artwork_tags
  ON cartoon_artwork_assets USING GIN (tags);
CREATE INDEX IF NOT EXISTS idx_cartoon_artwork_environment
  ON cartoon_artwork_assets (environment_type, time_of_day, weather)
  WHERE asset_kind = 'environment_background';
