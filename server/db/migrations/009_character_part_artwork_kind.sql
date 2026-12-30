-- Migration 009: Allow identity-conditioned articulated character-part artwork.
-- Keep the allowlist explicit so unsupported artwork kinds remain rejected.
ALTER TABLE cartoon_artwork_assets
  DROP CONSTRAINT IF EXISTS cartoon_artwork_assets_asset_kind_check;

ALTER TABLE cartoon_artwork_assets
  ADD CONSTRAINT cartoon_artwork_assets_asset_kind_check
  CHECK (asset_kind IN (
    'character_reference',
    'character_expression',
    'character_pose',
    'character_part',
    'environment_background',
    'story_prop',
    'animal_reference'
  ));
