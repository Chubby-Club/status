---
name: governance-review
description: Get one independent read-only review of a change before opening a PR. Use when a non-trivial change is ready for review, not while acting as the reviewer.
---

# Review a change before the PR

1. Run the checks for the area you changed. Scaffold the PR body from the repository template.
2. Spawn one `reviewer` agent (read-only). Give it the issue, the base branch and a one-paragraph summary of the change and its risks; it reads the diff itself.
3. Triage its findings once: P0/P1 → fix in one commit; P2 → fix if cheap, otherwise file an issue; P3/nits → skip.
4. If you fixed P0/P1 findings, run one more review of just the fix. That is the last round: anything still blocking after round two goes to the human.
5. Open the PR. The PR description and the review summary are the record; don't write stamps or evidence files. Required CI and code-owner approval still gate the merge.
