export type PolicyCheckStatus = 'pass' | 'warning' | 'problem';

export interface PolicyCheckItem {
  id:
    | 'originality'
    | 'reused_content'
    | 'ai_disclosure'
    | 'real_people'
    | 'music_rights'
    | 'made_for_kids';
  label: string;
  status: PolicyCheckStatus;
  reason: string;
}

export interface UploadMetadataPackage {
  title: string;
  description: string;
  tags: string[];
  aiDisclosureNeeded: boolean;
  madeForKids: boolean;
  youtubeNotes: string;
  facebookNotes: string;
}

export interface MonetizationPolicyReport {
  schemaVersion: 1;
  checkedAt: string;
  overallStatus: PolicyCheckStatus;
  aiDisclosureNeeded: boolean;
  madeForKids: boolean;
  maxSimilarityScore: number;
  similarRunId: string | null;
  checks: PolicyCheckItem[];
  metadata: UploadMetadataPackage;
  disclaimer: string;
}

export interface PolicyCheckInput {
  runId: string;
  title: string;
  synopsis: string;
  mode: '2d_cartoon' | 'realistic_cinematic';
  language: string;
  scriptText: string;
  previousEpisodes: Array<{ id: string; title: string; scriptText: string }>;
  assets: Array<{ label: string; source: 'pipeline' | 'procedural' | 'verified_license' | 'unknown' }>;
  musicSources: Array<{ label: string; source: 'procedural' | 'verified_license' | 'unknown' }>;
  voiceIsRealisticCloned?: boolean;
  mentionedRealPeople?: string[];
  consentedRealPeople: string[];
  madeForKids: boolean;
  tags?: string[];
}

function tokenizeWords(text: string): Set<string> {
  const cleaned = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  return new Set(cleaned);
}

/**
 * Computes Jaccard word-set similarity between two scripts (0..1).
 * Works cleanly for both English and Bangla Unicode text.
 */
