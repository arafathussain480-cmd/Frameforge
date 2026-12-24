-- Migration 004: Automated End-to-End Video Production Pipeline Runs & Stage State Machine
-- Strictly additive migration: creates production_runs table and indexes only; preserves all existing data.

CREATE TABLE IF NOT EXISTS production_runs (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  owner_user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('2d_cartoon', 'realistic_cinematic')),
  cinematic_provider_id TEXT NULL,
  duration_seconds INTEGER NOT NULL CHECK (duration_seconds > 0),
  aspect_ratio TEXT NOT NULL DEFAULT '16:9',
  resolution TEXT NOT NULL DEFAULT '1280x720',
  fps INTEGER NOT NULL DEFAULT 24 CHECK (fps >= 12 AND fps <= 60),
  status TEXT NOT NULL CHECK (
    status IN ('waiting', 'queued', 'running', 'completed', 'failed', 'retrying', 'paused', 'blocked', 'cancelled')
  ),
  current_stage_id TEXT NULL,
  linked_job_id TEXT NULL,
  publish_job_id TEXT NULL,
  destinations_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  publish_config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  storyboard_json JSONB NULL,
  stages_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  assets_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  logs_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  final_report_json JSONB NULL,
  blocker_reason TEXT NULL,
  error_message TEXT NULL,
  estimated_cost_usd NUMERIC(12, 4) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at TIMESTAMPTZ NULL,
  completed_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_production_runs_owner_created
  ON production_runs (owner_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_production_runs_status_updated
  ON production_runs (status, updated_at DESC);
