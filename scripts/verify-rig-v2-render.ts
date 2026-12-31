import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  assembleEpisodeMp4,
  validateFinalEpisodeQuality,
  type SceneSegmentInput,
} from '../server/engines/cartoon2d/episodeAssembler.ts';
import {
  ALL_VISEMES,
  compileSceneToSynfigXml,
  evaluateSceneOverscanSafety,
  resolveRigCompilerVersion,
} from '../server/engines/cartoon2d/rigCompiler.ts';
import type {
  EpisodeManifest,
  QualityValidationReport,
  RigCompilerVersion,
} from '../server/engines/cartoon2d/types.ts';
import {
  createRigV1CompatibilityManifest,
  createRigV2BanglaVerificationManifest,
  createRigV2VerificationManifest,
} from '../tests/fixtures/rig-v2-verification-manifest.ts';
import { CartoonAssetPipeline } from '../server/engines/cartoon2d/assetPipeline.ts';
import {
  detectSvgRasterizerTool,
  rasterizeManifestAssetsToPng,
} from '../server/engines/cartoon2d/svgRasterizer.ts';

type SuiteSelection = 'v2' | 'v1' | 'v2-bn' | 'v2-en' | 'both';

interface CliArgs {
  outDir: string;
  requireSynfig: boolean;
  only: SuiteSelection;
}

interface SceneVerificationReport {
  sceneId: string;
  title: string;
  requestedCompiler: RigCompilerVersion;
  resolvedCompiler: RigCompilerVersion;
  durationSeconds: number;
  endFrame: number;
  sifPath: string;
  sifBytes: number;
  sifSha256: string;
  xmlValid: boolean;
  xmlError: string | null;
  staticChecks: {
    parallaxPlaneCount: number;
    hasMouthVisemeSwitch: boolean;
    presentVisemeNames: string[];
    hasLeftAndRightArticulatedArms: boolean;
    hasShadowSibling: boolean;
    overscanAllSafe: boolean;
    overscanMinMarginX: number;
    overscanMinMarginY: number;
  };
  synfigExecuted: boolean;
  synfigExitCode: number | null;
  synfigElapsedMs: number | null;
  synfigLogPath: string | null;
  synfigErrorTail: string | null;
  renderedFrameCount: number;
  framesDiffer: boolean | null;
  sceneMp4Path: string | null;
  inspectionFrames: string[];
  error: string | null;
}

interface SuiteVerificationReport {
  suite: 'v2' | 'v2-bn' | 'v2-en' | 'v1';
  compilerVersion: RigCompilerVersion;
  language: string;
  qualityProfile: 'standard' | 'v2_cinematic';
  manifestId: string;
  manifestPath: string;
  sceneCount: number;
  allXmlValid: boolean;
  allSynfigParsedAndRendered: boolean;
  scenes: SceneVerificationReport[];
  episodeMp4Path: string | null;
  episodeQuality: QualityValidationReport | null;
  error: string | null;
}

interface FullVerificationReport {
  schemaVersion: 2;
  generatedAt: string;
  environment: {
    platform: string;
    arch: string;
    nodeVersion: string;
    synfigAvailable: boolean;
    synfigVersion: string | null;
    ffmpegAvailable: boolean;
    ffmpegVersion: string | null;
    ffprobeAvailable: boolean;
    python3Available: boolean;
  };
  paidFallbackEnabled: false;
  actualRenderExecuted: boolean;
  visualInspectionStatus: 'not_inspected_automatically_requires_human_frame_review';
  notes: string[];
  suites: {
    v2: SuiteVerificationReport | null;
    'v2-bn': SuiteVerificationReport | null;
    'v2-en': SuiteVerificationReport | null;
    v1: SuiteVerificationReport | null;
  };
}

