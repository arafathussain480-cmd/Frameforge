import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Clapperboard,
  Film,
  Play,
  RefreshCw,
  Share2,
  Sparkles,
} from 'lucide-react';
import {
  api,
  type AuthUser,
  type PipelineCapabilities,
} from '../lib/api';
import type {
  CinematicProviderId,
  NavSection,
  ProductionMode,
  ProductionRun,
  PublishPlatform,
} from '../types';
import { ProductionDetailsView } from './ProductionDetailsView';
import { StatusText, jobStatusMeta } from './StatusText';

interface ProductionStudioPageProps {
  currentUser: AuthUser;
  onNavigate: (section: NavSection) => void;
  onInspectInHistory: (runId: string) => void;
}

const DURATION_OPTIONS = [
  { label: '15s Short', seconds: 15 },
  { label: '30s Standard', seconds: 30 },
  { label: '60s Clip', seconds: 60 },
  { label: '120s Story', seconds: 120 },
  { label: '600s (10m Benchmark)', seconds: 600 },
];

export function ProductionStudioPage({
  currentUser,
  onNavigate,
  onInspectInHistory,
}: ProductionStudioPageProps) {
  const canOperate = currentUser.role === 'admin' || currentUser.role === 'operator';

  const [capabilities, setCapabilities] = useState<PipelineCapabilities | null>(null);
  const [recentRuns, setRecentRuns] = useState<ProductionRun[]>([]);
  const [activeRun, setActiveRun] = useState<ProductionRun | null>(null);
  const [loadingInit, setLoadingInit] = useState(true);

  // Composer form state
  const [mode, setMode] = useState<ProductionMode>('2d_cartoon');
  const [cinematicProviderId, setCinematicProviderId] =
    useState<CinematicProviderId>('runway-api');
  const [cinematicEngine, setCinematicEngine] = useState<'still_image_cinematic' | 'paid_ai_video'>('still_image_cinematic');
  const [maxCostPerRunUsd, setMaxCostPerRunUsd] = useState<string>('');
  const [movementIntensity, setMovementIntensity] = useState<'subtle' | 'balanced' | 'dynamic'>('balanced');
  const [cartoonLanguage, setCartoonLanguage] = useState<'bn-BD' | 'en-US'>('bn-BD');
  const [cinematicLanguage, setCinematicLanguage] = useState<'en-US' | 'bn-BD'>('en-US');
  const [voiceProvider, setVoiceProvider] = useState<'auto' | 'speechify' | 'mithi-v2-flash' | 'mithi-tiny'>('auto');
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [durationSeconds, setDurationSeconds] = useState<number>(30);
  const [confirmLongRun, setConfirmLongRun] = useState(false);
  const [aspectRatio, setAspectRatio] = useState<'16:9' | '9:16'>('16:9');
  const [resolution, setResolution] = useState<string>('1280x720');
  const [fps, setFps] = useState<number>(24);

  // Publishing destinations & metadata
  const [destinations, setDestinations] = useState<PublishPlatform[]>([]);
  const [pubTitle, setPubTitle] = useState('');
  const [pubDescription, setPubDescription] = useState('');
  const [pubCaption, setPubCaption] = useState('');
  const [pubHashtags, setPubHashtags] = useState('#FrameForge #Animation');
  const [pubYoutubeTags, setPubYoutubeTags] = useState('FrameForge, Animation');
  const [pubPrivacy, setPubPrivacy] = useState<'private' | 'unlisted' | 'public'>('private');
  const [pubScheduledAt, setPubScheduledAt] = useState('');
  const [pubThumbnailUrl, setPubThumbnailUrl] = useState('');
  const [pubPlaylistId, setPubPlaylistId] = useState('');
  const [fbPageId, setFbPageId] = useState('');
  const [ownerAuthorized, setOwnerAuthorized] = useState(false);
  const [autoApprovePublishing, setAutoApprovePublishing] = useState(false);
  const [sseState, setSseState] = useState<'connecting' | 'live' | 'reconnecting' | 'idle'>('idle');

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitNotice, setSubmitNotice] = useState<string | null>(null);

  const activeRunIdRef = useRef<string | null>(
    typeof window !== 'undefined' ? window.sessionStorage.getItem('ff_studio_active_run_id') : null,
  );
  if (activeRun?.id) {
    activeRunIdRef.current = activeRun.id;
  }

  const selectActiveRun = useCallback((next: ProductionRun | null) => {
    setActiveRun(next);
    if (typeof window !== 'undefined') {
      if (next?.id) {
        window.sessionStorage.setItem('ff_studio_active_run_id', next.id);
      } else {
        window.sessionStorage.removeItem('ff_studio_active_run_id');
      }
    }
  }, []);

  const loadStudioState = useCallback(async () => {
    try {
      const [caps, runsRes] = await Promise.all([
        api.getPipelineCapabilities(),
        api.getProductionRuns(),
      ]);
      setCapabilities(caps);
      setRecentRuns(runsRes.runs);
      if (caps.facebook.selectedPageId && !fbPageId) {
        setFbPageId(caps.facebook.selectedPageId);
      }
      if (activeRunIdRef.current) {
        const updated = runsRes.runs.find((r) => r.id === activeRunIdRef.current);
        if (updated) {
          selectActiveRun(updated);
        } else if (runsRes.runs.length > 0) {
          selectActiveRun(runsRes.runs[0]);
        }
      } else if (runsRes.runs.length > 0) {
        selectActiveRun(runsRes.runs[0]);
      }
    } catch {
      // Errors surfaced if user submits or inspects runs.
    } finally {
      setLoadingInit(false);
    }
  }, [fbPageId, selectActiveRun]);

  useEffect(() => {
    void loadStudioState();
  }, [loadStudioState]);

  // Real-time SSE subscription + safe fallback polling for the inspected run
  useEffect(() => {
    if (!activeRun) {
      setSseState('idle');
      return;
    }
    const isTerminal =
      activeRun.status === 'completed' ||
      activeRun.status === 'failed' ||
      activeRun.status === 'blocked' ||
      activeRun.status === 'cancelled';

    const unsubscribe = api.subscribeToProductionRun(activeRun.id, {
      onConnectionState: setSseState,
      onRun: (updated) => {
        selectActiveRun(updated);
        setRecentRuns((prev) => {
          const exists = prev.some((r) => r.id === updated.id);
          return exists
            ? prev.map((r) => (r.id === updated.id ? updated : r))
            : [updated, ...prev];
        });
      },
    });

    if (isTerminal) {
      return () => unsubscribe();
    }

    const timer = window.setInterval(() => {
      void api
        .getProductionRun(activeRun.id)
        .then((res) => {
          selectActiveRun(res.run);
          setRecentRuns((prev) => prev.map((r) => (r.id === res.run.id ? res.run : r)));
        })
        .catch(() => undefined);
    }, 4500);

    return () => {
      unsubscribe();
      window.clearInterval(timer);
    };
  }, [activeRun?.id, activeRun?.status, selectActiveRun]);

  const handleAspectRatioChange = (nextRatio: '16:9' | '9:16') => {
    setAspectRatio(nextRatio);
    setResolution(nextRatio === '9:16' ? '720x1280' : '1280x720');
  };

  const toggleDestination = (dest: PublishPlatform) => {
    setDestinations((prev) =>
      prev.includes(dest) ? prev.filter((d) => d !== dest) : [...prev, dest],
    );
  };

  const handleStartProduction = async (e: FormEvent) => {
    e.preventDefault();
    if (!canOperate || submitting) return;
    setSubmitError(null);
    setSubmitNotice(null);

    if (prompt.trim().length < 5) {
      setSubmitError('Enter a story, topic, or visual production prompt (at least 5 characters).');
      return;
    }
    if (durationSeconds > 120 && !confirmLongRun) {
      setSubmitError(
        'Please confirm the long-form render checkbox before dispatching runs over 120 seconds.',
      );
      return;
    }
    if (destinations.length > 0 && !ownerAuthorized) {
      setSubmitError(
        'Confirm explicit owner authorization before enabling automated social publishing.',
      );
      return;
    }

    setSubmitting(true);
    try {
      const idempotencyKey =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `prod-${crypto.randomUUID()}`
          : `prod-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      const res = await api.startProductionRun({
        idempotencyKey,
        title: title.trim() || undefined,
        prompt: prompt.trim(),
        mode,
        cinematicProviderId: mode === 'realistic_cinematic' ? cinematicProviderId : null,
        cinematicEngine: mode === 'realistic_cinematic' ? cinematicEngine : undefined,
        maxCostPerRunUsd:
          mode === 'realistic_cinematic' && cinematicEngine === 'paid_ai_video' && maxCostPerRunUsd.trim() !== ''
            ? Number(maxCostPerRunUsd)
            : undefined,
        movementIntensity: mode === 'realistic_cinematic' ? movementIntensity : undefined,
        ttsLanguage: mode === '2d_cartoon' ? cartoonLanguage : cinematicLanguage,
        voiceProvider,
        durationSeconds,
        aspectRatio,
        resolution,
        fps,
        destinations,
        confirmLongRun,
        publishConfig: {
          title: pubTitle.trim() || title.trim() || prompt.trim().slice(0, 96),
          description: pubDescription.trim(),
          caption: pubCaption.trim(),
          hashtags: pubHashtags
            .split(/[\s,]+/)
            .map((h) => h.trim())
            .filter(Boolean),
          youtubeTags: pubYoutubeTags
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean),
          privacyStatus: pubPrivacy,
          scheduledPublishTime: pubScheduledAt.trim() || null,
          thumbnailUrl: pubThumbnailUrl.trim() || null,
          youtubePlaylistId: pubPlaylistId.trim() || null,
          facebookPageId: fbPageId.trim() || null,
          ownerAuthorized: destinations.length > 0 ? ownerAuthorized : false,
          autoApprovePublishing: destinations.length > 0 ? autoApprovePublishing : false,
        },
      });

      selectActiveRun(res.run);
      setRecentRuns((prev) => {
        const filtered = prev.filter((r) => r.id !== res.run.id);
        return [res.run, ...filtered];
      });
      setSubmitNotice(
        res.deduplicated
          ? 'Attached to existing deduplicated production run.'
          : 'Automated production started. Live stage progression is active below.',
      );
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to start production run.');
    } finally {
      setSubmitting(false);
    }
  };

  const selectedCinematicCapability = capabilities?.cinematicProviders?.find(
    (p) => p.providerId === cinematicProviderId,
  );

  const fbConnected = Boolean(capabilities?.facebook?.connected && !capabilities.facebook.needsReauthorization);
  const ytOAuthConnected = Boolean(capabilities?.youtube?.connected);
  const ytConfigured = Boolean(
    ytOAuthConnected || capabilities?.publishing?.providers?.find((p) => p.platform === 'youtube')?.configured,
  );

  return (
    <div className="space-y-6">
      {/* System Readiness Strip */}
      <div className="bg-[#0D121E] border border-[#1C2538] rounded-xl px-4 py-3 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
          <div className="flex items-center gap-2">
            <span className="text-[#64748B]">Story & TTS:</span>
            <StatusText
              label={
                capabilities?.geminiConfigured
                  ? 'Gemini Ready'
                  : loadingInit
                    ? 'Checking...'
                    : 'Not configured'
              }
              tone={capabilities?.geminiConfigured ? 'success' : 'error'}
            />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[#64748B]">2D Worker:</span>
            <StatusText
              label={capabilities?.remote2dRender.configured ? 'GitHub Synfig Ready' : 'Missing env'}
              tone={capabilities?.remote2dRender.configured ? 'success' : 'warning'}
            />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[#64748B]">Storage:</span>
            <StatusText
              label={capabilities?.cloudinary.configured ? 'Cloudinary Ready' : 'Missing env'}
              tone={capabilities?.cloudinary.configured ? 'success' : 'warning'}
            />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[#64748B]">Facebook:</span>
            <StatusText
              label={fbConnected ? 'Connected' : 'Not connected'}
              tone={fbConnected ? 'success' : 'muted'}
            />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[#64748B]">YouTube:</span>
            <StatusText
              label={
                ytOAuthConnected
                  ? capabilities?.youtube?.channelTitle
                    ? `Connected (${capabilities.youtube.channelTitle})`
                    : 'Connected'
                  : ytConfigured
                    ? 'Env fallback'
                    : 'Not connected'
              }
              tone={ytConfigured ? 'success' : 'muted'}
            />
          </div>
        </div>

        <button
          type="button"
          onClick={() => void loadStudioState()}
          className="min-h-[36px] px-3 py-1.5 inline-flex items-center gap-1.5 text-xs font-medium text-[#CBD5E1] bg-[#131B2E] hover:bg-[#1B2640] border border-[#24324E] rounded-lg self-start lg:self-auto cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Sync Capabilities</span>
        </button>
      </div>

      {/* Single-Prompt Production Launcher */}
      <form
        onSubmit={handleStartProduction}
        className="bg-[#0D121E] border border-[#1C2538] rounded-xl p-5 space-y-5"
      >
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-4 border-b border-[#1C2538]">
          <div>
            <h2 className="text-base lg:text-lg font-semibold text-[#F8FAFC] flex items-center gap-2">
              <Clapperboard className="w-4 h-4 text-[#3B82F6]" aria-hidden="true" />
              <span>Automated Production Studio</span>
            </h2>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              Describe your story or topic once. FrameForge plans scenes, generates assets, verifies
              MP4 playback, stores to Cloudinary, and publishes automatically.
            </p>
          </div>
          <span className="text-xs font-mono text-[#64748B]">
            Free-first protection: {capabilities?.costProtection.paidApiCallsEnabled ? 'Paid Approved' : 'Active ($0 cap)'}
          </span>
        </div>

        {/* Step 1: Mode Selection */}
        <div className="space-y-2">
          <label className="block text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
            1. Production Engine Mode
          </label>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setMode('2d_cartoon')}
              className={`text-left p-4 rounded-xl border transition-colors cursor-pointer ${
                mode === '2d_cartoon'
                  ? 'border-[#3B82F6] bg-[#111C33]'
                  : 'border-[#1C2538] bg-[#090D16] hover:border-[#2B3B59]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-[#F8FAFC] flex items-center gap-2">
                  <Clapperboard className="w-4 h-4 text-[#3B82F6]" aria-hidden="true" />
                  <span>2D Cartoon Animation</span>
                </span>
                <span className="text-[11px] font-mono text-[#93C5FD]">Synfig + Gemini TTS</span>
              </div>
              <p className="text-xs text-[#94A3B8] mt-1.5">
                Multi-scene rigged character animation, lip-sync mouth tracks, Gemini dialogue
                synthesis, and remote Linux MP4 assembly.
              </p>
            </button>

            <button
              type="button"
              onClick={() => setMode('realistic_cinematic')}
              className={`text-left p-4 rounded-xl border transition-colors cursor-pointer ${
                mode === 'realistic_cinematic'
                  ? 'border-[#8B5CF6] bg-[#16132B]'
                  : 'border-[#1C2538] bg-[#090D16] hover:border-[#2B3B59]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-[#F8FAFC] flex items-center gap-2">
                  <Film className="w-4 h-4 text-[#8B5CF6]" aria-hidden="true" />
                  <span>Photorealistic Cinematic Video</span>
                </span>
                <span className="text-[11px] font-mono text-[#C4B5FD]">Hosted AI Video API</span>
              </div>
              <p className="text-xs text-[#94A3B8] mt-1.5">
                Dedicated shot-list planner routed strictly to real AI video generation providers
                (never falls back to 2D Synfig cartoons).
              </p>
            </button>
          </div>
        </div>

        {/* 2D Cartoon Voice & Script Language Selector */}
        {mode === '2d_cartoon' && (
          <div className="p-4 rounded-xl bg-[#090D16] border border-[#1C2C4A] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#93C5FD]">
                Voice &amp; Script Language
              </span>
              <span className="text-xs font-mono text-[#CBD5E1]">
                Selected: {cartoonLanguage === 'bn-BD' ? 'Bangla (বাংলা)' : 'English (en-US)'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="2D Cartoon Language">
              <button
                type="button"
                role="radio"
                aria-checked={cartoonLanguage === 'bn-BD'}
                onClick={() => setCartoonLanguage('bn-BD')}
                className={`min-h-[42px] px-3 py-2 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                  cartoonLanguage === 'bn-BD'
                    ? 'border-[#3B82F6] bg-[#132342] text-[#F8FAFC]'
                    : 'border-[#1E2A40] bg-[#0D121E] text-[#94A3B8] hover:border-[#334155]'
                }`}
              >
                Bangla (বাংলা)
                <span className="block text-[10px] font-normal text-[#93C5FD] mt-0.5">
                  Default
                </span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={cartoonLanguage === 'en-US'}
                onClick={() => setCartoonLanguage('en-US')}
                className={`min-h-[42px] px-3 py-2 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                  cartoonLanguage === 'en-US'
                    ? 'border-[#3B82F6] bg-[#132342] text-[#F8FAFC]'
                    : 'border-[#1E2A40] bg-[#0D121E] text-[#94A3B8] hover:border-[#334155]'
                }`}
              >
                English
                <span className="block text-[10px] font-normal text-[#94A3B8] mt-0.5">
                  en-US · Native script
                </span>
              </button>
            </div>
            <div className="pt-1 flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="cartoon-voice-provider" className="text-[11px] font-medium text-[#CBD5E1]">
                Voice Engine ($0 Free Policy)
              </label>
              <select
                id="cartoon-voice-provider"
                value={voiceProvider}
                onChange={(e) => setVoiceProvider(e.target.value as 'auto' | 'speechify' | 'mithi-v2-flash' | 'mithi-tiny')}
                className="min-h-[36px] px-2.5 bg-[#0D121E] border border-[#1E2A40] rounded-lg text-xs text-[#F1F5F9]"
              >
                <option value="auto">Auto Mithi (bn: v2 Flash, en: Tiny)</option>
                <option value="speechify">Speechify Bangla (bn-BD / simba-3.5)</option>
                <option value="mithi-v2-flash">Mithi v2 Flash (Bengali Primary, Apache-2.0)</option>
                <option value="mithi-tiny">Mithi Tiny (English Primary, Apache-2.0)</option>
              </select>
            </div>
            <p className="text-[11px] text-[#94A3B8]">
              {cartoonLanguage === 'en-US'
                ? 'Applies natural English narration, character dialogue, voiceovers, subtitles, script planning, and selected free voice engine.'
                : 'Preserves default Bangladeshi Bangla narration, character dialogue, voiceovers, subtitles, script planning, and selected free voice engine.'}
            </p>
          </div>
        )}

        {/* Optional Realistic Engine & Provider Picker */}
        {mode === 'realistic_cinematic' && (
          <div className="p-4 rounded-xl bg-[#090D16] border border-[#241E42] space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label htmlFor="cinematic-engine" className="text-[11px] font-semibold uppercase tracking-wider text-[#C4B5FD]">
                  Motion Engine
                </label>
                <select
                  id="cinematic-engine"
                  value={cinematicEngine}
                  onChange={(e) => setCinematicEngine(e.target.value as 'still_image_cinematic' | 'paid_ai_video')}
                  className="w-full min-h-[40px] px-2.5 bg-[#0D121E] border border-[#29344E] rounded-lg text-xs text-[#F1F5F9]"
                >
                  <option value="still_image_cinematic">Motion Style — Free (FLUX Keyframes + Zoom/Pan, Not Real Video)</option>
                  <option value="paid_ai_video">Hybrid Paid AI Video (Runway → Veo → Luma + FLUX Fallback)</option>
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="movement-intensity" className="text-[11px] font-semibold uppercase tracking-wider text-[#C4B5FD]">
                  Movement Intensity
                </label>
                <select
                  id="movement-intensity"
                  value={movementIntensity}
                  onChange={(e) => setMovementIntensity(e.target.value as 'subtle' | 'balanced' | 'dynamic')}
                  className="w-full min-h-[40px] px-2.5 bg-[#0D121E] border border-[#29344E] rounded-lg text-xs text-[#F1F5F9]"
                >
                  <option value="subtle">Subtle (Calm)</option>
                  <option value="balanced">Balanced (Default)</option>
                  <option value="dynamic">Dynamic (Energetic)</option>
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="tts-language" className="text-[11px] font-semibold uppercase tracking-wider text-[#C4B5FD]">
                  Voice &amp; Script Language
                </label>
                <select
                  id="tts-language"
                  value={cinematicLanguage}
                  onChange={(e) => setCinematicLanguage(e.target.value as 'en-US' | 'bn-BD')}
                  className="w-full min-h-[40px] px-2.5 bg-[#0D121E] border border-[#29344E] rounded-lg text-xs text-[#F1F5F9]"
                >
                  <option value="en-US">English (en-US) — Default</option>
                  <option value="bn-BD">Bangla (বাংলা / bn-BD)</option>
                </select>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="cinematic-voice-provider" className="text-[11px] font-medium text-[#CBD5E1]">
                Voice Engine ($0 Free Policy)
              </label>
              <select
                id="cinematic-voice-provider"
                value={voiceProvider}
                onChange={(e) => setVoiceProvider(e.target.value as 'auto' | 'speechify' | 'mithi-v2-flash' | 'mithi-tiny')}
                className="min-h-[36px] px-2.5 bg-[#0D121E] border border-[#29344E] rounded-lg text-xs text-[#F1F5F9]"
              >
                <option value="auto">Auto Mithi (bn: v2 Flash, en: Tiny)</option>
                <option value="speechify">Speechify Bangla (bn-BD / simba-3.5)</option>
                <option value="mithi-v2-flash">Mithi v2 Flash (Bengali Primary, Apache-2.0)</option>
                <option value="mithi-tiny">Mithi Tiny (English Primary, Apache-2.0)</option>
              </select>
            </div>
            {cinematicEngine === 'still_image_cinematic' ? (
              <p className="text-xs text-[#94A3B8]">
                Animates FLUX still images using honest FFmpeg Ken Burns motion (true layered parallax activates only when separate foreground/midground/background PNG layers are provided). Moving-human AI video remains disabled.
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <label
                    htmlFor="cinematic-provider"
                    className="text-xs font-semibold uppercase tracking-wider text-[#C4B5FD]"
                  >
                    Primary Photorealistic Video Provider
                  </label>
                  <button
                    type="button"
                    onClick={() => onNavigate('settings')}
                    className="text-xs text-[#60A5FA] hover:underline cursor-pointer"
                  >
                    Review cost approval in Settings
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <select
                    id="cinematic-provider"
                    value={cinematicProviderId}
                    onChange={(e) => setCinematicProviderId(e.target.value as CinematicProviderId)}
                    className="sm:col-span-2 w-full min-h-[44px] px-3 bg-[#0D121E] border border-[#29344E] rounded-lg text-xs text-[#F1F5F9]"
                  >
                    {(capabilities?.cinematicProviders ?? []).map((p) => (
                      <option key={p.providerId} value={p.providerId}>
                        {p.priorityRank ? `#${p.priorityRank} ` : ''}{p.displayName} ({p.modelName}) —{' '}
                        {p.availability === 'ready_paid_approved'
                          ? 'Implemented (Not Live-Tested)'
                          : p.availability === 'paid_only_blocked'
                            ? 'Paid Approval Required'
                            : p.availability === 'disabled_by_config'
                              ? 'Disabled by Configuration'
                              : p.availability === 'unsupported'
                                ? 'Unavailable / Enterprise Only'
                                : `Missing: ${p.missingEnvVars.join(', ') || 'Credentials'}`}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min="0"
                    step="0.25"
                    value={maxCostPerRunUsd}
                    onChange={(e) => setMaxCostPerRunUsd(e.target.value)}
                    placeholder="Max cap $ USD (optional)"
                    aria-label="Maximum USD budget cap per run"
                    className="w-full min-h-[44px] px-3 bg-[#0D121E] border border-[#29344E] rounded-lg text-xs text-[#F1F5F9]"
                  />
                </div>
                {selectedCinematicCapability && selectedCinematicCapability.availability !== 'ready_paid_approved' && (
                  <div className="flex items-start gap-2 text-xs text-[#FCD34D]">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                      {selectedCinematicCapability.availability === 'not_configured'
                        ? `${selectedCinematicCapability.displayName} is missing server credentials (${selectedCinematicCapability.missingEnvVars.join(', ')}). Hybrid dispatch will fall back to configured providers or photorealistic FLUX still-image motion.`
                        : selectedCinematicCapability.availability === 'disabled_by_config' || selectedCinematicCapability.availability === 'unsupported'
                          ? `${selectedCinematicCapability.displayName} is ${selectedCinematicCapability.availability === 'disabled_by_config' ? 'disabled by configuration' : 'unavailable in self-serve mode'}. Hybrid dispatch will use remaining providers or FLUX still-image motion.`
                          : `${selectedCinematicCapability.displayName} requires explicit admin paid-credit approval in Settings before live AI video API calls execute (emergency FLUX still-image motion remains $0).`}
                    </span>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* Step 2: Prompt & Title */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 space-y-1.5">
            <label htmlFor="studio-prompt" className="block text-xs font-medium text-[#CBD5E1]">
              2. Story, Topic, or Production Prompt
            </label>
            <textarea
              id="studio-prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={4}
              placeholder="Example: Two curious inventors discover a glowing clockwork lighthouse above the clouds and work together to restart its beacon before storm clouds roll in."
              className="w-full px-3.5 py-2.5 bg-[#080C15] border border-[#1E2940] rounded-lg text-sm text-[#F8FAFC] placeholder-[#475569] resize-y"
              required
            />
          </div>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <label htmlFor="studio-title" className="block text-xs font-medium text-[#CBD5E1]">
                Production Title (optional)
              </label>
              <input
                id="studio-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Auto-generated from prompt if blank"
                className="w-full min-h-[44px] px-3 bg-[#080C15] border border-[#1E2940] rounded-lg text-sm text-[#F8FAFC] placeholder-[#475569]"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label htmlFor="studio-duration" className="block text-xs text-[#94A3B8]">
                  Duration
                </label>
                <select
                  id="studio-duration"
                  value={durationSeconds}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setDurationSeconds(next);
                    if (next <= 120) setConfirmLongRun(false);
                  }}
                  className="w-full min-h-[44px] px-2.5 bg-[#080C15] border border-[#1E2940] rounded-lg text-xs text-[#F1F5F9]"
                >
                  {DURATION_OPTIONS.map((opt) => (
                    <option key={opt.seconds} value={opt.seconds}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label htmlFor="studio-aspect" className="block text-xs text-[#94A3B8]">
                  Aspect Ratio
                </label>
                <select
                  id="studio-aspect"
                  value={aspectRatio}
                  onChange={(e) => handleAspectRatioChange(e.target.value as '16:9' | '9:16')}
                  className="w-full min-h-[44px] px-2.5 bg-[#080C15] border border-[#1E2940] rounded-lg text-xs text-[#F1F5F9]"
                >
                  <option value="16:9">16:9 Landscape</option>
                  <option value="9:16">9:16 Vertical</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label htmlFor="studio-res" className="block text-xs text-[#94A3B8]">
                  Resolution
                </label>
                <select
                  id="studio-res"
                  value={resolution}
                  onChange={(e) => setResolution(e.target.value)}
                  className="w-full min-h-[44px] px-2.5 bg-[#080C15] border border-[#1E2940] rounded-lg text-xs font-mono text-[#F1F5F9]"
                >
                  {aspectRatio === '16:9' ? (
                    <>
                      <option value="640x360">640x360 (Fast)</option>
                      <option value="1280x720">1280x720 (HD)</option>
                      <option value="1920x1080">1920x1080 (FHD)</option>
                    </>
                  ) : (
                    <>
                      <option value="720x1280">720x1280 (HD Reel)</option>
                      <option value="1080x1920">1080x1920 (FHD Reel)</option>
                    </>
                  )}
                </select>
              </div>

              <div className="space-y-1">
                <label htmlFor="studio-fps" className="block text-xs text-[#94A3B8]">
                  Frame Rate
                </label>
                <select
                  id="studio-fps"
                  value={fps}
                  onChange={(e) => setFps(Number(e.target.value))}
                  className="w-full min-h-[44px] px-2.5 bg-[#080C15] border border-[#1E2940] rounded-lg text-xs font-mono text-[#F1F5F9]"
                >
                  <option value={24}>24 FPS</option>
                  <option value={30}>30 FPS</option>
                  <option value={12}>12 FPS</option>
                </select>
              </div>
            </div>
          </div>
        </div>

        {durationSeconds > 120 && (
          <label className="flex items-start gap-2.5 p-3 rounded-lg bg-[#1A1610] border border-[#4D3B1A] text-xs text-[#FCD34D] cursor-pointer">
            <input
              type="checkbox"
              checked={confirmLongRun}
              onChange={(e) => setConfirmLongRun(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[#2563EB]"
            />
            <span>
              I confirm dispatching a long-form production over 120 seconds ({durationSeconds}s,{' '}
              {(durationSeconds * fps).toLocaleString()} estimated frames).
            </span>
          </label>
        )}

        {/* Step 3: Publishing Destinations */}
        <div className="pt-4 border-t border-[#1C2538] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#94A3B8] flex items-center gap-1.5">
              <Share2 className="w-3.5 h-3.5 text-[#3B82F6]" aria-hidden="true" />
              <span>3. Automated Publishing Destinations</span>
            </span>
            <span className="text-xs text-[#64748B]">
              {destinations.length === 0
                ? 'Cloudinary Durable Storage only (no social auto-post)'
                : `${destinations.length} destination${destinations.length > 1 ? 's' : ''} enabled`}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {(
              [
                {
                  id: 'facebook_page' as PublishPlatform,
                  label: 'Facebook Page Video',
                  ready: fbConnected,
                  note: fbConnected ? 'Page connected' : 'Connect Page in Settings/Publishing',
                },
                {
                  id: 'facebook_reel' as PublishPlatform,
                  label: 'Facebook Page Reel',
                  ready: fbConnected,
                  note: fbConnected ? 'Page connected' : 'Connect Page in Settings/Publishing',
                },
                {
                  id: 'youtube' as PublishPlatform,
                  label: 'YouTube Data API v3',
                  ready: ytConfigured,
                  note: ytOAuthConnected
                    ? `Connected${capabilities?.youtube?.channelTitle ? ` (${capabilities.youtube.channelTitle})` : ''}`
                    : ytConfigured
                      ? 'Env refresh token fallback ready'
                      : 'Connect YouTube in Storage/Publishing',
                },
              ] as const
            ).map((opt) => {
              const checked = destinations.includes(opt.id);
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => toggleDestination(opt.id)}
                  className={`min-h-[52px] px-3.5 py-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                    checked
                      ? 'border-[#3B82F6] bg-[#101A30]'
                      : 'border-[#1C2538] bg-[#090D16] hover:border-[#2A3958]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[#F1F5F9]">{opt.label}</span>
                    <span className="text-[11px] font-mono text-[#93C5FD]">
                      {checked ? 'Selected' : 'Off'}
                    </span>
                  </div>
                  <div className={`text-[11px] mt-0.5 ${opt.ready ? 'text-[#22C55E]' : 'text-[#94A3B8]'}`}>
                    {opt.note}
                  </div>
                </button>
              );
            })}
          </div>

          {destinations.length > 0 && (
            <div className="p-4 rounded-xl bg-[#090D16] border border-[#1C2538] space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="pub-title" className="block text-xs text-[#94A3B8]">
                    Published Video Title
                  </label>
                  <input
                    id="pub-title"
                    type="text"
                    value={pubTitle}
                    onChange={(e) => setPubTitle(e.target.value)}
                    placeholder="Defaults to production title"
                    className="w-full min-h-[44px] px-3 bg-[#0D121E] border border-[#1E2940] rounded-lg text-xs text-[#F1F5F9]"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="pub-privacy" className="block text-xs text-[#94A3B8]">
                    YouTube Visibility
                  </label>
                  <select
                    id="pub-privacy"
                    value={pubPrivacy}
                    onChange={(e) => setPubPrivacy(e.target.value as typeof pubPrivacy)}
                    className="w-full min-h-[44px] px-3 bg-[#0D121E] border border-[#1E2940] rounded-lg text-xs text-[#F1F5F9]"
                  >
                    <option value="private">Private (Safest default)</option>
                    <option value="unlisted">Unlisted</option>
                    <option value="public">Public</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label htmlFor="pub-desc" className="block text-xs text-[#94A3B8]">
                    Description / Story Summary
                  </label>
                  <textarea
                    id="pub-desc"
                    rows={2}
                    value={pubDescription}
                    onChange={(e) => setPubDescription(e.target.value)}
                    placeholder="Optional description for YouTube & Facebook"
                    className="w-full px-3 py-2 bg-[#0D121E] border border-[#1E2940] rounded-lg text-xs text-[#F1F5F9]"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="pub-caption" className="block text-xs text-[#94A3B8]">
                    Social Caption
                  </label>
                  <textarea
                    id="pub-caption"
                    rows={2}
                    value={pubCaption}
                    onChange={(e) => setPubCaption(e.target.value)}
                    placeholder="Caption for Facebook Video / Reel"
                    className="w-full px-3 py-2 bg-[#0D121E] border border-[#1E2940] rounded-lg text-xs text-[#F1F5F9]"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="pub-hashtags" className="block text-xs text-[#94A3B8]">
                    Hashtags
                  </label>
                  <input
                    id="pub-hashtags"
                    type="text"
                    value={pubHashtags}
                    onChange={(e) => setPubHashtags(e.target.value)}
                    className="w-full min-h-[44px] px-3 bg-[#0D121E] border border-[#1E2940] rounded-lg text-xs text-[#F1F5F9]"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="pub-yttags" className="block text-xs text-[#94A3B8]">
                    YouTube Tags (comma-separated)
                  </label>
                  <input
                    id="pub-yttags"
                    type="text"
                    value={pubYoutubeTags}
                    onChange={(e) => setPubYoutubeTags(e.target.value)}
                    className="w-full min-h-[44px] px-3 bg-[#0D121E] border border-[#1E2940] rounded-lg text-xs text-[#F1F5F9]"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="pub-sched" className="block text-xs text-[#94A3B8]">
                    Scheduled Publish ISO Time (optional)
                  </label>
                  <input
                    id="pub-sched"
                    type="datetime-local"
                    value={pubScheduledAt}
                    onChange={(e) => setPubScheduledAt(e.target.value)}
                    className="w-full min-h-[44px] px-3 bg-[#0D121E] border border-[#1E2940] rounded-lg text-xs text-[#F1F5F9]"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="pub-thumb" className="block text-xs text-[#94A3B8]">
                    Thumbnail URL (optional HTTPS)
                  </label>
                  <input
                    id="pub-thumb"
                    type="url"
                    value={pubThumbnailUrl}
                    onChange={(e) => setPubThumbnailUrl(e.target.value)}
                    placeholder="https://..."
                    className="w-full min-h-[44px] px-3 bg-[#0D121E] border border-[#1E2940] rounded-lg text-xs text-[#F1F5F9]"
                  />
                </div>
                {(destinations.includes('facebook_page') || destinations.includes('facebook_reel')) &&
                  (capabilities?.facebook?.pages?.length ?? 0) > 0 && (
                    <div className="space-y-1">
                      <label htmlFor="pub-fb-page" className="block text-xs text-[#94A3B8]">
                        Target Facebook Page
                      </label>
                      <select
                        id="pub-fb-page"
                        value={fbPageId}
                        onChange={(e) => setFbPageId(e.target.value)}
                        className="w-full min-h-[44px] px-3 bg-[#0D121E] border border-[#1E2940] rounded-lg text-xs text-[#F1F5F9]"
                      >
                        {capabilities?.facebook?.pages?.map((page) => (
                          <option key={page.id} value={page.id}>
                            {page.name} ({page.id})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                {destinations.includes('youtube') && (
                  <div className="space-y-1">
                    <label htmlFor="pub-yt-playlist" className="block text-xs text-[#94A3B8]">
                      YouTube Playlist ID (optional)
                    </label>
                    <input
                      id="pub-yt-playlist"
                      type="text"
                      value={pubPlaylistId}
                      onChange={(e) => setPubPlaylistId(e.target.value)}
                      placeholder="PL..."
                      className="w-full min-h-[44px] px-3 bg-[#0D121E] border border-[#1E2940] rounded-lg text-xs font-mono text-[#F1F5F9]"
                    />
                  </div>
                )}
              </div>

              <label className="flex items-start gap-2.5 pt-2 text-xs text-[#CBD5E1] cursor-pointer">
                <input
                  type="checkbox"
                  checked={ownerAuthorized}
                  onChange={(e) => setOwnerAuthorized(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[#2563EB]"
                />
                <span>
                  I confirm I am the authorized account owner and authorize FrameForge to prepare
                  social publishing after verification.
                </span>
              </label>

              <label className="flex items-start gap-2.5 text-xs text-[#94A3B8] cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoApprovePublishing}
                  onChange={(e) => setAutoApprovePublishing(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-[#2563EB]"
                />
                <span>
                  Auto-approve social publishing immediately after FFprobe verification (leave
                  unchecked to review the video preview and click Approve before posting).
                </span>
              </label>
            </div>
          )}
        </div>

        {submitError && (
          <div className="p-3 rounded-lg bg-[#1F1216] border border-[#4D222B] text-xs text-[#FCA5A5]">
            {submitError}
          </div>
        )}
        {submitNotice && (
          <div className="p-3 rounded-lg bg-[#0F1B2E] border border-[#24406E] text-xs text-[#93C5FD]">
            {submitNotice}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <div className="text-xs text-[#64748B]">
            {canOperate
              ? 'Each stage runs automatically in sequence with live progress and retry protection.'
              : 'Read-only viewer role: contact an admin or operator to launch productions.'}
          </div>
          <button
            type="submit"
            disabled={!canOperate || submitting}
            className="min-h-[44px] px-5 py-2.5 inline-flex items-center gap-2 text-sm font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors disabled:opacity-50 cursor-pointer"
          >
            <Play className="w-4 h-4" aria-hidden="true" />
            <span>{submitting ? 'Starting Pipeline...' : 'Start Automated Production'}</span>
          </button>
        </div>
      </form>

      {/* Active / Recent Runs Switcher */}
      {recentRuns.length > 0 && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
              Recent & Active Productions
            </h3>
            {activeRun && (
              <button
                type="button"
                onClick={() => onInspectInHistory(activeRun.id)}
                className="text-xs text-[#60A5FA] hover:underline cursor-pointer"
              >
                Open full history view
              </button>
            )}
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1">
            {recentRuns.slice(0, 6).map((item) => {
              const selected = activeRun?.id === item.id;
              const meta =
                item.assets.ownerApproval?.status === 'pending_review' && item.status === 'paused'
                  ? jobStatusMeta('waiting_approval')
                  : jobStatusMeta(item.status);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectActiveRun(item)}
                  className={`min-w-[210px] max-w-[260px] text-left p-3 rounded-lg border transition-colors shrink-0 cursor-pointer ${
                    selected
                      ? 'border-[#3B82F6] bg-[#10192D]'
                      : 'border-[#1C2538] bg-[#0D121E] hover:border-[#2A3958]'
                  }`}
                >
                  <div className="text-xs font-medium text-[#F1F5F9] truncate">{item.title}</div>
                  <div className="flex items-center justify-between gap-2 mt-1.5">
                    <StatusText label={meta.label} tone={meta.tone} />
                    <span className="text-[11px] font-mono tabular-nums text-[#64748B]">
                      {item.stages.filter((s) => s.status === 'completed').length}/
                      {item.stages.length}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Detailed Connected Pipeline View */}
      {activeRun && (
        <ProductionDetailsView
          run={activeRun}
          canControl={canOperate}
          sseState={sseState}
          onRunUpdated={(updated) => {
            selectActiveRun(updated);
            setRecentRuns((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
          }}
        />
      )}
    </div>
  );
}
