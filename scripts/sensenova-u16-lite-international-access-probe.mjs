const key = (process.env.SENSENOVA_API_KEY || process.env.SENSENOVA_U1_FAST_API_KEY || '').trim();
const regionRaw = (process.env.SENSENOVA_REGION || 'international').trim().toLowerCase();
const regionalDefault =
  regionRaw === 'mainland_china' || regionRaw === 'cn' || regionRaw === 'china'
    ? 'https://token.sensenova.cn/v1'
    : 'https://token.sensenova.ai/v1';
const rawBaseUrl = (
  process.env.SENSENOVA_BASE_URL ||
  process.env.SENSENOVA_U16_LITE_BASE_URL ||
  process.env.SENSENOVA_U1_FAST_BASE_URL ||
  regionalDefault
).trim();
const targetModel = (process.env.SENSENOVA_IMAGE_MODEL || 'sensenova-u1.6-lite').trim();

function redact(text) {
  let out = String(text || '');
  if (key && key.length >= 6) out = out.split(key).join('[REDACTED]');
  return out
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, '$1[REDACTED]')
    .replace(/([?&](?:token|access_token|api_key|key|sig|signature)=)[^&\s"'<>]+/gi, '$1[REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_KEY]');
}

if (process.env.FRAMEFORGE_U16_LITE_AUTH_PROBE !== 'true') {
  throw new Error('Probe disabled. Set FRAMEFORGE_U16_LITE_AUTH_PROBE=true to run GET /models.');
}
if (!key) {
  throw new Error('Missing SENSENOVA_API_KEY (or legacy SENSENOVA_U1_FAST_API_KEY); no request sent.');
}

let parsedBase;
try {
  parsedBase = new URL(rawBaseUrl);
} catch {
  throw new Error('Invalid SenseNova base URL.');
}
if (parsedBase.protocol !== 'https:' || parsedBase.username || parsedBase.password || parsedBase.search) {
  throw new Error('SenseNova base URL must be a clean https:// URL with no embedded credentials or query string.');
}
const host = parsedBase.hostname.toLowerCase();
const allowedHost = ['.sensenova.ai', '.sensenova.cn', '.sensecore.cn'].some(
  (s) => host === s.slice(1) || host.endsWith(s),
);
if (!allowedHost) {
  throw new Error('SenseNova base URL host must belong to sensenova.ai, sensenova.cn, or sensecore.cn.');
}
let pathname = parsedBase.pathname.replace(/\/+$/, '').replace(/\/(images\/generations|images\/edits|chat\/completions|models)$/i, '');
if (!pathname || pathname === '/') pathname = '/v1';
else if (!/\/v\d+$/i.test(pathname)) pathname += '/v1';
const baseUrl = `${parsedBase.origin}${pathname}`;
const region = host.endsWith('.sensenova.cn') || host.endsWith('.sensecore.cn') ? 'mainland_china' : 'international';

const response = await fetch(`${baseUrl}/models`, {
  method: 'GET',
  headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
  signal: AbortSignal.timeout(20_000),
});
const raw = await response.text();
let payload = null;
try {
  payload = JSON.parse(raw);
} catch {
  payload = null;
}

if (!response.ok) {
  const errMsg = redact(payload?.error?.message || payload?.message || '').slice(0, 180);
  const label =
    response.status === 401
      ? 'HTTP 401 Unauthorized (invalid/expired key or wrong region)'
      : response.status === 403
        ? 'HTTP 403 Forbidden (account lacks permission or plan access)'
        : response.status === 404
          ? 'HTTP 404 Not Found (wrong regional base URL or /models route unavailable)'
          : response.status === 429
            ? 'HTTP 429 Rate Limit / Quota Exhausted'
            : `HTTP ${response.status}`;
  throw new Error(`SenseNova GET /models probe failed on ${region}: ${label}${errMsg ? ` — ${errMsg}` : ''}`);
}

const models = Array.isArray(payload?.data)
  ? payload.data.map((x) => (typeof x?.id === 'string' ? x.id.trim() : '')).filter(Boolean)
  : [];

console.log(
  JSON.stringify(
    {
      status: 'authenticated',
      httpStatus: response.status,
      region,
      endpoint: `${baseUrl}/models`,
      targetModel,
      targetModelListed: models.includes(targetModel),
      modelListReturned: models.length > 0,
      modelIds: models,
    },
    null,
    2,
  ),
);

if (!models.includes(targetModel)) {
  throw new Error(
    `Authentication succeeded on ${region}, but "${targetModel}" was not listed by GET /models. No image request was made.`,
  );
}