function parseArgs(argv: string[]): CliArgs {
  let outDir = 'out/rig-v2-verify';
  let requireSynfig = false;
  let only: SuiteSelection = 'both';
  const validSelections = new Set<SuiteSelection>(['v2', 'v1', 'v2-bn', 'v2-en', 'both']);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--out-dir' && argv[i + 1]) {
      outDir = argv[i + 1];
      i += 1;
    } else if (a === '--require-synfig') {
      requireSynfig = true;
    } else if (a === '--only' && validSelections.has(argv[i + 1] as SuiteSelection)) {
      only = argv[i + 1] as SuiteSelection;
      i += 1;
    }
  }
  return { outDir, requireSynfig, only };
}

function attachPreparedAssetsToManifest(
  manifest: EpisodeManifest,
  prepared: Awaited<ReturnType<CartoonAssetPipeline['prepareEpisodeAssets']>>,
): void {
  for (const character of manifest.characters) {
    const pack = prepared.characterPacks?.[character.id];
    if (pack && character.rigVersion === 'synfig-rig-v2') {
      character.rigAssetPack = {
        ...(character.rigAssetPack ?? {}),
        ...pack,
      };
    }
  }
  for (const scene of manifest.scenes) {
    const meta = prepared.environmentMetaByScene?.[scene.id];
    if (meta && (scene.rigCompilerVersion === 'synfig-rig-v2' || manifest.rigCompilerVersion === 'synfig-rig-v2')) {
      scene.environmentSpec = {
        ...(scene.environmentSpec ?? {}),
        environmentType: scene.environmentSpec?.environmentType ?? meta.environmentType,
        packId: meta.packId,
        packHash: meta.packHash,
        layerAssetUrls: {
          ...(scene.environmentSpec?.layerAssetUrls ?? {}),
          ...meta.layers,
        },
      };
    }
    const propMap = prepared.propAssetsByScene?.[scene.id];
    if (propMap && Array.isArray(scene.environmentSpec?.props)) {
      for (const prop of scene.environmentSpec.props) {
        if (!prop.assetUrl && propMap[prop.id]?.filePath) {
          prop.assetUrl = propMap[prop.id].filePath;
        }
      }
    }
  }
  if (Array.isArray(manifest.animals)) {
    for (const animal of manifest.animals) {
      const aPack = prepared.animalPacks?.[animal.id];
      if (aPack) {
        animal.rigAssetPack = aPack;
        animal.identityHash = aPack.hash;
      }
    }
  }
}

function probeTool(cmd: string, args: string[]): { available: boolean; version: string | null } {
  const res = spawnSync(cmd, args, { encoding: 'utf-8', timeout: 10_000 });
  if (res.error || res.status !== 0) {
    return { available: false, version: null };
  }
  const firstLine = `${res.stdout ?? ''}\n${res.stderr ?? ''}`
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  return { available: true, version: firstLine ?? 'available' };
}

