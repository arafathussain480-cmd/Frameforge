import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { inspectWavBuffer } from '../../server/engines/cartoon2d/audioEngine.ts';
import {
  getMithiScriptPath,
  getPythonBinaryPath,
  SmartCpuGpuManager,
  validateWorkerUrl,
} from '../../server/engines/voice/gpuManager.ts';
import { ARTIFACTS_DIR } from '../../server/store.ts';

const execFileAsync = promisify(execFile);

export interface VoiceQualitySamplePrompt {
  id: string;
  order: number;
  language: 'bn-BD' | 'en-US';
  langCode: 'bn' | 'en';
  emotion: 'normal' | 'angry' | 'sad';
  voice: 'charvi' | 'satvik';
  text: string;
}

export const VOICE_QUALITY_PROMPTS: VoiceQualitySamplePrompt[] = [
  {
    id: '01_bn_normal',
    order: 1,
    language: 'bn-BD',
    langCode: 'bn',
    emotion: 'normal',
    voice: 'charvi',
    text: 'আজ সকালের আকাশটা খুব পরিষ্কার, চলো নদীর পাড়ে গিয়ে একটু হাঁটি।',
  },
  {
    id: '02_bn_angry',
    order: 2,
    language: 'bn-BD',
    langCode: 'bn',
    emotion: 'angry',
    voice: 'satvik',
    text: 'আমি তোমাকে বারবার বলেছি মিথ্যা বলবে না! এখনই সত্যি কথাটা বলো!',
  },
  {
    id: '03_bn_sad',
    order: 3,
    language: 'bn-BD',
    langCode: 'bn',
    emotion: 'sad',
    voice: 'charvi',
    text: 'সে চলে যাওয়ার পর পুরো বাড়িটা যেন একদম ফাঁকা হয়ে গেছে... আর কেউ ডাকবে না।',
  },
  {
    id: '04_en_normal',
    order: 4,
    language: 'en-US',
    langCode: 'en',
    emotion: 'normal',
    voice: 'satvik',
    text: 'The morning breeze feels so calm today. Let us grab a cup of tea and start early.',
  },
  {
    id: '05_en_angry',
    order: 5,
    language: 'en-US',
    langCode: 'en',
    emotion: 'angry',
    voice: 'satvik',
    text: 'Stop making excuses right now! I trusted you, and you threw it all away!',
  },
  {
    id: '06_en_sad',
    order: 6,
    language: 'en-US',
    langCode: 'en',
    emotion: 'sad',
    voice: 'charvi',
    text: 'I waited by the window all evening... I really thought you would come back.',
  },
];

export const VOICE_QUALITY_MODELS = ['mithi-v2-flash', 'mithi-tiny'] as const;
export type VoiceQualityModelId = (typeof VOICE_QUALITY_MODELS)[number];

export interface VoiceQualitySampleResult {
  id: string;
  order: number;
  language: 'bn-BD' | 'en-US';
  emotion: 'normal' | 'angry' | 'sad';
  voice: 'charvi' | 'satvik';
  modelId: VoiceQualityModelId;
  text: string;
  filename: string;
  ok: boolean;
  source: 'remote_worker' | 'local_cpu' | 'none';
  workerId: string | null;
  durationSeconds: number | null;
  elapsedMs: number | null;
  fileSizeBytes: number | null;
  nonSilent: boolean;
  error: string | null;
}

export interface VoiceQualityTestReport {
  schemaVersion: 1;
  generatedAt: string;
  outDir: string;
  workerReachable: boolean;
  workerNote: string;
  emotionControlHonestyNote: string;
  totalExpected: number;
  succeededCount: number;
  failedCount: number;
  samples: VoiceQualitySampleResult[];
}

