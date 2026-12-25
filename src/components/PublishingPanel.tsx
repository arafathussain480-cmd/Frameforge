import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, RefreshCw, Share2 } from 'lucide-react';
import { api, formatTimestamp } from '../lib/api';
import type {
  FacebookConnectionStatus,
  PublishJobRecord,
  PublishPlatform,
  PublishingProviderSummary,
  RenderArtifact,
  StorageProviderSummary,
  YouTubeConnectionStatus,
} from '../types';
import { StatusText } from './StatusText';

interface PublishingPanelProps {
  artifacts: RenderArtifact[];
  isAdmin?: boolean;
}

const DESTINATION_LABELS: Record<PublishPlatform, string> = {
  youtube: 'YouTube Data API v3',
  facebook_page: 'Facebook Page Video',
  facebook_reel: 'Facebook Page Reel',
  manual_package: 'Manual Export Package',
};

function generateClientKey(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `pub_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function PublishingPanel({ artifacts, isAdmin = false }: PublishingPanelProps) {
  const [storageProviders, setStorageProviders] = useState<StorageProviderSummary[]>([]);
  const [publishingProviders, setPublishingProviders] = useState<PublishingProviderSummary[]>([]);
  const [fbStatus, setFbStatus] = useState<FacebookConnectionStatus | null>(null);
  const [ytStatus, setYtStatus] = useState<YouTubeConnectionStatus | null>(null);
  const [publishJobs, setPublishJobs] = useState<PublishJobRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error' | 'info'; text: string } | null>(null);

  // Composer state
  const verifiedArtifacts = useMemo(
    () => artifacts.filter((a) => a.verifiedPlayable),
    [artifacts],
  );
  const [selectedArtifactId, setSelectedArtifactId] = useState<string>('');
  const [customVideoUrl, setCustomVideoUrl] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [caption, setCaption] = useState('');
  const [hashtagsText, setHashtagsText] = useState('');
  const [thumbnailUrl, setThumbnailUrl] = useState('');
  const [scheduledPublishTime, setScheduledPublishTime] = useState('');
  const [destinations, setDestinations] = useState<PublishPlatform[]>(['facebook_page']);
  const [ownerAuthorized, setOwnerAuthorized] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => generateClientKey());

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [storageRes, pubProvidersRes, fbRes, jobsRes, ytRes] = await Promise.all([
        api.getStorageProviders(),
        api.getPublishingProviders(),
        api.getFacebookStatus(),
        api.getPublishJobs(),
        isAdmin ? api.getYouTubeStatus().catch(() => null) : Promise.resolve(null),
      ]);
      setStorageProviders(storageRes.providers);
      setPublishingProviders(pubProvidersRes.providers);
      setFbStatus(fbRes);
      setPublishJobs(jobsRes.jobs);
      setYtStatus(ytRes);
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to load publishing status.',
      });
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (popupRef.current && event.source !== popupRef.current) return;
      const data = event.data as { type?: string; provider?: string; error?: string; channelTitle?: string | null } | null;
      if (!data || (data.provider !== 'facebook' && data.provider !== 'youtube')) return;
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      if (data.type === 'OAUTH_AUTH_SUCCESS') {
        if (data.provider === 'youtube') {
          setFeedback({
            tone: 'success',
            text: data.channelTitle
              ? `YouTube channel "${data.channelTitle}" authorized.`
              : 'YouTube authorization updated.',
          });
        } else {
          setFeedback({ tone: 'success', text: 'Facebook Page authorization updated.' });
        }
        void loadAll();
      } else if (data.type === 'OAUTH_AUTH_ERROR') {
        setFeedback({
          tone: 'error',
          text:
            data.error ||
            (data.provider === 'youtube' ? 'YouTube authorization failed.' : 'Facebook authorization failed.'),
        });
      }
      setBusyAction(null);
    };
    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
      }
    };
  }, [loadAll]);

  const handleConnectFacebook = async () => {
    setFeedback(null);
    setBusyAction('connect-fb');
    const popup = window.open('about:blank', 'frameforge_fb_oauth', 'width=620,height=720');
    popupRef.current = popup;
    try {
      const { url } = await api.getFacebookAuthUrl();
      if (popup && !popup.closed) {
        popup.location.href = url;
        pollTimerRef.current = window.setInterval(() => {
          if (popup.closed) {
            if (pollTimerRef.current !== null) {
              window.clearInterval(pollTimerRef.current);
              pollTimerRef.current = null;
            }
            setBusyAction(null);
            void loadAll();
          }
        }, 500);
      } else {
        setBusyAction(null);
        setFeedback({
          tone: 'error',
          text: 'Popup was blocked by the browser. Allow popups for this site and try again.',
        });
      }
    } catch (err) {
      popup?.close();
      setBusyAction(null);
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to start Meta OAuth.',
      });
    }
  };

  const handleSelectPage = async (pageId: string) => {
    setFeedback(null);
    setBusyAction('select-page');
    try {
      const updated = await api.selectFacebookPage(pageId);
      setFbStatus(updated);
      setFeedback({ tone: 'success', text: 'Default publishing Page updated.' });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to select Facebook Page.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisconnectFacebook = async () => {
    setFeedback(null);
    setBusyAction('disconnect-fb');
    try {
      const updated = await api.disconnectFacebook();
      setFbStatus(updated);
      setFeedback({ tone: 'info', text: 'Facebook connection removed from server.' });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to disconnect Facebook.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleConnectYouTube = async () => {
    setFeedback(null);
    setBusyAction('connect-yt');
    const popup = window.open('about:blank', 'frameforge_yt_oauth', 'width=620,height=720');
    popupRef.current = popup;
    try {
      const { url } = await api.getYouTubeAuthUrl();
      if (popup && !popup.closed) {
        popup.location.href = url;
        pollTimerRef.current = window.setInterval(() => {
          if (popup.closed) {
            if (pollTimerRef.current !== null) {
              window.clearInterval(pollTimerRef.current);
              pollTimerRef.current = null;
            }
            setBusyAction(null);
            void loadAll();
          }
        }, 500);
      } else {
        setBusyAction(null);
        setFeedback({
          tone: 'error',
          text: 'Popup was blocked by the browser. Allow popups for this site and try again.',
        });
      }
    } catch (err) {
      popup?.close();
      setBusyAction(null);
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to start YouTube OAuth.',
      });
    }
  };

  const handleDisconnectYouTube = async () => {
    setFeedback(null);
    setBusyAction('disconnect-yt');
    try {
      const updated = await api.disconnectYouTube();
      setYtStatus(updated);
      setFeedback({ tone: 'info', text: 'YouTube connection removed from server.' });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to disconnect YouTube.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const toggleDestination = (platform: PublishPlatform) => {
    setDestinations((prev) =>
      prev.includes(platform) ? prev.filter((p) => p !== platform) : [...prev, platform],
    );
  };

  const handlePublish = async () => {
    setFeedback(null);
    if (!ownerAuthorized) {
      setFeedback({ tone: 'error', text: 'Confirm explicit owner authorization before publishing.' });
      return;
    }
    if (!title.trim()) {
      setFeedback({ tone: 'error', text: 'Enter a video title before publishing.' });
      return;
    }
    if (destinations.length === 0) {
      setFeedback({ tone: 'error', text: 'Select at least one publishing destination.' });
      return;
    }
    if (!selectedArtifactId && !customVideoUrl.trim()) {
      setFeedback({
        tone: 'error',
        text: 'Select a verified artifact or enter a verified HTTPS Cloudinary video URL.',
      });
      return;
    }

    setBusyAction('publish');
    try {
      const hashtags = hashtagsText
        .split(/[\s,]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await api.executePublish({
        idempotencyKey,
        artifactId: selectedArtifactId || null,
        videoUrl: customVideoUrl.trim() || undefined,
        verifiedPlayable: Boolean(selectedArtifactId || customVideoUrl.trim()),
        title: title.trim(),
        description: description.trim(),
        caption: caption.trim(),
        hashtags,
        thumbnailUrl: thumbnailUrl.trim() || null,
        scheduledPublishTime: scheduledPublishTime
          ? new Date(scheduledPublishTime).toISOString()
          : null,
        facebookPageId: fbStatus?.selectedPageId ?? null,
        destinations,
        ownerAuthorized: true,
      });

      setFeedback({
        tone: res.job.overallStatus === 'completed' ? 'success' : res.job.overallStatus === 'partial_failed' ? 'info' : 'error',
        text: res.deduplicated
          ? 'Duplicate publish request ignored (existing job returned).'
          : `Publish job recorded with status: ${res.job.overallStatus}.`,
      });
      setOwnerAuthorized(false);
      setIdempotencyKey(generateClientKey());
      await loadAll();
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Publishing failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRetryJob = async (jobId: string) => {
    setFeedback(null);
    setBusyAction(`retry-${jobId}`);
    try {
      const res = await api.retryPublishJob(jobId);
      setFeedback({
        tone: res.job.overallStatus === 'completed' ? 'success' : 'info',
        text: res.retriedPlatforms.length
          ? `Retried failed destination(s): ${res.retriedPlatforms.join(', ')}. Already-published posts were not duplicated.`
          : 'No failed destinations to retry.',
      });
      await loadAll();
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Retry failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const cloudinaryProvider = storageProviders.find((p) => p.provider === 'cloudinary') ?? null;
  const selectedPage = fbStatus?.pages.find((p) => p.id === fbStatus.selectedPageId) ?? null;

  return (
    <div className="space-y-6">
      {/* Cloudinary-only storage readiness */}
      <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#F8FAFC]">Cloudinary media storage (sole active provider)</h3>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              Verified MP4 videos, Reels, and thumbnails are uploaded to Cloudinary. Local disk is ephemeral fallback only.
            </p>
          </div>
          <StatusText
            label={cloudinaryProvider?.configured ? 'Configured' : 'Missing env vars'}
            tone={cloudinaryProvider?.configured ? 'success' : 'warning'}
          />
        </div>
        {cloudinaryProvider && !cloudinaryProvider.configured && (
          <div className="text-xs text-[#94A3B8] font-mono">
            Missing: {cloudinaryProvider.missingEnvVars.join(', ')}
          </div>
        )}
      </section>

      {/* Facebook Page OAuth connection */}
      <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#F8FAFC]">Facebook Page publishing connection</h3>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              Official Meta OAuth for managed Facebook Pages only. Access tokens stay encrypted on the server.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <StatusText
              label={
                loading
                  ? 'Checking'
                  : !fbStatus?.configured
                    ? 'Not configured'
                    : fbStatus.needsReauthorization
                      ? 'Reconnect required'
                      : fbStatus.connected
                        ? 'Connected'
                        : 'Not connected'
              }
              tone={
                loading
                  ? 'muted'
                  : !fbStatus?.configured || fbStatus.needsReauthorization
                    ? 'warning'
                    : fbStatus.connected
                      ? 'success'
                      : 'muted'
              }
            />
            <button
              type="button"
              onClick={() => void handleConnectFacebook()}
              disabled={busyAction !== null || !fbStatus?.configured}
              className="px-3 py-1.5 text-xs font-medium rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white transition-colors"
            >
              {fbStatus?.connected ? 'Reconnect Page' : 'Connect Facebook'}
            </button>
            {fbStatus?.connected && (
              <button
                type="button"
                onClick={() => void handleDisconnectFacebook()}
                disabled={busyAction !== null}
                className="px-3 py-1.5 text-xs font-medium rounded border border-[#2A323F] text-[#CBD5E1] hover:bg-[#1A2029] disabled:opacity-50 transition-colors"
              >
                Disconnect
              </button>
            )}
          </div>
        </div>

        {fbStatus && (
          <div className="space-y-3 text-xs text-[#94A3B8]">
            <div>{fbStatus.note}</div>
            {!fbStatus.configured && fbStatus.missingEnvVars.length > 0 && (
              <div className="font-mono text-[#CBD5E1]">
                Missing: {fbStatus.missingEnvVars.join(', ')} · Callback: {fbStatus.callbackPath}
              </div>
            )}
            {fbStatus.connected && fbStatus.pages.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <label className="block space-y-1">
                  <span className="text-[#CBD5E1]">Target Facebook Page</span>
                  <select
                    value={fbStatus.selectedPageId ?? ''}
                    onChange={(e) => void handleSelectPage(e.target.value)}
                    disabled={busyAction !== null}
                    className="w-full px-3 py-2 rounded bg-[#0B0D10] border border-[#2A323F] text-[#F8FAFC] text-xs"
                  >
                    {fbStatus.pages.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.canPublish ? 'Can publish' : 'Missing permission'})
                      </option>
                    ))}
                  </select>
                </label>
                <div className="flex flex-col justify-end text-xs text-[#64748B]">
                  <span>
                    Selected: <span className="text-[#E2E8F0]">{selectedPage?.name ?? 'None'}</span>
                  </span>
                  {fbStatus.expiresAt && (
                    <span className="font-mono tabular-nums">
                      Token expires: {formatTimestamp(fbStatus.expiresAt)}
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* YouTube OAuth 2.0 connection (Admin-only) */}
      <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#F8FAFC]">YouTube publishing connection</h3>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              Google OAuth 2.0 Web Server flow for authorized YouTube uploads. Refresh tokens stay encrypted on the server.
            </p>
          </div>
          {isAdmin ? (
            <div className="flex flex-wrap items-center gap-2">
              <StatusText
                label={
                  loading
                    ? 'Checking'
                    : ytStatus?.connected
                      ? 'YouTube: Connected'
                      : 'YouTube: Not connected'
                }
                tone={
                  loading
                    ? 'muted'
                    : ytStatus?.connected
                      ? 'success'
                      : !ytStatus?.configured
                        ? 'warning'
                        : 'muted'
                }
              />
              {!ytStatus?.connected && (
                <button
                  type="button"
                  onClick={() => void handleConnectYouTube()}
                  disabled={busyAction !== null || !ytStatus?.configured}
                  className="px-3 py-1.5 text-xs font-medium rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white transition-colors"
                >
                  {busyAction === 'connect-yt' ? 'Connecting...' : 'Connect YouTube'}
                </button>
              )}
              {ytStatus?.connected && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleConnectYouTube()}
                    disabled={busyAction !== null || !ytStatus?.configured}
                    className="px-3 py-1.5 text-xs font-medium rounded border border-[#2A323F] text-[#CBD5E1] hover:bg-[#1A2029] disabled:opacity-50 transition-colors"
                  >
                    Reconnect
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDisconnectYouTube()}
                    disabled={busyAction !== null}
                    className="px-3 py-1.5 text-xs font-medium rounded border border-red-500/40 text-red-300 hover:bg-red-500/10 disabled:opacity-50 transition-colors"
                  >
                    Disconnect
                  </button>
                </>
              )}
            </div>
          ) : (
            <StatusText label="Admin only" tone="muted" />
          )}
        </div>

        {!isAdmin ? (
          <div className="text-xs text-[#94A3B8]">
            YouTube OAuth connection and channel authorization are restricted to administrator accounts.
          </div>
        ) : ytStatus ? (
          <div className="space-y-2.5 text-xs text-[#94A3B8]">
            <div>{ytStatus.note}</div>
            {ytStatus.connected && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-xs">
                <div>
                  Channel:{' '}
                  <span className="text-[#E2E8F0] font-medium">
                    {ytStatus.channelTitle || ytStatus.channelId || 'Authorized YouTube Channel'}
                  </span>
                </div>
                {ytStatus.updatedAt && (
                  <div className="font-mono tabular-nums text-[#64748B]">
                    Authorized: {formatTimestamp(ytStatus.updatedAt)}
                  </div>
                )}
              </div>
            )}
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-mono text-[#CBD5E1]">
              <span>Callback: {ytStatus.redirectUri}</span>
              <span>
                YouTube API quota: {ytStatus.apiQuota.dailyUsedUnits.toLocaleString()} /{' '}
                {ytStatus.apiQuota.dailyLimitUnits.toLocaleString()} units ({ytStatus.apiQuota.dayUtc})
              </span>
            </div>
            {!ytStatus.configured && ytStatus.missingEnvVars.length > 0 && (
              <div className="font-mono text-[11px] text-[#FCD34D]">
                Missing server env vars: {ytStatus.missingEnvVars.join(', ')}
              </div>
            )}
          </div>
        ) : null}
      </section>

      {/* Publishing composer */}
      <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Share2 className="w-4 h-4 text-[#94A3B8]" />
            <h3 className="text-sm font-semibold text-[#F8FAFC]">Publish verified video</h3>
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1.5 text-xs text-[#94A3B8] hover:text-[#F8FAFC]"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          <label className="block space-y-1">
            <span className="text-[#CBD5E1]">Verified artifact</span>
            <select
              value={selectedArtifactId}
              onChange={(e) => setSelectedArtifactId(e.target.value)}
              className="w-full px-3 py-2 rounded bg-[#0B0D10] border border-[#2A323F] text-[#F8FAFC]"
            >
              <option value="">Use HTTPS Cloudinary URL below</option>
              {verifiedArtifacts.map((art) => (
                <option key={art.id} value={art.id}>
                  {art.filename} ({art.id})
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-[#CBD5E1]">Cloudinary HTTPS video URL (optional if artifact selected)</span>
            <input
              type="url"
              value={customVideoUrl}
              onChange={(e) => setCustomVideoUrl(e.target.value)}
              placeholder="https://res.cloudinary.com/.../video/upload/..."
              className="w-full px-3 py-2 rounded bg-[#0B0D10] border border-[#2A323F] text-[#F8FAFC] placeholder:text-[#475569]"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[#CBD5E1]">Title</span>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={255}
              placeholder="Episode title"
              className="w-full px-3 py-2 rounded bg-[#0B0D10] border border-[#2A323F] text-[#F8FAFC] placeholder:text-[#475569]"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[#CBD5E1]">Thumbnail URL (optional)</span>
            <input
              type="url"
              value={thumbnailUrl}
              onChange={(e) => setThumbnailUrl(e.target.value)}
              placeholder="https://res.cloudinary.com/.../image/upload/..."
              className="w-full px-3 py-2 rounded bg-[#0B0D10] border border-[#2A323F] text-[#F8FAFC] placeholder:text-[#475569]"
            />
          </label>

          <label className="block space-y-1 sm:col-span-2">
            <span className="text-[#CBD5E1]">Description</span>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              placeholder="Full description for YouTube or Facebook Page video"
              className="w-full px-3 py-2 rounded bg-[#0B0D10] border border-[#2A323F] text-[#F8FAFC] placeholder:text-[#475569]"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[#CBD5E1]">Facebook caption (optional)</span>
            <input
              type="text"
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              placeholder="Short hook shown above hashtags"
              className="w-full px-3 py-2 rounded bg-[#0B0D10] border border-[#2A323F] text-[#F8FAFC] placeholder:text-[#475569]"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[#CBD5E1]">Hashtags (space or comma separated)</span>
            <input
              type="text"
              value={hashtagsText}
              onChange={(e) => setHashtagsText(e.target.value)}
              placeholder="#animation #frameforge #storytime"
              className="w-full px-3 py-2 rounded bg-[#0B0D10] border border-[#2A323F] text-[#F8FAFC] placeholder:text-[#475569]"
            />
          </label>

          <label className="block space-y-1 sm:col-span-2">
            <span className="text-[#CBD5E1]">Schedule publish time (optional, 10m–30d ahead)</span>
            <input
              type="datetime-local"
              value={scheduledPublishTime}
              onChange={(e) => setScheduledPublishTime(e.target.value)}
              className="w-full sm:w-auto px-3 py-2 rounded bg-[#0B0D10] border border-[#2A323F] text-[#F8FAFC]"
            />
          </label>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-medium text-[#CBD5E1]">Destinations</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-xs">
            {(['facebook_page', 'facebook_reel', 'youtube', 'manual_package'] as PublishPlatform[]).map((platform) => {
              const cfg = publishingProviders.find((p) => p.platform === platform);
              const checked = destinations.includes(platform);
              return (
                <label
                  key={platform}
                  className={`flex items-start gap-2 p-2.5 rounded border cursor-pointer transition-colors ${
                    checked
                      ? 'border-[#2563EB] bg-[#2563EB]/10 text-[#F8FAFC]'
                      : 'border-[#202630] bg-[#0B0D10] text-[#94A3B8]'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleDestination(platform)}
                    className="mt-0.5"
                  />
                  <div>
                    <div className="font-medium">{DESTINATION_LABELS[platform]}</div>
                    <div className="text-[11px] text-[#64748B]">
                      {cfg?.configured ? 'Credentials ready' : 'Not configured'}
                    </div>
                  </div>
                </label>
              );
            })}
          </div>
        </div>

        <label className="flex items-start gap-2 text-xs text-[#CBD5E1] cursor-pointer pt-1">
          <input
            type="checkbox"
            checked={ownerAuthorized}
            onChange={(e) => setOwnerAuthorized(e.target.checked)}
            className="mt-0.5"
          />
          <span>
            I authorize FrameForge to publish this verified video to the selected destination(s) using my connected account(s).
          </span>
        </label>

        {feedback && (
          <div
            className={`px-3 py-2 rounded border text-xs ${
              feedback.tone === 'success'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : feedback.tone === 'error'
                  ? 'border-red-500/30 bg-red-500/10 text-red-300'
                  : 'border-sky-500/30 bg-sky-500/10 text-sky-300'
            }`}
          >
            {feedback.text}
          </div>
        )}

        <div className="flex items-center justify-between gap-3 pt-1">
          <span className="text-[11px] text-[#64748B] font-mono">
            Idempotency key: {idempotencyKey}
          </span>
          <button
            type="button"
            onClick={() => void handlePublish()}
            disabled={busyAction !== null || !ownerAuthorized}
            className="px-4 py-2 text-xs font-medium rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white transition-colors"
          >
            {busyAction === 'publish' ? 'Publishing...' : 'Publish selected'}
          </button>
        </div>
      </section>

      {/* Publishing history & retry */}
      <section className="bg-[#12161B] border border-[#202630] rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-[#202630]">
          <h3 className="text-sm font-semibold text-[#F8FAFC]">Publishing jobs</h3>
        </div>
        {publishJobs.length === 0 ? (
          <div className="px-5 py-8 text-center text-xs text-[#94A3B8]">
            No publishing jobs recorded yet.
          </div>
        ) : (
          <div className="divide-y divide-[#202630] text-xs">
            {publishJobs.map((job) => {
              const hasFailure = job.results.some((r) => r.status === 'failed');
              return (
                <div key={job.id} className="px-5 py-4 space-y-2.5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <div className="font-medium text-[#F1F5F9]">{job.title}</div>
                      <div className="text-[11px] text-[#64748B] font-mono tabular-nums">
                        {job.id} · {formatTimestamp(job.createdAt)} · retries: {job.retryCount}
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <StatusText
                        label={job.overallStatus}
                        tone={
                          job.overallStatus === 'completed'
                            ? 'success'
                            : job.overallStatus === 'partial_failed'
                              ? 'warning'
                              : 'error'
                        }
                      />
                      {hasFailure && (
                        <button
                          type="button"
                          onClick={() => void handleRetryJob(job.id)}
                          disabled={busyAction !== null}
                          className="px-2.5 py-1 rounded border border-[#2A323F] text-[#CBD5E1] hover:bg-[#1A2029] disabled:opacity-50"
                        >
                          {busyAction === `retry-${job.id}` ? 'Retrying...' : 'Retry failed'}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {job.results.map((r) => (
                      <div key={r.platform} className="p-2.5 rounded bg-[#0B0D10] border border-[#202630] space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-[#E2E8F0]">
                            {DESTINATION_LABELS[r.platform]}
                          </span>
                          <StatusText
                            label={r.status}
                            tone={
                              r.status === 'published' || r.status === 'scheduled'
                                ? 'success'
                                : r.status === 'failed'
                                  ? 'error'
                                  : 'muted'
                            }
                          />
                        </div>
                        {r.pageName && (
                          <div className="text-[11px] text-[#64748B]">Target: {r.pageName}</div>
                        )}
                        {r.postUrl && (
                          <a
                            href={r.postUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] text-[#60A5FA] hover:underline"
                          >
                            View published post
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                        {r.error && (
                          <div className="text-[11px] text-red-300">{r.error}</div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
