# FrameForge 2D Cartoon Artwork Pipeline ($0 No-GPU Policy)

SDXL/ComfyUI API and GPU workers have been completely removed from FrameForge. Production 2D cartoon artwork uses only the two approved zero-cost routes below.

## Approved artwork routes

1. **Characters, 26 rig parts, views, 9×3 expressions, 8 visemes, and transparent props:**
   - Supplied as verified transparent PNG assets through `manualCharacterPackImporter.ts` and the dashboard Character Library drawer (`/api/characters/:id/cartoon-pack*`, `/api/cartoon2d/props/import`).
   - Every asset requires valid PNG headers (`16..4096`), real transparent alpha pixels, `≤ 10 MiB`, `licenseConfirmed: true`, `costUsd: 0`, and SHA-256 provenance (`pack-provenance.json` / `.provenance.json`).
   - Missing required artwork fails closed safely; SVG or procedural placeholders are never used in strict mode.

2. **Opaque Bangladeshi environment backgrounds only:**
   - Generated via `CloudflareLeonardoArtworkProvider` (`@cf/leonardo/phoenix-1.0` and `@cf/leonardo/lucid-origin`).
   - Strictly bounded by `WorkersAiNeuronBudget` (shared immutable `10,000` Neurons/day free allowance; hard stop on quota exhaustion or paid/overage flags).
   - Cloudflare Leonardo supports opaque backgrounds only—never transparency or character reference conditioning.

## Prohibited / blocked routes

- **SDXL / ComfyUI API & GPU workers:** Removed.
- **Direct Leonardo.ai REST API (`LEONARDO_API_KEY`):** Disabled (PAYG track).
- **Google Gemini image generation:** Blocked under the strict `$0` policy.
- **FLUX (`@cf/black-forest-labs/flux-2-klein-4b`):** Disabled for 2D cartoon production.
- **Paid fallbacks or silent billing:** Forbidden.

## Strict mode flag

Set `REQUIRE_AI_RASTER_ARTWORK=true` to enforce strict raster artwork validation:

- Pre-flight validates verified character pack, 26 transparent body parts, required views, 9 expressions, 8 visemes, transparent props, and animals before calling Cloudflare for backgrounds.
- Opaque environment backgrounds must come from verified cache, Cloudinary restore, or `CloudflareLeonardoArtworkProvider`.
- Rig compilation defaults to `synfig-rig-v1`; `synfig-rig-v2` remains opt-in.
