# Contributor procedures

Read the repository's root `AGENTS.md`, `docs/STANDARDS.md` and the project safety documents for the areas you touch before changing code. Preserved project instructions remain authoritative for their domain. This reference applies to Cursor, Codex and Claude Code in satellite, standalone and hub-service installations.

## Establish the installed checks

Inspect `package.json`, the repository's CI workflows and `governance/INSTALLATION.json`. Use the documented precheck and preflight commands. Report a required check that is missing or unavailable as a failure.

Run `node scripts/verify-managed-install.mjs` from the repository root to verify the installed governance files and active Git hooks. It doesn't run application checks, approve code, establish client hook trust or attest server-side branch protection. Record passed, skipped and failed outcomes separately.

## Review and publication

Prepare the committed diff, issue reference, PR description and risk notes, then follow the ship gate in `AGENTS.md`:

- A non-trivial change gets one independent read-only review: the repository's CI reviewer if it has one, otherwise the `reviewer` agent in your client.
- Only verified P0/P1 findings block.
- There are at most two review rounds.
- Keep required GitHub check names and applicable human code-owner approval.

The PR description, the review and CI results are the record. Never create review stamps, packets, receipts or evidence files, and never substitute installation metadata for an actual review.

`scripts/git-hooks/commit-msg` and `scripts/git-hooks/pre-push` show what Git enforces locally. CI is the source of truth for the full suite; run the checks for the area you changed before pushing.

Land through a reviewed PR and the repository's established merge process, after the required checks and approvals pass. After merge, verify the resulting deployment where applicable; if a change causes a failure, hold the rollout and revert through a reviewed PR.

## Data and client safety

Read the project's database tiers and snapshot policy (`scripts/db-tiers.mjs`) before modifying data. A satellite keeps its hub API boundary. Keep credentials, query literals and personal data out of committed files and logs. Governance installation doesn't authorize database mutations or grant service access.

`docs/GOVERNANCE_AGENTS.md` covers client setup, hook trust and limitations. Verify actual allow and deny behavior in your client separately from installation. Keep project MCP restrictions and other hook managers; resolve conflicts explicitly.

## Project-specific procedures

Framework, UI, authentication, API, deployment and recovery procedures belong in the repository's own documentation and scoped instructions. A newly published standard is not evidence that an existing application implements it; record gaps and handle application changes through their own reviewed work.
