-- FrameForge Phase 2.4C — Initial Normalized PostgreSQL Schema (Neon compatible)
-- Idempotent & additive: safe to run repeatedly.
-- Large binary video files (.mp4, .sif, thumbnails) must NEVER be stored in PostgreSQL.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'operator', 'viewer')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Supports both stored users (user_id FK -> users.id) and env-configured admin
-- (user_id NULL, principal_id = 'env_admin') without foreign-key violations.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NULL REFERENCES users(id) ON DELETE CASCADE,
  principal_id TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'operator', 'viewer')),
  csrf_token TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL,
  last_seen_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at);
CREATE INDEX IF NOT EXISTS idx_sessions_principal_id ON sessions (principal_id);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NULL REFERENCES users(id) ON DELETE SET NULL,
  idempotency_key TEXT UNIQUE NULL,
  title TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('2d_cartoon', 'realistic_cinematic')),
  action TEXT NOT NULL,
  engine TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'paused', 'completed', 'failed', 'blocked', 'cancelled')),
  retry_count INT NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  max_retries INT NOT NULL DEFAULT 2 CHECK (max_retries >= 0),
  resumable BOOLEAN NOT NULL DEFAULT TRUE,
  worker_provider TEXT NOT NULL,
  external_run_id TEXT NULL,
  external_run_url TEXT NULL,
  quota_note TEXT NOT NULL DEFAULT '',
  error_message TEXT NULL,
  resource_limits_json JSONB NOT NULL,
  active_artifact_id TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at TIMESTAMPTZ NULL,
  completed_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_jobs_owner_created ON jobs (owner_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_status_updated ON jobs (status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_external_run_id ON jobs (external_run_id) WHERE external_run_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS job_checkpoints (
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  checkpoint_id TEXT NOT NULL,
  label TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'failed', 'skipped')),
  detail TEXT NULL,
  position INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NULL,
  PRIMARY KEY (job_id, checkpoint_id)
);

CREATE TABLE IF NOT EXISTS job_logs (
  id BIGSERIAL PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  level TEXT NOT NULL CHECK (level IN ('info', 'warn', 'error')),
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_job_logs_job_id_id ON job_logs (job_id, id DESC);

CREATE TABLE IF NOT EXISTS job_retries (
  id BIGSERIAL PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  attempt_number INT NOT NULL CHECK (attempt_number >= 1),
  worker_provider TEXT NOT NULL,
  external_run_id TEXT NULL,
  status TEXT NOT NULL,
  error_message TEXT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ NULL,
  UNIQUE (job_id, attempt_number)
);

CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  owner_user_id TEXT NULL REFERENCES users(id) ON DELETE SET NULL,
  mode TEXT NOT NULL CHECK (mode IN ('2d_cartoon', 'realistic_cinematic')),
  filename TEXT NOT NULL,
  storage_provider TEXT NOT NULL DEFAULT 'local'
    CHECK (storage_provider IN ('local', 'cloudinary', 'r2', 'github-actions-artifact', 'unverified')),
  external_storage_key TEXT NULL,
  external_url TEXT NULL,
  local_path TEXT NULL,
  size_bytes BIGINT NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  codec TEXT NULL,
  width INT NULL,
  height INT NULL,
  duration_seconds DOUBLE PRECISION NULL,
  verified_playable BOOLEAN NOT NULL DEFAULT FALSE,
  validation_note TEXT NOT NULL DEFAULT '',
  checksum_sha256 TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_artifacts_job_id ON artifacts (job_id);
CREATE INDEX IF NOT EXISTS idx_artifacts_owner_created ON artifacts (owner_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY,
  provider_name TEXT NOT NULL,
  model_name TEXT NOT NULL,
  free_quota TEXT NOT NULL DEFAULT 'Not tested',
  max_clip_duration TEXT NOT NULL DEFAULT 'Not tested',
  resolution TEXT NOT NULL DEFAULT 'Not tested',
  watermark TEXT NOT NULL DEFAULT 'Not tested',
  commercial_use_permission TEXT NOT NULL DEFAULT 'Not tested',
  api_availability TEXT NOT NULL DEFAULT 'Not tested',
  test_status TEXT NOT NULL CHECK (
    test_status IN ('not_tested', 'evaluating', 'verified_free', 'quota_exhausted', 'unavailable', 'paid_only_blocked')
  ),
  notes TEXT NOT NULL DEFAULT '',
  last_verified_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS platform_settings (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  free_first_only BOOLEAN NOT NULL DEFAULT TRUE,
  paid_api_calls_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  auto_upgrade_blocked BOOLEAN NOT NULL DEFAULT TRUE,
  admin_approval_required_for_paid BOOLEAN NOT NULL DEFAULT TRUE,
  stop_on_quota_exhaustion BOOLEAN NOT NULL DEFAULT TRUE,
  single_account_policy_enforced BOOLEAN NOT NULL DEFAULT TRUE,
  monthly_paid_budget_cap_usd NUMERIC(12, 2) NOT NULL DEFAULT 0,
  artifact_retention_days INT NOT NULL DEFAULT 7 CHECK (artifact_retention_days BETWEEN 1 AND 90),
  last_test_report_json JSONB NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO platform_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_user_id TEXT NULL,
  actor_email TEXT NULL,
  action TEXT NOT NULL,
  target_type TEXT NULL,
  target_id TEXT NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_hash TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_created ON audit_logs (actor_user_id, created_at DESC);
