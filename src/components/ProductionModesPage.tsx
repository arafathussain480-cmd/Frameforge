import { ArrowRight } from 'lucide-react';
import type { NavSection, SystemStatus } from '../types';
import { StatusText } from './StatusText';

interface ProductionModesPageProps {
  status: SystemStatus | null;
  onOpenTestLab: (tab: '2d' | 'realistic') => void;
  onNavigate: (section: NavSection) => void;
}

export function ProductionModesPage({ status, onOpenTestLab }: ProductionModesPageProps) {
  const workerConfigured = status?.worker.configured ?? false;
  const twoDStatus = !workerConfigured
    ? { label: 'Worker not configured', tone: 'warning' as const }
    : status?.engineStatus.cartoon2d.status === 'verified'
      ? { label: 'Test verified', tone: 'success' as const }
      : status?.engineStatus.cartoon2d.status === 'failed'
        ? { label: 'Last test failed', tone: 'error' as const }
        : { label: 'Not tested', tone: 'muted' as const };

  const realisticStatus =
    status?.engineStatus.realisticCinematic.status === 'provider_verified'
      ? { label: 'Free provider verified', tone: 'success' as const }
      : { label: 'Not tested', tone: 'muted' as const };

  return (
    <div className="space-y-6">
      <div className="pb-5 border-b border-[#202630]">
        <h2 className="text-xl lg:text-2xl font-semibold tracking-tight text-[#F8FAFC]">
          Two independent production modes
        </h2>
        <p className="mt-1.5 text-sm text-[#94A3B8] max-w-3xl">
          Both pipelines share this dashboard, job queue, and cost protection controls, but their rendering engines remain strictly separated and are never merged into a single pipeline.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* Mode A: 2D Cartoon Animation */}
        <article className="bg-[#12161B] border border-[#202630] rounded-lg p-6 flex flex-col justify-between gap-6">
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-[#202630]">
              <div>
                <div className="text-xs text-[#64748B]">Mode A · Independent vector pipeline</div>
                <h3 className="mt-1 text-lg font-semibold text-[#F8FAFC]">2D Cartoon Animation</h3>
              </div>
              <StatusText label={twoDStatus.label} tone={twoDStatus.tone} />
            </div>

            <p className="text-sm text-[#CBD5E1] leading-relaxed">
              Genuine 2D character animation evaluated frame-by-frame on a remote Linux worker. Static slideshows and camera zoom tricks are prohibited.
            </p>

            <dl className="space-y-2.5 text-sm">
              <div className="flex justify-between gap-4 py-1.5 border-b border-[#1B212A]">
                <dt className="text-[#94A3B8]">Primary test engine</dt>
                <dd className="text-[#F1F5F9] font-medium">Synfig CLI</dd>
              </div>
              <div className="flex justify-between gap-4 py-1.5 border-b border-[#1B212A]">
                <dt className="text-[#94A3B8]">Secondary candidate</dt>
                <dd className="text-[#F1F5F9] font-medium">OpenToonz</dd>
              </div>
              <div className="flex justify-between gap-4 py-1.5 border-b border-[#1B212A]">
                <dt className="text-[#94A3B8]">Encoding & validation</dt>
                <dd className="text-[#F1F5F9] font-medium">FFmpeg + ffprobe</dd>
              </div>
              <div className="flex justify-between gap-4 py-1.5 border-b border-[#1B212A]">
                <dt className="text-[#94A3B8]">Execution target</dt>
                <dd className="text-[#F1F5F9] font-medium">Remote Linux worker</dd>
              </div>
            </dl>

            <div>
              <div className="text-xs font-medium text-[#94A3B8] mb-2">Target capabilities (roadmap)</div>
              <ul className="grid grid-cols-1 sm:grid-cols-2 gap-y-1.5 gap-x-4 text-sm text-[#CBD5E1]">
                <li>Character rigging</li>
                <li>Walking and running</li>
                <li>Talking and lip-sync</li>
                <li>Facial expressions</li>
                <li>Hand and body gestures</li>
                <li>Backgrounds & transitions</li>
              </ul>
            </div>
          </div>

          <div className="pt-4 border-t border-[#202630] flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-[#64748B]">First implementation target</span>
            <button
              type="button"
              onClick={() => onOpenTestLab('2d')}
              className="min-h-[44px] px-4 py-2 inline-flex items-center gap-2 text-sm font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              <span>Open 2D Engine Test</span>
              <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
            </button>
          </div>
        </article>

        {/* Mode B: Realistic Cinematic Video */}
        <article className="bg-[#12161B] border border-[#202630] rounded-lg p-6 flex flex-col justify-between gap-6">
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-[#202630]">
              <div>
                <div className="text-xs text-[#64748B]">Mode B · Independent live-action pipeline</div>
                <h3 className="mt-1 text-lg font-semibold text-[#F8FAFC]">Realistic Cinematic Video</h3>
              </div>
              <StatusText label={realisticStatus.label} tone={realisticStatus.tone} />
            </div>

            <p className="text-sm text-[#CBD5E1] leading-relaxed">
              Photorealistic human actors and live-action-looking footage powered by hosted AI video-generation services. Never substituted with cartoon or 3D animation.
            </p>

            <dl className="space-y-2.5 text-sm">
              <div className="flex justify-between gap-4 py-1.5 border-b border-[#1B212A]">
                <dt className="text-[#94A3B8]">Engine architecture</dt>
                <dd className="text-[#F1F5F9] font-medium">Hosted AI video APIs</dd>
              </div>
              <div className="flex justify-between gap-4 py-1.5 border-b border-[#1B212A]">
                <dt className="text-[#94A3B8]">Tracked providers</dt>
                <dd className="text-[#F1F5F9] font-medium font-mono tabular-nums">
                  {status?.engineStatus.realisticCinematic.trackedProviders ?? 0}
                </dd>
              </div>
              <div className="flex justify-between gap-4 py-1.5 border-b border-[#1B212A]">
                <dt className="text-[#94A3B8]">Credit purchases</dt>
                <dd className="text-[#F1F5F9] font-medium">Disabled (approval required)</dd>
              </div>
              <div className="flex justify-between gap-4 py-1.5 border-b border-[#1B212A]">
                <dt className="text-[#94A3B8]">Phase 1 scope</dt>
                <dd className="text-[#F1F5F9] font-medium">Provider evaluation tracker</dd>
              </div>
            </dl>

            <div>
              <div className="text-xs font-medium text-[#94A3B8] mb-2">Target capabilities (roadmap)</div>
              <ul className="grid grid-cols-1 sm:grid-cols-2 gap-y-1.5 gap-x-4 text-sm text-[#CBD5E1]">
                <li>Photorealistic human actors</li>
                <li>Natural human movement</li>
                <li>Realistic environments</li>
                <li>Cinematic camera movement</li>
                <li>Text-to-video & image-to-video</li>
                <li>Actor identity & clothing continuity</li>
              </ul>
            </div>
          </div>

          <div className="pt-4 border-t border-[#202630] flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-[#64748B]">Evaluation only in Phase 1</span>
            <button
              type="button"
              onClick={() => onOpenTestLab('realistic')}
              className="min-h-[44px] px-4 py-2 inline-flex items-center gap-2 text-sm font-medium text-[#E2E8F0] bg-[#181E26] hover:bg-[#222A35] border border-[#2A3340] rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              <span>Evaluate Providers</span>
              <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
            </button>
          </div>
        </article>
      </div>
    </div>
  );
}
