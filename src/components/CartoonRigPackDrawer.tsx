import { useEffect, useMemo, useState, type ChangeEvent } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, Download, Upload, AlertTriangle } from 'lucide-react';
import { api, type CartoonCharacterPackStatus } from '../lib/api';

interface CartoonRigPackDrawerProps {
  characterId: string;
  characterName: string;
  canEdit: boolean;
}

type OriginType = 'manual_artist_png' | 'consumer_web_ai_export' | 'offline_cpu_cutout';

export function CartoonRigPackDrawer({
  characterId,
  characterName,
  canEdit,
}: CartoonRigPackDrawerProps) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [pack, setPack] = useState<CartoonCharacterPackStatus | null>(null);
  const [selectedSlot, setSelectedSlot] = useState('fullBodyReference');
  const [originType, setOriginType] = useState<OriginType>('manual_artist_png');
  const [originTool, setOriginTool] = useState('');
  const [licenseNote, setLicenseNote] = useState('Verified rights confirmed for FrameForge $0 production.');
  const [licenseConfirmed, setLicenseConfirmed] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'error' | 'success'; message: string } | null>(null);

  const loadPack = async () => {
    setLoading(true);
    try {
      const res = await api.getCharacterCartoonPack(characterId);
      setPack(res.pack);
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Failed to inspect 2D rig pack.',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open && !pack && !loading) {
      void loadPack();
    }
  }, [open]);

  const slotGroups = useMemo(() => {
    const slots = pack?.slots ?? [];
    return {
      reference: slots.filter((s) => s.category === 'reference'),
      part: slots.filter((s) => s.category === 'part'),
      expression: slots.filter((s) => s.category === 'expression'),
      viseme: slots.filter((s) => s.category === 'viseme'),
      view_part: slots.filter((s) => s.category === 'view_part'),
    };
  }, [pack]);

  const readySlots = useMemo(
    () => (pack?.slots ?? []).filter((s) => s.validTransparentPng),
    [pack],
  );

  const handleDownloadSpec = () => {
    if (!pack?.specTemplate) return;
    const blob = new Blob([JSON.stringify(pack.specTemplate, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${characterId}-character-pack.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleUploadPng = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.type !== 'image/png') {
      setFeedback({ tone: 'error', message: 'Only transparent PNG files are allowed for 2D rig parts.' });
      return;
    }
    if (!licenseConfirmed) {
      setFeedback({ tone: 'error', message: 'Confirm commercial/usage rights before uploading.' });
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setFeedback({ tone: 'error', message: 'PNG file must be 10 MB or smaller.' });
      return;
    }

    setUploading(true);
    setFeedback(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Failed to read selected PNG file.'));
        reader.readAsDataURL(file);
      });
      const res = await api.uploadCharacterCartoonPackAsset(characterId, {
        slot: selectedSlot,
        imageBase64: dataUrl,
        originType,
        originTool: originTool.trim() || 'manual-upload',
        licenseNote: licenseNote.trim(),
        licenseConfirmed: true,
        costUsd: 0,
      });
      setPack(res.pack);
      setFeedback({
        tone: 'success',
        message: `Verified & imported ${res.uploaded.slot} (${res.uploaded.width}×${res.uploaded.height}, sha256 ${res.uploaded.sha256.slice(0, 12)}...).`,
      });
    } catch (err) {
      setFeedback({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Rig asset upload failed.',
      });
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="pt-3 border-t border-[#202630] space-y-3">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#0F172A] hover:bg-[#162038] border border-[#24324D] text-xs font-medium text-[#E2E8F0] cursor-pointer"
      >
        <span className="flex items-center gap-2">
          {pack?.readyForStrictRasterRender ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-[#34D399]" />
          ) : (
            <AlertTriangle className="w-3.5 h-3.5 text-[#FBBF24]" />
          )}
          2D Cartoon Rig Pack &amp; Missing Assets ({characterName})
        </span>
        {open ? <ChevronUp className="w-4 h-4 text-[#94A3B8]" /> : <ChevronDown className="w-4 h-4 text-[#94A3B8]" />}
      </button>

      {open && (
        <div className="p-3.5 rounded-lg bg-[#0B0F1A] border border-[#1E293B] space-y-4 text-xs">
          {loading && <p className="text-[#94A3B8]">Inspecting verified PNG cache...</p>}

          {feedback && (
            <div
              className={`px-3 py-2 rounded border ${
                feedback.tone === 'error'
                  ? 'bg-[#231416] border-[#5C2328] text-[#FCA5A5]'
                  : 'bg-[#102017] border-[#1F4A31] text-[#86EFAC]'
              }`}
            >
              {feedback.message}
            </div>
          )}

          {pack && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="p-2.5 rounded bg-[#12161B] border border-[#202630]">
                  <div className="text-[11px] text-[#64748B]">Full-Body Ref</div>
                  <div className={`font-semibold mt-0.5 ${pack.summary.fullBodyReady ? 'text-[#86EFAC]' : 'text-[#FCD34D]'}`}>
                    {pack.summary.fullBodyReady ? '1 / 1 ready' : '0 / 1 missing'}
                  </div>
                </div>
                <div className="p-2.5 rounded bg-[#12161B] border border-[#202630]">
                  <div className="text-[11px] text-[#64748B]">Body Parts</div>
                  <div className={`font-semibold mt-0.5 ${pack.summary.partsReady === pack.summary.partsTotal ? 'text-[#86EFAC]' : 'text-[#FCD34D]'}`}>
                    {pack.summary.partsReady} / {pack.summary.partsTotal}
                  </div>
                </div>
                <div className="p-2.5 rounded bg-[#12161B] border border-[#202630]">
                  <div className="text-[11px] text-[#64748B]">Expressions</div>
                  <div className={`font-semibold mt-0.5 ${pack.summary.expressionsReady === pack.summary.expressionsTotal ? 'text-[#86EFAC]' : 'text-[#FCD34D]'}`}>
                    {pack.summary.expressionsReady} / {pack.summary.expressionsTotal}
                  </div>
                </div>
                <div className="p-2.5 rounded bg-[#12161B] border border-[#202630]">
                  <div className="text-[11px] text-[#64748B]">Lip-Sync Visemes</div>
                  <div className={`font-semibold mt-0.5 ${pack.summary.visemesReady === pack.summary.visemesTotal ? 'text-[#86EFAC]' : 'text-[#FCD34D]'}`}>
                    {pack.summary.visemesReady} / {pack.summary.visemesTotal}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#94A3B8]">
                <span className="font-mono break-all">
                  Identity key: {pack.characterIdentityKey.slice(0, 16)}...
                </span>
                <button
                  type="button"
                  onClick={handleDownloadSpec}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#141E33] hover:bg-[#1B2945] border border-[#253658] text-[#E2E8F0] cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download character-pack.json
                </button>
              </div>

              {pack.provenance && (
                <div className="p-2.5 rounded bg-[#101826] border border-[#223047] text-[11px] text-[#CBD5E1] space-y-1">
                  <div className="font-medium text-[#93C5FD]">SHA-256 Provenance ($0 verified)</div>
                  <div>
                    Source: {pack.provenance.originType} ({pack.provenance.originTool}) · Assets tracked:{' '}
                    {Object.keys(pack.provenance.assetChecksumsSha256).length} · Cost: ${pack.provenance.costUsd}
                  </div>
                  <div className="text-[#94A3B8]">{pack.provenance.licenseNote}</div>
                </div>
              )}

              {(pack.missingParts.length > 0 || pack.missingExpressions.length > 0 || pack.missingVisemes.length > 0) && (
                <div className="p-2.5 rounded bg-[#1D160C] border border-[#4D3717] text-[11px] text-[#FDE68A] space-y-1">
                  <div className="font-semibold">Explicitly missing assets (never fabricated):</div>
                  {pack.missingParts.length > 0 && (
                    <div>Parts ({pack.missingParts.length}): {pack.missingParts.slice(0, 8).join(', ')}{pack.missingParts.length > 8 ? '...' : ''}</div>
                  )}
                  {pack.missingExpressions.length > 0 && (
                    <div>Expressions ({pack.missingExpressions.length}): {pack.missingExpressions.slice(0, 6).join(', ')}{pack.missingExpressions.length > 6 ? '...' : ''}</div>
                  )}
                  {pack.missingVisemes.length > 0 && (
                    <div>Visemes ({pack.missingVisemes.length}): {pack.missingVisemes.join(', ')}</div>
                  )}
                </div>
              )}

              {canEdit && (
                <div className="p-3 rounded bg-[#12161B] border border-[#202630] space-y-3">
                  <div className="font-medium text-[#F8FAFC]">Upload verified transparent PNG slot</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <label className="space-y-1">
                      <span className="text-[11px] text-[#94A3B8]">Asset slot</span>
                      <select
                        value={selectedSlot}
                        onChange={(e) => setSelectedSlot(e.target.value)}
                        className="w-full px-2.5 py-2 rounded bg-[#0B0F1A] border border-[#253145] text-[#F8FAFC]"
                      >
                        <optgroup label="Reference">
                          {slotGroups.reference.map((s) => (
                            <option key={s.slot} value={s.slot}>
                              {s.validTransparentPng ? '✓ ' : '○ '}full-body-reference.png
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="Body parts (26)">
                          {slotGroups.part.map((s) => (
                            <option key={s.slot} value={s.slot}>
                              {s.validTransparentPng ? '✓ ' : '○ '}{s.slot.replace('parts.', '')}
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="Facial expressions (9×3)">
                          {slotGroups.expression.map((s) => (
                            <option key={s.slot} value={s.slot}>
                              {s.validTransparentPng ? '✓ ' : '○ '}{s.slot.replace('expressions.', '')}
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="Lip-sync visemes (8)">
                          {slotGroups.viseme.map((s) => (
                            <option key={s.slot} value={s.slot}>
                              {s.validTransparentPng ? '✓ ' : '○ '}{s.slot.replace('visemes.', '')}
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="Additional view parts">
                          {slotGroups.view_part.map((s) => (
                            <option key={s.slot} value={s.slot}>
                              {s.validTransparentPng ? '✓ ' : '○ '}{s.slot.replace('views.', '')}
                            </option>
                          ))}
                        </optgroup>
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11px] text-[#94A3B8]">Origin type</span>
                      <select
                        value={originType}
                        onChange={(e) => setOriginType(e.target.value as OriginType)}
                        className="w-full px-2.5 py-2 rounded bg-[#0B0F1A] border border-[#253145] text-[#F8FAFC]"
                      >
                        <option value="manual_artist_png">Manual artist PNG</option>
                        <option value="consumer_web_ai_export">Consumer web AI export</option>
                        <option value="offline_cpu_cutout">Offline CPU cutout</option>
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11px] text-[#94A3B8]">Origin tool / artist</span>
                      <input
                        value={originTool}
                        onChange={(e) => setOriginTool(e.target.value)}
                        placeholder="e.g., Krita, Inkscape, artist name"
                        className="w-full px-2.5 py-2 rounded bg-[#0B0F1A] border border-[#253145] text-[#F8FAFC]"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11px] text-[#94A3B8]">License note</span>
                      <input
                        value={licenseNote}
                        onChange={(e) => setLicenseNote(e.target.value)}
                        className="w-full px-2.5 py-2 rounded bg-[#0B0F1A] border border-[#253145] text-[#F8FAFC]"
                      />
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 text-[11px] text-[#CBD5E1] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={licenseConfirmed}
                        onChange={(e) => setLicenseConfirmed(e.target.checked)}
                      />
                      I confirm usage rights and $0 cost for this PNG.
                    </label>
                    <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#1E3A8A] hover:bg-[#2547A8] text-white font-medium cursor-pointer">
                      <Upload className="w-3.5 h-3.5" />
                      {uploading ? 'Validating...' : 'Select Transparent PNG'}
                      <input
                        type="file"
                        accept="image/png"
                        className="hidden"
                        disabled={uploading}
                        onChange={(e) => void handleUploadPng(e)}
                      />
                    </label>
                  </div>
                  {originType === 'offline_cpu_cutout' && (
                    <p className="text-[11px] text-[#FBBF24]">
                      Note: CPU background removal strips backgrounds only—it does not guarantee identity consistency or create missing parts/visemes.
                    </p>
                  )}
                </div>
              )}

              {readySlots.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[11px] text-[#94A3B8]">
                    Verified transparent PNG previews ({readySlots.length})
                  </div>
                  <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                    {readySlots.slice(0, 12).map((s) => (
                      <div
                        key={s.slot}
                        className="p-1.5 rounded border border-[#24324D] bg-[repeating-conic-gradient(#1f2937_0%_25%,#111827_0%_50%)] bg-[length:12px_12px]"
                        title={`${s.slot} (${s.width}x${s.height})`}
                      >
                        <img
                          src={api.getCharacterCartoonPackPreviewUrl(characterId, s.slot)}
                          alt={s.slot}
                          className="w-full h-14 object-contain"
                        />
                        <div className="mt-1 text-[10px] text-[#E2E8F0] truncate bg-[#0B0F1A]/85 px-1 rounded">
                          {s.slot.replace(/^(parts|visemes|expressions|views)\./, '')}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