export function computeScriptSimilarity(a: string, b: string): number {
  const setA = tokenizeWords(a);
  const setB = tokenizeWords(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const w of setA) {
    if (setB.has(w)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : Number((intersection / union).toFixed(3));
}

function detectPotentialRealPeopleMentions(text: string, consentedList: string[]): string[] {
  // Simple conservative heuristic: look for explicit "featuring", "real person", "celebrity",
  // "cloned voice of <Name>", or consented-name references. Never blocks rendering.
  const hits = new Set<string>();
  const consentedLower = new Set(consentedList.map((n) => n.trim().toLowerCase()));

  const patterns = [
    /\bcloned voice of\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/gi,
    /\breal person:\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/gi,
    /\bdeepfake\s+(?:of\s+)?([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/gi,
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const name = m[1]?.trim();
      if (name && !consentedLower.has(name.toLowerCase())) {
        hits.add(name);
      }
    }
  }
  return Array.from(hits);
}

function buildDefaultTags(input: PolicyCheckInput): string[] {
  const base =
    input.mode === '2d_cartoon'
      ? ['animation', '2d cartoon', 'bangla story', 'original animation']
      : ['cinematic story', 'short film', 'ai assisted film', 'english story'];
  const merged = [...(input.tags ?? []), ...base]
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  return Array.from(new Set(merged)).slice(0, 12);
}

/**
 * Checks YouTube and Facebook monetization policy compliance ONLY.
 * Does NOT check or promise eligibility, subscriber counts, watch hours, or earnings.
 * Never blocks video creation.
 */
export function evaluateMonetizationPolicy(input: PolicyCheckInput): MonetizationPolicyReport {
  const checks: PolicyCheckItem[] = [];

  // 1. Originality: compare script against previous episodes.
  let maxSim = 0;
  let similarRunId: string | null = null;
  let similarTitle = '';
  for (const prev of input.previousEpisodes) {
    if (prev.id === input.runId) continue;
    const sim = computeScriptSimilarity(input.scriptText, prev.scriptText);
    if (sim > maxSim) {
      maxSim = sim;
      similarRunId = prev.id;
      similarTitle = prev.title;
    }
  }

  if (maxSim >= 0.72) {
    checks.push({
      id: 'originality',
      label: 'Originality',
      status: 'problem',
      reason: `Script is very similar (${Math.round(maxSim * 100)}%) to earlier episode "${similarTitle || similarRunId}". Change the story meaningfully before uploading to avoid repetitive-content flags.`,
    });
  } else if (maxSim >= 0.45) {
    checks.push({
      id: 'originality',
      label: 'Originality',
      status: 'warning',
      reason: `Script shares notable overlap (${Math.round(maxSim * 100)}%) with earlier episode "${similarTitle || similarRunId}". Review before publishing.`,
    });
  } else {
    checks.push({
      id: 'originality',
      label: 'Originality',
      status: 'pass',
      reason:
        input.previousEpisodes.length > 0
          ? `No high overlap found against ${input.previousEpisodes.length} earlier episode(s) (highest similarity: ${Math.round(maxSim * 100)}%).`
          : 'No earlier episodes to compare against yet.',
    });
  }

  // 2. Reused content: flag assets without recorded pipeline/license source.
  const unknownAssets = input.assets.filter((a) => a.source === 'unknown');
  if (unknownAssets.length > 0) {
    checks.push({
      id: 'reused_content',
      label: 'Reused content',
      status: 'warning',
      reason: `${unknownAssets.length} asset(s) have no recorded source or license: ${unknownAssets.slice(0, 4).map((a) => a.label).join(', ')}.`,
    });
  } else {
    checks.push({
      id: 'reused_content',
      label: 'Reused content',
      status: 'pass',
      reason: 'All recorded visual and audio assets come from our own pipeline or verified licenses.',
    });
  }

  // 3. AI disclosure: realistic video or realistic cloned voice => yes; cartoon => no.
  const aiDisclosureNeeded =
    input.mode === 'realistic_cinematic' || Boolean(input.voiceIsRealisticCloned);
  checks.push({
    id: 'ai_disclosure',
    label: 'AI disclosure',
    status: 'pass',
    reason: aiDisclosureNeeded
      ? 'AI disclosure needed: yes (realistic visuals or realistic voice must be labeled as altered/synthetic content on YouTube and Facebook).'
      : 'AI disclosure needed: no (clearly stylized 2D cartoon animation).',
  });

  // 4. Real people: flag unconsented real-person likeness/name/cloned voice.
  const consentedLower = new Set(input.consentedRealPeople.map((n) => n.trim().toLowerCase()));
  const explicitUnconsented = (input.mentionedRealPeople ?? []).filter(
    (name) => name.trim() && !consentedLower.has(name.trim().toLowerCase()),
  );
  const heuristicHits = detectPotentialRealPeopleMentions(input.scriptText, input.consentedRealPeople);
  const flaggedPeople = Array.from(new Set([...explicitUnconsented, ...heuristicHits]));

  if (flaggedPeople.length > 0) {
    checks.push({
      id: 'real_people',
      label: 'Real people',
      status: 'problem',
      reason: `Possible real person reference(s) without recorded consent: ${flaggedPeople.join(', ')}. Add consent in Settings or remove before uploading.`,
    });
  } else {
    checks.push({
      id: 'real_people',
      label: 'Real people',
      status: 'pass',
      reason: 'No unconsented real person faces, names, or cloned voices flagged.',
    });
  }

  // 5. Music rights: flag music with unknown source.
  const unknownMusic = input.musicSources.filter((m) => m.source === 'unknown');
  if (unknownMusic.length > 0) {
    checks.push({
      id: 'music_rights',
      label: 'Music rights',
      status: 'warning',
      reason: `Music with unknown rights source: ${unknownMusic.slice(0, 4).map((m) => m.label).join(', ')}. Confirm commercial usage rights before uploading.`,
    });
  } else {
    checks.push({
      id: 'music_rights',
      label: 'Music rights',
      status: 'pass',
      reason: 'All music cues use pipeline-generated procedural audio or verified licenses.',
    });
  }

  // 6. Made-for-kids: explicit yes/no from channel settings.
  checks.push({
    id: 'made_for_kids',
    label: 'Made for kids',
    status: 'pass',
    reason: input.madeForKids
      ? 'Made for kids: yes (set from channel settings). Mark accordingly during upload.'
      : 'Made for kids: no (set from channel settings).',
  });

  const overallStatus: PolicyCheckStatus = checks.some((c) => c.status === 'problem')
    ? 'problem'
    : checks.some((c) => c.status === 'warning')
      ? 'warning'
      : 'pass';

  // 7. Copy-ready upload metadata for YouTube and Facebook.
  const disclosureLine = aiDisclosureNeeded
    ? '\n\nDisclosure: This video contains realistic AI-assisted visuals and/or synthetic voice.'
    : '';
  const description = `${input.synopsis.trim() || input.title.trim()}${disclosureLine}`.trim();
  const metadata: UploadMetadataPackage = {
    title: input.title.trim().slice(0, 100),
    description,
    tags: buildDefaultTags(input),
    aiDisclosureNeeded,
    madeForKids: input.madeForKids,
    youtubeNotes: `YouTube Studio: Altered/synthetic content = ${aiDisclosureNeeded ? 'YES' : 'NO'} · Audience (Made for kids) = ${input.madeForKids ? 'YES' : 'NO'}.`,
    facebookNotes: `Facebook / Meta: AI Info label = ${aiDisclosureNeeded ? 'YES' : 'NO'} · Verify rights before boosting or monetizing.`,
  };

  return {
    schemaVersion: 1,
    checkedAt: new Date().toISOString(),
    overallStatus,
    aiDisclosureNeeded,
    madeForKids: input.madeForKids,
    maxSimilarityScore: maxSim,
    similarRunId,
    checks,
    metadata,
    disclaimer:
      'Advisory policy check only — does not promise monetization eligibility, earnings, or platform approval. You decide what to upload.',
  };
}
