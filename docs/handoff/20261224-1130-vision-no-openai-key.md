# vision: no OpenAI key; rollback docs corrected

- **What changed:** docs only. The team is not using an OpenAI key: README and the NVIDIA handoff note no longer present `INFERENCE_PROVIDER=openai` as a rollback, and no same-day GPT-5.4 comparison is planned (baseline = 2026-11-22 measurement). OpenAI stays selectable in code only.
- **Branch/PR:** claude/launchpal-vision-backend-6de3fn (not merged to main).
- **What works:** unchanged (49 mock tests; live NVIDIA text verified; live NVIDIA image inference still NOT verified).
- **How to run/test:** `cd services/vision && npm test`.
- **Contract changes:** none.
- **Blockers:** NVIDIA hosted image requests failing upstream; merge held until live image validation passes and NVIDIA_API_KEY is set on Render.
- **Who needs to act next:** Nate - retry `npm run benchmark -- --providers nvidia` later; rollback = Render previous deploy / revert / backup/pre-nvidia.
