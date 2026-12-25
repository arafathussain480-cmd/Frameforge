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

export interface BitrateStorageEstimate {
  label: string;
  videoBitrateMbps: number;
  audioBitrateKbps: number;
  sizePer10MinMb: number;
  storage30EpisodesGb: number;
  fitsCloudinary25CreditsIf1xEgress: boolean;
}

export interface CinematicCapacityReport {
  generatedAt: string;
  mode: 'realistic_cinematic_still_motion';
  target: {
    episodesPerDay: number;
    episodesPerMonth: number;
    episodeDurationMinutes: number;
    totalFinishedMinutesPerMonth: number;
    mandatoryPaidAiSpendUsd: 0;
  };
  benchmarkStatus: 'not_proven_until_real_authorized_benchmark';
  benchmarkNote: string;
  githubActions: {
    inspectedWorkflows: Array<{
      path: string;
      runnerType: string;
      timeoutMinutes: number;
      artifactRetentionDays: number;
      cacheEnabled: boolean;
      concurrencyGroup: string;
      cancelInProgress: boolean;
      retryStrategy: string;
    }>;
    measuredVsEstimated: Array<{
      metric: string;
      oneTenMinEpisode: string;
      thirtyTenMinEpisodes: string;
      dataSource: 'measured' | 'estimated';
    }>;
    planVisibilityCaveat: string;
  };
  cloudinary: {
    freeCreditsNote: string;
    multiBitrateMatrix: BitrateStorageEstimate[];
    estimatedImageAssets30EpisodesMb: number;
    retentionPolicyRules: string[];
  };
  distinctionNote: string;
}

