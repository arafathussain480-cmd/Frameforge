import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import type {
  SpeechifyLanguageCode,
  SpeechifyModelId,
  VoiceSystemStatusSnapshot,
} from '../types';

interface VoiceOption {
  id: string;
  display_name: string;
  gender: 'male' | 'female' | 'neutral';
  locale: string;
}

interface TestResultMeta {
  ok: boolean;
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
  const [voices, setVoices] = useState<VoiceOption[]>([]);
  const [voicesLoading, setVoicesLoading] = useState(false);
  const [voicesError, setVoicesError] = useState<string | null>(null);
  const [selectedVoiceId, setSelectedVoiceId] = useState('');
  const [testText, setTestText] = useState(DEFAULT_TEST_TEXT);
  const [testingProvider, setTestingProvider] = useState<'auto' | 'mithi' | 'speechify' | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [resultMeta, setResultMeta] = useState<TestResultMeta | null>(null);
  const audioUrlRef = useRef<string | null>(null);

  const selectedProvider = voiceStatus.settings.preferredProvider || 'auto';
  const selectedModel: SpeechifyModelId = voiceStatus.settings.speechifyModel ?? 'simba-3.5';
  const selectedLanguage: SpeechifyLanguageCode = voiceStatus.settings.speechifyLanguage ?? 'bn-BD';

  useEffect(() => {
    let cancelled = false;
    setVoicesLoading(true);
    setVoicesError(null);
    api
      .getAllSpeechifyVoices()
      .then((res) => {
        if (cancelled) return;
        setVoices(res.voices);
        setSelectedVoiceId((prev) => {
          if (prev && res.voices.some((v) => v.id === prev)) return prev;
          const bnFemale = res.voices.find(
            (v) => v.locale.toLowerCase().startsWith('bn') && v.gender === 'female',
          );
          const anyFemale = res.voices.find((v) => v.gender === 'female');
          return (bnFemale ?? anyFemale ?? res.voices[0])?.id ?? '';
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setVoicesError(err instanceof Error ? err.message : 'Unable to load Speechify voices.');
      })
      .finally(() => {
        if (!cancelled) setVoicesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current);
      }
    };
  }, []);

  const groupedVoices = useMemo(() => {
    const male: VoiceOption[] = [];
    const female: VoiceOption[] = [];
    const neutral: VoiceOption[] = [];
    for (const v of voices) {
      if (v.gender === 'male') male.push(v);
      else if (v.gender === 'female') female.push(v);
      else neutral.push(v);
    }
    return { male, female, neutral };
  }, [voices]);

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

  const runTest = async (provider: 'auto' | 'mithi' | 'speechify') => {
    setTestingProvider(provider);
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
        voiceId: selectedVoiceId,
        text: testText.trim(),
      });
      if (res.ok) {
        const nextUrl = URL.createObjectURL(res.audioBlob);
        audioUrlRef.current = nextUrl;
        setAudioUrl(nextUrl);
        setResultMeta({
          ok: true,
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
        providerUsed: provider,
        model: selectedModel,
        voiceId: selectedVoiceId,
        language: selectedLanguage,
        statusCode: 0,
        responseTimeMs: 0,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTestingProvider(null);
    }
  };

  return (
    <div className="p-4 rounded-lg bg-[#0B0F1A] border border-[#1E293B] space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-sm font-semibold text-[#F8FAFC]">Voice Provider Test</h4>
          <p className="text-[11px] text-[#94A3B8]">
            Saved model and language are used directly by production voice generation. All Speechify catalog voices are listed below so you can test any locale and gender manually.
          </p>
        </div>
        {voicesLoading && <span className="text-[11px] text-[#94A3B8]">Loading voices...</span>}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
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
          <span className="text-[#CBD5E1]">Voice ({voices.length} total)</span>
          <select
            value={selectedVoiceId}
            disabled={voicesLoading || voices.length === 0}
            onChange={(e) => setSelectedVoiceId(e.target.value)}
            className="w-full min-h-[40px] px-2.5 bg-[#12161B] border border-[#243047] rounded-lg text-[#F1F5F9]"
          >
            {voices.length === 0 && <option value="">No voices loaded</option>}
            {groupedVoices.male.length > 0 && (
              <optgroup label={`Male (${groupedVoices.male.length})`}>
                {groupedVoices.male.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.display_name} ({v.locale})
                  </option>
                ))}
              </optgroup>
            )}
            {groupedVoices.female.length > 0 && (
              <optgroup label={`Female (${groupedVoices.female.length})`}>
                {groupedVoices.female.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.display_name} ({v.locale})
                  </option>
                ))}
              </optgroup>
            )}
            {groupedVoices.neutral.length > 0 && (
              <optgroup label={`Neutral (${groupedVoices.neutral.length})`}>
                {groupedVoices.neutral.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.display_name} ({v.locale})
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
      </div>

      {voicesError && (
        <div className="p-2.5 rounded-lg bg-[#2B1418] border border-[#7F1D1D] text-xs text-[#FCA5A5]">
          {voicesError}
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
          disabled={testingProvider !== null || !testText.trim()}
          onClick={() => void runTest('speechify')}
          className="px-3 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-xs font-medium text-white cursor-pointer"
        >
          {testingProvider === 'speechify' ? 'Generating voice...' : 'Test Speechify'}
        </button>
        <button
          type="button"
          disabled={testingProvider !== null || !testText.trim()}
          onClick={() => void runTest('mithi')}
          className="px-3 py-2 rounded-lg bg-[#1E293B] hover:bg-[#334155] disabled:opacity-50 text-xs font-medium text-[#F1F5F9] cursor-pointer"
        >
          {testingProvider === 'mithi' ? 'Generating voice...' : 'Test Mithi'}
        </button>
        <button
          type="button"
          disabled={testingProvider !== null || !testText.trim()}
          onClick={() => void runTest('auto')}
          className="px-3 py-2 rounded-lg bg-[#0F766E] hover:bg-[#0D9488] disabled:opacity-50 text-xs font-medium text-white cursor-pointer"
        >
          {testingProvider === 'auto' ? 'Generating voice...' : 'Test Auto Fallback'}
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
    </div>
  );
}
