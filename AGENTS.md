<!-- governance:begin -->
# Repository governance

These rules apply to every coding agent (Cursor, Codex, Claude Code) and to humans. Repository-local instructions and the user's explicit request define the scope. Never bypass a hook, required check, review or merge gate without the operator's explicit authorization.

## Workflow

- One tracking issue and one branch from the default branch per change. Reference the issue in commits and the PR title. Never push directly to the default branch.
- Keep changes small and on scope. File side discoveries as new issues instead of widening the change.
- For non-trivial changes, write down the intended behavior, risks and how you will verify it (a design doc where the repository requires one).
- Confirm external APIs, CLIs, model names and tools against current documentation. Never invent them, and never report a check as passed unless you ran it.
- README: the blocks between `<!-- readme-sync:start NAME -->` and `<!-- readme-sync:end NAME -->` markers are generated from the repository's own files. Never hand-edit them; run `node scripts/readme-sync.mjs` when the `Governance README` check fails. Update the hand-written prose above them when a change adds, removes or moves what it describes.
- Docs say where a value lives (Doppler project and config, Vercel environment, code default), never whether it is set, live or enabled today: config changes outside git, so that sentence goes stale unseen. Keep a dated state only as history. `node scripts/docs-check.mjs` checks this, dead links and anchors, and npm scripts.

## Ship gate

1. Run the checks for the area you changed (lint, types, tests). CI runs the full suite and is the source of truth; don't re-run it locally after every edit.
2. For a non-trivial change, get one independent read-only review before asking for human review: the repository's CI reviewer if it has one, otherwise the `reviewer` agent (a subagent in Cursor and Claude Code, a custom agent in Codex). Extra reviewers are optional and never become required.
3. Reviewers report only verified findings, each with file:line and a concrete failure scenario.
   - P0/P1, "critical" (security, data loss, broken build or production path, or a correctness bug in changed behavior) → REQUEST_CHANGES.
   - P2, "warning" (real but minor) → APPROVE_WITH_NITS. Fix now if cheap; otherwise file an issue.
   - P3, "nit" never blocks and isn't fixed in this change.
4. At most two review rounds. Round two reviews only the fix. Rebasing or merging the default branch doesn't invalidate a review. If P0/P1 findings remain after round two: in coordinator-managed repositories the Coordinator chat decides on another round, never the operator, and after four counted rounds you park or split the change and file the findings; elsewhere, stop and ask the human.
5. Open the PR with the repository's template, or with the sections `## Summary`, `## Edge cases enumerated`, `## Live verification` and `## Rollback notes`. The PR description, the review and CI results are the record. Don't create stamps, review packets, receipts, hashes or evidence files.
6. Required CI checks and independent code review remain required. Fleet/admin-authored PRs need no formal GitHub approval; developer PRs need human admin approval unless an existing configured waiver applies: the coordinator's `[landing] trusted_authors` (treated like admins) or `agent_review_counts` (the canonical owner agent's eligible `ready_to_land` counts as the approval). In coordinator-managed repositories, triage once and report `ready_to_land` for the exact head; the coordinator labels the hub for Aviator and squash-merges other managed repositories. The manual-review exception is its own repository and configured `review_repos`: the operator or an existing Claude Code session independently reviews and manually lands them, with no extra formal Admins approving review. Agents do not label or merge themselves. Elsewhere, land through the repository's normal process.

## Done and stop

- Done means: PR open, CI green, no open P0/P1 findings, description complete, and `ready_to_land` reported where a coordinator lands. Report and stop. Runtime, device or data acceptance a merge doesn't cover is separate work.
- Stop and ask the human when the scope grows beyond the issue, the review rounds didn't converge and Ship gate item 4 sends it to the human, the same check still fails after the escalation hand-off below, a blocker is outside this repository, a destructive or irreversible action is needed, or a product or design decision is needed.
- A summary of open findings and next steps is a valid final state. Don't start work that wasn't asked for.

## Cost discipline

- One task per session; start a new session for new work.
- Helpers (subagents, parallel sessions) only for real parallel work: at most 3 at once, each with a focused brief. Use a cheap scout for lookups.
- One independent review per PR; a second only for danger-zone, auth, money or migration diffs.
- Audits: agree scope and questions first, then one pass.
- Where Claude models are offered, Opus at high effort is the default and Fable is escalation only. Never switch a session's model mid-conversation.
- When the same check fails twice, stop retrying: hand it to the ESCALATION lane, a separate agent or session (Fable, or a `deep-fix` agent where configured), with the failing output and what you tried.
- Keep always-loaded instruction files a short map: point to tools and docs; never restate what CI or a linter enforces.

## Safety

- Never expose secrets in code, commands, logs, generated files or PRs; use the existing secret manager.
- Read the database safety policy before migrations or destructive SQL, and snapshot non-replayable data before changing it.
- Keep schema, authentication and external-API contracts compatible. Danger-zone changes need code-owner review, subject to the same configured coordinator waivers as developer approval.
- Agent hooks are guardrails, not enforcement; CI, branch protection and code owners are the real controls.

## More detail

When present, read `PROJECT_AGENTS_REFERENCE.md` (or legacy `docs/PROJECT_AGENTS_REFERENCE.md`) for this project's preserved instructions, `docs/STANDARDS.md`, and the danger-zone, database-safety and API-contract docs for the areas you touch. `docs/GOVERNANCE_AGENTS.md` explains the agent setup; area rules live in `.cursor/rules` and `.claude/rules`. Rules kept out of Claude Code's always-on set stay in `.cursor/rules` where installed: read `critical-secrets` (the hub keeps it as `secrets-1password`) before creating or rotating a secret and `design-first` before a non-trivial feature.
<!-- governance:end -->
