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


## AI Horde fallback

- AI Horde is integrated as an opt-in, independent community-compute fallback. Set `AI_HORDE_ENABLE=true` in the server environment to allow it. No API key is required: the adapter uses the public anonymous key unless `AI_HORDE_API_KEY` is supplied. A registered key is optional and may improve queue priority; never commit it to the repository.
- AI Horde is free to access but is **not a guaranteed daily-reset quota provider**. It relies on volunteer workers, anonymous requests have the lowest priority, and availability/queue times vary. Anonymous requests may be restricted under high load. Do not count it as guaranteed daily production capacity.
- The adapter sends one image request at a time, polls the asynchronous job, cancels jobs after the configured wait limit, downloads the temporary image URL returned by AI Horde (or accepts an image data URL), converts the image to PNG with the server's FFmpeg, and validates the PNG before the existing artwork pipeline accepts it. The current request does not guarantee an alpha-transparent background; do not use its output for assets that require transparency until that capability is separately verified.
- The default request can use any currently eligible validated worker. To constrain model selection, set `AI_HORDE_MODELS` to a comma-separated list of exact model names that have been checked against the live Horde model list. Model availability changes as volunteers connect and disconnect.
- The provider is currently **not approved for reference-conditioned character parts/views**. It explicitly rejects `referenceImageUrl`; only standalone transparent character-master generation can be attempted. Do not claim character identity consistency from text prompts alone.
- Background transparency is not guaranteed by the current adapter. Character identity conditioning is also unsupported; use only for asset classes whose quality and background requirements have been validated.
- Automatic provider order is Cloudflare first, then AI Horde only when Cloudflare is not configured/disabled or explicitly returns quota exhaustion. Transient Cloudflare errors do not trigger another generation, preventing duplicate jobs. Phoenix and Lucid still share one Cloudflare account quota.
- AI Horde prompts and source images are processed by volunteer-operated workers. Do not send confidential or personal images. Anonymous access is not a privacy guarantee.
- No paid API, local GPU, SDXL worker, or FLUX is introduced by this integration. The AI Horde adapter remains disabled until `AI_HORDE_ENABLE=true` is explicitly set in the deployment environment.

Synfig Rig V2, motion, timing, camera, lip-sync, Mithi voice generation, and FFmpeg assembly remain separate systems. This policy removes GPU artwork generation only; it does not remove or alter the voice runtime.


## SenseNova U1.5 Lite (adapter added; integration pending verification)

- The repository includes an isolated SenseNova U1.5 Lite adapter using the documented `/images/generations` and `/images/edits` endpoints at `https://token.sensenova.cn/v1`.
- The model supports reference-image editing. FrameForge passes the approved reference image URL to the edit endpoint instead of pretending a text-only prompt preserves character identity.
- The public announcement describes 1,500 free requests every 5 hours during a public beta. This is not a permanent free-tier guarantee; account eligibility, current quota, commercial-use terms, and any later pricing must be verified before production.
- The adapter is **not enabled or connected to production orchestration yet**. It requires both `SENSENOVA_ENABLE=true` and `SENSENOVA_ZERO_COST_CONFIRMED=true`, plus `SENSENOVA_API_KEY`. Do not set these flags until the account console confirms the active zero-cost quota and terms.
- The adapter requests base64 image output to avoid relying on 24-hour temporary URLs, validates image signatures/dimensions/size, and stops on HTTP 402/429 without attempting a paid retry.
- SenseNova output transparency is not guaranteed by the currently verified API contract. The adapter must not be treated as ready for character cutouts or any asset requiring alpha transparency until that requirement is tested. The complete asset pipeline must also be wired and tested with real reference-image edits before enabling it.
- Do not send confidential or personal reference images to the provider. Use only artwork FrameForge is authorized to process.
