import { useState } from 'react';
import { ChevronDown, ChevronUp, Copy, Check } from 'lucide-react';

const ENV_TEMPLATE = `GITHUB_TOKEN=<paste-fine-grained-token-in-server-secrets-only>
GITHUB_REPO_OWNER=<your-github-username>
GITHUB_REPO_NAME=<your-frameforge-repo>
GITHUB_WORKFLOW_FILE=engine-test-lab.yml
GITHUB_BRANCH=main
# Optional for automatic webhook callbacks:
WORKER_CALLBACK_SECRET=<long-random-secret>`;

interface GitHubSetupGuideProps {
  defaultOpen?: boolean;
}

export function GitHubSetupGuide({ defaultOpen = false }: GitHubSetupGuideProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(ENV_TEMPLATE);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section className="bg-[#12161B] border border-[#202630] rounded-lg overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-5 py-4 flex items-center justify-between gap-3 text-left min-h-[52px] hover:bg-[#171C23] transition-colors cursor-pointer"
        aria-expanded={open}
      >
        <div>
          <h3 className="text-sm font-semibold text-[#F8FAFC]">
            GitHub Worker Setup Guide (Android-friendly)
          </h3>
          <p className="mt-0.5 text-xs text-[#94A3B8]">
            Step-by-step instructions to connect a free temporary GitHub Actions Linux runner safely.
          </p>
        </div>
        {open ? (
          <ChevronUp className="w-4 h-4 text-[#94A3B8] shrink-0" aria-hidden="true" />
        ) : (
          <ChevronDown className="w-4 h-4 text-[#94A3B8] shrink-0" aria-hidden="true" />
        )}
      </button>

      {open && (
        <div className="px-5 pb-5 pt-4 border-t border-[#202630] space-y-5 text-sm text-[#CBD5E1]">
          {/* Hosting & Preview Environment Notice */}
          <div className="p-3.5 bg-[#161922] border border-[#2C3546] rounded-lg text-xs text-[#CBD5E1] leading-relaxed">
            <span className="font-semibold text-[#F8FAFC]">Where server secrets belong: </span>
            AI Studio&apos;s browser preview does not persist permanent production backend secrets across deployments. Deploy Frameforge&apos;s Express backend (`server.ts`) to a Node.js host with server-side secret storage (for example Cloud Run via Publish, Render, Railway, or a Linux server) and configure these variables there. Never paste tokens into frontend code or commit `.env` files to GitHub.
          </div>

          {/* 6 Phone-Friendly Steps */}
          <ol className="space-y-4 text-sm leading-relaxed">
            <li>
              <div className="font-semibold text-[#F8FAFC]">1. Create a GitHub repository</div>
              <p className="mt-0.5 text-xs text-[#94A3B8]">
                On your phone browser, open <span className="font-mono text-[#E2E8F0]">github.com/new</span>, name the repository (for example <span className="font-mono text-[#E2E8F0]">frameforge-worker</span>), choose Private or Public, and tap Create repository.
              </p>
            </li>
            <li>
              <div className="font-semibold text-[#F8FAFC]">2. Push or synchronize this project</div>
              <p className="mt-0.5 text-xs text-[#94A3B8]">
                Sync or push this Frameforge codebase into the new repository on the <span className="font-mono text-[#E2E8F0]">main</span> branch. Confirm these files exist: <span className="font-mono text-[#E2E8F0]">.github/workflows/engine-test-lab.yml</span>, <span className="font-mono text-[#E2E8F0]">worker/run_test_lab.sh</span>, and <span className="font-mono text-[#E2E8F0]">worker/generate_test_sif.py</span>.
              </p>
            </li>
            <li>
              <div className="font-semibold text-[#F8FAFC]">3. Confirm the workflow appears in GitHub</div>
              <p className="mt-0.5 text-xs text-[#94A3B8]">
                Open your repository &rarr; <strong>Actions</strong> tab. Confirm &ldquo;Engine Test Lab (2D Synfig + FFmpeg)&rdquo; is listed and enabled (if Actions are disabled, tap Enable).
              </p>
            </li>
            <li>
              <div className="font-semibold text-[#F8FAFC]">4. Create a fine-grained personal access token</div>
              <p className="mt-0.5 text-xs text-[#94A3B8]">
                Go to GitHub &rarr; <strong>Settings &rarr; Developer settings &rarr; Personal access tokens &rarr; Fine-grained tokens &rarr; Generate new token</strong>. Restrict Repository access to <strong>Only select repositories</strong> and choose your Frameforge repo. Set minimum permissions:
              </p>
              <ul className="mt-1.5 space-y-1 text-xs font-mono text-[#E2E8F0]">
                <li>Actions: Read and write</li>
                <li>Metadata: Read</li>
              </ul>
            </li>
            <li>
              <div className="font-semibold text-[#F8FAFC]">5. Configure backend secrets safely</div>
              <p className="mt-0.5 text-xs text-[#94A3B8]">
                In your deployed backend&apos;s Environment Variables / Secrets panel (never in frontend code, never prefixed with <span className="font-mono">VITE_</span>), add:
              </p>
              <div className="mt-2 relative">
                <pre className="p-3 pr-20 bg-[#090B0E] border border-[#202630] rounded-lg text-[11px] font-mono text-[#CBD5E1] overflow-x-auto whitespace-pre">
                  {ENV_TEMPLATE}
                </pre>
                <button
                  type="button"
                  onClick={handleCopy}
                  className="absolute top-2 right-2 min-h-[34px] px-2.5 inline-flex items-center gap-1.5 text-[11px] font-medium text-[#E2E8F0] bg-[#181E26] hover:bg-[#222A35] border border-[#2A3340] rounded-md cursor-pointer"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-[#22C55E]" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copied ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <p className="mt-1.5 text-xs text-[#64748B]">
                Free-tier reminder: GitHub Actions free usage has monthly minute limits and is not unlimited. We never activate paid billing or upgrade plans automatically.
              </p>
            </li>
            <li>
              <div className="font-semibold text-[#F8FAFC]">6. Run diagnostics & your first render test</div>
              <p className="mt-0.5 text-xs text-[#94A3B8]">
                Restart your deployed backend after saving secrets. Open <strong>Engine Test Lab</strong>, tap <strong>Run Diagnostics</strong> to verify Connected status, then tap <strong>RUN FIRST 2D ANIMATION TEST</strong>. Once complete, tap <strong>Sync Logs & MP4</strong> to validate the file with ffprobe and play it inside Frameforge.
              </p>
            </li>
          </ol>
        </div>
      )}
    </section>
  );
}
