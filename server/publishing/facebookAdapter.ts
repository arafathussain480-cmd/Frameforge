import {
  canPagePublish,
  decryptToken,
  getMetaGraphApiVersion,
  isConnectionExpired,
  type StoredFacebookConnection,
  type StoredFacebookPage,
} from './metaOAuth.js';

export interface FacebookPublishOptions {
  connection: StoredFacebookConnection;
  pageId: string;
  videoUrl: string;
  title?: string;
  description?: string;
  caption?: string;
  hashtags?: string[];
  thumbnailUrl?: string | null;
  scheduledPublishTime?: string | number | null;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
}

export interface FacebookPublishResult {
  ok: boolean;
  platform: 'facebook_page' | 'facebook_reel';
  pageId: string;
  pageName: string;
  postId: string | null;
  postUrl: string | null;
  status: 'published' | 'scheduled' | 'failed';
  attempts: number;
  scheduledFor: string | null;
  error: string | null;
}

export function composeFacebookCaption(params: {
  caption?: string;
  description?: string;
  hashtags?: string[];
}): string {
  const base = (params.caption ?? '').trim() || (params.description ?? '').trim();
  const normalizedTags = (params.hashtags ?? [])
    .map((tag) => tag.trim().replace(/^#+/, '').replace(/\s+/g, ''))
    .filter((tag) => tag.length > 0 && /^[A-Za-z0-9_]+$/.test(tag))
    .map((tag) => `#${tag}`);

  const uniqueTags = Array.from(new Set(normalizedTags));
  if (uniqueTags.length === 0) return base;
  if (!base) return uniqueTags.join(' ');
  return `${base}\n\n${uniqueTags.join(' ')}`;
}

export function validateScheduleTimestamp(
  raw: string | number | null | undefined,
): { ok: true; unixSeconds: number | null; iso: string | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined || raw === '') {
    return { ok: true, unixSeconds: null, iso: null };
  }

  let unixSeconds: number;
  if (typeof raw === 'number') {
    unixSeconds = raw > 1e12 ? Math.floor(raw / 1000) : Math.floor(raw);
  } else {
    const parsed = Date.parse(raw);
    if (!Number.isFinite(parsed)) {
      return { ok: false, error: 'Scheduled publish time must be a valid ISO-8601 date/time.' };
    }
    unixSeconds = Math.floor(parsed / 1000);
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const minSec = nowSec + 10 * 60;
  const maxSec = nowSec + 30 * 24 * 60 * 60;
  if (unixSeconds < minSec) {
    return { ok: false, error: 'Scheduled publish time must be at least 10 minutes in the future.' };
  }
  if (unixSeconds > maxSec) {
    return { ok: false, error: 'Scheduled publish time must be within 30 days.' };
  }

  return { ok: true, unixSeconds, iso: new Date(unixSeconds * 1000).toISOString() };
}

export function validateFacebookPageForPublishing(
  connection: StoredFacebookConnection,
  pageId: string,
): { ok: true; page: StoredFacebookPage; accessToken: string } | { ok: false; error: string } {
  if (isConnectionExpired(connection)) {
    return { ok: false, error: 'Facebook token has expired. Please reconnect and reauthorize.' };
  }

  const page = connection.pages.find((p) => p.id === pageId);
  if (!page) {
    return { ok: false, error: 'Authorized Facebook Page not found. Only managed Pages can be published to.' };
  }

  if (!page.canPublish || !canPagePublish(page.tasks)) {
    return {
      ok: false,
      error: `Page "${page.name}" lacks required CREATE_CONTENT or MANAGE publishing permissions.`,
    };
  }

  try {
    const accessToken = decryptToken(page.encryptedAccessToken);
    if (!accessToken) {
      return { ok: false, error: 'Facebook Page access token is empty. Please reconnect.' };
    }
    return { ok: true, page, accessToken };
  } catch {
    return { ok: false, error: 'Unable to decrypt Page token. Reauthorize Facebook connection.' };
  }
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

interface MetaGraphErrorPayload {
  id?: string;
  video_id?: string;
  upload_url?: string;
  success?: boolean;
  error?: { message?: string; code?: number; error_subcode?: number };
}

function formatMetaError(payload: MetaGraphErrorPayload, fallback: string): string {
  const code = payload.error?.code;
  if (code === 190) {
    return 'Facebook authorization token expired or was revoked. Please reconnect.';
  }
  if (code === 200 || code === 10) {
    return 'Insufficient Facebook Page permissions. Reauthorize with pages_manage_posts.';
  }
  return payload.error?.message ? `${payload.error.message}` : fallback;
}

async function fetchWithTransientRetry(
  fn: () => Promise<Response>,
  maxRetries: number,
): Promise<{ response: Response; attempts: number }> {
  let attempts = 0;
  let lastError: unknown = null;

  while (attempts < maxRetries) {
    attempts += 1;
    try {
      const response = await fn();
      if (!isRetryableStatus(response.status) || attempts >= maxRetries) {
        return { response, attempts };
      }
    } catch (err) {
      lastError = err;
      if (attempts >= maxRetries) {
        throw lastError;
      }
    }
  }
  throw lastError ?? new Error('Request failed after retries.');
}

export async function publishVideoToFacebookPage(
  options: FacebookPublishOptions,
): Promise<FacebookPublishResult> {
  const auth = validateFacebookPageForPublishing(options.connection, options.pageId);
  if (!auth.ok) {
    return {
      ok: false,
      platform: 'facebook_page',
      pageId: options.pageId,
      pageName: options.connection.pages.find((p) => p.id === options.pageId)?.name ?? options.pageId,
      postId: null,
      postUrl: null,
      status: 'failed',
      attempts: 0,
      scheduledFor: null,
      error: auth.error,
    };
  }

  const scheduleCheck = validateScheduleTimestamp(options.scheduledPublishTime);
  if (!scheduleCheck.ok) {
    return {
      ok: false,
      platform: 'facebook_page',
      pageId: auth.page.id,
      pageName: auth.page.name,
      postId: null,
      postUrl: null,
      status: 'failed',
      attempts: 0,
      scheduledFor: null,
      error: scheduleCheck.error,
    };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const maxRetries = Math.min(3, Math.max(1, options.maxRetries ?? 3));
  const version = getMetaGraphApiVersion();
  const description = composeFacebookCaption({
    caption: options.caption,
    description: options.description,
    hashtags: options.hashtags,
  });

  const body = new URLSearchParams({
    file_url: options.videoUrl,
    access_token: auth.accessToken,
  });
  if (options.title?.trim()) body.set('title', options.title.trim());
  if (description) body.set('description', description);
  if (options.thumbnailUrl?.trim()) body.set('thumb', options.thumbnailUrl.trim());
  if (scheduleCheck.unixSeconds !== null) {
    body.set('published', 'false');
    body.set('scheduled_publish_time', String(scheduleCheck.unixSeconds));
  }

  try {
    const { response, attempts } = await fetchWithTransientRetry(
      () =>
        fetchFn(`https://graph.facebook.com/${version}/${encodeURIComponent(auth.page.id)}/videos`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
        }),
      maxRetries,
    );

    const payload = (await response.json().catch(() => ({}))) as MetaGraphErrorPayload;
    if (!response.ok || payload.error || !payload.id) {
      return {
        ok: false,
        platform: 'facebook_page',
        pageId: auth.page.id,
        pageName: auth.page.name,
        postId: null,
        postUrl: null,
        status: 'failed',
        attempts,
        scheduledFor: scheduleCheck.iso,
        error: formatMetaError(payload, 'Facebook Page video publishing failed.'),
      };
    }

    const postId = String(payload.id);
    return {
      ok: true,
      platform: 'facebook_page',
      pageId: auth.page.id,
      pageName: auth.page.name,
      postId,
      postUrl: `https://www.facebook.com/${encodeURIComponent(auth.page.id)}/videos/${encodeURIComponent(postId)}`,
      status: scheduleCheck.unixSeconds !== null ? 'scheduled' : 'published',
      attempts,
      scheduledFor: scheduleCheck.iso,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      platform: 'facebook_page',
      pageId: auth.page.id,
      pageName: auth.page.name,
      postId: null,
      postUrl: null,
      status: 'failed',
      attempts: maxRetries,
      scheduledFor: scheduleCheck.iso,
      error: err instanceof Error ? err.message : 'Network error calling Meta Graph API.',
    };
  }
}

export async function publishReelToFacebookPage(
  options: FacebookPublishOptions,
): Promise<FacebookPublishResult> {
  const auth = validateFacebookPageForPublishing(options.connection, options.pageId);
  if (!auth.ok) {
    return {
      ok: false,
      platform: 'facebook_reel',
      pageId: options.pageId,
      pageName: options.connection.pages.find((p) => p.id === options.pageId)?.name ?? options.pageId,
      postId: null,
      postUrl: null,
      status: 'failed',
      attempts: 0,
      scheduledFor: null,
      error: auth.error,
    };
  }

  const scheduleCheck = validateScheduleTimestamp(options.scheduledPublishTime);
  if (!scheduleCheck.ok) {
    return {
      ok: false,
      platform: 'facebook_reel',
      pageId: auth.page.id,
      pageName: auth.page.name,
      postId: null,
      postUrl: null,
      status: 'failed',
      attempts: 0,
      scheduledFor: null,
      error: scheduleCheck.error,
    };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const maxRetries = Math.min(3, Math.max(1, options.maxRetries ?? 3));
  const version = getMetaGraphApiVersion();
  const endpoint = `https://graph.facebook.com/${version}/${encodeURIComponent(auth.page.id)}/video_reels`;
  const description = composeFacebookCaption({
    caption: options.caption,
    description: options.description,
    hashtags: options.hashtags,
  });

  let totalAttempts = 0;

  try {
    // Step 1: Initialize Reel upload session.
    const startBody = new URLSearchParams({
      upload_phase: 'start',
      access_token: auth.accessToken,
    });
    const startRes = await fetchWithTransientRetry(
      () =>
        fetchFn(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: startBody.toString(),
        }),
      maxRetries,
    );
    totalAttempts += startRes.attempts;
    const startPayload = (await startRes.response.json().catch(() => ({}))) as MetaGraphErrorPayload;
    if (!startRes.response.ok || startPayload.error || !startPayload.video_id || !startPayload.upload_url) {
      return {
        ok: false,
        platform: 'facebook_reel',
        pageId: auth.page.id,
        pageName: auth.page.name,
        postId: null,
        postUrl: null,
        status: 'failed',
        attempts: totalAttempts,
        scheduledFor: scheduleCheck.iso,
        error: formatMetaError(startPayload, 'Failed to initialize Facebook Reel upload session.'),
      };
    }

    const videoId = String(startPayload.video_id);
    const uploadUrl = String(startPayload.upload_url);

    // Step 2: Upload video via hosted Cloudinary HTTPS URL.
    const uploadRes = await fetchWithTransientRetry(
      () =>
        fetchFn(uploadUrl, {
          method: 'POST',
          headers: {
            Authorization: `OAuth ${auth.accessToken}`,
            file_url: options.videoUrl,
          },
        }),
      maxRetries,
    );
    totalAttempts += uploadRes.attempts;
    if (!uploadRes.response.ok) {
      const uploadPayload = (await uploadRes.response.json().catch(() => ({}))) as MetaGraphErrorPayload;
      return {
        ok: false,
        platform: 'facebook_reel',
        pageId: auth.page.id,
        pageName: auth.page.name,
        postId: videoId,
        postUrl: null,
        status: 'failed',
        attempts: totalAttempts,
        scheduledFor: scheduleCheck.iso,
        error: formatMetaError(uploadPayload, 'Failed to upload video asset to Facebook Reels endpoint.'),
      };
    }

    // Step 3: Finish and publish (or schedule) the Reel.
    const finishBody = new URLSearchParams({
      upload_phase: 'finish',
      video_id: videoId,
      access_token: auth.accessToken,
      video_state: scheduleCheck.unixSeconds !== null ? 'SCHEDULED' : 'PUBLISHED',
    });
    if (description) finishBody.set('description', description);
    if (scheduleCheck.unixSeconds !== null) {
      finishBody.set('scheduled_publish_time', String(scheduleCheck.unixSeconds));
    }

    const finishRes = await fetchWithTransientRetry(
      () =>
        fetchFn(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: finishBody.toString(),
        }),
      maxRetries,
    );
    totalAttempts += finishRes.attempts;
    const finishPayload = (await finishRes.response.json().catch(() => ({}))) as MetaGraphErrorPayload;
    if (!finishRes.response.ok || finishPayload.error || finishPayload.success === false) {
      return {
        ok: false,
        platform: 'facebook_reel',
        pageId: auth.page.id,
        pageName: auth.page.name,
        postId: videoId,
        postUrl: null,
        status: 'failed',
        attempts: totalAttempts,
        scheduledFor: scheduleCheck.iso,
        error: formatMetaError(finishPayload, 'Failed to finalize Facebook Reel publication.'),
      };
    }

    return {
      ok: true,
      platform: 'facebook_reel',
      pageId: auth.page.id,
      pageName: auth.page.name,
      postId: videoId,
      postUrl: `https://www.facebook.com/reel/${encodeURIComponent(videoId)}`,
      status: scheduleCheck.unixSeconds !== null ? 'scheduled' : 'published',
      attempts: totalAttempts,
      scheduledFor: scheduleCheck.iso,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      platform: 'facebook_reel',
      pageId: auth.page.id,
      pageName: auth.page.name,
      postId: null,
      postUrl: null,
      status: 'failed',
      attempts: totalAttempts || maxRetries,
      scheduledFor: scheduleCheck.iso,
      error: err instanceof Error ? err.message : 'Network error calling Meta Graph Reels API.',
    };
  }
}
