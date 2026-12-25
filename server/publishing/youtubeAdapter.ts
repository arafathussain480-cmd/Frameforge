import fs from 'node:fs';
import {
  getActiveYouTubeConnection,
  getCachedYouTubeAccessToken,
  recordYouTubeApiQuotaUsage,
  redactYouTubeSecrets,
  refreshYouTubeAccessTokenForConnection,
} from './youtubeOAuth.ts';

export interface YouTubePublishInput {
  ownerUserId?: string | null;
  videoUrl: string;
  localVideoPath?: string | null;
  title: string;
  description: string;
  tags?: string[];
  categoryId?: string;
  privacyStatus?: 'private' | 'unlisted' | 'public';
  scheduledPublishTime?: string | null;
  thumbnailUrl?: string | null;
  playlistId?: string | null;
  fetchImpl?: typeof fetch;
}

export interface YouTubePublishResult {
  ok: boolean;
  status: 'published' | 'scheduled' | 'failed';
  postId: string | null;
  postUrl: string | null;
  attempts: number;
  error: string | null;
  permanentError: boolean;
}

function redactSecrets(message: string, secrets: string[]): string {
  return redactYouTubeSecrets(message, secrets);
}

function readYouTubeEnv() {
  return {
    clientId: (process.env.YOUTUBE_CLIENT_ID ?? '').trim(),
    clientSecret: (process.env.YOUTUBE_CLIENT_SECRET ?? '').trim(),
    refreshToken: (process.env.YOUTUBE_REFRESH_TOKEN ?? '').trim(),
  };
}

async function resolveVideoBytes(
  input: YouTubePublishInput,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; error: string }> {
  if (input.localVideoPath && fs.existsSync(input.localVideoPath)) {
    return { ok: true, bytes: fs.readFileSync(input.localVideoPath) };
  }
  const parsed = new URL(input.videoUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'YouTube upload requires a valid HTTP(S) video URL or verified local file.' };
  }
  const res = await fetchImpl(parsed.toString(), {
    method: 'GET',
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) {
    return { ok: false, error: `Failed to fetch MP4 bytes from storage URL (HTTP ${res.status}).` };
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength < 1024) {
    return { ok: false, error: 'Downloaded MP4 video is unexpectedly empty or truncated.' };
  }
  return { ok: true, bytes: buf };
}

/**
 * Publishes a verified MP4 video using the official YouTube Data API v3 resumable upload flow.
 * Uses encrypted server-side YouTube OAuth connection first, with YOUTUBE_REFRESH_TOKEN env fallback.
 */