export function getDefaultVoiceQualityDir(): string {
  return path.resolve(ARTIFACTS_DIR, 'voice-quality-test');
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function writeListeningHtml(outDir: string, report: VoiceQualityTestReport): void {
  const rows = report.samples
    .map((s) => {
      const player = s.ok
        ? `<audio controls preload="none" src="./${encodeURIComponent(s.filename)}"></audio>`
        : `<span class="err">${escapeHtml(s.error ?? 'Unavailable')}</span>`;
      const meta = s.ok
        ? `${s.durationSeconds?.toFixed(2) ?? '?'}s · ${s.elapsedMs ?? '?'} ms · ${s.source}`
        : 'not generated';
      return `<tr>
        <td><strong>${escapeHtml(s.id)}</strong><br><small>${escapeHtml(s.language)} · ${escapeHtml(s.emotion)} · ${escapeHtml(s.voice)}</small></td>
        <td><code>${escapeHtml(s.modelId)}</code></td>
        <td>${escapeHtml(s.text)}</td>
        <td>${player}<br><small>${escapeHtml(meta)}</small></td>
      </tr>`;
    })
    .join('\n');

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>FrameForge Mithi Voice Quality Test</title>
<style>
  body{font-family:system-ui,-apple-system,sans-serif;background:#0b0f1a;color:#f1f5f9;margin:0;padding:24px}
  h1{font-size:20px;margin:0 0 8px}
  p.note{color:#94a3b8;font-size:13px;max-width:900px;line-height:1.5}
  table{width:100%;border-collapse:collapse;margin-top:16px;background:#12161b;border:1px solid #202630}
  th,td{padding:10px 12px;border-bottom:1px solid #202630;text-align:left;vertical-align:top;font-size:13px}
  th{background:#181e27;color:#cbd5e1}
  audio{width:260px;max-width:100%;height:34px}
  code{background:#1e293b;padding:2px 6px;border-radius:4px;font-size:12px}
  small{color:#94a3b8}
  .err{color:#fca5a5}
</style>
</head>
<body>
  <h1>FrameForge Mithi Voice Quality Listening Test</h1>
  <p class="note"><strong>Generated:</strong> ${escapeHtml(report.generatedAt)} · <strong>Succeeded:</strong> ${report.succeededCount}/${report.totalExpected}</p>
  <p class="note">${escapeHtml(report.workerNote)}</p>
  <p class="note"><strong>Honesty note on emotion:</strong> ${escapeHtml(report.emotionControlHonestyNote)}</p>
  <table>
    <thead><tr><th>Sample</th><th>Model</th><th>Dialogue Text</th><th>Audio Player</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
</body>
</html>`;
  fs.writeFileSync(path.join(outDir, 'index.html'), html, 'utf-8');
}

async function synthesizeViaRemote(params: {
  url: string;
  token: string;
  workerId: string;
  prompt: VoiceQualitySamplePrompt;
  modelId: VoiceQualityModelId;
  fetchImpl: typeof fetch;
}): Promise<{ wavBuffer: Buffer; elapsedMs: number; workerId: string }> {
  const validated = validateWorkerUrl(params.url);
  if (!validated.ok) throw new Error(validated.error);
  const endpoint = `${validated.url.toString().replace(/\/+$/, '')}/synthesize`;
  const started = Date.now();
  const res = await params.fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: params.modelId,
      provider: params.modelId,
      text: params.prompt.text,
      lang: params.prompt.langCode,
      voice: params.prompt.voice,
    }),
    signal: AbortSignal.timeout(180_000),
  });
  const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || payload.ok !== true || typeof payload.audioBase64 !== 'string') {
    const err = typeof payload.error === 'string' ? payload.error : `HTTP ${res.status}`;
    throw new Error(err);
  }
  const wavBuffer = Buffer.from(payload.audioBase64, 'base64');
  const elapsedMs = typeof payload.elapsedMs === 'number' ? payload.elapsedMs : Date.now() - started;
  return { wavBuffer, elapsedMs, workerId: params.workerId };
}

async function synthesizeViaLocal(params: {
  prompt: VoiceQualitySamplePrompt;
  modelId: VoiceQualityModelId;
  outPath: string;
}): Promise<{ wavBuffer: Buffer; elapsedMs: number }> {
  const scriptPath = getMithiScriptPath();
  const pythonBin = getPythonBinaryPath();
  const modelDir =
    params.modelId === 'mithi-v2-flash'
      ? (process.env.VOICE_MITHI_V2_FLASH_DIR ?? '').trim()
      : (process.env.VOICE_MITHI_TINY_DIR ?? process.env.VOICE_MITHI_MODEL_DIR ?? '').trim();
  if (!modelDir) {
    throw new Error(
      params.modelId === 'mithi-v2-flash'
        ? 'VOICE_MITHI_V2_FLASH_DIR is not set for local synthesis.'
        : 'VOICE_MITHI_TINY_DIR / VOICE_MITHI_MODEL_DIR is not set for local synthesis.',
    );
  }
  const started = Date.now();
  const { stdout } = await execFileAsync(
    pythonBin,
    [
      scriptPath,
      '--model',
      params.modelId,
      '--model-dir',
      modelDir,
      '--device',
      'cpu',
      '--lang',
      params.prompt.langCode,
      '--voice',
      params.prompt.voice,
      '--text',
      params.prompt.text,
      '--output',
      params.outPath,
      '--json',
    ],
    { timeout: 180_000, maxBuffer: 2 * 1024 * 1024 },
  );
  const meta = JSON.parse(stdout || '{}') as { elapsedMs?: number };
  const wavBuffer = fs.readFileSync(params.outPath);
  return { wavBuffer, elapsedMs: typeof meta.elapsedMs === 'number' ? meta.elapsedMs : Date.now() - started };
}

export async function runVoiceQualityTest(options: {
  outDir?: string;
  gpuManager?: SmartCpuGpuManager;
  fetchImpl?: typeof fetch;
} = {}): Promise<VoiceQualityTestReport> {
  const outDir = path.resolve(options.outDir ?? getDefaultVoiceQualityDir());
  fs.mkdirSync(outDir, { recursive: true });
  const gpuManager = options.gpuManager ?? new SmartCpuGpuManager({ fetchImpl: options.fetchImpl });
  const fetchImpl = options.fetchImpl ?? fetch;

  const workers = await gpuManager.probeAllWorkers();
  const remoteConfigs = gpuManager.getConfiguredRemoteWorkers();
  const healthyRemote = workers.find((w) => w.healthy && w.type !== 'local_cpu');
  const healthyRemoteCfg = healthyRemote
    ? remoteConfigs.find((c) => c.workerId === healthyRemote.workerId && c.url && c.token)
    : undefined;
  const healthyLocal = workers.find((w) => w.healthy && w.type === 'local_cpu');

  const workerReachable = Boolean(healthyRemoteCfg || healthyLocal);
  const workerNote = healthyRemoteCfg
    ? `Using live remote worker: ${healthyRemoteCfg.workerId} (${healthyRemote?.device ?? 'cpu'}).`
    : healthyLocal
      ? 'Using live local Python CPU Mithi worker.'
      : 'No Mithi worker is currently live or configured. Start your Modal, Kaggle, Colab, or CPU worker and set its URL + token, then re-run this test. Zero Gemini TTS calls were made.';

  const samples: VoiceQualitySampleResult[] = [];
  for (const prompt of VOICE_QUALITY_PROMPTS) {
    for (const modelId of VOICE_QUALITY_MODELS) {
      const filename = `${prompt.id}_${modelId}.wav`;
      const outPath = path.join(outDir, filename);

      if (!workerReachable) {
        samples.push({
          id: prompt.id,
          order: prompt.order,
          language: prompt.language,
          emotion: prompt.emotion,
          voice: prompt.voice,
          modelId,
          text: prompt.text,
          filename,
          ok: false,
          source: 'none',
          workerId: null,
          durationSeconds: null,
          elapsedMs: null,
          fileSizeBytes: null,
          nonSilent: false,
          error: 'No live Mithi worker reachable.',
        });
        continue;
      }

      try {
        let wavBuffer: Buffer;
        let elapsedMs: number;
        let source: 'remote_worker' | 'local_cpu';
        let workerId: string | null = null;

        if (healthyRemoteCfg?.url && healthyRemoteCfg.token) {
          const r = await synthesizeViaRemote({
            url: healthyRemoteCfg.url,
            token: healthyRemoteCfg.token,
            workerId: healthyRemoteCfg.workerId,
            prompt,
            modelId,
            fetchImpl,
          });
          wavBuffer = r.wavBuffer;
          elapsedMs = r.elapsedMs;
          source = 'remote_worker';
          workerId = r.workerId;
        } else {
          const r = await synthesizeViaLocal({ prompt, modelId, outPath });
          wavBuffer = r.wavBuffer;
          elapsedMs = r.elapsedMs;
          source = 'local_cpu';
          workerId = 'local-cpu-worker';
        }

        const metrics = inspectWavBuffer(wavBuffer);
        const nonSilent =
          metrics.durationSeconds > 0.05 && (metrics.rmsAmplitude > 0.0005 || metrics.peakAmplitude > 0.002);
        if (!nonSilent) {
          throw new Error('Generated WAV was silent or too short.');
        }
        const tmp = `${outPath}.tmp`;
        fs.writeFileSync(tmp, wavBuffer);
        fs.renameSync(tmp, outPath);

        samples.push({
          id: prompt.id,
          order: prompt.order,
          language: prompt.language,
          emotion: prompt.emotion,
          voice: prompt.voice,
          modelId,
          text: prompt.text,
          filename,
          ok: true,
          source,
          workerId,
          durationSeconds: Number(metrics.durationSeconds.toFixed(3)),
          elapsedMs,
          fileSizeBytes: wavBuffer.length,
          nonSilent: true,
          error: null,
        });
      } catch (err) {
        samples.push({
          id: prompt.id,
          order: prompt.order,
          language: prompt.language,
          emotion: prompt.emotion,
          voice: prompt.voice,
          modelId,
          text: prompt.text,
          filename,
          ok: false,
          source: healthyRemoteCfg ? 'remote_worker' : 'local_cpu',
          workerId: healthyRemoteCfg?.workerId ?? 'local-cpu-worker',
          durationSeconds: null,
          elapsedMs: null,
          fileSizeBytes: null,
          nonSilent: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  const succeededCount = samples.filter((s) => s.ok).length;
  const report: VoiceQualityTestReport = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    outDir,
    workerReachable,
    workerNote,
    emotionControlHonestyNote:
      'Mithi currently takes only (text, language, voice) — no emotion/style knob. Normal, angry, and sad samples differ only by wording/punctuation so you can judge honestly whether Mithi sounds human enough for your channel.',
    totalExpected: samples.length,
    succeededCount,
    failedCount: samples.length - succeededCount,
    samples,
  };

  fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(report, null, 2), 'utf-8');
  writeListeningHtml(outDir, report);
  return report;
}

export function loadLatestVoiceQualityReport(outDir?: string): VoiceQualityTestReport | null {
  const target = path.join(path.resolve(outDir ?? getDefaultVoiceQualityDir()), 'summary.json');
  if (!fs.existsSync(target)) return null;
  try {
    return JSON.parse(fs.readFileSync(target, 'utf-8')) as VoiceQualityTestReport;
  } catch {
    return null;
  }
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isEntrypoint) {
  const outArgIdx = process.argv.indexOf('--out-dir');
  const outDir = outArgIdx >= 0 && process.argv[outArgIdx + 1] ? process.argv[outArgIdx + 1] : undefined;
  runVoiceQualityTest({ outDir })
    .then((report) => {
      console.log(
        `Voice quality test finished: ${report.succeededCount}/${report.totalExpected} WAVs generated in ${report.outDir}`,
      );
      console.log(`Listening page: ${path.join(report.outDir, 'index.html')}`);
      console.log(report.workerNote);
      process.exit(report.succeededCount > 0 ? 0 : 2);
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
