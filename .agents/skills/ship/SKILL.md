---
name: ship
description: "Take a finished change through the ship gate: checks, one independent review, then the PR."
disable-model-invocation: true
---

# Ship

1. Make sure the change has a tracking issue and a branch from the default branch.
2. Run the repository's checks for the area you changed, including its preflight if it has one.
3. Use the `governance-review` skill: one read-only `reviewer`, at most two rounds, and only P0/P1 findings block.
4. Open the PR with the repository's template. The description, the review and CI results are the record.
5. Triage CI and review comments once. Merging follows the repository's landing process; never bypass required checks or reviews.
