# Hosted raster artwork policy

FrameForge's 2D cartoon artwork pipeline is GPU-worker independent. Artwork generation must use approved hosted raster providers through the shared hosted-raster contract.

## Production policy

- No local diffusion model, ComfyUI service, self-hosted GPU, notebook, or temporary artwork worker.
- No paid fallback and no FLUX in the cartoon artwork path.
- Cloudflare Workers AI Phoenix/Lucid models are candidates only after account quota, billing, licensing, and capability checks are verified. They share account-level quota and must not be used to bypass quota or billing errors.
- A provider must declare and demonstrate the capabilities required by the asset type. Text-only prompting is not proof of character identity consistency.
- Identity-sensitive character parts, views, expressions, and visemes require verified reference conditioning or approved reusable master assets.
- PNG responses must pass format, dimensions, size, and transparency validation before use.
- Cloudinary may restore previously verified raster artwork. Cached assets must pass the same validation.
- If no approved hosted provider or verified cached asset is available, production pauses with an explicit error. No procedural SVG or vector fallback may be substituted for final artwork.

Synfig Rig V2, motion, timing, camera, lip-sync, Mithi voice generation, and FFmpeg assembly remain separate systems. This policy removes GPU artwork generation only; it does not remove or alter the voice runtime.
