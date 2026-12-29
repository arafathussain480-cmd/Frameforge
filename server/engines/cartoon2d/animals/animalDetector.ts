import crypto from 'node:crypto';
import type {
  AnimalDesign,
  AnimalRole,
  AnimalSpecies,
  EpisodeManifest,
  HumanAnimalInteractionKind,
  SceneSpec,
} from '../types.ts';
import {
  ALL_ANIMAL_SPECIES,
  ANIMAL_SPECIES_CATALOG,
} from './animalSpeciesCatalog.ts';

export interface DetectedAnimalAppearance {
  species: AnimalSpecies;
  count: number;
  role: AnimalRole;
  matchedTerms: string[];
  sceneIds: string[];
  suggestedInteractions: HumanAnimalInteractionKind[];
  confidence: number;
}

export interface TopicAnimalDetectionReport {
  hasAnimals: boolean;
  totalAnimalCount: number;
  detected: DetectedAnimalAppearance[];
  animals: AnimalDesign[];
  interactionHintsByScene: Record<string, HumanAnimalInteractionKind[]>;
  reasoning: string;
}

const ENGLISH_NUMBER_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  pair: 2,
  couple: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  several: 3,
  many: 4,
  flock: 3,
  herd: 3,
  pack: 3,
};

const BANGLA_NUMBER_WORDS: Record<string, number> = {
  এক: 1,
  একটি: 1,
  একটা: 1,
  দুই: 2,
  দুইটি: 2,
  দুটি: 2,
  দুটা: 2,
  তিন: 3,
  তিনটি: 3,
  চার: 4,
  চারটি: 4,
  পাঁচ: 5,
  পাঁচটি: 5,
  ছয়: 6,
  ছয়: 6,
  কয়েকটি: 3,
  কয়েকটি: 3,
  অনেক: 3,
  ঝাঁক: 3,
  পাল: 3,
};

const BANGLA_DIGITS: Record<string, string> = {
  '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4',
  '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9',
};

