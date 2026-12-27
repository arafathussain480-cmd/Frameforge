import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  buildSubtitleBundle,
  detectAvailableBengaliFont,
  resolveSubtitleLanguageForMode,
  writeSubtitleSidecars,
} from '../server/engines/media/subtitleEngine.ts';
import { applyFinalSubtitlesAndLogo } from '../server/engines/media/finalPostProcessor.ts';
import {
  ChannelMediaSettingsStore,
  MAX_LOGO_BYTES,
} from '../server/settings/mediaSettings.ts';
import {
  ImageQuotaLedger,
  UnifiedQuotaGovernance,
} from '../server/engines/images/quotaLedger.ts';
import {
  FREE_TIER_CRITICAL_PERCENT,
  FREE_TIER_LIMITS,
  FREE_TIER_WARN_PERCENT,
} from '../server/config/freeTierLimits.ts';
import {
  computeScriptSimilarity,
  evaluateMonetizationPolicy,
} from '../server/engines/policy/monetizationPolicyChecker.ts';

const execFileAsync = promisify(execFile);

function sha256File(p: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

async function createSampleVideo(filePath: string, color = '0x1e293b', duration = 3.0): Promise<void> {
  await execFileAsync('ffmpeg', [
    '-y',
    '-f', 'lavfi', '-i', `color=c=${color}:s=640x360:d=${duration}:r=24`,
    '-f', 'lavfi', '-i', `anullsrc=r=48000:cl=stereo:d=${duration}`,
    '-shortest',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k',
    filePath,
  ]);
}

async function createSolidPng(filePath: string, color = 'red', size = '96x96'): Promise<Buffer> {
  await execFileAsync('ffmpeg', [
    '-y',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:d=1`,
    '-frames:v', '1',
    filePath,
  ]);
  return fs.readFileSync(filePath);
}

async function extractRegionMeanDiff(
  videoA: string,
  videoB: string,
  crop: string,
  atSeconds = 1.0,
): Promise<number> {
  // Extract raw RGB24 bytes for the same region in both videos and return mean abs pixel difference.
  const [a, b] = await Promise.all([
    execFileAsync('ffmpeg', [
      '-ss', String(atSeconds), '-i', videoA, '-frames:v', '1',
      '-vf', `crop=${crop}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
    ], { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024 }),
    execFileAsync('ffmpeg', [
      '-ss', String(atSeconds), '-i', videoB, '-frames:v', '1',
      '-vf', `crop=${crop}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
    ], { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024 }),
  ]);
  const bufA = a.stdout as unknown as Buffer;
  const bufB = b.stdout as unknown as Buffer;
  assert.ok(bufA.length > 0 && bufA.length === bufB.length, 'extracted frame buffers must match size');
  let sum = 0;
  for (let i = 0; i < bufA.length; i += 1) {
    sum += Math.abs(bufA[i] - bufB[i]);
  }
  return sum / bufA.length;
}

async function run() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-media-quota-policy-'));

  try {
    // 1. Bangla subtitle test with real যুক্তাক্ষর + Noto Sans Bengali + real FFmpeg burn-in
    {
      const bnFont = detectAvailableBengaliFont();
      assert.equal(bnFont.installed, true, 'Noto Sans Bengali font must be installed for Bangla rendering');
      assert.equal(resolveSubtitleLanguageForMode('2d_cartoon'), 'bn-BD');

      const bnSentence = 'বিজ্ঞানের নতুন আবিষ্কার আমাদের ভবিষ্যৎ বদলে দিতে পারে এবং শিক্ষার আলো ছড়িয়ে দেবে।';
      const bundle = buildSubtitleBundle({
        rawCues: [
          {
            startSeconds: 0.2,
            endSeconds: 2.8,
            text: bnSentence,
            speakerName: 'মিরা',
            timingSource: 'tts_timestamps',
          },
        ],
        language: 'bn-BD',
        width: 640,
        height: 360,
        settings: { enabled: true, style: 'word_highlight', textSize: 'medium' },
      });

      assert.equal(bundle.language, 'bn-BD');
      assert.equal(bundle.timingSource, 'tts_timestamps');
      assert.equal(bundle.fontFamily, bnFont.fontFamily);
      assert.ok(bundle.assContent.includes('{\\kf'), 'word_highlight mode must emit ASS karaoke tags');
      assert.ok(bundle.assContent.includes('Noto Sans Bengali'), 'ASS must reference Noto Sans Bengali');
      assert.ok(bundle.srtContent.includes('বিজ্ঞানের'), 'SRT must preserve Bangla Unicode text');
      assert.ok(bundle.srtContent.includes('00:00:00,200'), 'SRT start time must match audio timing');
      // Ensure max 2 lines per dialogue event (at most one \\N break per line event)
      for (const line of bundle.assContent.split('\n').filter((l) => l.startsWith('Dialogue:'))) {
        const lineBreaks = (line.match(/\\N/g) ?? []).length;
        assert.ok(lineBreaks <= 1, `Expected max 2 lines (<=1 \\N), got ${lineBreaks}: ${line}`);
      }

      const rawMp4 = path.join(tmp, 'bn-raw.mp4');
      const burnedMp4 = path.join(tmp, 'bn-burned.mp4');
      const assPath = path.join(tmp, 'bn.ass');
      const srtPath = path.join(tmp, 'bn.srt');
      await createSampleVideo(rawMp4, '0x1e293b', 3.0);
      writeSubtitleSidecars({ srtPath, assPath, bundle });

      const pp = await applyFinalSubtitlesAndLogo({
        inputMp4Path: rawMp4,
        outputMp4Path: burnedMp4,
        width: 640,
        height: 360,
        assPath,
        subtitleSettings: { enabled: true, style: 'word_highlight', textSize: 'medium' },
        logoPath: null,
        logoSettings: { enabled: true, position: 'top_right', size: 'small', opacity: 0.75, logo: null },
      });
      assert.equal(pp.ok, true);
      assert.equal(pp.degraded, false, `Unexpected warnings: ${pp.warnings.join('; ')}`);
      assert.equal(pp.subtitlesBurned, true);
      assert.equal(pp.logoApplied, false, 'no logo uploaded should still render cleanly');

      // Verify bottom subtitle region actually changed (text visibly rendered)
      const bottomDiff = await extractRegionMeanDiff(rawMp4, burnedMp4, '560:90:40:250', 1.0);
      assert.ok(bottomDiff > 1.5, `Expected visible Bangla subtitle pixels (diff=${bottomDiff.toFixed(2)})`);
      console.log(`PASS: Bangla karaoke subtitles rendered with ${bnFont.fontFamily} (diff=${bottomDiff.toFixed(2)}, ${bundle.cueCount} cue(s))`);
    }

    // 2. English subtitle test for realistic video
    {
      assert.equal(resolveSubtitleLanguageForMode('realistic_cinematic'), 'en-US');
      const enBundle = buildSubtitleBundle({
        rawCues: [
          {
            startSeconds: 0.1,
            endSeconds: 2.6,
            text: 'The city awoke slowly beneath the golden morning fog.',
            timingSource: 'audio_wav_duration',
          },
        ],
        language: 'en-US',
        width: 640,
        height: 360,
        settings: { enabled: true, style: 'word_highlight', textSize: 'medium' },
      });
      assert.equal(enBundle.language, 'en-US');
      assert.equal(enBundle.timingSource, 'audio_wav_duration');
      assert.ok(enBundle.assContent.includes('{\\kf'));
      assert.ok(enBundle.srtContent.includes('golden morning fog'));

      const rawReal = path.join(tmp, 'en-raw.mp4');
      const burnedReal = path.join(tmp, 'en-burned.mp4');
      const enAss = path.join(tmp, 'en.ass');
      const enSrt = path.join(tmp, 'en.srt');
      await createSampleVideo(rawReal, '0x0f172a', 3.0);
      writeSubtitleSidecars({ srtPath: enSrt, assPath: enAss, bundle: enBundle });

      const ppEn = await applyFinalSubtitlesAndLogo({
        inputMp4Path: rawReal,
        outputMp4Path: burnedReal,
        width: 640,
        height: 360,
        assPath: enAss,
        subtitleSettings: { enabled: true, style: 'word_highlight', textSize: 'medium' },
        logoPath: null,
        logoSettings: { enabled: true, position: 'top_right', size: 'small', opacity: 0.75, logo: null },
      });
      assert.equal(ppEn.ok, true);
      assert.equal(ppEn.subtitlesBurned, true);
      const diff = await extractRegionMeanDiff(rawReal, burnedReal, '560:90:40:250', 1.0);
      assert.ok(diff > 1.5, `Expected visible English subtitle pixels (diff=${diff.toFixed(2)})`);
      console.log(`PASS: English realistic-video subtitles rendered cleanly (diff=${diff.toFixed(2)})`);
    }

    // 3. Logo upload validation + applied once to both cartoon and realistic + retry idempotency
    {
      const store = new ChannelMediaSettingsStore({
        settingsFile: path.join(tmp, 'media-settings.json'),
        brandingDir: path.join(tmp, 'branding'),
      });

      // Reject non-image, SVG, and oversized file with clear error messages.
      const badText = store.saveLogoBuffer({
        data: Buffer.from('not an image at all'),
        declaredMimeType: 'image/png',
        originalName: 'fake.png',
      });
      assert.equal(badText.ok, false);

      const badSvg = store.saveLogoBuffer({
        data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
        declaredMimeType: 'image/svg+xml',
        originalName: 'logo.svg',
      });
      assert.equal(badSvg.ok, false);

      const tooBig = store.saveLogoBuffer({
        data: Buffer.alloc(MAX_LOGO_BYTES + 1024, 1),
        declaredMimeType: 'image/png',
        originalName: 'huge.png',
      });
      assert.equal(tooBig.ok, false);

      // Valid PNG logo upload once
      const logoPngPath = path.join(tmp, 'test-logo.png');
      const pngBytes = await createSolidPng(logoPngPath, 'red', '96x96');
      const okUpload = store.saveLogoBuffer({
        data: pngBytes,
        declaredMimeType: 'image/png',
        originalName: 'channel-logo.png',
      });
      assert.equal(okUpload.ok, true);
      const storedLogoPath = store.getLogoFilePath();
      assert.ok(storedLogoPath && fs.existsSync(storedLogoPath));

      const mediaSettings = store.load();
      // Cartoon with logo + subtitle + retry idempotency check
      const cRaw = path.join(tmp, 'cartoon-raw.mp4');
      const cOut = path.join(tmp, 'cartoon-final.mp4');
      await createSampleVideo(cRaw, '0x1e293b', 2.5);
      const cAss = path.join(tmp, 'bn.ass');

      const firstPass = await applyFinalSubtitlesAndLogo({
        inputMp4Path: cRaw,
        outputMp4Path: cOut,
        width: 640,
        height: 360,
        assPath: cAss,
        subtitleSettings: mediaSettings.subtitles,
        logoPath: storedLogoPath,
        logoSettings: mediaSettings.logo,
      });
      assert.equal(firstPass.ok, true);
      assert.equal(firstPass.subtitlesBurned, true);
      assert.equal(firstPass.logoApplied, true);
      assert.equal(firstPass.skippedDuplicate, false);
      const topRightDiff = await extractRegionMeanDiff(cRaw, cOut, '100:80:530:10', 1.0);
      assert.ok(topRightDiff > 3, `Expected visible top-right logo watermark (diff=${topRightDiff.toFixed(2)})`);
      const shaAfterFirst = sha256File(cOut);

      // Retry with same inputs -> skippedDuplicate=true, identical SHA-256 (never double-burned!)
      const retryPass = await applyFinalSubtitlesAndLogo({
        inputMp4Path: cRaw,
        outputMp4Path: cOut,
        width: 640,
        height: 360,
        assPath: cAss,
        subtitleSettings: mediaSettings.subtitles,
        logoPath: storedLogoPath,
        logoSettings: mediaSettings.logo,
      });
      assert.equal(retryPass.skippedDuplicate, true, 'retry must skip duplicate burn-in/watermark');
      assert.equal(sha256File(cOut), shaAfterFirst);

      // Realistic video with same uploaded logo
      const rRaw = path.join(tmp, 'real-raw.mp4');
      const rOut = path.join(tmp, 'real-final.mp4');
      await createSampleVideo(rRaw, '0x0f172a', 2.5);
      const realPass = await applyFinalSubtitlesAndLogo({
        inputMp4Path: rRaw,
        outputMp4Path: rOut,
        width: 640,
        height: 360,
        assPath: path.join(tmp, 'en.ass'),
        subtitleSettings: mediaSettings.subtitles,
        logoPath: storedLogoPath,
        logoSettings: mediaSettings.logo,
      });
      assert.equal(realPass.ok, true);
      assert.equal(realPass.logoApplied, true);
      const rDiff = await extractRegionMeanDiff(rRaw, rOut, '100:80:530:10', 1.0);
      assert.ok(rDiff > 3, `Expected visible logo watermark on realistic video (diff=${rDiff.toFixed(2)})`);

      // Fail-safe: invalid ASS file must keep clean video intact instead of losing it
      const corruptAss = path.join(tmp, 'corrupt.ass');
      fs.writeFileSync(corruptAss, 'not valid ass at all', 'utf-8');
      const fsOut = path.join(tmp, 'failsafe-out.mp4');
      const fsRes = await applyFinalSubtitlesAndLogo({
        inputMp4Path: rRaw,
        outputMp4Path: fsOut,
        width: 640,
        height: 360,
        assPath: corruptAss,
        subtitleSettings: mediaSettings.subtitles,
        logoPath: null,
        logoSettings: mediaSettings.logo,
      });
      assert.equal(fsRes.ok, true);
      assert.ok(fs.existsSync(fsOut) && fs.statSync(fsOut).size > 2048);
      console.log('PASS: Logo upload validated, applied once to cartoon & realistic, retry prevented double-burn, fail-safe preserved MP4');
    }

    // 4. Quota test: 70% warning, 90% critical, hard stop with reset date, AI token tracking
    {
      const baseLedger = new ImageQuotaLedger({
        filePath: path.join(tmp, 'img-ledger.json'),
        usePostgres: false,
      });
      const gov = new UnifiedQuotaGovernance({
        imageLedger: baseLedger,
        filePath: path.join(tmp, 'gov-ledger.json'),
        usePostgres: false,
      });

      assert.equal(FREE_TIER_WARN_PERCENT, 70);
      assert.equal(FREE_TIER_CRITICAL_PERCENT, 90);
      assert.ok(FREE_TIER_LIMITS.github_actions_minutes.monthlyLimit > 0);
      assert.equal(FREE_TIER_LIMITS.gemini_tts.hasFreeTier, false);

      await gov.updateCategoryConfig(
        'gemini_planning',
        {
          dailyLimit: 10,
          monthlyLimit: 10,
          verified: true,
        },
        'admin',
      );

      // Consume 7/10 => 70% warning
      for (let i = 0; i < 7; i += 1) {
        const res = await gov.checkAndRecordUsage({
          category: 'gemini_planning',
          provider: 'google-gemini',
          units: 1,
          tokens: 500,
          usageSource: 'provider_reported',
        });
        assert.equal(res.allowed, true);
      }
      let summary = await gov.getSummary();
      let gem = summary.categories.find((c) => c.config.category === 'gemini_planning')!;
      assert.equal(gem.status, 'warning', `Expected 70% warning, got ${gem.status}`);
      assert.equal(gem.dailyTokensUsed, 3500);
      assert.equal(gem.monthlyTokensUsed, 3500);

      // Consume 2 more => 9/10 => 90% critical
      for (let i = 0; i < 2; i += 1) {
        await gov.checkAndRecordUsage({
          category: 'gemini_planning',
          provider: 'google-gemini',
          units: 1,
          tokens: 500,
          usageSource: 'provider_reported',
        });
      }
      summary = await gov.getSummary();
      gem = summary.categories.find((c) => c.config.category === 'gemini_planning')!;
      assert.equal(gem.status, 'critical', `Expected 90% critical, got ${gem.status}`);

      // Consume 1 more => 10/10 (allowed, now full)
      const tenth = await gov.checkAndRecordUsage({
        category: 'gemini_planning',
        provider: 'google-gemini',
        units: 1,
        tokens: 500,
        usageSource: 'provider_reported',
      });
      assert.equal(tenth.allowed, true);

      // 11th call MUST be hard-stopped before crossing the limit, with reset timestamp!
      const eleventh = await gov.checkAndRecordUsage({
        category: 'gemini_planning',
        provider: 'google-gemini',
        units: 1,
        tokens: 500,
        usageSource: 'provider_reported',
      });
      assert.equal(eleventh.allowed, false);
      assert.equal(eleventh.reason, 'daily_limit_reached');
      assert.ok(eleventh.resetsAt && eleventh.message.includes('Resets at'), 'hard stop must state when limit resets');
      console.log('PASS: Quota warns at 70%/90%, tracks AI tokens, and hard-stops before crossing limit with reset date');
    }

    // 5. Monetization policy report test
    {
      const prevScript = 'A brave inventor named Mira builds a solar glider in the sunny park and helps her friend Leo rescue a kitten from a tall tree.';
      const similarScript = 'A brave inventor named Mira builds a solar glider in the sunny park and helps her friend Leo rescue a puppy from a tall tree.';
      assert.ok(computeScriptSimilarity(prevScript, similarScript) > 0.72);

      const realisticReport = evaluateMonetizationPolicy({
        runId: 'run_real_2',
        title: 'Solar Glider Rescue',
        synopsis: 'Short cinematic film.',
        mode: 'realistic_cinematic',
        language: 'en-US',
        scriptText: similarScript,
        previousEpisodes: [{ id: 'run_1', title: 'Kitten Rescue', scriptText: prevScript }],
        assets: [{ label: 'External stock clip', source: 'unknown' }],
        musicSources: [{ label: 'Mystery track.mp3', source: 'unknown' }],
        consentedRealPeople: [],
        mentionedRealPeople: ['Celebrity Example'],
        madeForKids: false,
      });

      assert.equal(realisticReport.aiDisclosureNeeded, true);
      assert.equal(realisticReport.metadata.aiDisclosureNeeded, true);
      assert.equal(realisticReport.madeForKids, false);
      assert.equal(realisticReport.overallStatus, 'problem');
      assert.equal(realisticReport.checks.find((c) => c.id === 'originality')?.status, 'problem');
      assert.equal(realisticReport.checks.find((c) => c.id === 'reused_content')?.status, 'warning');
      assert.equal(realisticReport.checks.find((c) => c.id === 'music_rights')?.status, 'warning');
      assert.equal(realisticReport.checks.find((c) => c.id === 'real_people')?.status, 'problem');
      assert.ok(realisticReport.metadata.description.includes('Disclosure:'));

      const cartoonReport = evaluateMonetizationPolicy({
        runId: 'run_cartoon_clean',
        title: 'মিরা ও রোবট',
        synopsis: 'একটি মৌলিক কার্টুন গল্প।',
        mode: '2d_cartoon',
        language: 'bn-BD',
        scriptText: 'মিরা ও লিও আজকে নদীর ধারে একটি ছোট কাঠের নৌকা তৈরি করলো।',
        previousEpisodes: [{ id: 'run_1', title: 'Kitten Rescue', scriptText: prevScript }],
        assets: [{ label: 'Synfig scenes', source: 'pipeline' }],
        musicSources: [{ label: 'Procedural music', source: 'procedural' }],
        consentedRealPeople: [],
        madeForKids: true,
      });
      assert.equal(cartoonReport.aiDisclosureNeeded, false);
      assert.equal(cartoonReport.metadata.aiDisclosureNeeded, false);
      assert.equal(cartoonReport.madeForKids, true);
      assert.equal(cartoonReport.metadata.madeForKids, true);
      assert.equal(cartoonReport.overallStatus, 'pass');
      console.log('PASS: Policy report flags similarity/unknown rights/real people, sets AI disclosure yes (realistic) / no (cartoon), and builds upload metadata');
    }

    console.log('\nALL 5 MEDIA / QUOTA / POLICY TEST GROUPS PASSED.');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('FAIL:', err instanceof Error ? err.stack || err.message : String(err));
  process.exit(1);
});
