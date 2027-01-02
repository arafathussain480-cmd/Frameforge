import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import type {
  BanglaPronunciationEntry,
  SpeechifyBanglaVoice,
  SpeechifyLanguageCode,
  SpeechifyModelId,
  SpeechifyUsageStatus,
  VoiceSystemStatusSnapshot,
} from '../types';

interface TestResultMeta {
  ok: boolean;
  roleTested: 'boy' | 'girl' | 'auto';
  providerUsed: string;
  model: string;
  voiceId: string;
  language: string;
  statusCode: number;
  responseTimeMs: number;
  fallbackNote?: string | null;
  error?: string | null;
}

const DEFAULT_TEST_TEXT = 'আসসালামু আলাইকুম। আমি ঢাকা থেকে বলছি। তুমি এখন বাসায় আছো?';

const TESTED_MALE_FALLBACK_VOICES: SpeechifyBanglaVoice[] = [
  { id: 'abhijit', display_name: 'Abhijit (Fallback)', gender: 'male', locale: 'bn-IN' },
];

const TESTED_FEMALE_FALLBACK_VOICES: SpeechifyBanglaVoice[] = [
  { id: 'aaliya', display_name: 'Aaliya (Fallback)', gender: 'female', locale: 'en-IN' },
  { id: 'aadhya', display_name: 'Aadhya (Fallback)', gender: 'female', locale: 'en-IN' },
  { id: 'abirami', display_name: 'Abirami (Fallback)', gender: 'female', locale: 'en-IN' },
  { id: 'aesha', display_name: 'Aesha (Fallback)', gender: 'female', locale: 'en-IN' },
  { id: 'aishwarya', display_name: 'Aishwarya (Fallback)', gender: 'female', locale: 'en-IN' },
];

interface VoiceProviderTestPanelProps {
  voiceStatus: VoiceSystemStatusSnapshot;
  canEdit: boolean;
  onVoiceStatusChange: (next: VoiceSystemStatusSnapshot) => void;
  onFeedback: (feedback: { tone: 'error' | 'success'; message: string }) => void;
}

