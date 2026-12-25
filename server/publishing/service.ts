import crypto from 'node:crypto';
import { getPool } from '../db/client.js';
import { getPublishingConfiguration, type PublishPlatform } from './adapters.js';
import {
  publishReelToFacebookPage,
  publishVideoToFacebookPage,
} from './facebookAdapter.ts';
import { getFacebookConnection } from './metaOAuth.ts';
import { publishToYouTube } from './youtubeAdapter.ts';

export type { PublishPlatform };
export type PublishDestinationStatus =
  | 'pending'
  | 'waiting_approval'
  | 'ready'
  | 'uploading'
  | 'processing'
  | 'retrying'
  | 'published'
  | 'scheduled'
  | 'failed'
  | 'skipped';

export interface PublishDestinationResult {
  platform: PublishPlatform;
  status: PublishDestinationStatus;
  pageId: string | null;
  pageName: string | null;
  postId: string | null;
  postUrl: string | null;
  attempts: number;
  error: string | null;
  publishedAt: string | null;
}

export interface PublishJobRecord {
  id: string;
  idempotencyKey: string;
  ownerUserId: string;
  artifactId: string | null;
  videoUrl: string;
  storageProvider: 'cloudinary' | 'local';
  title: string;
  description: string;
  caption: string;
  hashtags: string[];
  thumbnailUrl: string | null;
  scheduledPublishTime: string | null;
  facebookPageId: string | null;
  destinations: PublishPlatform[];
  results: PublishDestinationResult[];
  overallStatus: 'pending' | 'completed' | 'partial_failed' | 'failed';
  retryCount: number;
  ownerAuthorized: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ExecutePublishInput {
  ownerUserId: string;
  idempotencyKey?: string;
  artifactId?: string | null;
  videoUrl: string;
  localVideoPath?: string | null;
  storageProvider?: 'cloudinary' | 'local';
  verifiedPlayable: boolean;
  title: string;
  description?: string;
  caption?: string;
  hashtags?: string[];
  thumbnailUrl?: string | null;
  scheduledPublishTime?: string | null;
  facebookPageId?: string | null;
  youtubeTags?: string[];
  youtubeCategoryId?: string;
  youtubePrivacyStatus?: 'private' | 'unlisted' | 'public';
  youtubePlaylistId?: string | null;
  destinations: PublishPlatform[];
  ownerAuthorized: boolean;
  fetchImpl?: typeof fetch;
}

type GlobalWithPublishJobs = typeof globalThis & {
  __frameforgePublishJobs?: Map<string, PublishJobRecord>;
  __frameforgePublishIdempotency?: Map<string, string>;
};

const g = globalThis as GlobalWithPublishJobs;

function getJobMap(): Map<string, PublishJobRecord> {
  if (!g.__frameforgePublishJobs) {
    g.__frameforgePublishJobs = new Map();
  }
  return g.__frameforgePublishJobs;
}

function getIdempotencyMap(): Map<string, string> {
  if (!g.__frameforgePublishIdempotency) {
    g.__frameforgePublishIdempotency = new Map();
  }
  return g.__frameforgePublishIdempotency;
}

function isPostgresEnabled(): boolean {
  return (process.env.PERSISTENCE_BACKEND ?? 'file').trim().toLowerCase() === 'postgres'
    && Boolean((process.env.DATABASE_URL ?? '').trim());
}

function computeOverallStatus(results: PublishDestinationResult[]): PublishJobRecord['overallStatus'] {
  if (results.length === 0) return 'failed';
  const succeeded = results.filter((r) => r.status === 'published' || r.status === 'scheduled').length;
  const failed = results.filter((r) => r.status === 'failed').length;
  if (failed === 0 && succeeded > 0) return 'completed';
  if (succeeded > 0 && failed > 0) return 'partial_failed';
  return 'failed';
}

async function persistPublishJob(record: PublishJobRecord): Promise<void> {
  getJobMap().set(record.id, record);
  getIdempotencyMap().set(record.idempotencyKey, record.id);

  if (isPostgresEnabled()) {
    try {
      const pool = getPool();
      await pool.query(
        `INSERT INTO publish_jobs (
           id, idempotency_key, owner_user_id, artifact_id, video_url, storage_provider,
           title, description, caption, hashtags_json, thumbnail_url, scheduled_publish_time,
           facebook_page_id, destinations_json, results_json, overall_status, retry_count,
           owner_authorized, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10::jsonb, $11, $12,
           $13, $14::jsonb, $15::jsonb, $16, $17,
           $18, $19, $20
         )
         ON CONFLICT (id) DO UPDATE SET
           results_json = EXCLUDED.results_json,
           overall_status = EXCLUDED.overall_status,
           retry_count = EXCLUDED.retry_count,
           updated_at = EXCLUDED.updated_at`,
        [
          record.id,
          record.idempotencyKey,
          record.ownerUserId,
          record.artifactId,
          record.videoUrl,
          record.storageProvider,
          record.title,
          record.description,
          record.caption,
          JSON.stringify(record.hashtags),
          record.thumbnailUrl,
          record.scheduledPublishTime,
          record.facebookPageId,
          JSON.stringify(record.destinations),
          JSON.stringify(record.results),
          record.overallStatus,
          record.retryCount,
          record.ownerAuthorized,
          record.createdAt,
          record.updatedAt,
        ],
      );
    } catch {
      // Fallback safely to in-memory cache if migration 003 is not yet applied.
    }
  }
}

export async function findPublishJobByIdempotencyKey(
  idempotencyKey: string,
): Promise<PublishJobRecord | null> {
  const existingId = getIdempotencyMap().get(idempotencyKey);
  if (existingId) {
    const cached = getJobMap().get(existingId);
    if (cached) return cached;
  }

  if (isPostgresEnabled()) {
    try {
      const pool = getPool();
      const res = await pool.query<{
        id: string;
        idempotency_key: string;
        owner_user_id: string;
        artifact_id: string | null;
        video_url: string;
        storage_provider: 'cloudinary' | 'local';
        title: string;
        description: string;
        caption: string;
        hashtags_json: string[];
        thumbnail_url: string | null;
        scheduled_publish_time: string | Date | null;
        facebook_page_id: string | null;
        destinations_json: PublishPlatform[];
        results_json: PublishDestinationResult[];
        overall_status: PublishJobRecord['overallStatus'];
        retry_count: number;
        owner_authorized: boolean;
        created_at: string | Date;
        updated_at: string | Date;
      }>('SELECT * FROM publish_jobs WHERE idempotency_key = $1 LIMIT 1', [idempotencyKey]);
      if (res.rows[0]) {
        const mapped = mapRow(res.rows[0]);
        getJobMap().set(mapped.id, mapped);
        getIdempotencyMap().set(mapped.idempotencyKey, mapped.id);
        return mapped;
      }
    } catch {
      // Ignore if migration 003 is not yet applied.
    }
  }

  return null;
}

function mapRow(row: {
  id: string;
  idempotency_key: string;
  owner_user_id: string;
  artifact_id: string | null;
  video_url: string;
  storage_provider: 'cloudinary' | 'local';
  title: string;
  description: string;
  caption: string;
  hashtags_json: string[];
  thumbnail_url: string | null;
  scheduled_publish_time: string | Date | null;
  facebook_page_id: string | null;
  destinations_json: PublishPlatform[];
  results_json: PublishDestinationResult[];
  overall_status: PublishJobRecord['overallStatus'];
  retry_count: number;
  owner_authorized: boolean;
  created_at: string | Date;
  updated_at: string | Date;
}): PublishJobRecord {
  return {
    id: row.id,
    idempotencyKey: row.idempotency_key,
    ownerUserId: row.owner_user_id,
    artifactId: row.artifact_id,
    videoUrl: row.video_url,
    storageProvider: row.storage_provider,
    title: row.title,
    description: row.description,
    caption: row.caption,
    hashtags: Array.isArray(row.hashtags_json) ? row.hashtags_json : [],
    thumbnailUrl: row.thumbnail_url,
    scheduledPublishTime: row.scheduled_publish_time ? new Date(row.scheduled_publish_time).toISOString() : null,
    facebookPageId: row.facebook_page_id,
    destinations: Array.isArray(row.destinations_json) ? row.destinations_json : [],
    results: Array.isArray(row.results_json) ? row.results_json : [],
    overallStatus: row.overall_status,
    retryCount: Number(row.retry_count ?? 0),
    ownerAuthorized: Boolean(row.owner_authorized),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export async function listPublishJobs(ownerUserId?: string): Promise<PublishJobRecord[]> {
  if (isPostgresEnabled()) {
    try {
      const pool = getPool();
      const res = ownerUserId
        ? await pool.query('SELECT * FROM publish_jobs WHERE owner_user_id = $1 ORDER BY created_at DESC LIMIT 100', [ownerUserId])
        : await pool.query('SELECT * FROM publish_jobs ORDER BY created_at DESC LIMIT 100');
      return res.rows.map((r) => mapRow(r as Parameters<typeof mapRow>[0]));
    } catch {
      // Fallback safely to in-memory cache.
    }
  }

  const all = Array.from(getJobMap().values());
  const filtered = ownerUserId ? all.filter((j) => j.ownerUserId === ownerUserId) : all;
  return filtered.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export async function getPublishJobById(id: string): Promise<PublishJobRecord | null> {
  const cached = getJobMap().get(id);
  if (cached) return cached;

  if (isPostgresEnabled()) {
    try {
      const pool = getPool();
      const res = await pool.query('SELECT * FROM publish_jobs WHERE id = $1 LIMIT 1', [id]);
      if (res.rows[0]) {
        const mapped = mapRow(res.rows[0] as Parameters<typeof mapRow>[0]);
        getJobMap().set(mapped.id, mapped);
        getIdempotencyMap().set(mapped.idempotencyKey, mapped.id);
        return mapped;
      }
    } catch {
      // Ignore if migration 003 is not yet applied.
    }
  }
  return null;
}

async function runSingleDestination(params: {
  platform: PublishPlatform;
  ownerUserId: string;
  videoUrl: string;
  localVideoPath?: string | null;
  title: string;
  description: string;
  caption: string;
  hashtags: string[];
  thumbnailUrl: string | null;
  scheduledPublishTime: string | null;
  facebookPageId: string | null;
  youtubeTags?: string[];
  youtubeCategoryId?: string;
  youtubePrivacyStatus?: 'private' | 'unlisted' | 'public';
  youtubePlaylistId?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<PublishDestinationResult> {
  const nowIso = new Date().toISOString();

  if (params.platform === 'manual_package') {
    return {
      platform: 'manual_package',
      status: 'published',
      pageId: null,
      pageName: 'Manual Export Package',
      postId: null,
      postUrl: params.videoUrl,
      attempts: 1,
      error: null,
      publishedAt: nowIso,
    };
  }

  if (params.platform === 'youtube') {
    const ytRes = await publishToYouTube({
      ownerUserId: params.ownerUserId,
      videoUrl: params.videoUrl,
      localVideoPath: params.localVideoPath,
      title: params.title,
      description: params.description,
      tags: params.youtubeTags,
      categoryId: params.youtubeCategoryId,
      privacyStatus: params.youtubePrivacyStatus,
      scheduledPublishTime: params.scheduledPublishTime,
      thumbnailUrl: params.thumbnailUrl,
      playlistId: params.youtubePlaylistId,
      fetchImpl: params.fetchImpl,
    });
    return {
      platform: 'youtube',
      status: ytRes.ok ? ytRes.status : 'failed',
      pageId: null,
      pageName: 'YouTube Data API v3',
      postId: ytRes.postId,
      postUrl: ytRes.postUrl,
      attempts: ytRes.attempts,
      error: ytRes.error,
      publishedAt: ytRes.ok ? nowIso : null,
    };
  }

  // Facebook Page Video or Facebook Page Reel
  const conn = await getFacebookConnection(params.ownerUserId);
  if (!conn) {
    return {
      platform: params.platform,
      status: 'failed',
      pageId: params.facebookPageId,
      pageName: null,
      postId: null,
      postUrl: null,
      attempts: 1,
      error: 'Facebook account is not connected. Connect Meta OAuth and select a managed Page first.',
      publishedAt: null,
    };
  }

  const targetPageId = params.facebookPageId ?? conn.selectedPageId;
  if (!targetPageId) {
    return {
      platform: params.platform,
      status: 'failed',
      pageId: null,
      pageName: null,
      postId: null,
      postUrl: null,
      attempts: 1,
      error: 'No authorized Facebook Page is selected.',
      publishedAt: null,
    };
  }

  const fbResult = params.platform === 'facebook_reel'
    ? await publishReelToFacebookPage({
        connection: conn,
        pageId: targetPageId,
        videoUrl: params.videoUrl,
        title: params.title,
        description: params.description,
        caption: params.caption,
        hashtags: params.hashtags,
        thumbnailUrl: params.thumbnailUrl,
        scheduledPublishTime: params.scheduledPublishTime,
        fetchImpl: params.fetchImpl,
      })
    : await publishVideoToFacebookPage({
        connection: conn,
        pageId: targetPageId,
        videoUrl: params.videoUrl,
        title: params.title,
        description: params.description,
        caption: params.caption,
        hashtags: params.hashtags,
        thumbnailUrl: params.thumbnailUrl,
        scheduledPublishTime: params.scheduledPublishTime,
        fetchImpl: params.fetchImpl,
      });

  return {
    platform: params.platform,
    status: fbResult.ok ? fbResult.status : 'failed',
    pageId: fbResult.pageId,
    pageName: fbResult.pageName,
    postId: fbResult.postId,
    postUrl: fbResult.postUrl,
    attempts: fbResult.attempts,
    error: fbResult.error,
    publishedAt: fbResult.ok ? nowIso : null,
  };
}

export async function executePublishJob(
  input: ExecutePublishInput,
): Promise<{ ok: true; job: PublishJobRecord; deduplicated: boolean } | { ok: false; error: string }> {
  if (!input.ownerAuthorized) {
    return { ok: false, error: 'Explicit owner authorization is required before publishing.' };
  }
  if (!input.verifiedPlayable) {
    return { ok: false, error: 'Media asset must pass playability verification before publishing.' };
  }
  if (!input.title.trim()) {
    return { ok: false, error: 'Video title is required.' };
  }
  if (!input.videoUrl.trim() || !/^https?:\/\//i.test(input.videoUrl.trim())) {
    return { ok: false, error: 'A verified HTTPS video URL (Cloudinary delivery URL) is required.' };
  }
  const uniqueDestinations = Array.from(new Set(input.destinations));
  if (uniqueDestinations.length === 0) {
    return { ok: false, error: 'Select at least one publishing destination.' };
  }

  const idempotencyKey = (input.idempotencyKey ?? '').trim() || crypto
    .createHash('sha256')
    .update(
      `${input.ownerUserId}|${input.artifactId ?? input.videoUrl}|${input.title.trim()}|${uniqueDestinations.sort().join(',')}`,
    )
    .digest('hex');

  const existing = await findPublishJobByIdempotencyKey(idempotencyKey);
  if (existing) {
    return { ok: true, job: existing, deduplicated: true };
  }

  const nowIso = new Date().toISOString();
  const results: PublishDestinationResult[] = [];

  for (const platform of uniqueDestinations) {
    const res = await runSingleDestination({
      platform,
      ownerUserId: input.ownerUserId,
      videoUrl: input.videoUrl.trim(),
      localVideoPath: input.localVideoPath ?? null,
      title: input.title.trim(),
      description: (input.description ?? '').trim(),
      caption: (input.caption ?? '').trim(),
      hashtags: input.hashtags ?? [],
      thumbnailUrl: input.thumbnailUrl?.trim() || null,
      scheduledPublishTime: input.scheduledPublishTime?.trim() || null,
      facebookPageId: input.facebookPageId?.trim() || null,
      youtubeTags: input.youtubeTags,
      youtubeCategoryId: input.youtubeCategoryId,
      youtubePrivacyStatus: input.youtubePrivacyStatus,
      youtubePlaylistId: input.youtubePlaylistId,
      fetchImpl: input.fetchImpl,
    });
    results.push(res);
  }

  const job: PublishJobRecord = {
    id: `pub_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
    idempotencyKey,
    ownerUserId: input.ownerUserId,
    artifactId: input.artifactId ?? null,
    videoUrl: input.videoUrl.trim(),
    storageProvider: input.storageProvider ?? 'cloudinary',
    title: input.title.trim(),
    description: (input.description ?? '').trim(),
    caption: (input.caption ?? '').trim(),
    hashtags: input.hashtags ?? [],
    thumbnailUrl: input.thumbnailUrl?.trim() || null,
    scheduledPublishTime: input.scheduledPublishTime?.trim() || null,
    facebookPageId: input.facebookPageId?.trim() || null,
    destinations: uniqueDestinations,
    results,
    overallStatus: computeOverallStatus(results),
    retryCount: 0,
    ownerAuthorized: true,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await persistPublishJob(job);
  return { ok: true, job, deduplicated: false };
}

export async function retryFailedPublishDestinations(params: {
  jobId: string;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: true; job: PublishJobRecord; retriedPlatforms: PublishPlatform[] } | { ok: false; error: string }> {
  const existing = await getPublishJobById(params.jobId);
  if (!existing) {
    return { ok: false, error: 'Publish job not found.' };
  }

  const failedIndices = existing.results
    .map((r, i) => (r.status === 'failed' ? i : -1))
    .filter((i) => i >= 0);

  if (failedIndices.length === 0) {
    return { ok: true, job: existing, retriedPlatforms: [] };
  }

  const updatedResults = [...existing.results];
  const retriedPlatforms: PublishPlatform[] = [];

  for (const idx of failedIndices) {
    const prev = updatedResults[idx];
    retriedPlatforms.push(prev.platform);
    const fresh = await runSingleDestination({
      platform: prev.platform,
      ownerUserId: existing.ownerUserId,
      videoUrl: existing.videoUrl,
      title: existing.title,
      description: existing.description,
      caption: existing.caption,
      hashtags: existing.hashtags,
      thumbnailUrl: existing.thumbnailUrl,
      scheduledPublishTime: existing.scheduledPublishTime,
      facebookPageId: existing.facebookPageId,
      fetchImpl: params.fetchImpl,
    });
    updatedResults[idx] = {
      ...fresh,
      attempts: prev.attempts + fresh.attempts,
    };
  }

  const updated: PublishJobRecord = {
    ...existing,
    results: updatedResults,
    overallStatus: computeOverallStatus(updatedResults),
    retryCount: existing.retryCount + 1,
    updatedAt: new Date().toISOString(),
  };

  await persistPublishJob(updated);
  return { ok: true, job: updated, retriedPlatforms };
}

export function clearPublishJobsForTests(): void {
  getJobMap().clear();
  getIdempotencyMap().clear();
}
