# Hosted raster artwork policy

FrameForge's 2D cartoon artwork pipeline is GPU-worker independent. Artwork generation must use approved hosted raster providers through the shared hosted-raster contract.

## Production policy

- No local diffusion model, ComfyUI service, self-hosted GPU, notebook, or temporary artwork worker.
- No paid fallback and no FLUX in the cartoon artwork path.
- **Phoenix and Lucid Origin are billable models, not inherently free services.** Cloudflare currently lists Phoenix at $0.00583 per 512×512 tile plus $0.00011 per step, and Lucid Origin at $0.006996 per tile plus $0.000132 per step. Cloudflare's Workers AI Free allocation is 10,000 Neurons per account per day; usage above that on a Paid plan is billed. Recheck the official pricing page before any enablement because prices and allocations can change.
- The 10,000-Neuron daily allowance is shared across Workers AI models on the account. Phoenix and Lucid are therefore not independent quota pools. At 1024×1024 and 25 steps, the published rates imply roughly 2,370 Neurons for one Phoenix image and 2,844 Neurons for one Lucid image; actual usage depends on dimensions and steps.
- The provider adapter must remain disabled unless the account's free allocation and a hard account-wide daily usage guard are verified. The current application does not yet have a durable, account-wide Workers AI Neuron ledger; do not set `CLOUDFLARE_AI_ENABLE` or `CLOUDFLARE_AI_ZERO_COST_CONFIRMED` to true as a substitute for that guard.
- Phoenix and Lucid must be selected explicitly; the adapter must not automatically retry the other billable model after a failure.
- A provider must declare and demonstrate the capabilities required by the asset type. Text-only prompting is not proof of character identity consistency.
- Identity-sensitive character parts, views, expressions, and visemes require verified reference conditioning or approved reusable master assets. The current Cloudflare adapter does not support reference-image conditioning.
- PNG responses must pass format, dimensions, size, and transparency validation before use.
- Cloudinary may restore previously verified raster artwork. Cached assets must pass the same validation.
- If no approved hosted provider or verified cached asset is available, production pauses with an explicit error. No procedural SVG or vector fallback may be substituted for final artwork.


- No local diffusion model, ComfyUI service, self-hosted GPU, notebook, or temporary artwork worker.
- No paid fallback and no FLUX in the cartoon artwork path.
- Cloudflare Workers AI Phoenix/Lucid models are candidates only after account quota, billing, licensing, and capability checks are verified. They share account-level quota and must not be used to bypass quota or billing errors.
- A provider must declare and demonstrate the capabilities required by the asset type. Text-only prompting is not proof of character identity consistency.
- Identity-sensitive character parts, views, expressions, and visemes require verified reference conditioning or approved reusable master assets.
- PNG responses must pass format, dimensions, size, and transparency validation before use.
- Cloudinary may restore previously verified raster artwork. Cached assets must pass the same validation.
- If no approved hosted provider or verified cached asset is available, production pauses with an explicit error. No procedural SVG or vector fallback may be substituted for final artwork.

Synfig Rig V2, motion, timing, camera, lip-sync, Mithi voice generation, and FFmpeg assembly remain separate systems. This policy removes GPU artwork generation only; it does not remove or alter the voice runtime.
