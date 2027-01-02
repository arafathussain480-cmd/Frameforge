import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Play, RefreshCw, Volume2 } from 'lucide-react';
import { api } from '../lib/api';
import type { CharacterProfile, ProductionRun, SpeechifyUsageStatus } from '../types';

interface SceneDialogueItem {
  key: string;
  sceneLabel: string;
  speakerId: string;
  speakerName: string;
  characterProfileId?: string | null;
  text: string;
}

interface LineAudioState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  audioUrl?: string;
  voiceId?: string;
  language?: string;
  cached?: boolean;
  error?: string;
}

interface SceneSpeechifyPanelProps {
  run: ProductionRun;
}

export function SceneSpeechifyPanel({ run }: SceneSpeechifyPanelProps) {
  const [characters, setCharacters] = useState<CharacterProfile[]>([]);
  const [usage, setUsage] = useState<SpeechifyUsageStatus | null>(null);
  const [selectedCharBySpeaker, setSelectedCharBySpeaker] = useState<Record<string, string>>({});
  const [lineStates, setLineStates] = useState<Record<string, LineAudioState>>({});
  const [generatingAll, setGeneratingAll] = useState(false);
  const audioUrlsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [charRes, usageRes] = await Promise.all([
          api.listCharacters().catch(() => ({ characters: [] as CharacterProfile[] })),
          api.getSpeechifyUsage().catch(() => null),
        ]);
        if (!active) return;
        setCharacters(charRes.characters);
        if (usageRes?.usage) setUsage(usageRes.usage);
      } catch {
        // Handled gracefully
      }
    })();
    return () => {
      active = false;
      for (const url of audioUrlsRef.current) {
        URL.revokeObjectURL(url);
      }
      audioUrlsRef.current.clear();
    };
  }, []);

  const dialogueItems = useMemo<SceneDialogueItem[]>(() => {
    const items: SceneDialogueItem[] = [];
    for (const v of run.assets.voiceAssets ?? []) {
      const text = (v.textPreview ?? '').trim();
      if (!text) continue;
      items.push({
        key: v.lineId,
        sceneLabel: v.lineId,
        speakerId: v.speakerId,
        speakerName: v.speakerId,
        characterProfileId: null,
        text,
      });
    }
    return items;
  }, [run.assets.voiceAssets]);

  const resolveCharacterId = (item: SceneDialogueItem): string => {
    if (selectedCharBySpeaker[item.speakerId]) {
      return selectedCharBySpeaker[item.speakerId];
    }
    if (item.characterProfileId && characters.some((c) => c.id === item.characterProfileId)) {
      return item.characterProfileId;
    }
    const lowerId = item.speakerId.trim().toLowerCase();
    const lowerName = item.speakerName.trim().toLowerCase();
    const matched = characters.find(
      (c) =>
        c.id.toLowerCase() === lowerId ||
        c.name.trim().toLowerCase() === lowerName ||
        c.name.trim().toLowerCase() === lowerId,
    );
    return matched?.id ?? '';
  };

  const generateLine = async (item: SceneDialogueItem) => {
    const characterId = resolveCharacterId(item);
    if (!characterId) {
      setLineStates((prev) => ({
        ...prev,
        [item.key]: {
          status: 'error',
          error: `No saved character profile mapped for "${item.speakerName}". Select a character from the dropdown first.`,
        },
      }));
      return;
    }

    setLineStates((prev) => ({
      ...prev,
      [item.key]: { status: 'loading' },
    }));

    try {
      const res = await api.synthesizeCharacterLine({
        text: item.text,
        characterId,
      });
      const prevUrl = lineStates[item.key]?.audioUrl;
      if (prevUrl) {
        URL.revokeObjectURL(prevUrl);
        audioUrlsRef.current.delete(prevUrl);
      }
      const nextUrl = URL.createObjectURL(res.blob);
      audioUrlsRef.current.add(nextUrl);

      setLineStates((prev) => ({
        ...prev,
        [item.key]: {
          status: 'ready',
          audioUrl: nextUrl,
          voiceId: res.voiceId,
          language: res.language,
          cached: res.cached,
        },
      }));
      setUsage((prev) =>
        prev
          ? {
              ...prev,
              charactersUsed: res.usageUsed,
              warning: res.usageWarning,
              blocked: res.usageBlocked,
              hardLimit: res.usageLimit,
            }
          : {
              monthUtc: new Date().toISOString().slice(0, 7),
              charactersUsed: res.usageUsed,
              warnThreshold: 300_000,
              hardLimit: res.usageLimit,
              remainingChars: Math.max(0, res.usageLimit - res.usageUsed),
              warning: res.usageWarning,
              blocked: res.usageBlocked,
              requestCount: 0,
              cacheHitCount: 0,
            },
      );
    } catch (err) {
      setLineStates((prev) => ({
        ...prev,
        [item.key]: {
          status: 'error',
          error:
            err instanceof Error
              ? err.message
              : 'Speechify synthesis failed. Browser voice fallback is disabled.',
        },
      }));
    }
  };

  const handleGenerateAll = async () => {
    setGeneratingAll(true);
    try {
      for (const item of dialogueItems) {
        await generateLine(item);
      }
    } finally {
      setGeneratingAll(false);
    }
  };

  if (dialogueItems.length === 0) return null;

  return (
    <div className="p-4 rounded-lg bg-[#0B101B] border border-[#192235] space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Volume2 className="w-4 h-4 text-[#60A5FA]" />
          <span className="font-semibold text-[#F1F5F9]">
            Speechify Bangladeshi Bangla Character Dialogue ({dialogueItems.length} lines)
          </span>
        </div>
        <button
          type="button"
          disabled={generatingAll || Boolean(usage?.blocked)}
          onClick={() => void handleGenerateAll()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 text-white font-medium cursor-pointer"
        >
          <Play className="w-3.5 h-3.5" />
          {generatingAll ? 'Generating...' : 'Generate All Lines'}
        </button>
      </div>

      {usage && (usage.warning || usage.blocked) && (
        <div
          className={`flex items-center gap-2 px-3 py-2 rounded border ${
            usage.blocked
              ? 'bg-[#231416] border-[#7F1D1D] text-[#FCA5A5]'
              : 'bg-[#271C0B] border-[#92400E] text-[#FCD34D]'
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>
            {usage.blocked
              ? `Monthly limit reached (${usage.charactersUsed.toLocaleString()} / ${usage.hardLimit.toLocaleString()} chars). Speechify generation is blocked.`
              : `Warning: Speechify monthly usage is ${usage.charactersUsed.toLocaleString()} / ${usage.hardLimit.toLocaleString()} characters (warning threshold: 300,000).`}
          </span>
        </div>
      )}

      <div className="space-y-2">
        {dialogueItems.map((item) => {
          const st = lineStates[item.key] ?? { status: 'idle' };
          const mappedCharId = resolveCharacterId(item);
          return (
            <div
              key={item.key}
              className="p-3 rounded bg-[#12161B] border border-[#202630] space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-mono text-[11px] text-[#93C5FD]">{item.sceneLabel}</span>
                  <span className="font-semibold text-[#F8FAFC]">{item.speakerName}</span>
                  {st.voiceId && (
                    <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#172554] text-[#93C5FD]">
                      {st.voiceId} ({st.language}{st.cached ? ', cached' : ''})
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={mappedCharId}
                    onChange={(e) =>
                      setSelectedCharBySpeaker((prev) => ({
                        ...prev,
                        [item.speakerId]: e.target.value,
                      }))
                    }
                    className="px-2 py-1 rounded bg-[#0B0F1A] border border-[#243047] text-[11px] text-[#E2E8F0]"
                  >
                    <option value="">Map character...</option>
                    {characters.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} {c.gender ? `(${c.gender})` : ''}{' '}
                        {c.speechifyVoiceId ? `· ${c.speechifyVoiceId}` : ''}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={st.status === 'loading' || Boolean(usage?.blocked)}
                    onClick={() => void generateLine(item)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#142038] hover:bg-[#1D2E4F] border border-[#2A3F66] disabled:opacity-45 text-[11px] text-[#E2E8F0] cursor-pointer"
                  >
                    <Volume2 className="w-3 h-3" />
                    {st.status === 'loading' ? 'Generating...' : st.status === 'ready' ? 'Replay / Refresh' : 'Generate Voice'}
                  </button>
                </div>
              </div>

              <p className="text-[#CBD5E1] text-xs">{item.text}</p>

              {st.status === 'ready' && st.audioUrl && (
                <audio controls src={st.audioUrl} className="w-full h-8" />
              )}

              {st.status === 'error' && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded border border-[#5C2328] bg-[#231416] text-[#FCA5A5]">
                  <span className="inline-flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    {st.error}
                  </span>
                  <button
                    type="button"
                    disabled={Boolean(usage?.blocked)}
                    onClick={() => void generateLine(item)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#3B181C] hover:bg-[#4F2126] text-[11px] text-[#FECACA] cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Retry
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