function probeSynfigTool(): { available: boolean; version: string | null } {
  // Synfig 1.5.x prints its version but may return exit code 3 for --version.
  // Detect the executable independently; the real render invocation below is
  // the authoritative functional check.
  const located = spawnSync('which', ['synfig'], { encoding: 'utf-8', timeout: 10_000 });
  if (located.error || located.status !== 0) {
    return { available: false, version: null };
  }
  const versionResult = spawnSync('synfig', ['--version'], { encoding: 'utf-8', timeout: 10_000 });
  const firstLine = `${versionResult.stdout ?? ''}\n${versionResult.stderr ?? ''}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  return { available: true, version: firstLine ?? 'synfig executable found' };
}

function validateXmlWithPython(xmlPath: string): { valid: boolean; error: string | null } {
  const res = spawnSync(
    'python3',
    [
      '-c',
      'import sys, xml.etree.ElementTree as ET; ET.parse(sys.argv[1])',
      xmlPath,
    ],
    { encoding: 'utf-8', timeout: 15_000 },
  );
  if (res.error) return { valid: false, error: res.error.message };
  if (res.status !== 0) {
    return { valid: false, error: (res.stderr || res.stdout || `exit ${res.status}`).trim() };
  }
  return { valid: true, error: null };
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function detectFramePattern(framesDir: string, firstFramePath: string): { pattern: string; startNumber: number } {
  const base = path.basename(firstFramePath);
  const dotMatch = base.match(/^frame\.([0-9]+)\.png$/);
  if (dotMatch) {
    const numStr = dotMatch[1];
    return {
      pattern: path.join(framesDir, `frame.%0${numStr.length}d.png`),
      startNumber: parseInt(numStr, 10),
    };
  }
  const plainMatch = base.match(/^frame([0-9]+)\.png$/);
  if (plainMatch) {
    const numStr = plainMatch[1];
    return {
      pattern: path.join(framesDir, `frame%0${numStr.length}d.png`),
      startNumber: parseInt(numStr, 10),
    };
  }
  return {
    pattern: path.join(framesDir, 'frame.%04d.png'),
    startNumber: 0,
  };
}

function pickInspectionTargets(sceneId: string, endFrame: number): Array<{ label: string; frame: number }> {
  if (sceneId === 'v2_scene_01_locomotion_morning') {
    return [
      { label: 'stand_f006', frame: 6 },
      { label: 'walk_a_f036', frame: 36 },
      { label: 'walk_b_f048', frame: 48 },
      { label: 'walk_c_f060', frame: 60 },
      { label: 'stop_f080', frame: 80 },
      { label: 'turn_transition_f094', frame: 94 },
      { label: 'wave_left_f108', frame: 108 },
    ];
  }
  if (sceneId === 'v2_scene_02_visemes_day') {
    return ALL_VISEMES.map((viseme, idx) => ({
      label: `viseme_${idx + 1}_${viseme}`,
      frame: Math.min(endFrame, idx * 12 + 6),
    }));
  }
  if (sceneId === 'v2_scene_06_run_jump_dusk') {
    return [
      { label: 'run_a_f012', frame: 12 },
      { label: 'run_b_f024', frame: 24 },
      { label: 'stop_f048', frame: 48 },
      { label: 'jump_crouch_f058', frame: 58 },
      { label: 'jump_peak_f070', frame: 70 },
      { label: 'land_f086', frame: 86 },
    ];
  }
  return [
    { label: 'start', frame: 2 },
    { label: 'mid', frame: Math.floor(endFrame / 2) },
    { label: 'end', frame: Math.max(0, endFrame - 2) },
  ];
}

function logLine(logPath: string, message: string): void {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  fs.appendFileSync(logPath, `${line}\n`, 'utf-8');
}

function inspectStaticXmlMetrics(
  xml: string,
  overscan: ReturnType<typeof evaluateSceneOverscanSafety>,
): SceneVerificationReport['staticChecks'] {
  const planeMatches = xml.match(/desc="Plane_[0-4]_[A-Za-z]+"/g) ?? [];
  const presentVisemeNames = ALL_VISEMES.filter((v) => xml.includes(`desc="viseme_${v}"`));
  const overscanAllSafe = overscan.every((p) => p.safe);
  const overscanMinMarginX = overscan.length > 0 ? Math.min(...overscan.map((p) => p.marginX)) : 0;
  const overscanMinMarginY = overscan.length > 0 ? Math.min(...overscan.map((p) => p.marginY)) : 0;
  return {
    parallaxPlaneCount: new Set(planeMatches).size,
    hasMouthVisemeSwitch: xml.includes('type="switch"') && xml.includes('desc="MouthVisemeSwitch"'),
    presentVisemeNames,
    hasLeftAndRightArticulatedArms:
      xml.includes('_LeftArmPivot_Upper"') && xml.includes('_RightArmPivot_Upper"'),
    hasShadowSibling: xml.includes('_Shadow"'),
    overscanAllSafe,
    overscanMinMarginX: Number(overscanMinMarginX.toFixed(3)),
    overscanMinMarginY: Number(overscanMinMarginY.toFixed(3)),
  };
}

async function runSuite(params: {
  suite: 'v2' | 'v2-bn' | 'v2-en' | 'v1';
  compilerVersion: RigCompilerVersion;
  manifest: EpisodeManifest;
  outDir: string;
  synfigAvailable: boolean;
  ffmpegAvailable: boolean;
  python3Available: boolean;
  logPath: string;
}): Promise<SuiteVerificationReport> {
  const { suite, compilerVersion, manifest, outDir, synfigAvailable, ffmpegAvailable, python3Available, logPath } = params;
  const suiteDir = path.join(outDir, suite);
  const logsDir = path.join(outDir, 'logs');
  const inspectRoot = path.join(outDir, 'inspection-frames', suite);
  fs.mkdirSync(suiteDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(inspectRoot, { recursive: true });

  const manifestPath = path.join(suiteDir, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
  logLine(logPath, `[${suite}] Wrote manifest: ${manifestPath} (${manifest.scenes.length} scenes, explicit compiler=${compilerVersion})`);

  const sceneReports: SceneVerificationReport[] = [];
  const segments: SceneSegmentInput[] = [];
  let allXmlValid = true;
  let allSynfigParsedAndRendered = synfigAvailable;

  for (const scene of manifest.scenes) {
    const endFrame = Math.max(12, Math.round(scene.durationSeconds * manifest.fps) - 1);
    const resolvedCompiler = resolveRigCompilerVersion(scene, manifest.characters, {
      rigCompilerVersion: compilerVersion,
    });
    const xml = compileSceneToSynfigXml(scene, manifest.characters, {
      width: manifest.width,
      height: manifest.height,
      fps: manifest.fps,
      rigCompilerVersion: compilerVersion,
      animals: manifest.animals,
    });

    const sceneDir = path.join(suiteDir, 'scenes', scene.id);
    const sifPath = path.join(sceneDir, 'scene.sif');
    fs.mkdirSync(sceneDir, { recursive: true });
    fs.writeFileSync(sifPath, xml, 'utf-8');

    const xmlCheck = python3Available
      ? validateXmlWithPython(sifPath)
      : { valid: true, error: 'python3 not available; skipped ET.parse' };
    if (!xmlCheck.valid) allXmlValid = false;

    const overscan = compilerVersion === 'synfig-rig-v2'
      ? evaluateSceneOverscanSafety(scene, manifest.characters, { fps: manifest.fps })
      : [];

    const sceneReport: SceneVerificationReport = {
      sceneId: scene.id,
      title: scene.title,
      requestedCompiler: compilerVersion,
      resolvedCompiler,
      durationSeconds: scene.durationSeconds,
      endFrame,
      sifPath,
      sifBytes: fs.statSync(sifPath).size,
      sifSha256: sha256File(sifPath),
      xmlValid: xmlCheck.valid,
      xmlError: xmlCheck.error,
      staticChecks: inspectStaticXmlMetrics(xml, overscan),
      synfigExecuted: false,
      synfigExitCode: null,
      synfigElapsedMs: null,
      synfigLogPath: null,
      synfigErrorTail: null,
      renderedFrameCount: 0,
      framesDiffer: null,
      sceneMp4Path: null,
      inspectionFrames: [],
      error: null,
    };

    const importFilenames = Array.from(
      xml.matchAll(/<param name="filename"><string>([^<]+)<\/string><\/param>/g),
      (m) => m[1],
    );
    const importPngCount = importFilenames.filter((f) => /\.png$/i.test(f)).length;
    const importSvgCount = importFilenames.filter((f) => /\.svg$/i.test(f)).length;

    logLine(
      logPath,
      `[${suite}/${scene.id}] Compiled .sif (${sceneReport.sifBytes}B, resolved=${resolvedCompiler}, xmlValid=${xmlCheck.valid}, planes=${sceneReport.staticChecks.parallaxPlaneCount}, visemes=${sceneReport.staticChecks.presentVisemeNames.length}/8, imports=png:${importPngCount}/svg:${importSvgCount})`,
    );

    if (resolvedCompiler !== compilerVersion) {
      sceneReport.error = `Expected resolvedCompiler=${compilerVersion}, got ${resolvedCompiler}`;
      allSynfigParsedAndRendered = false;
      sceneReports.push(sceneReport);
      continue;
    }

    if (!xmlCheck.valid) {
      sceneReport.error = `XML validation failed: ${xmlCheck.error}`;
      allSynfigParsedAndRendered = false;
      sceneReports.push(sceneReport);
      continue;
    }

    if (!synfigAvailable) {
      sceneReports.push(sceneReport);
      continue;
    }

    const framesDir = path.join(sceneDir, 'frames');
    fs.mkdirSync(framesDir, { recursive: true });
    const synfigLogPath = path.join(logsDir, `${suite}_${scene.id}.synfig.log`);
    sceneReport.synfigLogPath = synfigLogPath;

    const t0 = Date.now();
    logLine(logPath, `[${suite}/${scene.id}] Running Synfig CLI (0f..${endFrame}f @ ${manifest.fps}fps, ${manifest.width}x${manifest.height})...`);
    const synfigRes = spawnSync(
      'synfig',
      [
        '-t',
        'png',
        '-w',
        String(manifest.width),
        '-h',
        String(manifest.height),
        '--start-time',
        '0f',
        '--end-time',
        `${endFrame}f`,
        '-o',
        path.join(framesDir, 'frame.png'),
        sifPath,
      ],
      { encoding: 'utf-8', timeout: 240_000, maxBuffer: 16 * 1024 * 1024 },
    );
    const elapsedMs = Date.now() - t0;
    const combinedOutput = `${synfigRes.stdout ?? ''}\n${synfigRes.stderr ?? ''}`;
    fs.writeFileSync(synfigLogPath, combinedOutput, 'utf-8');

    sceneReport.synfigExecuted = true;
    sceneReport.synfigExitCode = synfigRes.status ?? -1;
    sceneReport.synfigElapsedMs = elapsedMs;

    const frameFiles = fs
      .readdirSync(framesDir)
      .filter((f) => /^frame.*\.png$/i.test(f))
      .sort()
      .map((f) => path.join(framesDir, f));
    sceneReport.renderedFrameCount = frameFiles.length;

    if (synfigRes.error || synfigRes.status !== 0 || frameFiles.length === 0) {
      allSynfigParsedAndRendered = false;
      const errTail = combinedOutput.trim().split(/\r?\n/).slice(-25).join('\n');
      sceneReport.synfigErrorTail = errTail || synfigRes.error?.message || `Exit code ${synfigRes.status}`;
      sceneReport.error = synfigRes.error
        ? `Synfig spawn error: ${synfigRes.error.message}`
        : `Synfig failed (exit=${synfigRes.status}, frames=${frameFiles.length})`;
      logLine(logPath, `[${suite}/${scene.id}] ERROR: ${sceneReport.error}`);
      sceneReports.push(sceneReport);
      continue;
    }

    const firstHash = sha256File(frameFiles[0]);
    const midHash = sha256File(frameFiles[Math.floor(frameFiles.length / 2)]);
    const lastHash = sha256File(frameFiles[frameFiles.length - 1]);
    sceneReport.framesDiffer = firstHash !== midHash || midHash !== lastHash;

    // Copy representative frames for human visual inspection before deleting bulk PNGs.
    const targets = pickInspectionTargets(scene.id, Math.max(0, frameFiles.length - 1));
    for (const target of targets) {
      const idx = Math.max(0, Math.min(frameFiles.length - 1, target.frame));
      const dest = path.join(inspectRoot, `${scene.id}_${target.label}.png`);
      fs.copyFileSync(frameFiles[idx], dest);
      sceneReport.inspectionFrames.push(dest);
    }

    logLine(
      logPath,
      `[${suite}/${scene.id}] Synfig OK in ${elapsedMs}ms: ${frameFiles.length} frames, framesDiffer=${sceneReport.framesDiffer}, saved ${sceneReport.inspectionFrames.length} inspection frame(s).`,
    );

    if (ffmpegAvailable) {
      const { pattern, startNumber } = detectFramePattern(framesDir, frameFiles[0]);
      const sceneMp4Path = path.join(sceneDir, 'scene.mp4');
      const ffRes = spawnSync(
        'ffmpeg',
        [
          '-y',
          '-framerate',
          String(manifest.fps),
          '-start_number',
          String(startNumber),
          '-i',
          pattern,
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          '-crf',
          '22',
          '-preset',
          'medium',
          '-movflags',
          '+faststart',
          sceneMp4Path,
        ],
        { encoding: 'utf-8', timeout: 120_000 },
      );
      if (ffRes.status === 0 && fs.existsSync(sceneMp4Path)) {
        sceneReport.sceneMp4Path = sceneMp4Path;
        segments.push({
          videoPath: sceneMp4Path,
          audioPath: null,
          durationSeconds: scene.durationSeconds,
          transitionOut: scene.transitionOut,
          transitionDurationSeconds: scene.transitionDurationSeconds,
        });
      } else {
        allSynfigParsedAndRendered = false;
        sceneReport.error = `FFmpeg scene encode failed: ${(ffRes.stderr || '').slice(-400)}`;
        logLine(logPath, `[${suite}/${scene.id}] ERROR: ${sceneReport.error}`);
      }
    }

    // Free bulk frame sequences after encoding & copying representative PNGs.
    fs.rmSync(framesDir, { recursive: true, force: true });
    sceneReports.push(sceneReport);
  }

  let episodeMp4Path: string | null = null;
  let episodeQuality: QualityValidationReport | null = null;
  let suiteError: string | null = null;

  const qualityProfile: 'standard' | 'v2_cinematic' =
    compilerVersion === 'synfig-rig-v2' ? 'v2_cinematic' : 'standard';

  if (synfigAvailable && ffmpegAvailable && segments.length === manifest.scenes.length) {
    try {
      episodeMp4Path = path.join(suiteDir, 'episode.mp4');
      logLine(logPath, `[${suite}] Assembling ${segments.length} scene(s) into ${episodeMp4Path} (profile=${qualityProfile})...`);
      await assembleEpisodeMp4({
        segments,
        outputMp4Path: episodeMp4Path,
        width: manifest.width,
        height: manifest.height,
        fps: manifest.fps,
        qualityProfile,
      });
      episodeQuality = await validateFinalEpisodeQuality(episodeMp4Path, {
        requireAudio: true,
        expectedMinDurationSeconds: Math.max(1, manifest.targetDurationSeconds * 0.65),
        maxAvDriftSeconds: 0.15,
      });
      logLine(
        logPath,
        `[${suite}] Episode QA valid=${episodeQuality.valid} ${episodeQuality.width}x${episodeQuality.height} ${episodeQuality.videoDurationSeconds}s ${episodeQuality.sizeBytes}B codec=${episodeQuality.videoCodec}/${episodeQuality.audioCodec}`,
      );
      if (!episodeQuality.valid) {
        suiteError = `Final MP4 QA failed: ${episodeQuality.errors.join('; ')}`;
      }
    } catch (err) {
      suiteError = err instanceof Error ? err.message : String(err);
      logLine(logPath, `[${suite}] ERROR assembling/validating episode MP4: ${suiteError}`);
    }
  } else if (synfigAvailable && segments.length !== manifest.scenes.length) {
    suiteError = `Only ${segments.length}/${manifest.scenes.length} scene(s) rendered and encoded.`;
  }

  return {
    suite,
    compilerVersion,
    language: manifest.language ?? 'bn-BD',
    qualityProfile,
    manifestId: manifest.id,
    manifestPath,
    sceneCount: manifest.scenes.length,
    allXmlValid,
    allSynfigParsedAndRendered,
    scenes: sceneReports,
    episodeMp4Path,
    episodeQuality,
    error: suiteError,
  };
}

async function main(): Promise<void> {
  // This CI runner validates Synfig rig/render compatibility with local deterministic fixtures.
  // It is not a production artwork-readiness check and must not weaken runtime production gates.
  process.env.REQUIRE_HOSTED_RASTER_ARTWORK = 'false';
  const args = parseArgs(process.argv.slice(2));
  const outDir = path.resolve(args.outDir);
  fs.mkdirSync(outDir, { recursive: true });
  const logPath = path.join(outDir, 'verify.log');
  fs.writeFileSync(logPath, '', 'utf-8');

  const synfigProbe = probeSynfigTool();
  const ffmpegProbe = probeTool('ffmpeg', ['-version']);
  const ffprobeProbe = probeTool('ffprobe', ['-version']);
  const python3Probe = probeTool('python3', ['--version']);
  const rasterizerTool = detectSvgRasterizerTool();

  logLine(logPath, `Starting isolated Synfig rig verification (only=${args.only}, requireSynfig=${args.requireSynfig})`);
  logLine(logPath, `Tools: synfig=${synfigProbe.available ? synfigProbe.version : 'MISSING'}, rasterizer=${rasterizerTool ?? 'MISSING'}, ffmpeg=${ffmpegProbe.available ? ffmpegProbe.version : 'MISSING'}, ffprobe=${ffprobeProbe.available}, python3=${python3Probe.available}`);

  const notes: string[] = [
    'This diagnostic runner does not modify production defaults, database state, Cloudinary, or AI provider quota.',
    'Representative frames are saved under inspection-frames/ for manual human visual review.',
    'Automated rendering success does NOT substitute for actual visual inspection of generated frames or video.',
    'Diagnostic-only legacy artwork fixtures are enabled for this CI render check; production hosted-raster requirements remain unchanged.',
  ];
  if (!synfigProbe.available) {
    notes.push('Synfig CLI is not installed in this environment; only .sif generation and XML syntax validation ran.');
  }

  const pipeline = new CartoonAssetPipeline({
    cacheRootDir: path.join(outDir, 'cache'),
    syncCloudinary: false,
    enableOptionalFlux: false,
  });
  const pipelineStatus = pipeline.getServiceStatus();
  if (pipelineStatus.paidFallbackEnabled !== false) {
    throw new Error('Safety violation: paidFallbackEnabled must remain false.');
  }

  let v2Report: SuiteVerificationReport | null = null;
  let v2BnReport: SuiteVerificationReport | null = null;
  let v2EnReport: SuiteVerificationReport | null = null;

  if (args.only === 'both' || args.only === 'v2' || args.only === 'v2-en') {
    const v2Manifest = createRigV2VerificationManifest();
    const prepared = await pipeline.prepareEpisodeAssets(v2Manifest);
    attachPreparedAssetsToManifest(v2Manifest, prepared);
    const rasterStats = rasterizeManifestAssetsToPng(v2Manifest, { tool: rasterizerTool });
    logLine(logPath, `[v2] SVG->PNG rasterizer=${rasterStats.tool ?? 'NONE'} total=${rasterStats.totalUniqueSvgs} converted=${rasterStats.converted} cached=${rasterStats.cached} failed=${rasterStats.failed}${rasterStats.errors[0] ? ` err="${rasterStats.errors[0]}"` : ''}`);
    const suiteName: 'v2' | 'v2-en' = args.only === 'v2-en' ? 'v2-en' : 'v2';
    const r = await runSuite({
      suite: suiteName,
      compilerVersion: 'synfig-rig-v2',
      manifest: v2Manifest,
      outDir,
      synfigAvailable: synfigProbe.available,
      ffmpegAvailable: ffmpegProbe.available,
      python3Available: python3Probe.available,
      logPath,
    });
    if (suiteName === 'v2-en') v2EnReport = r;
    else v2Report = r;
  }

  if (args.only === 'both' || args.only === 'v2' || args.only === 'v2-bn') {
    const v2BnManifest = createRigV2BanglaVerificationManifest();
    const preparedBn = await pipeline.prepareEpisodeAssets(v2BnManifest);
    attachPreparedAssetsToManifest(v2BnManifest, preparedBn);
    const rasterStatsBn = rasterizeManifestAssetsToPng(v2BnManifest, { tool: rasterizerTool });
    logLine(logPath, `[v2-bn] SVG->PNG rasterizer=${rasterStatsBn.tool ?? 'NONE'} total=${rasterStatsBn.totalUniqueSvgs} converted=${rasterStatsBn.converted} cached=${rasterStatsBn.cached} failed=${rasterStatsBn.failed}${rasterStatsBn.errors[0] ? ` err="${rasterStatsBn.errors[0]}"` : ''}`);
    v2BnReport = await runSuite({
      suite: 'v2-bn',
      compilerVersion: 'synfig-rig-v2',
      manifest: v2BnManifest,
      outDir,
      synfigAvailable: synfigProbe.available,
      ffmpegAvailable: ffmpegProbe.available,
      python3Available: python3Probe.available,
      logPath,
    });
  }

  let v1Report: SuiteVerificationReport | null = null;
  if (args.only === 'both' || args.only === 'v1') {
    const v1Manifest = createRigV1CompatibilityManifest();
    v1Report = await runSuite({
      suite: 'v1',
      compilerVersion: 'synfig-rig-v1',
      manifest: v1Manifest,
      outDir,
      synfigAvailable: synfigProbe.available,
      ffmpegAvailable: ffmpegProbe.available,
      python3Available: python3Probe.available,
      logPath,
    });
  }

  const allSuites = [v2Report, v2BnReport, v2EnReport, v1Report].filter(
    (s): s is SuiteVerificationReport => Boolean(s),
  );

  const report: FullVerificationReport = {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    environment: {
      platform: process.platform,
      arch: process.arch,
      nodeVersion: process.version,
      synfigAvailable: synfigProbe.available,
      synfigVersion: synfigProbe.version,
      ffmpegAvailable: ffmpegProbe.available,
      ffmpegVersion: ffmpegProbe.version,
      ffprobeAvailable: ffprobeProbe.available,
      python3Available: python3Probe.available,
    },
    paidFallbackEnabled: false,
    actualRenderExecuted: Boolean(
      synfigProbe.available && allSuites.some((s) => s.scenes.some((sc) => sc.synfigExecuted)),
    ),
    visualInspectionStatus: 'not_inspected_automatically_requires_human_frame_review',
    notes,
    suites: {
      v2: v2Report,
      'v2-bn': v2BnReport,
      'v2-en': v2EnReport,
      v1: v1Report,
    },
  };

  const reportPath = path.join(outDir, 'verification-report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf-8');
  logLine(logPath, `Wrote verification report: ${reportPath}`);

  const xmlFailed = allSuites.some((s) => !s.allXmlValid);
  if (xmlFailed) {
    process.exitCode = 1;
    return;
  }
  if (args.requireSynfig && !synfigProbe.available) {
    logLine(logPath, 'ERROR: --require-synfig set, but Synfig CLI is not installed.');
    process.exitCode = 1;
    return;
  }
  if (synfigProbe.available) {
    const renderFailed = allSuites.some((s) => !s.allSynfigParsedAndRendered || Boolean(s.error));
    if (renderFailed) {
      process.exitCode = 1;
    }
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack || err.message : String(err));
  process.exit(1);
});
