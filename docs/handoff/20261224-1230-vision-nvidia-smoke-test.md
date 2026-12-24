# vision: live NVIDIA smoke test (`npm run smoke:nvidia`)

- **What changed:** added `scripts/nvidia-smoke.ts` (live checks against the real NVIDIA NIM API with PASS/FAIL per check), `scripts/jpeg.ts` (shared JPEG encoder, benchmark now uses it), `buildNvidiaRequest` exported from `src/nvidia.ts` (behaviour unchanged, 49 tests still pass), README validation status.
- **Branch/PR:** claude/launchpal-vision-backend-6de3fn (not merged to main).
- **What works (live, 2026-12-24):** 3/5 smoke checks pass: model present in catalog; text request returns schema-valid JSON, thinking off, 1.2 s, 80 completion tokens, 0 reasoning tokens; caller deadline aborts a live request.
- **What fails (live):** screenshot checks. NVIDIA image requests time out at 45 s (omni, Qwen) or return 503 "content safety screening is temporarily unavailable" (nemotron-3.5-super-vl). The inline `<img>` format answers but the model does not see the image ("Not answerable"). Image inference is therefore NOT validated.
- **How to run/test:** `cd services/vision && NVIDIA_API_KEY=... npm run smoke:nvidia` (`-- --image-only` for just the screenshot check). When it passes, run `npm run benchmark -- --providers nvidia --runs 3 --out benchmarks/nvidia-nemotron.md`.
- **Contract changes:** none.
- **Blockers:** NVIDIA hosted image path; merge to main held until it passes and NVIDIA_API_KEY is set on Render.
- **Who needs to act next:** Nate - rerun the smoke test later (or from your own machine/network to rule out a sandbox-specific cause); set NVIDIA_API_KEY on Render before any merge.
