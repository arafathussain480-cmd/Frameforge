import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { inspectWavBuffer } from '../../server/engines/cartoon2d/audioEngine.ts';
import { getMithiScriptPath, getPythonBinaryPath } from '../../server/engines/voice/gpuManager.ts';

const execFileAsync = promisify(execFile);

export interface DiagnosticWavVerification {
  language: string;
  voice: string;
  outputPath: string;
  fileSizeBytes: number;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  durationSeconds: number;
  peakAmplitude: number;
  rmsAmplitude: number;
  nonSilent: boolean;
  elapsedMs: number;
  realtimeFactor: number;
}

export interface MithiDiagnosticReport {
  ok: boolean;
  mode: 'check-only' | 'self-test';
  provider: 'mithi-tiny';
  modelRepo: 'Oomni/mithi-tiny';
  license: 'Apache-2.0';
  evaluationStatus: 'not_evaluated';
  pythonBin: string;
  scriptPath: string;
  modelDir: string | null;
  environment: Record<string, unknown> | null;
  samples: DiagnosticWavVerification[];
  error: string | null;
}

export async function runMithiDiagnostic(options: {
  checkOnly?: boolean;
  modelDir?: string;
  outDir?: string;
  device?: 'cpu' | 'cuda';
} = {}): Promise<MithiDiagnosticReport> {
  const pythonBin = getPythonBinaryPath();
  const scriptPath = getMithiScriptPath();
  const modelDir = (options.modelDir ?? process.env.VOICE_MITHI_MODEL_DIR ?? '').trim() || null;
  const outDir = path.resolve(options.outDir ?? path.join('scripts', 'voice', 'diagnostics-output'));
  const device = options.device ?? 'cpu';
  const mode = options.checkOnly ? 'check-only' : 'self-test';

  if (!fs.existsSync(scriptPath)) {
    return {
      ok: false,
      mode,
      provider: 'mithi-tiny',
      modelRepo: 'Oomni/mithi-tiny',
      license: 'Apache-2.0',
      evaluationStatus: 'not_evaluated',
      pythonBin,
      scriptPath,
      modelDir,
      environment: null,
      samples: [],
      error: `Worker script missing at ${scriptPath}`,
    };
  }

  const args = [scriptPath, options.checkOnly ? '--check-only' : '--self-test', '--device', device];
  if (modelDir) args.push('--model-dir', modelDir);
  if (!options.checkOnly) args.push('--out-dir', outDir, '--json');

  let rawStdout = '';
  let execFailedMessage: string | null = null;
  try {
    const res = await execFileAsync(pythonBin, args, {
      timeout: options.checkOnly ? 12_000 : 180_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    rawStdout = res.stdout;
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    rawStdout = e.stdout ?? '';
    execFailedMessage = (e.stderr || e.message || 'Python worker diagnostic failed').trim();
  }

  let parsed: Record<string, unknown> | null = null;
  try {
    if (rawStdout.trim()) {
      parsed = JSON.parse(rawStdout) as Record<string, unknown>;
    }
  } catch {
    parsed = null;
  }

  if (options.checkOnly) {
    const envOk = Boolean(parsed && parsed.ok === true);
    return {
      ok: envOk,
      mode,
      provider: 'mithi-tiny',
      modelRepo: 'Oomni/mithi-tiny',
      license: 'Apache-2.0',
      evaluationStatus: 'not_evaluated',
      pythonBin,
      scriptPath,
      modelDir,
      environment: parsed,
      samples: [],
      error: envOk
        ? null
        : execFailedMessage || 'Mithi Tiny CPU environment or model weights are incomplete.',
    };
  }

  const verifiedSamples: DiagnosticWavVerification[] = [];
  const rawSamples = Array.isArray(parsed?.samples)
    ? (parsed!.samples as Array<Record<string, unknown>>)
    : [];

  for (const item of rawSamples) {
    const outPath = typeof item.outputPath === 'string' ? item.outputPath : '';
    if (!outPath || !fs.existsSync(outPath)) continue;
    const buf = fs.readFileSync(outPath);
    const wav = inspectWavBuffer(buf);
    const nonSilent = wav.durationSeconds > 0.05 && (wav.rmsAmplitude > 0.0005 || wav.peakAmplitude > 0.002);
    verifiedSamples.push({
      language: String(item.languageTag ?? item.language ?? 'unknown'),
      voice: String(item.voice ?? 'unknown'),
      outputPath: outPath,
      fileSizeBytes: buf.length,
      sampleRate: wav.sampleRate,
      channels: wav.channels,
      bitsPerSample: wav.bitsPerSample,
      durationSeconds: wav.durationSeconds,
      peakAmplitude: Number(wav.peakAmplitude.toFixed(4)),
      rmsAmplitude: Number(wav.rmsAmplitude.toFixed(4)),
      nonSilent,
      elapsedMs: typeof item.elapsedMs === 'number' ? item.elapsedMs : 0,
      realtimeFactor: typeof item.realtimeFactor === 'number' ? item.realtimeFactor : 0,
    });
  }

  const allValid =
    Boolean(parsed?.ok === true) &&
    verifiedSamples.length === 2 &&
    verifiedSamples.every(
      (s) => s.fileSizeBytes > 44 && s.sampleRate === 24000 && s.channels === 1 && s.nonSilent,
    );

  return {
    ok: allValid,
    mode,
    provider: 'mithi-tiny',
    modelRepo: 'Oomni/mithi-tiny',
    license: 'Apache-2.0',
    evaluationStatus: 'not_evaluated',
    pythonBin,
    scriptPath,
    modelDir,
    environment: (parsed?.environment as Record<string, unknown>) ?? parsed,
    samples: verifiedSamples,
    error: allValid
      ? null
      : (typeof parsed?.error === 'string' ? parsed.error : null) ||
        execFailedMessage ||
        'Live synthesis diagnostic did not produce two valid Bangla and English WAV files.',
  };
}

function parseCliArgs(argv: string[]) {
  let checkOnly = false;
  let modelDir = '';
  let outDir = '';
  let device: 'cpu' | 'cuda' = 'cpu';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check-only') checkOnly = true;
    else if (arg === '--model-dir' && argv[i + 1]) modelDir = argv[++i];
    else if (arg === '--out-dir' && argv[i + 1]) outDir = argv[++i];
    else if (arg === '--device' && (argv[i + 1] === 'cpu' || argv[i + 1] === 'cuda')) {
      device = argv[++i] as 'cpu' | 'cuda';
    }
  }
  return { checkOnly, modelDir, outDir, device };
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isEntrypoint) {
  const args = parseCliArgs(process.argv.slice(2));
  runMithiDiagnostic(args)
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      process.exit(report.ok ? 0 : 2);
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
