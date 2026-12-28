import { useEffect, useState, type ChangeEvent } from 'react';
import { api, formatBytes } from '../lib/api';
import type {
  ChannelMediaSettings,
  LogoPosition,
  LogoSize,
  SubtitleStyle,
  SubtitleTextSize,
} from '../types';
import { StatusText } from './StatusText';

interface ChannelMediaSettingsCardProps {
  isAdmin: boolean;
}

const POSITION_CLASSES: Record<LogoPosition, string> = {
  top_right: 'top-3 right-3',
  top_left: 'top-3 left-3',
  bottom_right: 'bottom-3 right-3',
  bottom_left: 'bottom-3 left-3',
};

const SIZE_WIDTH_CLASSES: Record<LogoSize, string> = {
  small: 'w-14',
  medium: 'w-20',
  large: 'w-28',
};

export function ChannelMediaSettingsCard({ isAdmin }: ChannelMediaSettingsCardProps) {
  const [settings, setSettings] = useState<ChannelMediaSettings | null>(null);
  const [pendingLogoDataUrl, setPendingLogoDataUrl] = useState<string | null>(null);
  const [pendingLogoName, setPendingLogoName] = useState<string | null>(null);
  const [consentedText, setConsentedText] = useState('');
  const [saving, setSaving] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    api
      .getMediaSettings()
      .then((res) => {
        setSettings(res);
        setConsentedText((res.policy.realPeopleConsented ?? []).join(', '));
      })
      .catch(() => {});
  }, []);

  if (!settings) {
    return (
      <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg">
        <p className="text-xs text-[#64748B]">Loading subtitle, watermark, and policy settings...</p>
      </section>
    );
  }

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    setFeedback(null);
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setFeedback({
        tone: 'error',
        text: 'Only PNG (transparent recommended), JPEG, or WebP images are allowed.',
      });
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setFeedback({
        tone: 'error',
        text: `Logo is too large (${Math.round(file.size / 1024)} KB). Maximum size is 2 MB.`,
      });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setPendingLogoDataUrl(reader.result);
        setPendingLogoName(file.name);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleUploadPendingLogo = async () => {
    if (!pendingLogoDataUrl || !pendingLogoName || !isAdmin) return;
    setUploadingLogo(true);
    setFeedback(null);
    try {
      const updated = await api.uploadChannelLogo({
        dataUrl: pendingLogoDataUrl,
        originalName: pendingLogoName,
        position: settings.logo.position,
        size: settings.logo.size,
        opacity: settings.logo.opacity,
      });
      setSettings(updated);
      setPendingLogoDataUrl(null);
      setPendingLogoName(null);
      setFeedback({ tone: 'success', text: 'Channel logo uploaded and saved for future videos.' });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Logo upload failed.',
      });
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleRemoveLogo = async () => {
    if (!isAdmin) return;
    setUploadingLogo(true);
    setFeedback(null);
    try {
      const updated = await api.deleteChannelLogo();
      setSettings(updated);
      setPendingLogoDataUrl(null);
      setPendingLogoName(null);
      setFeedback({ tone: 'success', text: 'Channel logo removed.' });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to remove logo.',
      });
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleSave = async () => {
    if (!isAdmin) return;
    setSaving(true);
    setFeedback(null);
    try {
      const consented = consentedText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const updated = await api.updateMediaSettings({
        subtitles: settings.subtitles,
        logo: {
          enabled: settings.logo.enabled,
          position: settings.logo.position,
          size: settings.logo.size,
          opacity: settings.logo.opacity,
        },
        policy: {
          madeForKids: settings.policy.madeForKids,
          realPeopleConsented: consented,
        },
      });
      setSettings(updated);
      setConsentedText(updated.policy.realPeopleConsented.join(', '));
      setFeedback({ tone: 'success', text: 'Subtitle, watermark, and policy settings saved.' });
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to save media settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const previewImgSrc = pendingLogoDataUrl ?? settings.logoUrl ?? null;

  return (
    <section className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#202630]">
        <div>
          <h3 className="text-base font-semibold text-[#F8FAFC]">
            Subtitles, Channel Logo & Policy Defaults
          </h3>
          <p className="text-xs text-[#94A3B8] mt-0.5">
            Applied during final video assembly only — cached scenes stay clean so retries never double-burn subtitles or logos.
          </p>
        </div>
        <StatusText
          label={settings.subtitles.enabled ? 'Subtitles On' : 'Subtitles Off'}
          tone={settings.subtitles.enabled ? 'success' : 'muted'}
        />
      </div>

      {feedback && (
        <div
          className={`px-3 py-2 rounded-lg border text-xs ${
            feedback.tone === 'error'
              ? 'bg-[#231416] border-[#5C2328] text-[#FCA5A5]'
              : 'bg-[#102017] border-[#1F4A31] text-[#86EFAC]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Subtitles settings */}
      <div className="space-y-3">
        <h4 className="text-sm font-semibold text-[#E2E8F0]">Automatic Subtitles</h4>
        <p className="text-xs text-[#64748B]">
          Cartoon episodes burn Bangla subtitles (Noto Sans Bengali); realistic videos burn English subtitles. Sidecar .srt is saved alongside every video.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
          <label className="flex items-center gap-2.5 min-h-[42px] text-xs text-[#E2E8F0] cursor-pointer">
            <input
              type="checkbox"
              disabled={!isAdmin}
              checked={settings.subtitles.enabled}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  subtitles: { ...settings.subtitles, enabled: e.target.checked },
                })
              }
              className="w-4 h-4 accent-[#2563EB]"
            />
            <span>Burn subtitles into final video</span>
          </label>
          <label className="block text-xs">
            <span className="text-[#94A3B8]">Style</span>
            <select
              disabled={!isAdmin}
              value={settings.subtitles.style}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  subtitles: {
                    ...settings.subtitles,
                    style: e.target.value as SubtitleStyle,
                  },
                })
              }
              className="mt-1 w-full min-h-[40px] px-3 bg-[#0B0D10] border border-[#262E3A] rounded-lg text-xs text-[#F1F5F9]"
            >
              <option value="word_highlight">Word-by-word highlight (karaoke)</option>
              <option value="full_line">Full line</option>
            </select>
          </label>
          <label className="block text-xs">
            <span className="text-[#94A3B8]">Text size</span>
            <select
              disabled={!isAdmin}
              value={settings.subtitles.textSize}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  subtitles: {
                    ...settings.subtitles,
                    textSize: e.target.value as SubtitleTextSize,
                  },
                })
              }
              className="mt-1 w-full min-h-[40px] px-3 bg-[#0B0D10] border border-[#262E3A] rounded-lg text-xs text-[#F1F5F9]"
            >
              <option value="small">Small</option>
              <option value="medium">Medium</option>
              <option value="large">Large</option>
            </select>
          </label>
        </div>
      </div>

      {/* Logo watermark settings */}
      <div className="pt-4 border-t border-[#202630] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-semibold text-[#E2E8F0]">Channel Logo Watermark</h4>
          {settings.logo.logo && (
            <span className="text-[11px] font-mono text-[#64748B]">
              {settings.logo.logo.originalName} ({formatBytes(settings.logo.logo.sizeBytes)})
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="space-y-3">
            <label className="flex items-center gap-2.5 text-xs text-[#E2E8F0] cursor-pointer">
              <input
                type="checkbox"
                disabled={!isAdmin}
                checked={settings.logo.enabled}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    logo: { ...settings.logo, enabled: e.target.checked },
                  })
                }
                className="w-4 h-4 accent-[#2563EB]"
              />
              <span>Apply logo watermark automatically (cartoon & realistic)</span>
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs">
                <span className="text-[#94A3B8]">Position</span>
                <select
                  disabled={!isAdmin}
                  value={settings.logo.position}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      logo: { ...settings.logo, position: e.target.value as LogoPosition },
                    })
                  }
                  className="mt-1 w-full min-h-[40px] px-3 bg-[#0B0D10] border border-[#262E3A] rounded-lg text-xs text-[#F1F5F9]"
                >
                  <option value="top_right">Top-right (default)</option>
                  <option value="top_left">Top-left</option>
                  <option value="bottom_right">Bottom-right</option>
                  <option value="bottom_left">Bottom-left</option>
                </select>
              </label>
              <label className="block text-xs">
                <span className="text-[#94A3B8]">Size</span>
                <select
                  disabled={!isAdmin}
                  value={settings.logo.size}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      logo: { ...settings.logo, size: e.target.value as LogoSize },
                    })
                  }
                  className="mt-1 w-full min-h-[40px] px-3 bg-[#0B0D10] border border-[#262E3A] rounded-lg text-xs text-[#F1F5F9]"
                >
                  <option value="small">Small (default)</option>
                  <option value="medium">Medium</option>
                  <option value="large">Large</option>
                </select>
              </label>
            </div>

            <label className="block text-xs">
              <span className="text-[#94A3B8]">
                Opacity ({Math.round(settings.logo.opacity * 100)}%)
              </span>
              <input
                type="range"
                min={0.15}
                max={1}
                step={0.05}
                disabled={!isAdmin}
                value={settings.logo.opacity}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    logo: { ...settings.logo, opacity: Number(e.target.value) },
                  })
                }
                className="mt-1.5 w-full accent-[#2563EB]"
              />
            </label>

            {isAdmin && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <label className="inline-flex items-center px-3 py-2 rounded-lg bg-[#1E2530] hover:bg-[#273140] text-xs text-[#E2E8F0] cursor-pointer">
                  <span>Choose logo (PNG/JPEG/WebP, max 2 MB)</span>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={handleFileChange}
                    className="sr-only"
                  />
                </label>
                {pendingLogoDataUrl && (
                  <button
                    type="button"
                    disabled={uploadingLogo}
                    onClick={() => void handleUploadPendingLogo()}
                    className="px-3 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-medium text-white disabled:opacity-50 cursor-pointer"
                  >
                    {uploadingLogo ? 'Uploading...' : 'Upload Logo'}
                  </button>
                )}
                {settings.logo.logo && (
                  <button
                    type="button"
                    disabled={uploadingLogo}
                    onClick={() => void handleRemoveLogo()}
                    className="px-3 py-2 rounded-lg bg-[#2C1518] hover:bg-[#3F1D22] text-xs text-[#FCA5A5] disabled:opacity-50 cursor-pointer"
                  >
                    Remove
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Live 16:9 placement preview */}
          <div className="space-y-1.5">
            <span className="text-[11px] text-[#94A3B8]">
              Preview {pendingLogoDataUrl ? '(unsaved image — click Upload Logo)' : ''}
            </span>
            <div className="relative aspect-video w-full rounded-lg border border-[#262E3A] bg-gradient-to-br from-[#0F172A] via-[#1E293B] to-[#0B0D10] overflow-hidden flex items-end justify-center p-3">
              {previewImgSrc && settings.logo.enabled ? (
                <img
                  src={previewImgSrc}
                  alt="Channel logo preview"
                  className={`absolute object-contain pointer-events-none ${POSITION_CLASSES[settings.logo.position]} ${SIZE_WIDTH_CLASSES[settings.logo.size]}`}
                  style={{ opacity: settings.logo.opacity }}
                />
              ) : (
                <span className="absolute top-3 right-3 text-[10px] font-mono text-[#64748B]">
                  {settings.logo.enabled ? 'No logo uploaded' : 'Logo disabled'}
                </span>
              )}
              {settings.subtitles.enabled && (
                <div
                  className={`text-center font-semibold text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.95)] ${
                    settings.subtitles.textSize === 'large'
                      ? 'text-sm'
                      : settings.subtitles.textSize === 'small'
                        ? 'text-[10px]'
                        : 'text-xs'
                  }`}
                >
                  <span>বাংলা </span>
                  <span className={settings.subtitles.style === 'word_highlight' ? 'text-[#FFD400]' : 'text-white'}>
                    সাবটাইটেল
                  </span>
                  <span> প্রিভিউ</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Channel Policy Defaults */}
      <div className="pt-4 border-t border-[#202630] space-y-3">
        <h4 className="text-sm font-semibold text-[#E2E8F0]">Channel Policy Check Defaults</h4>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
          <label className="flex items-center gap-2.5 min-h-[42px] text-xs text-[#E2E8F0] cursor-pointer">
            <input
              type="checkbox"
              disabled={!isAdmin}
              checked={settings.policy.madeForKids}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  policy: { ...settings.policy, madeForKids: e.target.checked },
                })
              }
              className="w-4 h-4 accent-[#2563EB]"
            />
            <span>Channel content is Made for Kids (default: no)</span>
          </label>
          <label className="block text-xs">
            <span className="text-[#94A3B8]">
              Real people with recorded consent (comma-separated names)
            </span>
            <input
              type="text"
              disabled={!isAdmin}
              value={consentedText}
              onChange={(e) => setConsentedText(e.target.value)}
              placeholder="e.g., Jane Doe, John Smith"
              className="mt-1 w-full min-h-[40px] px-3 bg-[#0B0D10] border border-[#262E3A] rounded-lg text-xs text-[#F1F5F9]"
            />
          </label>
        </div>
      </div>

      {isAdmin && (
        <div className="pt-2">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="min-h-[40px] px-4 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg disabled:opacity-60 cursor-pointer"
          >
            {saving ? 'Saving...' : 'Save Subtitle, Logo & Policy Settings'}
          </button>
        </div>
      )}
    </section>
  );
}
