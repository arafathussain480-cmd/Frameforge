export interface CapacityReport {
  activeStorageProvider: 'cloudinary';
  targetWorkload: {
    episodes2dPerMonth: number;
    episodeDurationMinutes: number;
    total2dFramesPerMonth: number;
    estimated2dOutputGbPerMonth: number;
    cinematicVideosPerMonth: number;
    cinematicSecondsPerMonth: number;
  };
  freeTierLimits: {
    renderBackend: string;
    githubActionsLinuxMinutesPerMonth: string;
    cloudflareWorkersFreeRequests: string;
    neonPostgresFreeStorage: string;
    cloudinaryFreePlan: string;
    geminiApiTextAndTts: string;
    photorealisticVideoGeneration: string;
    metaAndYouTubeApis: string;
  };
  feasibility: {
    thirtyTenMin2dEpisodesFreeTier: 'not_feasible_on_single_free_account';
    estimatedRenderMinutesFor30Episodes720p: number;
    estimatedRenderMinutesPer10MinEpisode720p: number;
    cinematicFreeTierFeasible: false;
    storageFitInCloudinaryFreeTier: boolean;
    recommendations: string[];
  };
  paidCapacityOptions: Array<{
    component: string;
    bottleneckSolved: string;
    note: string;
  }>;
  assumptions: string[];
}

