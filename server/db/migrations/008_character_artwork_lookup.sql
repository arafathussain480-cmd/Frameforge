-- Migration 008: Fast, stable lookup of reusable full-character reference artwork.
CREATE INDEX IF NOT EXISTS idx_cartoon_artwork_character_identity
  ON cartoon_artwork_assets (character_identity_key, approval_status, created_at DESC)
  WHERE asset_kind = 'character_reference' AND character_identity_key IS NOT NULL;