function normalizeBanglaDigits(text: string): string {
  return text.replace(/[০-৯]/g, (d) => BANGLA_DIGITS[d] ?? d);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractLeadingCount(text: string, matchIndex: number): number {
  const before = normalizeBanglaDigits(text.slice(Math.max(0, matchIndex - 28), matchIndex)).trim().toLowerCase();
  if (!before) return 1;
  const tokens = before.split(/[\s,.;:!?'"()-]+/).filter(Boolean);
  const last = tokens[tokens.length - 1] ?? '';
  const prev = tokens[tokens.length - 2] ?? '';
  const candidates = [last, prev];
  for (const tok of candidates) {
    if (/^\d+$/.test(tok)) {
      const n = parseInt(tok, 10);
      if (n >= 1 && n <= 8) return n;
    }
    if (ENGLISH_NUMBER_WORDS[tok]) return ENGLISH_NUMBER_WORDS[tok];
    if (BANGLA_NUMBER_WORDS[tok]) return BANGLA_NUMBER_WORDS[tok];
  }
  return 1;
}

function stripExcludedTokens(text: string, excludes?: readonly string[]): string {
  if (!excludes || excludes.length === 0) return text;
  let out = text;
  for (const ex of excludes) {
    const rx = new RegExp(`\\b${escapeRegExp(ex)}\\b`, 'gi');
    out = out.replace(rx, ' ');
  }
  return out;
}

function detectInteractionHints(text: string, speciesList: AnimalSpecies[]): HumanAnimalInteractionKind[] {
  const lower = text.toLowerCase();
  const hints = new Set<HumanAnimalInteractionKind>();

  const hasPredator = speciesList.some((s) => ANIMAL_SPECIES_CATALOG[s].defaultRole === 'wild_predator');
  const hasPrey = speciesList.some((s) => ANIMAL_SPECIES_CATALOG[s].defaultRole === 'wild_prey');
  const hasBird = speciesList.some((s) => ANIMAL_SPECIES_CATALOG[s].category === 'bird');
  const hasLivestock = speciesList.some((s) => ANIMAL_SPECIES_CATALOG[s].defaultRole === 'livestock');

  if (/(feed|feeds|feeding|food|offer|grass|grain|eat|eating|খাওয়|খাওয়|খাবার|ঘাস|খাদ্য|দান|ভাত)/.test(lower)) {
    hints.add('offer_food_and_feed');
  }
  if (/(walk.*beside|walk.*with|walking beside|walking with|side by side|stroll.*with|পাশাপাশি|সঙ্গে হাঁট|সাথে হাঁট|পাশে হাঁট|নিয়ে হাঁট|নিয়ে হাঁট)/.test(lower)) {
    hints.add('walk_beside_companion');
  }
  if (/(call|calls|calling|whistle|beckon|come here|ডাক|ডাকল|ডাকছে|এসো)/.test(lower)) {
    hints.add('call_and_approach');
  }
  if (/(pet|pets|petting|stroke|pat|cuddle|gentle|আদর|হাত বোল|স্নেহ)/.test(lower)) {
    hints.add('gentle_pet');
  }
  if (/(afraid|frighten|frightened|scared|fear|panic|scream|ভয়|ভয়|আতঙ্ক|ভীত|চমকে)/.test(lower)) {
    hints.add('frightened_reaction');
  }
  if (hasBird && /(land|lands|landing|perch|tree|branch|fly|flies|flying|উড়|উড়|ডালে|গাছে|বসল|বসে)/.test(lower)) {
    hints.add('flock_land_perch');
  }
  if (/(startle|chase|run away|flee|fly away|approach.*bird|পালিয়ে|পালিয়ে|উড়ে গেল|উড়ে গেল|তাড়া|তাড়া|ভয় পেয়ে)/.test(lower)) {
    hints.add('startle_and_flee');
  }
  if (hasPredator && hasPrey) {
    hints.add('predator_prey_tension');
  }
  if (hasLivestock && /(farmer|walk|walks|walking|toward|কৃষক|চাষী|হেঁটে|কাছে|দিকে)/.test(lower)) {
    hints.add('farmer_approach_livestock');
  }
  if (hints.size === 0 && speciesList.length > 0) {
    hints.add('observe_wildlife');
  }
  return Array.from(hints);
}

function matchSpeciesInText(text: string): Map<AnimalSpecies, { count: number; terms: string[] }> {
  const result = new Map<AnimalSpecies, { count: number; terms: string[] }>();

  for (const species of ALL_ANIMAL_SPECIES) {
    const spec = ANIMAL_SPECIES_CATALOG[species];
    const sanitizedEn = stripExcludedTokens(text, spec.excludeTokensEn);
    const terms: string[] = [];
    let bestCount = 0;

    // English word-boundary matching (prevents matching "cat" inside "catch", "cow" inside "cowboy").
    for (const kw of spec.keywordsEn) {
      // Avoid generic "bird" double-counting crows when a specific bird is already named in text.
      const rx = new RegExp(`\\b${escapeRegExp(kw)}\\b`, 'gi');
      let m: RegExpExecArray | null;
      while ((m = rx.exec(sanitizedEn)) !== null) {
        terms.push(m[0].toLowerCase());
        const c = extractLeadingCount(sanitizedEn, m.index);
        if (c > bestCount) bestCount = c;
      }
    }

    // Bangla matching (Unicode token check with optional standard Bangla case/plural suffixes
    // like গরুকে, কুকুরটিকে, পাখিগুলো, হরিণটির — handles real prose without ASCII \b failure).
    const bnSuffixPattern = '(?:টির|টার|টিকে|টাকে|টি|টা|কে|দের|গুলো|গুলোর|গুলি|গুলির|রা|েরা|ের|র)?';
    for (const kw of spec.keywordsBn) {
      const rx = new RegExp(`(^|[\\s,.;:!?'"()।-])${escapeRegExp(kw)}${bnSuffixPattern}($|[\\s,.;:!?'"()।-])`, 'g');
      let m: RegExpExecArray | null;
      while ((m = rx.exec(text)) !== null) {
        terms.push(kw);
        const c = extractLeadingCount(text, m.index + (m[1]?.length ?? 0));
        if (c > bestCount) bestCount = c;
      }
    }

    if (terms.length > 0) {
      result.set(species, {
        count: Math.max(1, Math.min(6, bestCount || 1)),
        terms: Array.from(new Set(terms)),
      });
    }
  }

  // If a specific bird (parrot/eagle/duck/peacock) was matched, drop generic "bird/birds/পাখি" fallback on crow.
  const specificBirds: AnimalSpecies[] = ['parrot', 'eagle', 'duck', 'peacock'];
  const hasSpecificBird = specificBirds.some((s) => result.has(s));
  const crowMatch = result.get('crow');
  if (hasSpecificBird && crowMatch) {
    const onlyGeneric = crowMatch.terms.every((t) =>
      t === 'bird' || t === 'birds' || t === 'পাখি' || t === 'পাখিটি' || t === 'পাখিরা',
    );
    if (onlyGeneric) {
      result.delete('crow');
    }
  }

  // Plural "birds" with no explicit count defaults to 2 so a flock actually reads like birds.
  const crowAfter = result.get('crow');
  if (crowAfter && crowAfter.count === 1 && crowAfter.terms.some((t) => t === 'birds' || t === 'পাখিরা')) {
    crowAfter.count = 2;
  }

  return result;
}

export function computeAnimalIdentityHash(design: Omit<AnimalDesign, 'identityHash' | 'rigAssetPack'> | AnimalDesign): string {
  const payload = JSON.stringify({
    id: design.id,
    species: design.species,
    name: design.name,
    role: design.role,
    heightScale: Number(design.heightScale.toFixed(3)),
    buildScale: Number(design.buildScale.toFixed(3)),
    pattern: design.pattern,
    palette: design.palette,
  });
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex').slice(0, 16);
}

/**
 * Builds a deterministic, visually consistent AnimalDesign for cross-scene/episode identity.
 */
export function buildAnimalDesign(
  species: AnimalSpecies,
  index = 1,
  overrides: Partial<AnimalDesign> = {},
): AnimalDesign {
  const spec = ANIMAL_SPECIES_CATALOG[species];
  const id = overrides.id ?? `animal_${species}_${index}`;
  // Slight deterministic palette variance for multiple animals of the same species.
  const palette = overrides.palette ?? { ...spec.defaultPalette };
  const base: AnimalDesign = {
    id,
    species,
    name: overrides.name ?? (index === 1 ? spec.displayName : `${spec.displayName} ${index}`),
    role: overrides.role ?? spec.defaultRole,
    description: overrides.description ?? `${spec.displayName} (${spec.banglaName}) - ${spec.category} ${spec.archetype}`,
    heightScale: overrides.heightScale ?? spec.relativeHeightToHuman * (index % 2 === 0 ? 0.94 : 1.0),
    buildScale: overrides.buildScale ?? spec.defaultBuildScale,
    pattern: overrides.pattern ?? spec.defaultPattern,
    palette,
    preferredView: overrides.preferredView ?? (spec.archetype === 'biped_bird' ? 'three_quarter' : 'profile'),
  };
  base.identityHash = computeAnimalIdentityHash(base);
  return base;
}

/**
 * Analyzes a story topic/synopsis and optional scenes (English and/or Bangla) to detect
 * ONLY the animals genuinely required by the story, with counts, roles, scene appearances,
 * and suggested human-animal interaction kinds. Zero paid API calls.
 */
export function detectAnimalsFromStory(input: {
  topic?: string;
  synopsis?: string;
  title?: string;
  scenes?: Array<Pick<SceneSpec, 'id' | 'title' | 'actionSummary' | 'backgroundDescription' | 'dialogue'>>;
}): TopicAnimalDetectionReport {
  const globalText = [input.title ?? '', input.topic ?? '', input.synopsis ?? ''].join(' ');
  const sceneEntries = input.scenes ?? [];
  const speciesCounts = new Map<AnimalSpecies, number>();
  const speciesTerms = new Map<AnimalSpecies, Set<string>>();
  const speciesScenes = new Map<AnimalSpecies, Set<string>>();
  const interactionHintsByScene: Record<string, HumanAnimalInteractionKind[]> = {};

  const recordMatch = (species: AnimalSpecies, count: number, terms: string[], sceneId?: string) => {
    const prevCount = speciesCounts.get(species) ?? 0;
    speciesCounts.set(species, Math.max(prevCount, count));
    if (!speciesTerms.has(species)) speciesTerms.set(species, new Set());
    for (const t of terms) speciesTerms.get(species)!.add(t);
    if (!speciesScenes.has(species)) speciesScenes.set(species, new Set());
    if (sceneId) speciesScenes.get(species)!.add(sceneId);
  };

  for (const [species, m] of matchSpeciesInText(globalText)) {
    recordMatch(species, m.count, m.terms);
  }

  for (const scene of sceneEntries) {
    const sText = [
      scene.title ?? '',
      scene.actionSummary ?? '',
      scene.backgroundDescription ?? '',
      ...(scene.dialogue ?? []).map((d) => d.text ?? ''),
    ].join(' ');
    const sceneMatches = matchSpeciesInText(sText);
    const sceneSpecies: AnimalSpecies[] = [];
    for (const [species, m] of sceneMatches) {
      recordMatch(species, m.count, m.terms, scene.id);
      sceneSpecies.push(species);
    }
    // If scene itself didn't repeat the name, inherit hints only for species matched directly in the scene.
    if (sceneSpecies.length > 0) {
      interactionHintsByScene[scene.id] = detectInteractionHints(sText, sceneSpecies);
    } else {
      interactionHintsByScene[scene.id] = [];
    }
  }

  if (speciesCounts.size === 0) {
    return {
      hasAnimals: false,
      totalAnimalCount: 0,
      detected: [],
      animals: [],
      interactionHintsByScene,
      reasoning: 'No animals required by topic, synopsis, or scene text; zero animals inserted.',
    };
  }

  const globalSpecies = Array.from(speciesCounts.keys());
  const globalHints = detectInteractionHints(
    [globalText, ...sceneEntries.map((s) => `${s.actionSummary ?? ''} ${s.title ?? ''}`)].join(' '),
    globalSpecies,
  );

  const detected: DetectedAnimalAppearance[] = [];
  const animals: AnimalDesign[] = [];

  for (const species of globalSpecies) {
    const count = speciesCounts.get(species) ?? 1;
    const spec = ANIMAL_SPECIES_CATALOG[species];
    const terms = Array.from(speciesTerms.get(species) ?? []);
    const sceneIds = Array.from(speciesScenes.get(species) ?? []);
    detected.push({
      species,
      count,
      role: spec.defaultRole,
      matchedTerms: terms,
      sceneIds: sceneIds.length > 0 ? sceneIds : sceneEntries.map((s) => s.id),
      suggestedInteractions: globalHints,
      confidence: terms.length >= 2 ? 0.96 : 0.88,
    });

    for (let i = 1; i <= count; i++) {
      animals.push(buildAnimalDesign(species, i));
    }
  }

  const totalAnimalCount = animals.length;
  return {
    hasAnimals: true,
    totalAnimalCount,
    detected,
    animals,
    interactionHintsByScene,
    reasoning: `Detected ${detected.length} species (${totalAnimalCount} animal(s)): ${detected
      .map((d) => `${d.species}x${d.count}`)
      .join(', ')}.`,
  };
}

/** Convenience wrapper for analyzing a full EpisodeManifest. */
export function detectAnimalsFromManifest(manifest: EpisodeManifest): TopicAnimalDetectionReport {
  return detectAnimalsFromStory({
    title: manifest.title,
    synopsis: manifest.synopsis,
    scenes: manifest.scenes,
  });
}