export function calculateMonthlyCapacity(input?: {
  episodes2dPerMonth?: number;
  episodeDurationMinutes?: number;
  fps?: number;
  cinematicVideosPerMonth?: number;
  cinematicAvgSeconds?: number;
}): CapacityReport {
  const episodes2dPerMonth = Math.max(1, Math.min(200, Math.round(input?.episodes2dPerMonth ?? 30)));
  const episodeDurationMinutes = Math.max(1, Math.min(60, Number(input?.episodeDurationMinutes ?? 10)));
  const fps = Math.max(12, Math.min(30, Math.round(input?.fps ?? 24)));
  const cinematicVideosPerMonth = Math.max(0, Math.min(200, Math.round(input?.cinematicVideosPerMonth ?? 10)));
  const cinematicAvgSeconds = Math.max(5, Math.min(300, Math.round(input?.cinematicAvgSeconds ?? 30)));

  const total2dFramesPerMonth = episodes2dPerMonth * episodeDurationMinutes * 60 * fps;
  // Conservative Synfig CPU rasterization benchmark on 2-4 vCPU GitHub runner (~12.5 fps at 720p).
  const estimatedRenderMinutesPer10MinEpisode720p = Number(
    ((episodeDurationMinutes * 60 * fps * 0.08) / 60 + 3).toFixed(1),
  );
  const estimatedRenderMinutesFor30Episodes720p = Number(
    (estimatedRenderMinutesPer10MinEpisode720p * episodes2dPerMonth).toFixed(0),
  );

  // Typical H.264 720p 2D cartoon at CRF 22 ≈ 1.5 Mbps ≈ 112 MB per 10-minute episode.
  const estimated2dOutputGbPerMonth = Number(
    (((episodes2dPerMonth * episodeDurationMinutes * 60 * 1.5) / 8) / 1024).toFixed(2),
  );

  // Cloudinary Free (~25 credits/mo; 1 credit ≈ 1 GB storage OR 1 GB bandwidth OR 1,000 transformations).
  // Reserve headroom for transformations & API/preview delivery during publishing (~2x output GB minimum).
  const storageFitInCloudinaryFreeTier = estimated2dOutputGbPerMonth * 2 <= 20;

  return {
    activeStorageProvider: 'cloudinary',
    targetWorkload: {
      episodes2dPerMonth,
      episodeDurationMinutes,
      total2dFramesPerMonth,
      estimated2dOutputGbPerMonth,
      cinematicVideosPerMonth,
      cinematicSecondsPerMonth: cinematicVideosPerMonth * cinematicAvgSeconds,
    },
    freeTierLimits: {
      renderBackend: 'Render Free spins down after idle, 512 MB RAM, ephemeral disk — control plane only (not rendering or durable storage).',
      githubActionsLinuxMinutesPerMonth: 'Public repos: unlimited standard runners (fair-use/TOS). Private repos: 2,000 free Linux min/month (personal Free plan).',
      cloudflareWorkersFreeRequests: '100,000 requests/day on Workers Free — sufficient for orchestration bridge.',
      neonPostgresFreeStorage: '0.5 GB storage on Neon Free — ample for metadata, logs, OAuth connections (encrypted), and publishing records.',
      cloudinaryFreePlan: '~25 monthly credits shared across storage, bandwidth, and video transformations (single-file upload size caps apply on Free tier). Not unlimited.',
      geminiApiTextAndTts: 'Free tier rate limits apply (RPM/RPD); pacing 30 full scripts + dialogue TTS across days avoids bursts.',
      photorealisticVideoGeneration: 'NO reliable unlimited free API tier for live-action-quality AI video (requires paid per-second API credits).',
      metaAndYouTubeApis: 'Meta Graph API (Page publishing) and YouTube Data API v3 have zero fee per call, subject to app review, daily quota caps, and rate limits.',
    },
    feasibility: {
      thirtyTenMin2dEpisodesFreeTier: 'not_feasible_on_single_free_account',
      estimatedRenderMinutesFor30Episodes720p,
      estimatedRenderMinutesPer10MinEpisode720p,
      cinematicFreeTierFeasible: false,
      storageFitInCloudinaryFreeTier,
      recommendations: [
        'Use Cloudinary solely for verified MP4, thumbnail, and publishing staging assets — monitor monthly credits closely because storage and playback bandwidth share the ~25-credit free pool.',
        'For 10-minute episodes on Cloudinary Free, verify single-video upload limits in your Cloudinary account settings and keep encoded CRF 22 720p MP4s compact (~100–120 MB).',
        'Avoid unnecessary Cloudinary video transformations (transcode/resize once in FFmpeg on the Linux worker to conserve credits).',
        'For private GitHub repos, 30 × 10-min simple 720p episodes (~660 min) fits within 2,000 min/month; complex 1080p rigs will require a self-hosted runner or VPS.',
        'Keep photorealistic cinematic generation strictly disabled until you allocate a paid API budget.',
      ],
    },
    paidCapacityOptions: [
      {
        component: 'Cloudinary Plan Upgrade',
        bottleneckSolved: 'Monthly storage + bandwidth credit ceiling & larger single-video upload limits',
        note: 'Required when active library + viewer playback + publishing pulls exceed ~25 monthly credits.',
      },
      {
        component: '2D Render Compute',
        bottleneckSolved: 'Private GitHub Actions 2,000 min/mo cap & Render Free 512 MB RAM/ephemeral disk',
        note: 'Self-hosted Linux VPS (4 vCPU, 8 GB RAM) with pre-installed Synfig & FFmpeg eliminates CI minute limits.',
      },
      {
        component: 'Photorealistic AI Video API',
        bottleneckSolved: 'Live-action human video shots (not achievable with Synfig)',
        note: 'Per-second billed credits — only enable with explicit admin budget approval.',
      },
      {
        component: 'Backend Always-On Hosting',
        bottleneckSolved: 'Eliminating Render Free cold starts during OAuth callbacks & webhooks',
        note: 'Upgrading backend hosting prevents spin-down timeouts during scheduled publishing.',
      },
    ],
    assumptions: [
      '720p 2D Synfig render speed assumed ~12.5 fps on 2–4 vCPU standard Linux runner (must be benchmarked on your actual pilot episode).',
      'H.264 CRF 22 720p cartoon bitrate estimated at ~1.5 Mbps (~112 MB per 10-minute MP4).',
      'Cloudinary credit consumption assumes ~1 GB storage + ~1 GB egress per month of newly published episodes, with FFmpeg doing encoding ahead of upload.',
    ],
  };
}