export function calculateCinematicMonthlyCapacity(input?: {
  episodesPerMonth?: number;
  episodeDurationMinutes?: number;
  shotsPer10MinEpisode?: number;
  avgImageSizeKb?: number;
}): CinematicCapacityReport {
  const episodesPerMonth = Math.max(1, Math.min(120, Math.round(input?.episodesPerMonth ?? 30)));
  const episodeDurationMinutes = Math.max(1, Math.min(60, Number(input?.episodeDurationMinutes ?? 10)));
  const shotsPer10Min = Math.max(10, Math.min(200, Math.round(input?.shotsPer10MinEpisode ?? 80)));
  const avgImageSizeKb = Math.max(50, Math.min(2048, Math.round(input?.avgImageSizeKb ?? 380)));

  const durationFactor = episodeDurationMinutes / 10;
  const totalFinishedMinutesPerMonth = Number((episodesPerMonth * episodeDurationMinutes).toFixed(1));
  const estImagesPerEp = Math.round(shotsPer10Min * durationFactor);
  const estimatedImageAssets30EpisodesMb = Number(
    ((estImagesPerEp * episodesPerMonth * avgImageSizeKb) / 1024).toFixed(1),
  );

  // Conservative multi-bitrate storage matrix (including 128 kbps AAC stereo audio).
  const audioMbps = 0.128;
  const presets = [
    { label: '720p Compact (1.0 Mbps)', videoBitrateMbps: 1.0 },
    { label: '720p Balanced (1.5 Mbps)', videoBitrateMbps: 1.5 },
    { label: '1080p Standard (2.5 Mbps)', videoBitrateMbps: 2.5 },
    { label: '1080p High (4.0 Mbps)', videoBitrateMbps: 4.0 },
  ];

  const multiBitrateMatrix: BitrateStorageEstimate[] = presets.map((p) => {
    const totalMbps = p.videoBitrateMbps + audioMbps;
    const sizePer10MinMb = Number((((totalMbps * episodeDurationMinutes * 60) / 8)).toFixed(1));
    const storage30EpisodesGb = Number(((sizePer10MinMb * episodesPerMonth) / 1024).toFixed(2));
    // Cloudinary Free ~25 credits: storage GB + egress GB + image assets GB.
    const roughCreditsNeeded = storage30EpisodesGb * 2 + estimatedImageAssets30EpisodesMb / 1024;
    return {
      label: p.label,
      videoBitrateMbps: p.videoBitrateMbps,
      audioBitrateKbps: 128,
      sizePer10MinMb,
      storage30EpisodesGb,
      fitsCloudinary25CreditsIf1xEgress: roughCreditsNeeded <= 25,
    };
  });

  // Estimates for still-image FFmpeg Ken Burns (much faster than Synfig vector rasterization, still NOT measured yet).
  const estRenderMinPerEp = Number((2.5 + 8.5 * durationFactor).toFixed(1)); // apt setup + decode/zoompan/xfade + mux
  const estQueueWaitMinPerEp = 1.5;
  const estArtifactMbPerEp = multiBitrateMatrix[1].sizePer10MinMb;

  return {
    generatedAt: new Date().toISOString(),
    mode: 'realistic_cinematic_still_motion',
    target: {
      episodesPerDay: Number((episodesPerMonth / 30).toFixed(2)),
      episodesPerMonth,
      episodeDurationMinutes,
      totalFinishedMinutesPerMonth,
      mandatoryPaidAiSpendUsd: 0,
    },
    benchmarkStatus: 'not_proven_until_real_authorized_benchmark',
    benchmarkNote:
      'Daily 10-minute realistic cinematic throughput is NOT proven yet. Run an authorized end-to-end 10-minute benchmark before relying on daily unattended schedules.',
    githubActions: {
      inspectedWorkflows: [
        {
          path: '.github/workflows/render-2d-episode.yml',
          runnerType: 'ubuntu-latest',
          timeoutMinutes: 60,
          artifactRetentionDays: 7,
          cacheEnabled: true,
          concurrencyGroup: 'render-2d-episode-${{ github.ref }}',
          cancelInProgress: false,
          retryStrategy: 'Pipeline engine bounded retries (maxRetries=2); workflow itself has no automatic job retry.',
        },
        {
          path: '.github/workflows/engine-test-lab.yml',
          runnerType: 'ubuntu-latest',
          timeoutMinutes: 15,
          artifactRetentionDays: 7,
          cacheEnabled: false,
          concurrencyGroup: 'engine-test-lab-${{ github.ref }}',
          cancelInProgress: false,
          retryStrategy: 'Single run with continue-on-error diagnostic capture.',
        },
      ],
      measuredVsEstimated: [
        {
          metric: 'Runner setup + FFmpeg/Node install',
          oneTenMinEpisode: '~1.5–2.5 min',
          thirtyTenMinEpisodes: '~45–75 min/mo',
          dataSource: 'estimated',
        },
        {
          metric: 'FFmpeg Ken Burns + xfade + AAC render',
          oneTenMinEpisode: `~${(estRenderMinPerEp - 2).toFixed(1)} min`,
          thirtyTenMinEpisodes: `~${Math.round((estRenderMinPerEp - 2) * episodesPerMonth)} min/mo`,
          dataSource: 'estimated',
        },
        {
          metric: 'Total billed CI runner time (incl. setup)',
          oneTenMinEpisode: `~${estRenderMinPerEp} min`,
          thirtyTenMinEpisodes: `~${Math.round(estRenderMinPerEp * episodesPerMonth)} min/mo`,
          dataSource: 'estimated',
        },
        {
          metric: 'GitHub runner queue wait',
          oneTenMinEpisode: `~0.5–${estQueueWaitMinPerEp * 2} min`,
          thirtyTenMinEpisodes: `~${Math.round(estQueueWaitMinPerEp * episodesPerMonth)} min/mo (not billed)`,
          dataSource: 'estimated',
        },
        {
          metric: 'Uploaded artifact storage (7-day retention)',
          oneTenMinEpisode: `~${estArtifactMbPerEp} MB`,
          thirtyTenMinEpisodes: `~${Math.round((estArtifactMbPerEp * 7) / 1024 * 100) / 100} GB rolling window`,
          dataSource: 'estimated',
        },
      ],
      planVisibilityCaveat:
        'GitHub Actions free limits depend on repository visibility and account plan (not assumed here). Check your GitHub Billing page for exact monthly minutes and artifact storage allowance.',
    },
    cloudinary: {
      freeCreditsNote:
        'Cloudinary Free (~25 monthly credits) pools storage, bandwidth, and transformations together. Actual limits vary by account age/plan.',
      multiBitrateMatrix,
      estimatedImageAssets30EpisodesMb,
      retentionPolicyRules: [
        'NEVER automatically delete approved character reference images or assets linked to active/published productions.',
        'Delete only unlinked temporary smoke-test files inside frameforge/smoke-test/ or explicitly archived drafts.',
        'Transcode/resize video once in FFmpeg prior to upload to avoid consuming Cloudinary video transformation credits.',
        'Monitor monthly egress: repeated browser preview replays consume bandwidth credits.',
      ],
    },
    distinctionNote:
      'Cinematic still-image animation (Ken Burns / true multi-layer parallax) is distinct from AI-generated moving-human video (Runway/Kling/Luma/Pika/Veo/Omni). Paid AI video providers remain strictly disabled.',
  };
}

