# vision: merge main before the NVIDIA work

- **What changed:** merged origin/main (fe PRs #11-#13, incl. guideText) into the vision branch; STATUS.md conflict resolved by taking main's file. Backup branch `backup/pre-nvidia` created from main 4238e2d (tree identical, 135 files, verified via GitHub API).
- **Branch/PR:** claude/launchpal-vision-backend-6de3fn (feature branch for the NVIDIA provider work).
- **What works:** nothing new yet; this is branch hygiene.
- **How to run/test:** `cd services/vision && npm ci && npm test`.
- **Contract changes:** none.
- **Blockers:** none for this commit.
- **Who needs to act next:** vision continues with the NVIDIA provider (default) + OpenAI (explicit) work.
