# Remote Rendering Worker — Setup Guide (Phase 1)

GitHub Actions is used **only as a temporary free remote test worker** during Phase 1.
It is **not** a permanent rendering server. The dashboard communicates through the pluggable `RemoteWorkerAdapter` interface (`server/worker/types.ts`) so you can later swap to a dedicated Linux VM, Cloud Run Job, or self-hosted runner without changing the UI.

## What the worker runs
1. Checks Ubuntu Linux OS, CPU cores, RAM, and free disk space.
2. Installs free open-source `synfig` and `ffmpeg` via `apt-get`.
3. Runs `worker/generate_test_sif.py` to generate an original 3-second (72 frames @ 24 fps, 640×360) 2D vector animation project (`test-scene.sif`) with a waving character rig, blinking eyes, drifting cloud, and bouncing ball.
4. Renders PNG frames with `synfig` CLI under `xvfb-run`.
5. Encodes an H.264 `yuv420p` `.mp4` playable on Android Chrome/WebView via `ffmpeg`.
6. Validates existence, size, codec, resolution, and duration via `ffprobe`.
7. Uploads `test-animation.mp4`, `test-scene.sif`, `test-report.json`, and `worker.log` as workflow artifacts (retained for 7 days).

## Server environment variables required
Set these in your server environment (never in frontend code, never prefixed with `VITE_`):

- `GITHUB_TOKEN`: Fine-grained GitHub Personal Access Token with **Actions: Read & Write** and **Metadata: Read** on the target repository only.
- `GITHUB_REPO_OWNER`: Your GitHub username or organization.
- `GITHUB_REPO_NAME`: Repository containing `.github/workflows/engine-test-lab.yml` and `worker/`.
- `GITHUB_WORKFLOW_FILE`: `engine-test-lab.yml` (default).
- `GITHUB_BRANCH`: `main` (default).
- `WORKER_CALLBACK_SECRET`: Random secret string shared with the GitHub repo secret of the same name for authenticated `POST /api/worker/callback` reports.

## Optional GitHub repository secrets (for automatic callbacks)
In your GitHub repo -> Settings -> Secrets and variables -> Actions:
- `WORKER_CALLBACK_URL`: `https://<your-hosted-platform-url>/api/worker/callback`
- `WORKER_CALLBACK_SECRET`: Must match the server's `WORKER_CALLBACK_SECRET` env var.

## Security rules
- Never expose `GITHUB_TOKEN` or `WORKER_CALLBACK_SECRET` to the browser.
- The worker script accepts only two fixed actions: `probe-only` and `synfig-ffmpeg-smoke-test`. Arbitrary user-supplied shell commands are never accepted or executed.