export function VoiceProviderTestPanel({
  voiceStatus,
  canEdit,
  onVoiceStatusChange,
  onFeedback,
}: VoiceProviderTestPanelProps) {
  const [savingSettings, setSavingSettings] = useState(false);
  const [maleVoices, setMaleVoices] = useState<SpeechifyBanglaVoice[]>([]);
  const [femaleVoices, setFemaleVoices] = useState<SpeechifyBanglaVoice[]>([]);
  const [usage, setUsage] = useState<SpeechifyUsageStatus | null>(null);
  const [voicesLoading, setVoicesLoading] = useState(false);
  const [voicesError, setVoicesError] = useState<string | null>(null);
  const [selectedBoyVoiceId, setSelectedBoyVoiceId] = useState('');
  const [selectedGirlVoiceId, setSelectedGirlVoiceId] = useState('');
  const [testText, setTestText] = useState(DEFAULT_TEST_TEXT);
  const [testingTarget, setTestingTarget] = useState<'boy' | 'girl' | 'auto' | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [resultMeta, setResultMeta] = useState<TestResultMeta | null>(null);
  const audioUrlRef = useRef<string | null>(null);

  // Pronunciation dictionary state (audio-only speech overrides)
  const [dictEntries, setDictEntries] = useState<BanglaPronunciationEntry[]>([]);
  const [dictSourceWord, setDictSourceWord] = useState('');
  const [dictSpokenReplacement, setDictSpokenReplacement] = useState('');
  const [dictSaving, setDictSaving] = useState(false);
  const [dictDeletingId, setDictDeletingId] = useState<string | null>(null);

  const selectedProvider = voiceStatus.settings.preferredProvider || 'auto';
  const selectedModel: SpeechifyModelId = voiceStatus.settings.speechifyModel ?? 'simba-3.5';
  const selectedLanguage: SpeechifyLanguageCode = voiceStatus.settings.speechifyLanguage ?? 'bn-BD';

  const effectiveBoyVoices = useMemo(
    () => (maleVoices.length > 0 ? maleVoices : TESTED_MALE_FALLBACK_VOICES),
    [maleVoices],
  );
  const effectiveGirlVoices = useMemo(
    () => (femaleVoices.length > 0 ? femaleVoices : TESTED_FEMALE_FALLBACK_VOICES),
    [femaleVoices],
  );

  const loadBanglaVoices = async () => {
    setVoicesLoading(true);
    setVoicesError(null);
    try {
      const res = await api.listBanglaVoices();
      const males = Array.isArray(res.male) ? res.male : [];
      const females = Array.isArray(res.female) ? res.female : [];
      setMaleVoices(males);
      setFemaleVoices(females);
      if (res.usage) setUsage(res.usage);

      const boyPool = males.length > 0 ? males : TESTED_MALE_FALLBACK_VOICES;
      const girlPool = females.length > 0 ? females : TESTED_FEMALE_FALLBACK_VOICES;
      setSelectedBoyVoiceId((prev) =>
        prev && boyPool.some((v) => v.id === prev) ? prev : (boyPool[0]?.id ?? ''),
      );
      setSelectedGirlVoiceId((prev) =>
        prev && girlPool.some((v) => v.id === prev) ? prev : (girlPool[0]?.id ?? ''),
      );
    } catch (err) {
      setVoicesError(err instanceof Error ? err.message : 'Unable to load Bangla voices.');
      setSelectedBoyVoiceId((prev) => prev || TESTED_MALE_FALLBACK_VOICES[0].id);
      setSelectedGirlVoiceId((prev) => prev || TESTED_FEMALE_FALLBACK_VOICES[0].id);
    } finally {
      setVoicesLoading(false);
    }
  };

  const loadPronunciationDict = async () => {
    try {
      const res = await api.listPronunciationEntries();
      setDictEntries(Array.isArray(res.entries) ? res.entries : []);
    } catch {
      // Non-fatal
    }
  };

  useEffect(() => {
    void loadBanglaVoices();
    void loadPronunciationDict();
  }, []);

  useEffect(() => {
    return () => {
      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current);
      }
    };
  }, []);

  const updateSetting = async (patch: {
    preferredProvider?: string;
    speechifyModel?: SpeechifyModelId;
    speechifyLanguage?: SpeechifyLanguageCode;
  }) => {
    setSavingSettings(true);
    try {
      const next = await api.updateVoiceSettings(patch);
      onVoiceStatusChange(next);
      onFeedback({ tone: 'success', message: 'Voice settings saved.' });
    } catch (err) {
      onFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Failed to save voice settings.',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const runTest = async (target: 'boy' | 'girl' | 'auto') => {
    const provider: 'auto' | 'mithi' | 'speechify' =
      target === 'auto'
        ? 'auto'
        : selectedProvider === 'mithi-v2-flash' || selectedProvider === 'mithi-tiny'
          ? 'mithi'
          : 'speechify';
    const voiceIdToUse =
      target === 'boy'
        ? selectedBoyVoiceId || effectiveBoyVoices[0]?.id || 'abhijit'
        : target === 'girl'
          ? selectedGirlVoiceId || effectiveGirlVoices[0]?.id || 'aaliya'
          : selectedGirlVoiceId || selectedBoyVoiceId || 'abhijit';

    setTestingTarget(target);
    setResultMeta(null);
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    setAudioUrl(null);
    try {
      const res = await api.testTtsProvider({
        provider,
        model: selectedModel,
        language: selectedLanguage,
        voiceId: voiceIdToUse,
        text: testText.trim(),
      });
      if (res.ok) {
        const nextUrl = URL.createObjectURL(res.audioBlob);
        audioUrlRef.current = nextUrl;
        setAudioUrl(nextUrl);
        setResultMeta({
          ok: true,
          roleTested: target,
          providerUsed: res.providerUsed,
          model: res.model,
          voiceId: res.voiceId,
          language: res.language,
          statusCode: res.statusCode,
          responseTimeMs: res.responseTimeMs,
          fallbackNote: res.fallbackNote,
        });
      } else {
        setResultMeta({
          ok: false,
          roleTested: target,
          providerUsed: res.providerUsed,
          model: res.model,
          voiceId: res.voiceId,
          language: res.language,
          statusCode: res.statusCode,
          responseTimeMs: res.responseTimeMs,
          error: res.error,
        });
      }
    } catch (err) {
      setResultMeta({
        ok: false,
        roleTested: target,
        providerUsed: provider,
        model: selectedModel,
        voiceId: voiceIdToUse,
        language: selectedLanguage,
        statusCode: 0,
        responseTimeMs: 0,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTestingTarget(null);
    }
  };

  const handleAddDictEntry = async () => {
    const sourceWord = dictSourceWord.trim();
    const spokenReplacement = dictSpokenReplacement.trim();
    if (!sourceWord || !spokenReplacement) return;
    setDictSaving(true);
    try {
      const res = await api.upsertPronunciationEntry({ sourceWord, spokenReplacement });
      setDictEntries((prev) => [res.entry, ...prev.filter((e) => e.id !== res.entry.id)]);
      setDictSourceWord('');
      setDictSpokenReplacement('');
      onFeedback({ tone: 'success', message: 'Pronunciation rule saved (audio-only).' });
    } catch (err) {
      onFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Failed to save pronunciation rule.',
      });
    } finally {
      setDictSaving(false);
    }
  };

  const handleDeleteDictEntry = async (id: string) => {
    setDictDeletingId(id);
    try {
      await api.deletePronunciationEntry(id);
      setDictEntries((prev) => prev.filter((e) => e.id !== id));
    } catch (err) {
      onFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Failed to delete pronunciation rule.',
      });
    } finally {
      setDictDeletingId(null);
    }
  };

  const charsUsed = usage?.charactersUsed ?? 0;
  const hardLimit = usage?.hardLimit ?? 330_000;
  const isWarn = Boolean(usage?.warning);
  const isBlocked = Boolean(usage?.blocked);

  return (
    <div className="p-4 rounded-lg bg-[#0B0F1A] border border-[#1E293B] space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-sm font-semibold text-[#F8FAFC]">Voice Provider Test</h4>
          <p className="text-[11px] text-[#94A3B8]">
            Saved model and language are used directly by production voice generation. Boy and Girl Bangla voices are loaded from paginated Speechify /voices (bn-BD first).
          </p>
        </div>
        <button
          type="button"
          disabled={voicesLoading}
          onClick={() => void loadBanglaVoices()}
          className="px-2.5 py-1 rounded bg-[#1E293B] hover:bg-[#334155] disabled:opacity-50 text-[11px] text-[#E2E8F0] cursor-pointer"
        >
          {voicesLoading ? 'Loading voices...' : 'Refresh Bangla Voices'}
        </button>
      </div>

      {usage && (
        <div
          className={`px-3 py-2 rounded-lg border text-xs ${
            isBlocked
              ? 'bg-[#2B1418] border-[#7F1D1D] text-[#FCA5A5]'
              : isWarn
                ? 'bg-[#271C0B] border-[#92400E] text-[#FCD34D]'
                : 'bg-[#12161B] border-[#202630] text-[#CBD5E1]'
          }`}
        >
          Speechify Monthly Usage ({usage.monthUtc}):{' '}
          <span className="font-mono">
            {charsUsed.toLocaleString()} / {hardLimit.toLocaleString()}
          </span>{' '}
          chars
          {isBlocked
            ? ' — Blocked at 330,000 limit.'
            : isWarn
              ? ' — Warning threshold reached (300,000+).'
              : ''}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
        <label className="block space-y-1">
          <span className="text-[#CBD5E1]">Provider</span>
          <select
            value={
              selectedProvider === 'speechify' || selectedProvider === 'mithi-v2-flash'
                ? selectedProvider
                : 'auto'
            }
            disabled={!canEdit || savingSettings}
            onChange={(e) => void updateSetting({ preferredProvider: e.target.value })}
            className="w-full min-h-[40px] px-2.5 bg-[#12161B] border border-[#243047] rounded-lg text-[#F1F5F9]"
          >
            <option value="auto">Auto (Mithi → Speechify fallback)</option>
            <option value="mithi-v2-flash">Mithi only</option>
            <option value="speechify">Speechify only</option>
          </select>
        </label>

        <label className="block space-y-1">
          <span className="text-[#CBD5E1]">Speechify Model</span>
          <select
            value={selectedModel}
            disabled={!canEdit || savingSettings}
            onChange={(e) =>
              void updateSetting({ speechifyModel: e.target.value as SpeechifyModelId })
            }
            className="w-full min-h-[40px] px-2.5 bg-[#12161B] border border-[#243047] rounded-lg text-[#F1F5F9]"
          >
            <option value="simba-3.5">simba-3.5</option>
            <option value="simba-english">simba-english</option>
            <option value="simba-multilingual">simba-multilingual</option>
          </select>
        </label>

        <label className="block space-y-1">
          <span className="text-[#CBD5E1]">Language</span>
          <select
            value={selectedLanguage}
            disabled={!canEdit || savingSettings}
            onChange={(e) =>
              void updateSetting({ speechifyLanguage: e.target.value as SpeechifyLanguageCode })
            }
            className="w-full min-h-[40px] px-2.5 bg-[#12161B] border border-[#243047] rounded-lg text-[#F1F5F9]"
          >
            <option value="bn-BD">bn-BD</option>
            <option value="bn">bn</option>
          </select>
        </label>

        <label className="block space-y-1">
          <span className="text-[#CBD5E1]">
            Bangla Boy Voice ({maleVoices.length > 0 ? maleVoices.length : 'fallback'})
          </span>
          <select
            value={selectedBoyVoiceId}
            disabled={voicesLoading}
            onChange={(e) => setSelectedBoyVoiceId(e.target.value)}
            className="w-full min-h-[40px] px-2.5 bg-[#12161B] border border-[#243047] rounded-lg text-[#F1F5F9]"
          >
            {effectiveBoyVoices.map((v) => (
              <option key={v.id} value={v.id}>
                {v.display_name} ({v.locale})
              </option>
            ))}
          </select>
        </label>

        <label className="block space-y-1">
          <span className="text-[#CBD5E1]">
            Bangla Girl Voice ({femaleVoices.length > 0 ? femaleVoices.length : 'fallback'})
          </span>
          <select
            value={selectedGirlVoiceId}
            disabled={voicesLoading}
            onChange={(e) => setSelectedGirlVoiceId(e.target.value)}
            className="w-full min-h-[40px] px-2.5 bg-[#12161B] border border-[#243047] rounded-lg text-[#F1F5F9]"
          >
            {effectiveGirlVoices.map((v) => (
              <option key={v.id} value={v.id}>
                {v.display_name} ({v.locale})
              </option>
            ))}
          </select>
        </label>
      </div>

      {voicesError && (
        <div className="p-2.5 rounded-lg bg-[#2B1418] border border-[#7F1D1D] text-xs text-[#FCA5A5]">
          {voicesError} (Fallback voice IDs remain selectable below.)
        </div>
      )}

      <label className="block space-y-1 text-xs">
        <span className="text-[#CBD5E1]">Test Text</span>
        <textarea
          rows={2}
          value={testText}
          onChange={(e) => setTestText(e.target.value)}
          className="w-full px-3 py-2 bg-[#12161B] border border-[#243047] rounded-lg text-[#F1F5F9]"
        />
      </label>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={testingTarget !== null || !testText.trim()}
          onClick={() => void runTest('boy')}
          className="px-3 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-xs font-medium text-white cursor-pointer"
        >
          {testingTarget === 'boy' ? 'Generating voice...' : 'Test Boy Voice'}
        </button>
        <button
          type="button"
          disabled={testingTarget !== null || !testText.trim()}
          onClick={() => void runTest('girl')}
          className="px-3 py-2 rounded-lg bg-[#7C3AED] hover:bg-[#6D28D9] disabled:opacity-50 text-xs font-medium text-white cursor-pointer"
        >
          {testingTarget === 'girl' ? 'Generating voice...' : 'Test Girl Voice'}
        </button>
        <button
          type="button"
          disabled={testingTarget !== null || !testText.trim()}
          onClick={() => void runTest('auto')}
          className="px-3 py-2 rounded-lg bg-[#0F766E] hover:bg-[#0D9488] disabled:opacity-50 text-xs font-medium text-white cursor-pointer"
        >
          {testingTarget === 'auto' ? 'Generating voice...' : 'Test Auto Fallback'}
        </button>
      </div>

      {audioUrl && (
        <div className="pt-1">
          <audio controls src={audioUrl} className="w-full h-10" />
        </div>
      )}

      {resultMeta && (
        <div
          className={`p-3 rounded-lg border text-xs font-mono space-y-1.5 ${
            resultMeta.ok
              ? 'bg-[#0D1F17] border-[#166534] text-[#DCFCE7]'
              : 'bg-[#2B1418] border-[#7F1D1D] text-[#FEE2E2]'
          }`}
        >
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1">
            <div>
              <span className="opacity-70">provider used: </span>
              <span>{resultMeta.providerUsed}</span>
            </div>
            <div>
              <span className="opacity-70">model: </span>
              <span>{resultMeta.model}</span>
            </div>
            <div>
              <span className="opacity-70">voice_id: </span>
              <span>{resultMeta.voiceId || '(none)'}</span>
            </div>
            <div>
              <span className="opacity-70">language: </span>
              <span>{resultMeta.language}</span>
            </div>
            <div>
              <span className="opacity-70">HTTP status: </span>
              <span>{resultMeta.statusCode}</span>
            </div>
            <div>
              <span className="opacity-70">response time: </span>
              <span>{resultMeta.responseTimeMs} ms</span>
            </div>
          </div>
          {resultMeta.fallbackNote && (
            <div className="pt-1 text-[#FDE68A]">{resultMeta.fallbackNote}</div>
          )}
          {resultMeta.error && (
            <div className="pt-1 whitespace-pre-wrap break-words text-[#FCA5A5]">
              Error: {resultMeta.error}
            </div>
          )}
        </div>
      )}

      {/* Bangla Pronunciation Dictionary (Audio-Only Overrides) */}
      <div className="pt-3 border-t border-[#1E293B] space-y-2.5 text-xs">
        <div>
          <h5 className="font-semibold text-[#E2E8F0]">Bangla Pronunciation Dictionary</h5>
          <p className="text-[11px] text-[#94A3B8]">
            Applied to synthesized voice audio only; visible episode script text is never modified.
          </p>
        </div>

        {canEdit && (
          <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
            <input
              type="text"
              value={dictSourceWord}
              onChange={(e) => setDictSourceWord(e.target.value)}
              placeholder="Written word (e.g. ফ্রেম)"
              className="sm:col-span-2 px-2.5 py-1.5 rounded bg-[#12161B] border border-[#243047] text-[#F1F5F9]"
            />
            <input
              type="text"
              value={dictSpokenReplacement}
              onChange={(e) => setDictSpokenReplacement(e.target.value)}
              placeholder="Spoken pronunciation"
              className="sm:col-span-2 px-2.5 py-1.5 rounded bg-[#12161B] border border-[#243047] text-[#F1F5F9]"
            />
            <button
              type="button"
              disabled={dictSaving || !dictSourceWord.trim() || !dictSpokenReplacement.trim()}
              onClick={() => void handleAddDictEntry()}
              className="px-3 py-1.5 rounded bg-[#1E293B] hover:bg-[#334155] disabled:opacity-50 text-[#F1F5F9] font-medium cursor-pointer"
            >
              {dictSaving ? 'Saving...' : 'Add Rule'}
            </button>
          </div>
        )}

        {dictEntries.length > 0 && (
          <div className="divide-y divide-[#1E293B] border border-[#1E293B] rounded bg-[#12161B]">
            {dictEntries.map((entry) => (
              <div key={entry.id} className="px-3 py-1.5 flex items-center justify-between gap-2">
                <div className="font-mono text-[11px] text-[#E2E8F0]">
                  <span>{entry.sourceWord}</span>
                  <span className="text-[#64748B] mx-2">→</span>
                  <span className="text-[#93C5FD]">{entry.spokenReplacement}</span>
                </div>
                {canEdit && (
                  <button
                    type="button"
                    disabled={dictDeletingId === entry.id}
                    onClick={() => void handleDeleteDictEntry(entry.id)}
                    className="text-[11px] text-[#FCA5A5] hover:underline disabled:opacity-50 cursor-pointer"
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
