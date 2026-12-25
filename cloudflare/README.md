# FrameForge Cloudflare Worker — Deployment & Configuration Guide (Phase 2)

This Worker coordinates automation between **FrameForge Dashboard** and **GitHub Actions**:

```
FrameForge Dashboard -> FrameForge Server Proxy -> Cloudflare Worker -> GitHub Actions (Synfig + FFmpeg) -> Artifact ZIP -> ffprobe Validation -> FrameForge Dashboard
```

Rendering **never** runs inside Cloudflare Workers. GitHub Actions performs all Linux rendering using Synfig CLI and FFmpeg.

## Important: Replacing the Existing Worker Placeholder
If you already have a placeholder Cloudflare Worker created in the Cloudflare Dashboard, **it does not update automatically when files change in GitHub/AI Studio**. Deploy the code in `cloudflare/` explicitly using one of the two methods below.

## Option A — Deploy via Wrangler CLI (Recommended)
1. Install or run Wrangler in the `cloudflare/` directory:
   ```bash
   cd cloudflare
   npx wrangler login
   ```
2. Set the required **secrets** (never commit them or paste them into frontend code):
   ```bash
   npx wrangler secret put GITHUB_TOKEN
   npx wrangler secret put FRAMEFORGE_API_KEY
   ```
   - `GITHUB_TOKEN`: Fine-grained PAT scoped only to `arafathussain480-cmd/Frameforge` with **Actions: Read and write** and **Metadata: Read**.
   - `FRAMEFORGE_API_KEY`: Long random secret (at least 16 characters, e.g. `openssl rand -hex 32`). Use the same value as `CLOUDFLARE_WORKER_API_KEY` on your FrameForge backend server.
3. Update `ALLOWED_ORIGINS` in `wrangler.toml` with your exact FrameForge dashboard origin(s), comma-separated (no trailing slash, never `*`).
4. Deploy:
   ```bash
   npx wrangler deploy
   ```
5. Note your deployed Worker URL (e.g. `https://frameforge-api.<subdomain>.workers.dev`).

## Option B — Connect via Cloudflare Git Integration
In Cloudflare Dashboard -> **Workers & Pages** -> `frameforge-api` -> **Settings** -> **Build**:
- Connect `arafathussain480-cmd/Frameforge`
- Production branch: `main`
- Root directory: `cloudflare`
- Build command: *(empty)*
- Deploy command: `npx wrangler deploy`
- Under **Settings -> Variables and Secrets**, keep **Secrets** (`GITHUB_TOKEN`, `FRAMEFORGE_API_KEY`) and **Variables** (`GITHUB_REPO_OWNER`, `GITHUB_REPO_NAME`, `GITHUB_WORKFLOW_FILE`, `GITHUB_BRANCH`, and optional `ALLOWED_ORIGINS`). `keep_vars = true` in `wrangler.toml` prevents Git deploys from overwriting Dashboard-configured variables such as `ALLOWED_ORIGINS`.

## Connect FrameForge Server to the Deployed Worker
Set these **server-side** environment variables on your deployed FrameForge Node.js backend (`server.ts`):
- `CLOUDFLARE_WORKER_URL=https://frameforge-api.<subdomain>.workers.dev`
- `CLOUDFLARE_WORKER_API_KEY=<same-value-as-FRAMEFORGE_API_KEY>`
- Optional: `WORKER_PROVIDER=cloudflare` (routes standard Engine Test Lab & Job Queue actions through Cloudflare as well).

## Endpoints
- `GET /health` — Worker status, GitHub config flag, `ai_configured` flag, API version, timestamp (zero secrets).
- `POST /api/ai/image` — Authenticated. Dedicated multipart `FormData` proxy strictly allowlisted to `@cf/black-forest-labs/flux-2-klein-4b` (supports up to 4 reference images: `input_image_0`..`input_image_3`, fixed 4-step inference). Requires the `[ai]` binding (`binding = "AI"`).
- `POST /api/jobs` — Authenticated. Dispatches `engine-test-lab.yml` (`job_id`, `production_mode`, `action`, `2d_cartoon` only).
- `GET /api/jobs/:id` — Authenticated. Returns correlated GitHub run ID, status, conclusion, and timestamps.
- `GET /api/jobs/:id/artifacts` — Authenticated. Lists artifacts only after GitHub confirms `completed` + `success`.
- `GET /api/jobs/:id/artifacts/:artifactId/download` — Authenticated. Streams artifact ZIP without exposing `GITHUB_TOKEN`.

## Enabling Workers AI (`@cf/black-forest-labs/flux-2-klein-4b`)
1. In `cloudflare/wrangler.toml`, uncomment:
   ```toml
   [ai]
   binding = "AI"
   ```
   (Or add a **Workers AI** binding named `AI` in Cloudflare Dashboard -> **Workers & Pages** -> `frameforge-api` -> **Settings** -> **Bindings**.)
2. Verify your account's current Workers AI allowance in Cloudflare Dashboard before configuring FrameForge's daily/monthly budgets.
3. Deploy the Worker (`npx wrangler deploy`).

## Durability & Free-Tier Boundaries
- Current persistence mode is **`stateless-github-correlated`**: no in-memory Map is treated as durable storage.
- Future upgrades (Cloudflare D1, Durable Objects, Cloudflare Queues) can be added cleanly later — none are enabled automatically to prevent unexpected billing.
