import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, RefreshCw, Save, Sparkles, Volume2 } from 'lucide-react';
import { api } from '../lib/api';
import type {
  CharacterGender,
  CharacterProfile,
  CharacterRole,
  SpeechifyBanglaVoice,
  SpeechifyUsageStatus,
} from '../types';

const TEST_VOICE_PHRASE = 'আসসালামু আলাইকুম, আমি ঢাকা থেকে বলছি।';

interface CharacterVoiceSectionProps {
  character: CharacterProfile;
  voices: SpeechifyBanglaVoice[];
  voicesLoading: boolean;
  voicesError: string | null;
  usage: SpeechifyUsageStatus | null;
  canEdit: boolean;
  onRetryLoadVoices: () => void;
  onCharacterUpdated: (updated: CharacterProfile) => void;
  onUsageUpdated: (usage: Partial<SpeechifyUsageStatus>) => void;
}

export function CharacterVoiceSection({
  character,
  voices,
  voicesLoading,
  voicesError,
  usage,
  canEdit,
  onRetryLoadVoices,
  onCharacterUpdated,
  onUsageUpdated,
}: CharacterVoiceSectionProps) {
  const [gender, setGender] = useState<CharacterGender | ''>(character.gender ?? '');
  const [role, setRole] = useState<CharacterRole | ''>(character.role ?? '');
  const [voiceId, setVoiceId] = useState<string>(character.speechifyVoiceId ?? '');
  const [speed, setSpeed] = useState<number>(character.speechifySpeed ?? 0.95);
  const [pitch, setPitch] = useState<number>(
    typeof character.speechifyPitch === 'number' ? character.speechifyPitch : 0,
  );
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    setGender(character.gender ?? '');
    setRole(character.role ?? '');
    setVoiceId(character.speechifyVoiceId ?? '');
    setSpeed(typeof character.speechifySpeed === 'number' ? character.speechifySpeed : 0.95);
    setPitch(typeof character.speechifyPitch === 'number' ? character.speechifyPitch : 0);
  }, [
    character.gender,
    character.role,
    character.speechifyVoiceId,
    character.speechifySpeed,
    character.speechifyPitch,
  ]);

  useEffect(() => {
    return () => {
      if (audioUrl) {
        URL.revokeObjectURL(audioUrl);
      }
    };
  }, [audioUrl]);

  const maleVoices = voices.filter((v) => v.gender === 'male');
  const femaleVoices = voices.filter((v) => v.gender === 'female');
  const otherVoices = voices.filter((v) => v.gender !== 'male' && v.gender !== 'female');

  const isDirty =
    (gender || null) !== (character.gender ?? null) ||
    (role || null) !== (character.role ?? null) ||
    (voiceId || null) !== (character.speechifyVoiceId ?? null) ||
    Number(speed.toFixed(2)) !== Number((character.speechifySpeed ?? 0.95).toFixed(2)) ||
    Number(pitch.toFixed(2)) !== Number((character.speechifyPitch ?? 0).toFixed(2));

  const handleSave = async () => {
    setSaving(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await api.updateCharacterVoice(character.id, {
        gender: gender || null,
        role: role || null,
        speechifyVoiceId: voiceId || null,
        speechifySpeed: speed,
        speechifyPitch: pitch,
      });
      onCharacterUpdated(res.character);
      setStatusMsg('Voice casting settings saved (manual override recorded).');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save voice settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleTestVoice = async () => {
    setTesting(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await api.synthesizeCharacterLine({
        text: TEST_VOICE_PHRASE,
        characterId: character.id,
        voiceId: voiceId || undefined,
        speed,
      });
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      const nextUrl = URL.createObjectURL(res.blob);
      setAudioUrl(nextUrl);
      if (res.autoAssigned && res.voiceId) {
        setVoiceId(res.voiceId);
        onCharacterUpdated({
          ...character,
          speechifyVoiceId: res.voiceId,
          speechifySpeed: res.speed,
        });
      }
      onUsageUpdated({
        charactersUsed: res.usageUsed,
        warning: res.usageWarning,
        blocked: res.usageBlocked,
        hardLimit: res.usageLimit,
      });
      setStatusMsg(
        `Played with voice "${res.voiceId}" (${res.language}${res.cached ? ', cached' : ''}).`,
      );
      setTimeout(() => {
        void audioRef.current?.play().catch(() => {
          // Playback may require user click in some browsers; controls remain visible
        });
      }, 30);
    } catch {
      setErrorMsg('Voice generation failed. Please retry.');
    } finally {
      setTesting(false);
    }
  };

  const usageBlocked = Boolean(usage?.blocked);

  return (
    <div className="p-3.5 rounded-lg bg-[#0B0F1A] border border-[#1E293B] space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Volume2 className="w-4 h-4 text-[#60A5FA]" />
          <span className="font-semibold text-[#F1F5F9]">Bangla Voice (Speechify)</span>
          {character.speechifyVoiceId && (
            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#172554] text-[#93C5FD]">
              {character.speechifyVoiceId}
            </span>
          )}
        </div>
        <span className="text-[11px] text-[#64748B]">
          Default: 0.95x · Native {character.voiceLanguage ?? 'bn-BD'} / simba-3.5
        </span>
      </div>

      {character.voiceCasting && (
        <div className="px-3 py-2 rounded border border-[#1E3A5F] bg-[#0F1B2E] text-[11px] text-[#CBD5E1] flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 font-medium text-[#93C5FD]">
              <Sparkles className="w-3 h-3" />
              {character.voiceCasting.manualOverride ? 'Manual override' : 'Auto-cast'}
            </span>
            <span className="text-[#94A3B8]">
              Role: <strong className="text-[#E2E8F0]">{character.voiceCasting.role}</strong>
            </span>
            <span className="text-[#94A3B8]">
              Emotion:{' '}
              <strong className="text-[#E2E8F0]">
                {character.voiceCasting.topicEmotion.replace('_', ' ')}
              </strong>
            </span>
            <span className="text-[#94A3B8]">
              Lang: <strong className="text-[#E2E8F0]">{character.voiceCasting.language}</strong>
            </span>
            <span className="font-mono text-[#E2E8F0]">
              {character.voiceCasting.speed.toFixed(2)}x · pitch{' '}
              {character.voiceCasting.pitch >= 0 ? '+' : ''}
              {character.voiceCasting.pitch.toFixed(1)}st
            </span>
          </div>
          {character.voiceCasting.reason && (
            <span className="text-[#94A3B8] truncate max-w-full">
              {character.voiceCasting.reason}
            </span>
          )}
        </div>
      )}

      {voicesError && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded border border-[#5C2328] bg-[#231416] text-[#FCA5A5]">
          <span>Could not load Speechify Bangla voices: {voicesError}</span>
          <button
            type="button"
            onClick={onRetryLoadVoices}
            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#3B181C] hover:bg-[#4F2126] text-[11px] text-[#FECACA] cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            Retry
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
        <label className="block space-y-1">
          <span className="text-[#94A3B8]">Character Role</span>
          <select
            disabled={!canEdit}
            value={role}
            onChange={(e) => setRole(e.target.value as CharacterRole | '')}
            className="w-full px-2.5 py-1.5 rounded bg-[#12161B] border border-[#243047] text-[#F1F5F9] text-xs disabled:opacity-50"
          >
            <option value="">Unset</option>
            <option value="hero">Hero</option>
            <option value="villain">Villain</option>
            <option value="mother">Mother</option>
            <option value="child">Child</option>
            <option value="narrator">Narrator</option>
          </select>
        </label>

        <label className="block space-y-1">
          <span className="text-[#94A3B8]">Character Type / Auto Voice</span>
          <select
            disabled={!canEdit}
            value={gender}
            onChange={(e) => setGender(e.target.value as CharacterGender | '')}
            className="w-full px-2.5 py-1.5 rounded bg-[#12161B] border border-[#243047] text-[#F1F5F9] text-xs disabled:opacity-50"
          >
            <option value="">Auto-detect (from traits)</option>
            <option value="boy">Boy / Male</option>
            <option value="girl">Girl / Female</option>
            <option value="male">Adult Male</option>
            <option value="female">Adult Female</option>
          </select>
        </label>

        <label className="block space-y-1">
          <span className="text-[#94A3B8]">Bangla Voice (Grouped Male / Female)</span>
          <select
            disabled={!canEdit || voicesLoading}
            value={voiceId}
            onChange={(e) => setVoiceId(e.target.value)}
            className="w-full px-2.5 py-1.5 rounded bg-[#12161B] border border-[#243047] text-[#F1F5F9] text-xs disabled:opacity-50"
          >
            <option value="">
              {voicesLoading ? 'Loading Bangla voices...' : 'Auto-assign native Bangla voice'}
            </option>
            {maleVoices.length > 0 && (
              <optgroup label="Male">
                {maleVoices.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.display_name} ({v.locale})
                  </option>
                ))}
              </optgroup>
            )}
            {femaleVoices.length > 0 ? (
              <optgroup label="Female">
                {femaleVoices.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.display_name} ({v.locale})
                  </option>
                ))}
              </optgroup>
            ) : (
              <optgroup label="Female (Tested Fallbacks)">
                <option value="aaliya">aaliya (tested fallback)</option>
                <option value="aadhya">aadhya (tested fallback)</option>
                <option value="abirami">abirami (tested fallback)</option>
                <option value="aesha">aesha (tested fallback)</option>
                <option value="aishwarya">aishwarya (tested fallback)</option>
              </optgroup>
            )}
            {otherVoices.length > 0 && (
              <optgroup label="Other">
                {otherVoices.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.display_name} ({v.locale})
                  </option>
                ))}
              </optgroup>
            )}
            {voiceId && !voices.some((v) => v.id === voiceId) && (
              <option value={voiceId}>{voiceId} (saved)</option>
            )}
          </select>
        </label>

        <label className="block space-y-1">
          <div className="flex items-center justify-between text-[#94A3B8]">
            <span>Speed</span>
            <span className="font-mono text-[#E2E8F0]">{speed.toFixed(2)}x</span>
          </div>
          <input
            type="range"
            min={0.8}
            max={1.1}
            step={0.01}
            disabled={!canEdit}
            value={speed}
            onChange={(e) => setSpeed(Number(e.target.value))}
            className="w-full accent-[#3B82F6] cursor-pointer disabled:opacity-50"
          />
          <div className="flex justify-between text-[10px] text-[#64748B] font-mono">
            <span>0.80</span>
            <span>0.95</span>
            <span>1.10</span>
          </div>
        </label>

        <label className="block space-y-1">
          <div className="flex items-center justify-between text-[#94A3B8]">
            <span>Pitch</span>
            <span className="font-mono text-[#E2E8F0]">
              {pitch >= 0 ? '+' : ''}
              {pitch.toFixed(1)} st
            </span>
          </div>
          <input
            type="range"
            min={-4}
            max={4}
            step={0.1}
            disabled={!canEdit}
            value={pitch}
            onChange={(e) => setPitch(Number(e.target.value))}
            className="w-full accent-[#3B82F6] cursor-pointer disabled:opacity-50"
          />
          <div className="flex justify-between text-[10px] text-[#64748B] font-mono">
            <span>-4</span>
            <span>0</span>
            <span>+4</span>
          </div>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-1">
        {canEdit && (
          <button
            type="button"
            disabled={saving || !isDirty}
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 text-white font-medium cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving...' : 'Save Voice'}
          </button>
        )}
        <button
          type="button"
          disabled={testing || usageBlocked}
          onClick={() => void handleTestVoice()}
          title={`Speaks: "${TEST_VOICE_PHRASE}"`}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#142038] hover:bg-[#1D2E4F] border border-[#2A3F66] disabled:opacity-45 text-[#E2E8F0] font-medium cursor-pointer"
        >
          <Volume2 className="w-3.5 h-3.5 text-[#60A5FA]" />
          {testing ? 'Generating voice...' : 'Test Voice'}
        </button>
        <span className="text-[11px] text-[#64748B]">
          Test phrase: &ldquo;{TEST_VOICE_PHRASE}&rdquo;
        </span>
      </div>

      {audioUrl && (
        <audio ref={audioRef} controls src={audioUrl} className="w-full h-8 mt-1" />
      )}

      {statusMsg && !errorMsg && (
        <div className="text-[11px] text-[#86EFAC]">{statusMsg}</div>
      )}

      {errorMsg && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded border border-[#5C2328] bg-[#231416] text-[#FCA5A5]">
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            {errorMsg}
          </span>
          <button
            type="button"
            disabled={testing || usageBlocked}
            onClick={() => void handleTestVoice()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#3B181C] hover:bg-[#4F2126] text-[11px] text-[#FECACA] cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            Retry
          </button>
        </div>
      )}
    </div>
  );
}
