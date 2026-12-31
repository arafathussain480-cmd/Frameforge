export {
  ALL_ENVIRONMENT_TYPES,
  ALL_LIGHTING_PRESETS,
  ALL_PROP_KINDS,
  isIndoorEnvironmentType,
  computeEnvironmentPackHash,
  resolveEnvironmentTypeFromScene,
  resolveEnvironmentLayerAsset,
  resolveLightingPreset,
  resolveParallaxDepths,
} from './environmentSchema.ts';
export { materializeEnvironmentPack, buildWeatherEffectsXml } from './environmentArtwork.ts';
export { getPropAssetPath, materializePropAsset, resolveCharacterPropInteraction } from './propLibrary.ts';
