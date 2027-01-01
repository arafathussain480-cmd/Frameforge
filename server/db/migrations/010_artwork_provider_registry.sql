-- Migration 010: Multi-provider AI artwork registry, task routing, Sogni free Spark ledger, and asset versioning.
-- Enforces strict $0 max USD spend at schema level; binary images remain in Cloudinary/local cache.

CREATE TABLE IF NOT EXISTS artwork_provider_config (
  provider_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  model_id TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT false,
  priority INT NOT NULL DEFAULT 100,
  daily_generation_limit INT NOT NULL DEFAULT 50 CHECK (daily_generation_limit >= 0),
  monthly_generation_limit INT NOT NULL DEFAULT 400 CHECK (monthly_generation_limit >= 0),
  max_daily_spend_usd NUMERIC(10, 4) NOT NULL DEFAULT 0 CHECK (max_daily_spend_usd = 0),
  max_monthly_spend_usd NUMERIC(10, 4) NOT NULL DEFAULT 0 CHECK (max_monthly_spend_usd = 0),
  default_width INT NOT NULL DEFAULT 1024 CHECK (default_width >= 256 AND default_width <= 2560),
  default_height INT NOT NULL DEFAULT 1024 CHECK (default_height >= 256 AND default_height <= 2560),
  default_steps INT NOT NULL DEFAULT 8 CHECK (default_steps >= 1 AND default_steps <= 60),
  paused BOOLEAN NOT NULL DEFAULT false,
  pause_reason TEXT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS artwork_task_routing (
  task TEXT PRIMARY KEY CHECK (task IN (
    'character_generation',
    'character_editing',
    'environment_artwork',
    'props_generation',
    'thumbnails'
  )),
  provider_order TEXT[] NOT NULL DEFAULT '{}',
  require_free_tier_only BOOLEAN NOT NULL DEFAULT true CHECK (require_free_tier_only = true),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS artwork_generation_history (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  task TEXT NOT NULL,
  request_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('succeeded', 'failed', 'quota_blocked', 'policy_blocked')),
  day_utc TEXT NOT NULL,
  month_utc TEXT NOT NULL,
  spark_used NUMERIC(12, 4) NULL,
  neurons_used INT NULL,
  cost_usd NUMERIC(10, 4) NOT NULL DEFAULT 0 CHECK (cost_usd = 0),
  cloudinary_url TEXT NULL,
  error_message TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_artwork_gen_history_provider_day
  ON artwork_generation_history (provider_id, day_utc, month_utc, created_at DESC);

CREATE TABLE IF NOT EXISTS sogni_spark_ledger (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  idempotency_key TEXT NULL,
  job_id TEXT NULL,
  model_id TEXT NOT NULL,
  task TEXT NOT NULL,
  day_utc TEXT NOT NULL,
  month_utc TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('reserved', 'succeeded', 'failed', 'quota_blocked')),
  estimated_spark NUMERIC(12, 4) NOT NULL CHECK (estimated_spark >= 0),
  actual_spark NUMERIC(12, 4) NULL CHECK (actual_spark IS NULL OR actual_spark >= 0),
  usage_source TEXT NOT NULL,
  cost_usd NUMERIC(10, 4) NOT NULL DEFAULT 0 CHECK (cost_usd = 0),
  error_message TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sogni_spark_ledger_month
  ON sogni_spark_ledger (month_utc, day_utc, status);

ALTER TABLE cartoon_artwork_assets
  ADD COLUMN IF NOT EXISTS asset_version INT NOT NULL DEFAULT 1 CHECK (asset_version >= 1);

ALTER TABLE cartoon_artwork_assets
  ADD COLUMN IF NOT EXISTS commercial_license_status TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_cartoon_artwork_character_version
  ON cartoon_artwork_assets (character_identity_key, asset_kind, asset_version DESC)
  WHERE character_identity_key IS NOT NULL;
