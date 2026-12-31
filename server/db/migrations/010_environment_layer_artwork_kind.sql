-- Migration 010: Allow reusable layered environment artwork in the hosted raster library.
-- Layer assets are separately validated for alpha by the asset pipeline.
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
    'environment_layer',
    'story_prop',
    'animal_reference'
  ));
