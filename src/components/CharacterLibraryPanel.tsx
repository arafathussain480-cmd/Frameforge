import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { AlertTriangle, CheckCircle2, ImagePlus, Lock, RefreshCw, Sparkles, Trash2, Upload, Users } from 'lucide-react';
import { api, type AuthUser } from '../lib/api';
import type {
  CharacterGender,
  CharacterProfile,
  CharacterRole,
  FluxProviderConfigStatus,
  ImageUsageSummary,
  SpeechifyBanglaVoice,
  SpeechifyUsageStatus,
} from '../types';
import { CartoonRigPackDrawer } from './CartoonRigPackDrawer';
import { CharacterVoiceSection } from './CharacterVoiceSection';
import { StatusText } from './StatusText';

interface CharacterLibraryPanelProps {
  currentUser: AuthUser;
}

const VOICE_OPTIONS: Array<CharacterProfile['voiceId']> = [
  'Kore',
  'Puck',
  'Charon',
  'Zephyr',
  'Fenrir',
];

export function CharacterLibraryPanel({ currentUser }: CharacterLibraryPanelProps) {
  const canEdit = currentUser.role === 'admin' || currentUser.role === 'operator';
  const [characters, setCharacters] = useState<CharacterProfile[]>([]);
  const [fluxConfig, setFluxConfig] = useState<FluxProviderConfigStatus | null>(null);
  const [quota, setQuota] = useState<ImageUsageSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'error' | 'success'; message: string } | null>(null);

  // Create form state
  const [name, setName] = useState('');
  const [styleMode, setStyleMode] = useState<'realistic_cinematic' | '2d_cartoon'>('realistic_cinematic');
  const [voiceId, setVoiceId] = useState<CharacterProfile['voiceId']>('Kore');
  const [gender, setGender] = useState<CharacterGender | ''>('');
  const [role, setRole] = useState<CharacterRole | ''>('');
  const [storyTopic, setStoryTopic] = useState('');
  const [voiceLanguage, setVoiceLanguage] = useState('bn-BD');
  const [autoCast, setAutoCast] = useState(true);
  const [speechifyVoiceId, setSpeechifyVoiceId] = useState<string>('');
  const [speechifySpeed, setSpeechifySpeed] = useState<number>(0.95);
  const [speedManuallyEdited, setSpeedManuallyEdited] = useState(false);
  const [banglaVoices, setBanglaVoices] = useState<SpeechifyBanglaVoice[]>([]);
  const [banglaVoicesLoading, setBanglaVoicesLoading] = useState<boolean>(false);
  const [banglaVoicesError, setBanglaVoicesError] = useState<string | null>(null);
  const [speechifyUsage, setSpeechifyUsage] = useState<SpeechifyUsageStatus | null>(null);
  const [canonicalAppearance, setCanonicalAppearance] = useState('');
  const [ageAppearance, setAgeAppearance] = useState('');
  const [facialStructure, setFacialStructure] = useState('');
  const [hairstyle, setHairstyle] = useState('');
  const [eyeDescription, setEyeDescription] = useState('');
  const [fixedClothing, setFixedClothing] = useState('');
  const [accessories, setAccessories] = useState('');
  const [creating, setCreating] = useState(false);

  const [readiness, setReadiness] = useState<Awaited<ReturnType<typeof api.getCartoonReadiness>> | null>(null);
  const [propKind, setPropKind] = useState('chair');
  const [propTintHex, setPropTintHex] = useState('');
  const [propOriginTool, setPropOriginTool] = useState('');
  const [propLicenseNote, setPropLicenseNote] = useState('Verified rights confirmed for FrameForge $0 production.');
  const [propLicenseConfirmed, setPropLicenseConfirmed] = useState(false);
  const [propUploading, setPropUploading] = useState(false);

  const loadBanglaVoices = async () => {
    setBanglaVoicesLoading(true);
    setBanglaVoicesError(null);
    try {
      const res = await api.listBanglaVoices();
      setBanglaVoices(res.voices);
      setSpeechifyUsage(res.usage);
    } catch (err) {
      setBanglaVoicesError(
        err instanceof Error ? err.message : 'Unable to fetch Bangla voices from Speechify.',
      );
      try {
        const usageRes = await api.getSpeechifyUsage();
        setSpeechifyUsage(usageRes.usage);
      } catch {
        // Ignore secondary usage fetch error
      }
    } finally {
      setBanglaVoicesLoading(false);
    }
  };

  const load = async () => {
    setLoading(true);
    try {
      const [charRes, imgRes, readinessRes] = await Promise.all([
        api.listCharacters(),
        api.getImageStatus(),
        api.getCartoonReadiness().catch(() => null),
      ]);
      setCharacters(charRes.characters);
      setFluxConfig(imgRes.config);
      setQuota(imgRes.quota);
      setReadiness(readinessRes);
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Failed to load character library.',
      });
    } finally {
      setLoading(false);
    }
  };

  const handlePropUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.type !== 'image/png') {
      setFeedback({ tone: 'error', message: 'Props must be transparent PNG images.' });
      return;
    }
    if (!propLicenseConfirmed) {
      setFeedback({ tone: 'error', message: 'Confirm prop usage rights before importing.' });
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setFeedback({ tone: 'error', message: 'Prop PNG must be 10 MB or smaller.' });
      return;
    }
    setPropUploading(true);
    setFeedback(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Failed to read prop PNG file.'));
        reader.readAsDataURL(file);
      });
      const res = await api.importCartoonProp({
        kind: propKind,
        tintHex: propTintHex.trim() || undefined,
        imageBase64: dataUrl,
        originType: 'manual_artist_png',
        originTool: propOriginTool.trim() || 'manual-upload',
        licenseNote: propLicenseNote.trim(),
        licenseConfirmed: true,
        costUsd: 0,
      });
      setFeedback({
        tone: 'success',
        message: `Imported verified transparent prop "${res.prop.propKind}" (${res.prop.width}×${res.prop.height}, sha256 ${res.prop.sha256.slice(0, 12)}...).`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Prop import failed.',
      });
    } finally {
      setPropUploading(false);
    }
  };

  useEffect(() => {
    void load();
    void loadBanglaVoices();
  }, []);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    setFeedback(null);
    try {
      const res = await api.createCharacter({
        name: name.trim(),
        styleMode,
        voiceId,
        gender: gender || null,
        role: role || null,
        storyTopic: storyTopic.trim() || null,
        language: voiceLanguage,
        autoCast,
        ...(speechifyVoiceId ? { speechifyVoiceId } : {}),
        ...(!autoCast || speedManuallyEdited ? { speechifySpeed } : {}),
        immutableTraits: {
          canonicalAppearance: canonicalAppearance.trim(),
          ageAppearance: ageAppearance.trim(),
          facialStructure: facialStructure.trim(),
          hairstyle: hairstyle.trim(),
          eyeDescription: eyeDescription.trim(),
          fixedClothing: fixedClothing.trim(),
          accessories: accessories.trim(),
          visualFeatures: '',
        },
      });
      setCharacters((prev) => [res.character, ...prev]);
      setName('');
      setGender('');
      setRole('');
      setStoryTopic('');
      setVoiceLanguage('bn-BD');
      setAutoCast(true);
      setSpeechifyVoiceId('');
      setSpeechifySpeed(0.95);
      setSpeedManuallyEdited(false);
      setCanonicalAppearance('');
      setAgeAppearance('');
      setFacialStructure('');
      setHairstyle('');
      setEyeDescription('');
      setFixedClothing('');
      setAccessories('');
      const castingSummary = res.character.voiceCasting
        ? ` Auto-cast: ${res.character.voiceCasting.role}, ${res.character.voiceCasting.topicEmotion.replace('_', ' ')}, ${res.character.voiceCasting.speed.toFixed(2)}x, pitch ${res.character.voiceCasting.pitch >= 0 ? '+' : ''}${res.character.voiceCasting.pitch.toFixed(1)}st${res.character.speechifyVoiceId ? ` (${res.character.speechifyVoiceId})` : ''}.`
        : '';
      setFeedback({
        tone: 'success',
        message: `Created character profile "${res.character.name}".${castingSummary}`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Failed to create character.',
      });
    } finally {
      setCreating(false);
    }
  };

  const handleFileUpload = async (characterId: string, e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setFeedback({ tone: 'error', message: 'Only PNG, JPEG, and WebP reference images are allowed.' });
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setFeedback({ tone: 'error', message: 'Reference image must be 5 MB or smaller.' });
      return;
    }

    setBusyId(characterId);
    setFeedback(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Failed to read selected file.'));
        reader.readAsDataURL(file);
      });
      const res = await api.addCharacterReference(characterId, {
        source: 'upload',
        label: file.name.slice(0, 60),
        imageBase64: dataUrl,
        contentType: file.type,
        setPrimary: true,
      });
      setCharacters((prev) => prev.map((c) => (c.id === res.character.id ? res.character : c)));
      setFeedback({
        tone: 'success',
        message: res.deduplicated
          ? 'Identical reference image already existed (deduplicated).'
          : 'Reference image uploaded to Cloudinary and pending approval.',
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Reference upload failed.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleGenerateRef = async (characterId: string) => {
    setBusyId(characterId);
    setFeedback(null);
    try {
      const res = await api.addCharacterReference(characterId, {
        source: 'flux_generated',
        label: 'FLUX Canonical Portrait',
        setPrimary: true,
      });
      setCharacters((prev) => prev.map((c) => (c.id === res.character.id ? res.character : c)));
      setFeedback({
        tone: 'success',
        message: 'FLUX reference sheet generated and persisted to Cloudinary.',
      });
      await load();
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'FLUX reference generation failed.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleApprove = async (characterId: string, refId: string) => {
    setBusyId(refId);
    setFeedback(null);
    try {
      const res = await api.approveCharacterReference(characterId, refId, true);
      setCharacters((prev) => prev.map((c) => (c.id === res.character.id ? res.character : c)));
      setFeedback({ tone: 'success', message: 'Reference approved as primary identity anchor.' });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Approval failed.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (characterId: string, refId: string) => {
    setBusyId(refId);
    setFeedback(null);
    try {
      await api.deleteCharacterReference(characterId, refId);
      await load();
      setFeedback({ tone: 'success', message: 'Reference removed.' });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Reference could not be deleted.',
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="pb-5 border-b border-[#202630] flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl lg:text-2xl font-semibold tracking-tight text-[#F8FAFC] flex items-center gap-2.5">
            <Users className="w-5 h-5 text-[#3B82F6]" />
            Character Reference Library
          </h2>
          <p className="mt-1 text-sm text-[#94A3B8]">
            Manage reusable immutable character traits and Cloudinary-persisted reference images used by FLUX 2 Klein 4B across scenes (up to 4 references per generation).
          </p>
        </div>
        <div className="flex flex-col items-end gap-1 text-xs">
          <StatusText
            label={fluxConfig?.configured ? `FLUX ready (${fluxConfig.mode})` : 'FLUX not configured'}
            tone={fluxConfig?.configured ? 'success' : 'warning'}
          />
          <span className="text-[#64748B]">
            Quota: {quota?.settings.budgetVerified ? `${quota.dailyUsed}/${quota.settings.dailyRequestLimit} today` : 'Unverified (fail-closed)'}
          </span>
        </div>
      </div>

      {feedback && (
        <div
          className={`px-4 py-3 rounded-lg border text-sm ${
            feedback.tone === 'error'
              ? 'bg-[#231416] border-[#5C2328] text-[#FCA5A5]'
              : 'bg-[#102017] border-[#1F4A31] text-[#86EFAC]'
          }`}
        >
          {feedback.message}
        </div>
      )}

      {speechifyUsage && (
        <div
          className={`px-4 py-3 rounded-lg border text-xs flex flex-wrap items-center justify-between gap-2 ${
            speechifyUsage.blocked
              ? 'bg-[#231416] border-[#7F1D1D] text-[#FCA5A5]'
              : speechifyUsage.warning
                ? 'bg-[#271C0B] border-[#92400E] text-[#FCD34D]'
                : 'bg-[#12161B] border-[#202630] text-[#CBD5E1]'
          }`}
        >
          <div className="flex items-center gap-2">
            {(speechifyUsage.warning || speechifyUsage.blocked) && (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>
              <strong>Speechify Bangla Usage ({speechifyUsage.monthUtc}):</strong>{' '}
              {speechifyUsage.charactersUsed.toLocaleString()} / {speechifyUsage.hardLimit.toLocaleString()} characters
              {' · '}Cache hits: {speechifyUsage.cacheHitCount.toLocaleString()}
              {speechifyUsage.blocked
                ? ' — Monthly limit reached (330,000 chars). Synthesis is blocked.'
                : speechifyUsage.warning
                  ? ' — Warning: passed 300,000 characters this month.'
                  : ''}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void loadBanglaVoices()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#1E2530] hover:bg-[#273140] text-[11px] text-[#E2E8F0] cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            Refresh Voices
          </button>
        </div>
      )}

      {readiness && (
        <div className="p-4 bg-[#12161B] border border-[#202630] rounded-lg grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div>
            <div className="text-[#64748B]">Workers AI Free Budget (Shared)</div>
            <div className="mt-0.5 font-semibold text-[#F8FAFC]">
              {readiness.neuronBudget.remainingNeurons.toLocaleString()} / {readiness.neuronBudget.effectiveDailyLimitNeurons.toLocaleString()} Neurons remaining
            </div>
            <div className="text-[11px] text-[#94A3B8] mt-0.5">
              Reported: {readiness.neuronBudget.reportedNeuronsUsed} · Est.: {readiness.neuronBudget.estimatedUnreportedNeurons}
            </div>
          </div>
          <div>
            <div className="text-[#64748B]">2D Cartoon Providers ($0 Policy)</div>
            <div className="mt-0.5 font-medium text-[#E2E8F0]">
              CF Leonardo (opaque bg): {readiness.providers.cloudflareLeonardo.eligibleForOpaqueEnvironments ? 'Ready' : 'Not configured'}
            </div>
            <div className="text-[11px] text-[#94A3B8] mt-0.5">
              Rig default: {readiness.defaultRigVersion} · FLUX/Gemini: blocked
            </div>
          </div>
          <div>
            <div className="text-[#64748B]">Linux Render Binaries</div>
            <div className="mt-0.5 flex flex-wrap gap-2 text-[11px]">
              <span className={readiness.tools.ffmpeg ? 'text-[#86EFAC]' : 'text-[#FCA5A5]'}>
                ffmpeg: {readiness.tools.ffmpeg ? 'yes' : 'missing'}
              </span>
              <span className={readiness.tools.ffprobe ? 'text-[#86EFAC]' : 'text-[#FCA5A5]'}>
                ffprobe: {readiness.tools.ffprobe ? 'yes' : 'missing'}
              </span>
              <span className={readiness.tools.synfig ? 'text-[#86EFAC]' : 'text-[#FCA5A5]'}>
                synfig: {readiness.tools.synfig ? 'yes' : 'missing'}
              </span>
              <span className={readiness.tools.rsvgConvert ? 'text-[#86EFAC]' : 'text-[#FCA5A5]'}>
                rsvg-convert: {readiness.tools.rsvgConvert ? 'yes' : 'missing'}
              </span>
            </div>
          </div>
        </div>
      )}

      {canEdit && (
        <form
          onSubmit={handleCreate}
          className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-4"
        >
          <div className="flex items-center justify-between border-b border-[#202630] pb-3">
            <h3 className="text-sm font-semibold text-[#F8FAFC]">New reusable character</h3>
            <span className="text-[11px] text-[#64748B]">Immutable identity traits anchor scene prompts</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <label className="block space-y-1 text-xs">
              <span className="text-[#CBD5E1]">Name</span>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Maya Lin"
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F1A] border border-[#243047] text-[#F1F5F9] text-sm"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="text-[#CBD5E1]">Style Mode</span>
              <select
                value={styleMode}
                onChange={(e) => setStyleMode(e.target.value as 'realistic_cinematic' | '2d_cartoon')}
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F1A] border border-[#243047] text-[#F1F5F9] text-sm"
              >
                <option value="realistic_cinematic">Realistic Cinematic</option>
                <option value="2d_cartoon">2D Cartoon</option>
              </select>
            </label>
            <label className="block space-y-1 text-xs">
              <span className="text-[#CBD5E1]">Legacy Fallback Voice</span>
              <select
                value={voiceId}
                onChange={(e) => setVoiceId(e.target.value as CharacterProfile['voiceId'])}
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F1A] border border-[#243047] text-[#F1F5F9] text-sm"
              >
                {VOICE_OPTIONS.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="p-3 rounded-lg bg-[#0B0F1A] border border-[#1E293B] space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#1E293B]">
              <label className="inline-flex items-center gap-2 text-[#E2E8F0] font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoCast}
                  onChange={(e) => {
                    setAutoCast(e.target.checked);
                    if (e.target.checked) {
                      setSpeedManuallyEdited(false);
                    }
                  }}
                  className="accent-[#3B82F6]"
                />
                Auto-cast voice from story topic, language, gender, age &amp; role
              </label>
              <span className="text-[11px] text-[#64748B] font-mono">
                sad: 0.90x · funny: 1.00x · islamic calm: 0.92x · horror: 0.88x
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <label className="block space-y-1 md:col-span-2">
                <span className="text-[#CBD5E1]">Story Topic / Mood</span>
                <input
                  value={storyTopic}
                  onChange={(e) => setStoryTopic(e.target.value)}
                  placeholder="e.g., Islamic calm moral story, funny village comedy, horror ghost tale, sad farewell"
                  className="w-full px-2.5 py-2 rounded-lg bg-[#12161B] border border-[#243047] text-[#F1F5F9]"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[#CBD5E1]">Voice Language</span>
                <select
                  value={voiceLanguage}
                  onChange={(e) => setVoiceLanguage(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg bg-[#12161B] border border-[#243047] text-[#F1F5F9]"
                >
                  <option value="bn-BD">Bangla (bn-BD)</option>
                  <option value="en-US">English (en-US)</option>
                </select>
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <label className="block space-y-1">
                <span className="text-[#CBD5E1]">Character Role</span>
                <select
                  value={role}
                  onChange={(e) => setRole(e.target.value as CharacterRole | '')}
                  className="w-full px-2.5 py-2 rounded-lg bg-[#12161B] border border-[#243047] text-[#F1F5F9]"
                >
                  <option value="">Auto-detect role</option>
                  <option value="hero">Hero</option>
                  <option value="villain">Villain</option>
                  <option value="mother">Mother</option>
                  <option value="child">Child</option>
                  <option value="narrator">Narrator</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-[#CBD5E1]">Gender / Type</span>
                <select
                  value={gender}
                  onChange={(e) => setGender(e.target.value as CharacterGender | '')}
                  className="w-full px-2.5 py-2 rounded-lg bg-[#12161B] border border-[#243047] text-[#F1F5F9]"
                >
                  <option value="">Auto-detect</option>
                  <option value="boy">Boy / Male</option>
                  <option value="girl">Girl / Female</option>
                  <option value="male">Adult Male</option>
                  <option value="female">Adult Female</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-[#CBD5E1]">Speechify Voice (Optional)</span>
                <select
                  value={speechifyVoiceId}
                  onChange={(e) => setSpeechifyVoiceId(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg bg-[#12161B] border border-[#243047] text-[#F1F5F9]"
                >
                  <option value="">Auto-assign native voice</option>
                  {banglaVoices.some((v) => v.gender === 'male') && (
                    <optgroup label="Male">
                      {banglaVoices
                        .filter((v) => v.gender === 'male')
                        .map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.display_name} ({v.locale})
                          </option>
                        ))}
                    </optgroup>
                  )}
                  {banglaVoices.some((v) => v.gender === 'female') ? (
                    <optgroup label="Female">
                      {banglaVoices
                        .filter((v) => v.gender === 'female')
                        .map((v) => (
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
                </select>
              </label>
              <label className="block space-y-1">
                <div className="flex justify-between text-[#CBD5E1]">
                  <span>Voice Speed</span>
                  <span className="font-mono text-[#93C5FD]">
                    {autoCast && !speedManuallyEdited ? 'Auto' : `${speechifySpeed.toFixed(2)}x`}
                  </span>
                </div>
                <input
                  type="range"
                  min={0.8}
                  max={1.1}
                  step={0.01}
                  value={speechifySpeed}
                  onChange={(e) => {
                    setSpeechifySpeed(Number(e.target.value));
                    setSpeedManuallyEdited(true);
                  }}
                  className="w-full accent-[#3B82F6] mt-2 cursor-pointer"
                />
              </label>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            <label className="block space-y-1 text-xs md:col-span-2 lg:col-span-3">
              <span className="text-[#CBD5E1]">Canonical Appearance Summary</span>
              <input
                value={canonicalAppearance}
                onChange={(e) => setCanonicalAppearance(e.target.value)}
                placeholder="Concise fixed physical description shared across all episodes"
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F1A] border border-[#243047] text-[#F1F5F9] text-sm"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="text-[#CBD5E1]">Age Appearance</span>
              <input
                value={ageAppearance}
                onChange={(e) => setAgeAppearance(e.target.value)}
                placeholder="Late 20s"
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F1A] border border-[#243047] text-[#F1F5F9] text-sm"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="text-[#CBD5E1]">Facial Structure</span>
              <input
                value={facialStructure}
                onChange={(e) => setFacialStructure(e.target.value)}
                placeholder="Oval face, sharp jawline"
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F1A] border border-[#243047] text-[#F1F5F9] text-sm"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="text-[#CBD5E1]">Hairstyle</span>
              <input
                value={hairstyle}
                onChange={(e) => setHairstyle(e.target.value)}
                placeholder="Shoulder-length dark wavy hair"
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F1A] border border-[#243047] text-[#F1F5F9] text-sm"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="text-[#CBD5E1]">Eye Description</span>
              <input
                value={eyeDescription}
                onChange={(e) => setEyeDescription(e.target.value)}
                placeholder="Dark brown eyes"
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F1A] border border-[#243047] text-[#F1F5F9] text-sm"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="text-[#CBD5E1]">Fixed Clothing</span>
              <input
                value={fixedClothing}
                onChange={(e) => setFixedClothing(e.target.value)}
                placeholder="Charcoal wool coat over cream knit"
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F1A] border border-[#243047] text-[#F1F5F9] text-sm"
              />
            </label>
            <label className="block space-y-1 text-xs">
              <span className="text-[#CBD5E1]">Accessories</span>
              <input
                value={accessories}
                onChange={(e) => setAccessories(e.target.value)}
                placeholder="Thin silver watch"
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F1A] border border-[#243047] text-[#F1F5F9] text-sm"
              />
            </label>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={creating || !name.trim()}
              className="px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-sm font-medium text-white cursor-pointer"
            >
              {creating ? 'Saving...' : 'Create Character'}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="text-sm text-[#94A3B8]">Loading character profiles...</div>
      ) : characters.length === 0 ? (
        <div className="p-6 bg-[#12161B] border border-[#202630] rounded-lg text-sm text-[#94A3B8]">
          No reusable character profiles created yet. Create a profile above to attach approved Cloudinary reference images for cinematic identity continuity.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {characters.map((char) => (
            <section
              key={char.id}
              className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#202630] pb-3">
                <div>
                  <h3 className="text-base font-semibold text-[#F8FAFC]">{char.name}</h3>
                  <div className="text-xs text-[#64748B] mt-0.5 font-mono">
                    {char.id} · {char.styleMode} · voice: {char.voiceId}
                  </div>
                </div>
                {canEdit && (
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#141E33] hover:bg-[#1B2945] border border-[#253658] text-xs font-medium text-[#E2E8F0] cursor-pointer">
                      <ImagePlus className="w-3.5 h-3.5 text-[#60A5FA]" />
                      Upload Reference
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="hidden"
                        disabled={busyId === char.id}
                        onChange={(e) => void handleFileUpload(char.id, e)}
                      />
                    </label>
                    <button
                      type="button"
                      disabled={busyId === char.id || !fluxConfig?.configured || !quota?.settings.budgetVerified}
                      onClick={() => void handleGenerateRef(char.id)}
                      title={
                        !fluxConfig?.configured
                          ? 'Configure Cloudflare FLUX first'
                          : !quota?.settings.budgetVerified
                            ? 'Verify image budget in Settings first'
                            : 'Generate canonical reference portrait with FLUX'
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1F2937] hover:bg-[#2B374A] disabled:opacity-45 border border-[#334155] text-xs font-medium text-[#E2E8F0] cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-[#F59E0B]" />
                      {busyId === char.id ? 'Working...' : 'Generate via FLUX'}
                    </button>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-2 text-xs text-[#CBD5E1]">
                {char.immutableTraits.ageAppearance && (
                  <div><span className="text-[#64748B]">Age:</span> {char.immutableTraits.ageAppearance}</div>
                )}
                {char.immutableTraits.hairstyle && (
                  <div><span className="text-[#64748B]">Hair:</span> {char.immutableTraits.hairstyle}</div>
                )}
                {char.immutableTraits.fixedClothing && (
                  <div><span className="text-[#64748B]">Wardrobe:</span> {char.immutableTraits.fixedClothing}</div>
                )}
                {char.immutableTraits.facialStructure && (
                  <div><span className="text-[#64748B]">Face:</span> {char.immutableTraits.facialStructure}</div>
                )}
              </div>

              {char.references.length === 0 ? (
                <p className="text-xs text-[#64748B]">
                  No reference images attached yet. Upload a clear PNG/JPEG/WebP portrait or generate one via FLUX.
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {char.references.map((ref) => {
                    const locked = ref.usedInRunIds.length > 0;
                    return (
                      <div
                        key={ref.id}
                        className="rounded-lg bg-[#0B0F1A] border border-[#1E293B] overflow-hidden flex flex-col"
                      >
                        <div className="aspect-square bg-[#070A12] overflow-hidden">
                          <img
                            src={ref.secureUrl}
                            alt={`${char.name} - ${ref.label}`}
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <div className="p-2.5 space-y-2 text-xs flex-1 flex flex-col justify-between">
                          <div>
                            <div className="font-medium text-[#F1F5F9] truncate">{ref.label}</div>
                            <div className="text-[11px] text-[#64748B] font-mono">
                              {ref.width}x{ref.height} · {ref.source}
                            </div>
                            <div className="mt-1 flex items-center justify-between gap-2">
                              <StatusText
                                label={
                                  ref.status === 'approved'
                                    ? ref.isPrimary
                                      ? 'Primary'
                                      : 'Approved'
                                    : ref.status
                                }
                                tone={ref.status === 'approved' ? 'success' : 'warning'}
                              />
                              {locked && (
                                <span
                                  className="inline-flex items-center gap-1 text-[10px] text-[#93C5FD]"
                                  title={`Used in ${ref.usedInRunIds.length} run(s)`}
                                >
                                  <Lock className="w-3 h-3" />
                                  {ref.usedInRunIds.length} run(s)
                                </span>
                              )}
                            </div>
                          </div>

                          {canEdit && (
                            <div className="flex items-center gap-2 pt-2 border-t border-[#1E293B]">
                              {ref.status !== 'approved' || !ref.isPrimary ? (
                                <button
                                  type="button"
                                  disabled={busyId === ref.id}
                                  onClick={() => void handleApprove(char.id, ref.id)}
                                  className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded bg-[#102017] hover:bg-[#163022] border border-[#1F4A31] text-[11px] text-[#86EFAC] cursor-pointer"
                                >
                                  <CheckCircle2 className="w-3 h-3" />
                                  Approve
                                </button>
                              ) : (
                                <span className="flex-1 text-[11px] text-[#64748B]">Active anchor</span>
                              )}
                              <button
                                type="button"
                                disabled={busyId === ref.id || locked}
                                title={locked ? 'Protected: referenced by existing episode(s)' : 'Delete reference'}
                                onClick={() => void handleDelete(char.id, ref.id)}
                                className="p-1.5 rounded bg-[#1E1416] hover:bg-[#2F1A1D] disabled:opacity-35 border border-[#452126] text-[#FCA5A5] cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <CharacterVoiceSection
                character={char}
                voices={banglaVoices}
                voicesLoading={banglaVoicesLoading}
                voicesError={banglaVoicesError}
                usage={speechifyUsage}
                canEdit={canEdit}
                onRetryLoadVoices={() => void loadBanglaVoices()}
                onCharacterUpdated={(updated) =>
                  setCharacters((prev) => prev.map((c) => (c.id === updated.id ? updated : c)))
                }
                onUsageUpdated={(partial) =>
                  setSpeechifyUsage((prev) =>
                    prev
                      ? { ...prev, ...partial }
                      : {
                          monthUtc: new Date().toISOString().slice(0, 7),
                          charactersUsed: partial.charactersUsed ?? 0,
                          warnThreshold: 300_000,
                          hardLimit: partial.hardLimit ?? 330_000,
                          remainingChars: Math.max(0, (partial.hardLimit ?? 330_000) - (partial.charactersUsed ?? 0)),
                          warning: Boolean(partial.warning),
                          blocked: Boolean(partial.blocked),
                          requestCount: 0,
                          cacheHitCount: 0,
                        },
                  )
                }
              />

              {char.styleMode === '2d_cartoon' && (
                <CartoonRigPackDrawer
                  characterId={char.id}
                  characterName={char.name}
                  canEdit={canEdit}
                />
              )}
            </section>
          ))}
        </div>
      )}

      {canEdit && readiness && readiness.supportedPropKinds.length > 0 && (
        <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-3 text-xs">
          <div className="border-b border-[#202630] pb-2.5 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#F8FAFC]">Import Transparent 2D Prop (Strict $0)</h3>
            <span className="text-[11px] text-[#64748B]">Validates PNG alpha &amp; SHA-256 provenance</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Prop kind</span>
              <select
                value={propKind}
                onChange={(e) => setPropKind(e.target.value)}
                className="w-full px-2.5 py-2 rounded bg-[#0B0F1A] border border-[#253145] text-[#F8FAFC]"
              >
                {readiness.supportedPropKinds.map((kind) => (
                  <option key={kind} value={kind}>{kind}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Tint hex (optional)</span>
              <input
                value={propTintHex}
                onChange={(e) => setPropTintHex(e.target.value)}
                placeholder="#A66F48"
                className="w-full px-2.5 py-2 rounded bg-[#0B0F1A] border border-[#253145] text-[#F8FAFC]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">Origin tool / artist</span>
              <input
                value={propOriginTool}
                onChange={(e) => setPropOriginTool(e.target.value)}
                placeholder="e.g., Krita, artist name"
                className="w-full px-2.5 py-2 rounded bg-[#0B0F1A] border border-[#253145] text-[#F8FAFC]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[#94A3B8]">License note</span>
              <input
                value={propLicenseNote}
                onChange={(e) => setPropLicenseNote(e.target.value)}
                className="w-full px-2.5 py-2 rounded bg-[#0B0F1A] border border-[#253145] text-[#F8FAFC]"
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-2 text-[#CBD5E1] cursor-pointer">
              <input
                type="checkbox"
                checked={propLicenseConfirmed}
                onChange={(e) => setPropLicenseConfirmed(e.target.checked)}
              />
              I confirm usage rights and $0 cost for this transparent PNG prop.
            </label>
            <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#1E3A8A] hover:bg-[#2547A8] text-white font-medium cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              {propUploading ? 'Validating...' : 'Upload Prop PNG'}
              <input
                type="file"
                accept="image/png"
                className="hidden"
                disabled={propUploading}
                onChange={(e) => void handlePropUpload(e)}
              />
            </label>
          </div>
        </section>
      )}
    </div>
  );
}
