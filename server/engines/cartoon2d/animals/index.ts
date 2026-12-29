export {
  ANIMAL_SPECIES_CATALOG,
  ALL_ANIMAL_SPECIES,
  getAnimalSpeciesSpec,
  isActionAllowedForSpecies,
  normalizeSpeciesAction,
  type AnimalAnatomyProfile,
  type AnimalSpeciesSpec,
} from './animalSpeciesCatalog.ts';

export {
  detectAnimalsFromStory,
  detectAnimalsFromManifest,
  buildAnimalDesign,
  computeAnimalIdentityHash,
  type DetectedAnimalAppearance,
  type TopicAnimalDetectionReport,
} from './animalDetector.ts';

export {
  ANIMAL_RIG_VERSION,
  ALL_ANIMAL_VIEWS,
  ALL_ANIMAL_EXPRESSIONS,
  buildAnimalPartSvg,
  buildAnimalExpressionPartSvg,
  materializeAnimalAssetPack,
  type AnimalBodyPart,
  type AnimalPackManifest,
} from './animalRigBuilder.ts';

export {
  solveAnimalMotion,
  type AnimalFramePose,
  type SolvedAnimalMotion,
} from './animalMotionSolver.ts';

export {
  planSceneAnimalInteractions,
  planEpisodeAnimalInteractions,
  type SceneActionPlanResult,
  type EpisodeActionPlanResult,
} from './sceneActionPlanner.ts';

export {
  compileAnimalLayerV2,
  compileSceneAnimalsForSynfigV2,
  type CompiledAnimalLayerBundle,
} from './animalSynfigCompiler.ts';
