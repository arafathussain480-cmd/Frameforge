import { useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, Image, Sparkles, XCircle } from 'lucide-react';
import { api, type AuthUser } from '../lib/api';
import type {
  FluxProviderConfigStatus,
  ImageUsageSummary,
  ProductionRun,
  ThumbnailAssetRecord,
  ThumbnailStyle,
} from '../types';
import { StatusText } from './StatusText';

interface ThumbnailStudioPanelProps {
  currentUser: AuthUser;
}

export function ThumbnailStudioPanel({ currentUser }: ThumbnailStudioPanelProps) {
  const canEdit = currentUser.role === 'admin' || currentUser.role === 'operator';
  const [thumbnails, setThumbnails] = useState<ThumbnailAssetRecord[]>([]);
  const [runs, setRuns] = useState<ProductionRun[]>([]);
  const [fluxConfig, setFluxConfig] = useState<FluxProviderConfigStatus | null>(null);
  const [quota, setQuota] = useState<ImageUsageSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'error' | 'success'; message: string } | null>(null);

  const [style, setStyle] = useState<ThumbnailStyle>('realistic_cinematic');
  const [productionRunId, setProductionRunId] = useState('');
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [brandLabel, setBrandLabel] = useState('FRAMEFORGE');

  const load = async () => {
    setLoading(true);
    try {
      const [thmRes, imgRes, runsRes] = await Promise.all([
        api.listThumbnails(),
        api.getImageStatus(),
        api.getProductionRuns().catch(() => ({ runs: [] as ProductionRun[] })),
      ]);
      setThumbnails(thmRes.thumbnails);
      setFluxConfig(imgRes.config);
      setQuota(imgRes.quota);
      setRuns(runsRes.runs);
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Failed to load Thumbnail Studio.',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handlePlan = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !prompt.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.planThumbnail({
        title: title.trim(),
        prompt: prompt.trim(),
        style,
        productionRunId: productionRunId || undefined,
        brandLabel: brandLabel.trim() || 'FRAMEFORGE',
      });
      setThumbnails((prev) => [res.thumbnail, ...prev]);
      setFeedback({
        tone: 'success',
        message: 'Thumbnail concept planned with Gemini (text-free FLUX background prompt).',
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Thumbnail planning failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleGenerate = async (thumbnail: ThumbnailAssetRecord) => {
    setBusyId(thumbnail.id);
    setFeedback(null);
    try {
      const res = await api.generateThumbnail({
        thumbnailId: thumbnail.id,
        style: thumbnail.style,
        headline: thumbnail.headlineText,
        brandLabel: thumbnail.brandLabel,
      });
      setThumbnails((prev) => prev.map((t) => (t.id === res.thumbnail.id ? res.thumbnail : t)));
      setFeedback({
        tone: 'success',
        message: 'FLUX background generated and composited with FrameForge SVG overlay. Awaiting approval.',
      });
      await load();
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Thumbnail generation failed.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleApprove = async (id: string) => {
    setBusyId(id);
    setFeedback(null);
    try {
      const res = await api.approveThumbnail(id);
      setThumbnails((prev) => prev.map((t) => (t.id === res.thumbnail.id ? res.thumbnail : t)));
      setFeedback({ tone: 'success', message: 'Thumbnail approved for episode use.' });
    } catch (err) {
      setFeedback({ tone: 'error', message: err instanceof Error ? err.message : 'Approval failed.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (id: string) => {
    setBusyId(id);
    setFeedback(null);
    try {
      const res = await api.rejectThumbnail(id, 'Rejected during owner review.');
      setThumbnails((prev) => prev.map((t) => (t.id === res.thumbnail.id ? res.thumbnail : t)));
      setFeedback({ tone: 'success', message: 'Thumbnail marked rejected.' });
    } catch (err) {
      setFeedback({ tone: 'error', message: err instanceof Error ? err.message : 'Reject failed.' });
    } finally {
      setBusyId(null);
    }
  };

  const getPreviewSrc = (t: ThumbnailAssetRecord): string | null => {
    if (t.compositedUrl && /^https:\/\//i.test(t.compositedUrl)) return t.compositedUrl;
    if (t.compositedSvg) {
      return `data:image/svg+xml;utf8,${encodeURIComponent(t.compositedSvg)}`;
    }
    if (t.backgroundUrl && /^https:\/\//i.test(t.backgroundUrl)) return t.backgroundUrl;
    return null;
  };

  return (
    <div className="space-y-6">
      <div className="pb-5 border-b border-[#202630] flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl lg:text-2xl font-semibold tracking-tight text-[#F8FAFC] flex items-center gap-2.5">
            <Image className="w-5 h-5 text-[#3B82F6]" />
            Thumbnail Studio
          </h2>
          <p className="mt-1 text-sm text-[#94A3B8]">
            Gemini plans a text-free visual concept, FLUX 2 Klein 4B generates the clean background, and FrameForge composites headline typography & branding in a separate SVG layer. Paid Imagen 3 fallback is disabled.
          </p>
        </div>
        <div className="flex flex-col items-end gap-1 text-xs">
          <StatusText
            label={fluxConfig?.configured ? 'FLUX configured' : 'FLUX not configured'}
            tone={fluxConfig?.configured ? 'success' : 'warning'}
          />
          <span className="text-[#64748B]">
            {quota?.settings.budgetVerified
              ? `Daily usage: ${quota.dailyUsed}/${quota.settings.dailyRequestLimit}`
              : 'Image budget unverified (generation blocked)'}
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

      {canEdit && (
        <form onSubmit={handlePlan} className="p-5 bg-[#12161B] border border-[#202630] rounded-lg space-y-4">
          <h3 className="text-sm font-semibold text-[#F8FAFC] border-b border-[#202630] pb-2.5">
            Plan new thumbnail concept (Gemini)
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <label className="block space-y-1 text-xs">
              <span className="text-[#CBD5E1]">Style Mode</span>
              <select
                value={style}
                onChange={(e) => setStyle(e.target.value as ThumbnailStyle)}
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F1A] border border-[#243047] text-[#F1F5F9] text-sm"
              >
                <option value="realistic_cinematic">Realistic Cinematic</option>
                <option value="2d_cartoon">2D Cartoon</option>
              </select>
            </label>
            <label className="block space-y-1 text-xs">
              <span className="text-[#CBD5E1]">Link Production Run (optional)</span>
              <select
                value={productionRunId}
                onChange={(e) => {
                  setProductionRunId(e.target.value);
                  const found = runs.find((r) => r.id === e.target.value);
                  if (found) {
                    setTitle(found.title);
                    setPrompt(found.prompt);
                    setStyle(found.mode);
                  }
                }}
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F1A] border border-[#243047] text-[#F1F5F9] text-sm"
              >
                <option value="">Standalone thumbnail</option>
                {runs.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title} ({r.mode})
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1 text-xs">
              <span className="text-[#CBD5E1]">Brand Badge Text</span>
              <input
                value={brandLabel}
                onChange={(e) => setBrandLabel(e.target.value)}
                maxLength={28}
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F1A] border border-[#243047] text-[#F1F5F9] text-sm"
              />
            </label>
          </div>

          <label className="block space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Episode Title</span>
            <input
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Signal at Midnight"
              className="w-full px-3 py-2 rounded-lg bg-[#0B0F1A] border border-[#243047] text-[#F1F5F9] text-sm"
            />
          </label>

          <label className="block space-y-1 text-xs">
            <span className="text-[#CBD5E1]">Scene / Concept Prompt</span>
            <textarea
              required
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Describe the emotional focal subject and environment. Headline text is composited separately."
              className="w-full px-3 py-2 rounded-lg bg-[#0B0F1A] border border-[#243047] text-[#F1F5F9] text-sm"
            />
          </label>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busy || !title.trim() || !prompt.trim()}
              className="px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-sm font-medium text-white cursor-pointer"
            >
              {busy ? 'Planning...' : 'Plan Concept with Gemini'}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="text-sm text-[#94A3B8]">Loading thumbnails...</div>
      ) : thumbnails.length === 0 ? (
        <div className="p-6 bg-[#12161B] border border-[#202630] rounded-lg text-sm text-[#94A3B8]">
          No thumbnail concepts yet. Plan a concept above to preview text-free FLUX prompt engineering and separate SVG headline composition.
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {thumbnails.map((t) => {
            const previewSrc = getPreviewSrc(t);
            return (
              <section
                key={t.id}
                className="p-4 bg-[#12161B] border border-[#202630] rounded-lg space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-[#F8FAFC]">{t.concept.title}</h3>
                    <div className="text-[11px] font-mono text-[#64748B]">
                      {t.style} · headline: &ldquo;{t.headlineText}&rdquo;
                    </div>
                  </div>
                  <StatusText
                    label={t.status}
                    tone={
                      t.approvalStatus === 'approved'
                        ? 'success'
                        : t.approvalStatus === 'rejected' || t.status === 'failed'
                          ? 'error'
                          : 'warning'
                    }
                  />
                </div>

                {previewSrc ? (
                  <div className="aspect-video rounded-lg overflow-hidden border border-[#1E293B] bg-[#070A12]">
                    <img
                      src={previewSrc}
                      alt={t.concept.title}
                      className="w-full h-full object-cover"
                    />
                  </div>
                ) : (
                  <div className="aspect-video rounded-lg border border-dashed border-[#243047] bg-[#0B0F1A] flex items-center justify-center p-4 text-center text-xs text-[#64748B]">
                    Background image not generated yet. Text-free prompt ready for FLUX 2 Klein 4B.
                  </div>
                )}

                <p className="text-xs text-[#94A3B8] line-clamp-3" title={t.concept.imagePrompt}>
                  {t.concept.imagePrompt}
                </p>

                {t.error && (
                  <div className="text-xs text-[#FCA5A5] bg-[#231416] border border-[#5C2328] rounded p-2">
                    {t.error}
                  </div>
                )}

                {canEdit && (
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#202630]">
                    <button
                      type="button"
                      disabled={busyId === t.id || !fluxConfig?.configured || !quota?.settings.budgetVerified}
                      onClick={() => void handleGenerate(t)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1F2937] hover:bg-[#2B374A] disabled:opacity-45 border border-[#334155] text-xs font-medium text-[#E2E8F0] cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-[#F59E0B]" />
                      {busyId === t.id
                        ? 'Generating...'
                        : previewSrc
                          ? 'Regenerate FLUX Background'
                          : 'Generate FLUX Background'}
                    </button>

                    {previewSrc && t.approvalStatus !== 'approved' && (
                      <button
                        type="button"
                        disabled={busyId === t.id}
                        onClick={() => void handleApprove(t.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#102017] hover:bg-[#163022] border border-[#1F4A31] text-xs font-medium text-[#86EFAC] cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Approve
                      </button>
                    )}

                    {t.approvalStatus !== 'rejected' && (
                      <button
                        type="button"
                        disabled={busyId === t.id}
                        onClick={() => void handleReject(t.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1E1416] hover:bg-[#2F1A1D] border border-[#452126] text-xs font-medium text-[#FCA5A5] cursor-pointer"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        Reject
                      </button>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
