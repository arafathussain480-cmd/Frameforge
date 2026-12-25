import { hasStoredYouTubeConnection } from './youtubeOAuth.ts';

export type PublishPlatform = 'youtube' | 'facebook_page' | 'facebook_reel' | 'manual_package';

export interface PublishRequest {
  platform: PublishPlatform;
  title: string;
  description: string;
  caption?: string;
  hashtags?: string[];
  thumbnailUrl?: string;
  scheduledPublishTime?: string | null;
  tags?: string[];
  privacyStatus?: 'private' | 'unlisted' | 'public';
  ownerAuthorized: boolean;
  media: {
    videoCodec: string | null;
    audioCodec: string | null;
    width: number | null;
    height: number | null;
    durationSeconds: number | null;
    sizeBytes: number;
    verifiedPlayable: boolean;
  };
}

export interface PublishValidationResult {
  valid: boolean;
  platform: PublishPlatform;
  ownerAuthorized: boolean;
  credentialsConfigured: boolean;
  readyToPublish: boolean;
  errors: string[];
  warnings: string[];
  missingEnvVars: string[];
}

export function getPublishingConfiguration() {
  const ytMissing: string[] = [];
  if (!(process.env.YOUTUBE_CLIENT_ID ?? '').trim()) ytMissing.push('YOUTUBE_CLIENT_ID');
  if (!(process.env.YOUTUBE_CLIENT_SECRET ?? '').trim()) ytMissing.push('YOUTUBE_CLIENT_SECRET');
  const hasEnvRefresh = Boolean((process.env.YOUTUBE_REFRESH_TOKEN ?? '').trim());
  if (!hasEnvRefresh && !hasStoredYouTubeConnection()) ytMissing.push('YOUTUBE_REFRESH_TOKEN');

  const metaMissing: string[] = [];
  if (!(process.env.META_APP_ID ?? '').trim()) metaMissing.push('META_APP_ID');
  if (!(process.env.META_APP_SECRET ?? '').trim()) metaMissing.push('META_APP_SECRET');

  return [
    {
      platform: 'youtube' as const,
      configured: ytMissing.length === 0,
      missingEnvVars: ytMissing,
      requiresExplicitOwnerAuthorization: true,
      notes: 'Optional YouTube Data API v3 upload. Never publishes automatically without explicit ownerAuthorized=true.',
    },
    {
      platform: 'facebook_page' as const,
      configured: metaMissing.length === 0,
      missingEnvVars: metaMissing,
      requiresExplicitOwnerAuthorization: true,
      notes: 'Official Meta Graph API Facebook Page video publishing (managed Pages only; never personal profiles).',
    },
    {
      platform: 'facebook_reel' as const,
      configured: metaMissing.length === 0,
      missingEnvVars: metaMissing,
      requiresExplicitOwnerAuthorization: true,
      notes: 'Official Meta Graph API 3-step Facebook Page Reels publishing (9:16 vertical MP4 recommended).',
    },
    {
      platform: 'manual_package' as const,
      configured: true,
      missingEnvVars: [],
      requiresExplicitOwnerAuthorization: true,
      notes: 'Prepares validated MP4 + metadata checklist for manual owner upload.',
    },
  ];
}

export function validatePublishRequest(req: PublishRequest): PublishValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!req.ownerAuthorized) {
    errors.push('Explicit owner authorization is required before publishing (ownerAuthorized must be true).');
  }
  if (!req.media.verifiedPlayable) {
    errors.push('Media asset has not passed ffprobe playability verification.');
  }
  if (!req.title.trim()) {
    errors.push('Title is required.');
  }
  if (req.platform === 'youtube' && req.title.trim().length > 100) {
    errors.push('Title must be 100 characters or fewer for YouTube compatibility.');
  }
  if ((req.platform === 'facebook_page' || req.platform === 'facebook_reel') && req.title.trim().length > 255) {
    errors.push('Title must be 255 characters or fewer for Facebook Page publishing.');
  }
  if (req.description.length > 5000) {
    errors.push('Description must be 5,000 characters or fewer.');
  }
  if (req.platform === 'facebook_reel') {
    if (req.media.width && req.media.height && req.media.width > req.media.height) {
      warnings.push('Facebook Reels perform best with 9:16 vertical video.');
    }
    if (req.media.durationSeconds && req.media.durationSeconds > 90) {
      warnings.push('Video exceeds 90 seconds; verify current Meta Reels duration limits for your Page.');
    }
  }
  if (req.scheduledPublishTime) {
    const ts = Date.parse(req.scheduledPublishTime);
    const now = Date.now();
    if (!Number.isFinite(ts)) {
      errors.push('Scheduled publish time must be a valid ISO-8601 timestamp.');
    } else if (ts < now + 10 * 60 * 1000) {
      errors.push('Scheduled publish time must be at least 10 minutes in the future.');
    } else if (ts > now + 30 * 24 * 60 * 60 * 1000) {
      errors.push('Scheduled publish time must be within 30 days.');
    }
  }
  if (req.media.videoCodec && req.media.videoCodec !== 'h264') {
    warnings.push(`Video codec is ${req.media.videoCodec}; H.264 MP4 is recommended.`);
  }
  if (!req.media.audioCodec) {
    warnings.push('No audio track detected; verify this is intentional before publishing.');
  }
  if (req.media.sizeBytes <= 0) {
    errors.push('Media file size must be greater than zero.');
  }

  const cfg = getPublishingConfiguration().find((c) => c.platform === req.platform);
  const missingEnvVars = cfg?.missingEnvVars ?? [];
  const credentialsConfigured = Boolean(cfg?.configured);

  if (req.platform === 'youtube' && !credentialsConfigured) {
    errors.push(`YouTube API credentials are not configured: ${missingEnvVars.join(', ')}.`);
  }
  if ((req.platform === 'facebook_page' || req.platform === 'facebook_reel') && !credentialsConfigured) {
    errors.push(`Meta OAuth credentials are not configured: ${missingEnvVars.join(', ')}.`);
  }

  if (req.privacyStatus === 'public') {
    warnings.push('Privacy is set to public — consider uploading as unlisted/private first for manual review.');
  }

  return {
    valid: errors.length === 0,
    platform: req.platform,
    ownerAuthorized: req.ownerAuthorized,
    credentialsConfigured,
    readyToPublish: errors.length === 0 && credentialsConfigured && req.ownerAuthorized,
    errors,
    warnings,
    missingEnvVars,
  };
}
