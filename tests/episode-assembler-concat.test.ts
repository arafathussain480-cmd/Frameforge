import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { assembleEpisodeMp4, validateFinalEpisodeQuality } from '../server/engines/cartoon2d/episodeAssembler.ts';

const execFileAsync = promisify(execFile);

async function run() {
  const originalCwd = process.cwd();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-concat-17-'));

  try {
    const outDir = path.join(tmpRoot, 'out');
    fs.mkdirSync(outDir, { recursive: true });

    // Create one short valid H.264/AAC source segment reused across 17 scene inputs.
    const sourceVideo = path.join(outDir, 'source.mp4');
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=navy:s=160x90:d=0.4:r=24',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=0.4',
      '-shortest',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '64k',
      sourceVideo,
    ]);

    process.chdir(tmpRoot);

    // Mirror GitHub Actions: relative output path `out/episode.mp4` and >16 scenes (17)
    // so assembleEpisodeMp4 takes the ffmpeg concat demuxer fallback branch.
    const segments = Array.from({ length: 17 }, () => ({
      videoPath: 'out/source.mp4',
      audioPath: null,
      durationSeconds: 0.4,
      transitionOut: 'fade' as const,
      transitionDurationSeconds: 0.1,
    }));

    await assembleEpisodeMp4({
      segments,
      outputMp4Path: 'out/episode.mp4',
      width: 160,
      height: 90,
      fps: 24,
    });

    const qa = await validateFinalEpisodeQuality('out/episode.mp4', {
      requireAudio: true,
      expectedMinDurationSeconds: 6.0,
      maxAvDriftSeconds: 0.75,
    });
    assert.equal(qa.valid, true, `QA failed: ${qa.errors.join(', ')}`);
    assert.equal(qa.hasVideo, true);
    assert.equal(qa.hasAudio, true);
    assert.equal(qa.videoCodec, 'h264');
    assert.equal(qa.audioCodec, 'aac');

    console.log(
      `PASS: Assembled 17 scenes to relative out/episode.mp4 (${qa.videoDurationSeconds}s, ${qa.sizeBytes}B)`,
    );
  } finally {
    process.chdir(originalCwd);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('FAIL:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