export async function publishToYouTube(input: YouTubePublishInput): Promise<YouTubePublishResult> {
  const env = readYouTubeEnv();
  const storedConn = await getActiveYouTubeConnection(input.ownerUserId);
  const missing: string[] = [];
  if (!env.clientId) missing.push('YOUTUBE_CLIENT_ID');
  if (!env.clientSecret) missing.push('YOUTUBE_CLIENT_SECRET');
  if (!storedConn && !env.refreshToken) missing.push('YOUTUBE_REFRESH_TOKEN (or connect YouTube OAuth)');

  if (missing.length > 0) {
    return {
      ok: false,
      status: 'failed',
      postId: null,
      postUrl: null,
      attempts: 0,
      error: `YouTube API credentials not configured: ${missing.join(', ')}.`,
      permanentError: true,
    };
  }

  const fetchImpl = input.fetchImpl ?? fetch;
  const secrets = [env.clientId, env.clientSecret, env.refreshToken];

  try {
    let accessToken = storedConn ? getCachedYouTubeAccessToken(storedConn.ownerUserId) : null;
    if (!accessToken) {
      const tokenRes = await refreshYouTubeAccessTokenForConnection({
        ownerUserId: input.ownerUserId,
        fetchImpl,
      });
      if (!tokenRes.ok) {
        return {
          ok: false,
          status: 'failed',
          postId: null,
          postUrl: null,
          attempts: 1,
          error: tokenRes.error,
          permanentError: tokenRes.permanent,
        };
      }
      accessToken = tokenRes.accessToken;
    }

    const mediaRes = await resolveVideoBytes(input, fetchImpl);
    if (!mediaRes.ok) {
      return {
        ok: false,
        status: 'failed',
        postId: null,
        postUrl: null,
        attempts: 1,
        error: mediaRes.error,
        permanentError: false,
      };
    }

    const isScheduled = Boolean(input.scheduledPublishTime);
    const privacyStatus = isScheduled ? 'private' : (input.privacyStatus ?? 'private');
    const metadataPayload = {
      snippet: {
        title: input.title.trim().slice(0, 100),
        description: input.description.trim().slice(0, 5000),
        tags: (input.tags ?? []).slice(0, 20),
        categoryId: (input.categoryId ?? '22').trim() || '22',
      },
      status: {
        privacyStatus,
        ...(isScheduled && input.scheduledPublishTime ? { publishAt: input.scheduledPublishTime } : {}),
        selfDeclaredMadeForKids: false,
      },
    };

    const initRes = await fetchImpl(
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Length': String(mediaRes.bytes.byteLength),
          'X-Upload-Content-Type': 'video/mp4',
        },
        body: JSON.stringify(metadataPayload),
        signal: AbortSignal.timeout(30_000),
      },
    );

    if (!initRes.ok) {
      const errBody = await initRes.json().catch(() => ({})) as { error?: { message?: string } };
      const msg = redactSecrets(
        errBody.error?.message ?? `YouTube resumable upload initialization failed (HTTP ${initRes.status}).`,
        [...secrets, accessToken],
      );
      return {
        ok: false,
        status: 'failed',
        postId: null,
        postUrl: null,
        attempts: 1,
        error: msg,
        permanentError: initRes.status === 401 || initRes.status === 403 || initRes.status === 400,
      };
    }

    const uploadUrl = initRes.headers.get('location') ?? initRes.headers.get('Location');
    if (!uploadUrl) {
      return {
        ok: false,
        status: 'failed',
        postId: null,
        postUrl: null,
        attempts: 1,
        error: 'YouTube Data API did not return a resumable upload Location URL.',
        permanentError: false,
      };
    }

    const uploadRes = await fetchImpl(uploadUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'video/mp4',
        'Content-Length': String(mediaRes.bytes.byteLength),
      },
      body: new Uint8Array(mediaRes.bytes),
      signal: AbortSignal.timeout(180_000),
    });

    const uploadJson = (await uploadRes.json().catch(() => ({}))) as {
      id?: string;
      error?: { message?: string };
    };
    if (!uploadRes.ok || !uploadJson.id) {
      const msg = redactSecrets(
        uploadJson.error?.message ?? `YouTube video upload failed (HTTP ${uploadRes.status}).`,
        [...secrets, accessToken],
      );
      return {
        ok: false,
        status: 'failed',
        postId: null,
        postUrl: null,
        attempts: 1,
        error: msg,
        permanentError: uploadRes.status === 401 || uploadRes.status === 403 || uploadRes.status === 400,
      };
    }

    const videoId = uploadJson.id;
    recordYouTubeApiQuotaUsage('videos.insert');

    // Best-effort optional thumbnail upload if provided.
    if (input.thumbnailUrl) {
      try {
        const thumbRes = await fetchImpl(input.thumbnailUrl, { signal: AbortSignal.timeout(20_000) });
        if (thumbRes.ok) {
          const thumbBytes = new Uint8Array(await thumbRes.arrayBuffer());
          const contentType = thumbRes.headers.get('content-type') || 'image/jpeg';
          const thumbSetRes = await fetchImpl(
            `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': contentType,
              },
              body: thumbBytes,
              signal: AbortSignal.timeout(30_000),
            },
          );
          if (thumbSetRes.ok) {
            recordYouTubeApiQuotaUsage('thumbnails.set');
          }
        }
      } catch {
        // Non-fatal: primary video upload already succeeded.
      }
    }

    // Best-effort optional playlist insertion if provided.
    if (input.playlistId) {
      try {
        const plRes = await fetchImpl('https://www.googleapis.com/youtube/v3/playlistItems?part=snippet', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            snippet: {
              playlistId: input.playlistId,
              resourceId: { kind: 'youtube#video', videoId },
            },
          }),
          signal: AbortSignal.timeout(20_000),
        });
        if (plRes.ok) {
          recordYouTubeApiQuotaUsage('playlistItems.insert');
        }
      } catch {
        // Non-fatal: primary video upload already succeeded.
      }
    }

    return {
      ok: true,
      status: isScheduled ? 'scheduled' : 'published',
      postId: videoId,
      postUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
      attempts: 1,
      error: null,
      permanentError: false,
    };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      status: 'failed',
      postId: null,
      postUrl: null,
      attempts: 1,
      error: redactSecrets(`YouTube publish request failed: ${raw}`, secrets),
      permanentError: false,
    };
  }
}
