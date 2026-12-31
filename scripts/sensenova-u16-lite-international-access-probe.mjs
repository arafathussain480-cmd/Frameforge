const key = process.env.SENSENOVA_U1_FAST_API_KEY?.trim();
const baseUrl = (process.env.SENSENOVA_U16_LITE_BASE_URL || 'https://token.sensenova.ai/v1').replace(/\/$/, '');
if (process.env.FRAMEFORGE_U16_LITE_AUTH_PROBE !== 'true') throw new Error('Probe disabled.');
if (!key) throw new Error('Missing SENSENOVA_U1_FAST_API_KEY; no request sent.');
const response = await fetch(baseUrl + '/models', {
  method: 'GET',
  headers: { authorization: 'Bearer ' + key, accept: 'application/json' },
  signal: AbortSignal.timeout(20000)
});
const raw = await response.text();
let payload;
try { payload = JSON.parse(raw); } catch { payload = null; }
if (!response.ok) {
  throw new Error(`International non-generation probe failed (HTTP ${response.status}): ${payload?.error?.message || payload?.message || raw.slice(0, 240) || 'empty response'}`);
}
const models = Array.isArray(payload?.data) ? payload.data.map(x => x?.id).filter(Boolean) : [];
console.log(JSON.stringify({
  status: 'authenticated',
  endpoint: baseUrl + '/models',
  modelListReturned: models.length > 0,
  u16LiteListed: models.includes('sensenova-u1.6-lite'),
  modelIds: models
}, null, 2));
if (!models.includes('sensenova-u1.6-lite')) {
  throw new Error('Authentication succeeded, but U1.6 Lite was not listed. No image request was made.');
}
