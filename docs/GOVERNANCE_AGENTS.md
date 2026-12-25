# Agent governance: Cursor, Codex and Claude Code

Every client reads the same governance block in `AGENTS.md`: the workflow, the ship gate (one independent review, only P0/P1 findings block, at most two rounds), when to stop and ask, and safety. Claude Code reads it through `CLAUDE.md`, which imports `AGENTS.md`; Claude Code ignores `AGENTS.md` whenever a `CLAUDE.md` exists, so keep that import. Text outside the `governance:begin` and `governance:end` markers belongs to the project.

## What each client loads

| | Cursor | Codex | Claude Code |
|---|---|---|---|
| Instructions | `AGENTS.md` | `AGENTS.md` | `CLAUDE.md` (imports `AGENTS.md`) |
| Rules | `.cursor/rules/*.mdc` | the `AGENTS.md` block | `.claude/rules/*.md` |
| Reviewer | `.cursor/agents/reviewer.md` | `.codex/agents/reviewer.toml` | `.claude/agents/reviewer.md` |
| Other agents | `.cursor/agents/*.md` (all pack agents) | `.codex/agents/*.toml` (model-agnostic pack agents) | `.claude/agents/*.md` (model-agnostic pack agents) |
| Skills | `.agents/skills` or `.claude/skills` | `.agents/skills` | `.claude/skills` |
| Database guard | `.cursor/hooks.json` (`beforeMCPExecution`) | `.codex/hooks.json` (`PreToolUse`) | `.claude/settings.json` (`PreToolUse`) |
| Formatter, once adopted | `.cursor/hooks.json` (`afterFileEdit`) | `.codex/hooks.json` (`PostToolUse`, `apply_patch`) | `.claude/settings.json` (`PostToolUse`) |

Cursor loads every pack rule: always-on, glob-scoped and description-based. Claude Code gets the always-on rules, which load at launch, and the glob-scoped rules, which load through `paths` when Claude reads or edits a matching file. Description-based rules, and rules the hub marks `"claude": "off"` (Cursor-only or task-specific text kept out of every Claude session's prefix), have no Claude Code equivalent; the workflow essentials are in the `AGENTS.md` block. Every pack agent without a model pin (`model: inherit` or none) is also rendered for Codex and Claude Code. A read-only agent gets `sandbox_mode = "read-only"` in Codex and read, search and shell tools with `permissionMode: plan` in Claude Code. An editing agent inherits the Codex session's sandbox, and the reviewer is always read-only. Agents pinned to a vendor model stay Cursor-only, because model names don't carry across clients. Claude Code and Codex use the pack's reviewer when it is model-agnostic, and otherwise the starter's lean contract.

The cost rule in the `AGENTS.md` block names two Claude Code helpers. The `scout` pack agent runs on `haiku` at `low` effort in Claude Code; other clients run it on the session's model. The starter adds a Claude Code-only `deep-fix` agent on `opus` at `xhigh` effort, the escalation for a check that failed twice.

## Claude Code model defaults (opt-in per repository)

The installer doesn't set a session model. A repository that wants the org default (Opus at high effort) adds it to its own `.claude/settings.json` in a reviewed PR:

```json
{ "model": "opus", "effortLevel": "high" }
```

The installer keeps these keys when it updates the file. They are a starting default, not a lock: `/model` and `/effort` in a session, `--model`, `--effort`, `.claude/settings.local.json` and managed settings still override them. A project `model` does outrank the default a developer saved in `~/.claude/settings.json`. To roll back, revert that PR.

Skills come from the pack (`skills/<name>/…`) plus the starter's `governance-review`. Claude Code reads only `.claude/skills`, Codex reads `.agents/skills`, and Cursor reads both. So skills go to `.claude/skills` when Claude Code is selected, and to `.agents/skills` when Codex is selected or Cursor is selected without Claude Code. With every client selected, a skill is in both directories, and Cursor may list it twice.

## Reviews

For a non-trivial change, get one independent read-only review: the repository's CI reviewer if it has one, otherwise the `reviewer` agent in your client. The reviewer reads the diff itself, reports only verified findings with file:line and a failure scenario, and starts its answer with APPROVE, APPROVE_WITH_NITS or REQUEST_CHANGES.

- Cursor's reviewer is read-only through `readonly: true`.
- Codex's reviewer runs in a read-only sandbox (`sandbox_mode = "read-only"`) unless the parent session overrides it; start it from a read-only session when you need that guarantee.
- Claude Code's reviewer has read, search and shell tools and `permissionMode: plan`. Claude Code ignores a subagent's permission mode when the main session runs in auto, accept-edits or bypass mode, so the contract also tells it to use read-only commands.

There are no review stamps, packets or evidence files. The PR description, the review and CI results are the record.

## Database guard

All three clients run `scripts/agent-hooks/snapshot-guard.mjs`; Codex and Claude Code reach it through `scripts/agent-hooks/pre-tool-use.mjs`. It blocks an MCP `execute_sql` or `apply_migration` call that changes a Tier-1 table listed in `scripts/db-tiers.mjs`, unless a snapshot token less than an hour old exists in `.cursor/.snapshot-tokens.jsonl` or the SQL starts with `-- snapshot-skip: <issue id> <reason>`. Every other call passes. If the guard fails, or `scripts/db-tiers.mjs` is missing or broken, it blocks database writes and nothing else. If a client can't start the hook at all (for example Node is missing, or the hook times out), Cursor blocks the call because the guard is registered fail-closed, while Claude Code treats that as a non-blocking error. Decisions are logged as metadata only, never SQL, to `.cursor/hook-log.jsonl`.

`scripts/db-tiers.mjs` is project-owned: list the tables that have no replay source there. The installer seeds it once and never overwrites it.

Hooks are guardrails, not an enforcement boundary. Required CI checks, branch protection and code-owner approval are the controls.

## Human setup

Agents can't verify these:

- **Codex:** approve the project hooks with `/hooks` once per checkout; Codex doesn't load untrusted project hooks.
- **Claude Code:** trust the workspace when prompted; project hooks and settings don't load in an untrusted workspace. Personal settings go in `.claude/settings.local.json` and personal instructions in `CLAUDE.local.md`; both are gitignored.
- **Cursor:** open the workspace once and check that the rules and hooks are listed.

## Formatting

The pack carries the hub's format policy: Prettier at a pinned version over every JS and TS code file (`scripts/lib/format-policy.json`), with the hub's config. `npm run format` (or `pnpm format`) reformats and `format:check` checks. The `Governance format` workflow runs the check without installing dependencies. It only reports until the repository adopts the policy, so governance updates keep merging.

Adopt once with `node scripts/format-adopt.mjs`. It pins Prettier as an exact dev dependency (pnpm when the repository uses it, otherwise npm), records `"governance": { "format": "enforced" }` in `package.json`, installs `.prettierrc.json` and reformats everything. Commit that as one layout-only change. After it merges, run `node scripts/format-adopt.mjs --record <merged commit>` and commit `.git-blame-ignore-revs`. From then on the check fails on unformatted code, and the next install or governance update registers the after-edit formatter in each client and a `pre-commit` Git hook that formats staged code. A `pre-commit` hook another manager installed stays; call `scripts/git-hooks/pre-commit` from it. An open branch moves across the reformat with `scripts/prettier-sync-pr.mjs` (usage in its header).

`.prettierignore` is the project's own: the installer writes it only when it is missing. `governance/prettierignore` lists the code files the installer owns, which formatting leaves as installed.

## README

`README.md` is hand-written, apart from the blocks between `<!-- readme-sync:start NAME -->` and `<!-- readme-sync:end NAME -->` markers. `node scripts/readme-sync.mjs`, installed with a governance pack that ships it, rebuilds those blocks from the repository's own files: `stack`, `routes`, `env`, `platform` and `docs` (its header says what each reads). The `Governance README` workflow runs it with `--check` and fails when a block no longer matches. A README without markers only reports. Edit the prose, never the blocks, and change the generator in the hub, not here.

## Docs

`node scripts/docs-check.mjs`, installed with a governance pack that ships it (v90 and later), reports dead relative links and anchors in the repository's Markdown, `npm run` scripts that no `package.json` defines, and sentences that say whether config is set today (its header lists what it skips). The `Governance docs` workflow runs it on every PR; with an older pack it passes with a notice. Findings listed in `governance/docs-check-baseline.json` pass. A new finding fails, and so does a listed one that is fixed: run `node scripts/docs-check.mjs --write-baseline` and commit the shorter list. The installer writes the baseline once, when the pack first ships the check, so that update stays green. After that the file is the repository's own: the installer never records or rewrites it.

## Security checks

A governance pack from v91 on ships the security checks behind the always-on `security-invariants` rule: `scripts/audit-workflow-security.mjs` runs actionlint and zizmor over `.github/workflows`, `scripts/audit-migration-rls.mjs` requires row level security on every table a migration creates, and the satellite pack's `scripts/audit-session-fail-closed.mjs` requires member writes to read the session fail-closed. Each script's header says what it checks and how to mark a deliberate exception. The `Governance security` workflow runs them on every PR and skips any the pack does not ship. Each ratchets against its own `governance/<check>-baseline.json`, kept like the docs baseline: the installer writes it once (empty when there is nothing to scan yet, such as no migrations), a new finding fails, and after fixing one you run the script with `--write-baseline` and commit the result. While a baseline is missing the check only reports. The satellite pack's `scripts/audit-sentry-lazy-client.mjs` (CLUB-4938) keeps no baseline: it keeps the Sentry browser SDK out of first-load JS once a repository loads it lazily through `lib/sentry-lazy`, passes by itself in a repository without that loader, and fails on any finding.

The workflow check needs actionlint 1.7.12 and zizmor 1.31.1, which `scripts/install-workflow-linters.sh` installs on a runner from checksum-pinned downloads. The installer records the repository's existing workflow findings only when those exact versions, and the shellcheck actionlint runs, are on PATH. Otherwise, as on a new install or a template publication, it writes an empty workflow baseline, `{"rules":["zizmor/secrets-outside-env"],"counts":{}}`, and leaves a note: every finding then fails, including one that was already there (CLUB-7845). a5box's `governance-update` workflow installs the pinned linters before it runs the installer in a repository with no workflow baseline yet (CLUB-7189), so the governance update that first ships the check records the findings already there. To re-record it after fixing a finding, run `scripts/audit-workflow-security.mjs --write-baseline` with the linters on PATH and commit the result.

Pack rules link each other by file name. Each client's copy links the file that client has, `.cursor/rules/<name>.mdc` or `.claude/rules/<name>.md`, and names a rule it does not get as code instead of a link.

## Installing and upgrading

Run `install.sh` from `Chubby-Club/cursor-agent-starter`. Later runs reuse the recorded channel, clients and issue prefix. `governance/INSTALLATION.json` records the SHA-256 of every file the installer owns.

- An unchanged owned file updates. A locally edited one stops the install with a conflict list and nothing is written; `--force` replaces it.
- A file a newer version no longer produces is deleted when unchanged. An edited one conflicts; `--force` leaves it in place and stops tracking it.
- Merged files keep project content: the `AGENTS.md` block, the `CLAUDE.md` import, hook registrations in each client's settings, the `preflight`, `format` and `format:check` npm scripts (each added only when missing) and `.gitignore` lines.
- Changing `--agents` removes the deselected clients' owned files and their governance hook handlers; the rest of their settings stay.

`node scripts/verify-managed-install.mjs` re-checks an installation, including active Git hooks; CI runs it with `--artifacts-only`. A local edit to project text in `AGENTS.md`, to other hooks or settings, or to npm scripts never fails verification. An edit inside the governance block or to an owned file does: re-run the installer instead.

Repositories with `governance/PROJECT_PROFILE.json` or `governance/LOCAL_OVERRIDES.json` carry reviewed project patches. The installer refuses them, even with `--force`; follow the repository's own adoption procedure.

## Automatic updates

The `governance-sync` workflow verifies the committed artifacts on every pull request and compares the adopted version with the hub's reviewed minimum. It is read-only: it holds no write permission and reads no secret.

a5box's `governance-update` workflow runs the update for every consumer on its list (Mondays and Thursdays, or by hand). It installs from the starter's `main` branch and, if that changes anything, updates one rolling PR on `bot/governance-bump`. It uses a one-hour token scoped to this repository alone (CLUB-7189).

- A clean update arms auto-merge for the exact commit it pushed, and merges once the required checks pass. A repository without required checks on `main` gets the PR without auto-merge.
- An update that would replace local edits gets the `governance-conflict` label, lists those files and has auto-merge off. Review it, or fix the files and let the next run refresh it.
- To keep a PR from merging itself, add the `governance-hold` label and select **Disable auto-merge**; later runs keep it up to date but never re-arm it.
- Commits anyone else pushed to the branch are never overwritten: the run disarms the PR and fails, so a person can reconcile it. Merge commits such as GitHub's "Update branch" don't count; its rebase option does, so use the merge option.
- When the starter no longer changes anything, for example after a revert, the run closes the stale PR.
- Repositories with project-managed policy are only reported.

The repository must allow auto-merge. A new repository gets updates once it is added to a5box's consumer list (`scripts/lib/governance-consumers.mjs`).

A repository on an updater from before CLUB-4231 needs one install to switch to this flow.

### Changes to protected agent files

Sandboxed workers can't write `.claude/`, `.vscode/`, `.idea/` or `.mcp.json`. After a change to one of them merges, every older open branch that conflicts with the default branch needs a merge the operator clears. So when a pull request adds, changes or deletes one, the `governance-agent-files` check merges every open pull request with the result in a trial. It passes, with a notice naming the paths, when none would be stranded: able to take the branch as it is now, but afterwards in conflict with protected files to write. Otherwise it fails and names them.

- Every open pull request into the same branch counts, whatever its age, and so do those stacked on one. Only `bot/governance-bump` is left out, while it has no commit but the updater's, since the updater rebuilds it. Other bots' branches count. Pull request text is never read.
- An open branch without a pull request isn't seen.
- The answer is for the moment the check runs. Re-run it before merging when pull requests were opened or pushed to since. A pull request that is clean now is still stranded if a later change conflicts with it, so update the open ones ("Update branch") once the protected change has merged.
- When it can't list or fetch the pull requests, or 100 or more are open, it fails as if one were stranded.

To pass it then:

1. Review the paths, and land or close the pull requests it names where you can, then re-run it.
2. For any that stay open, with the changes committed, run `node scripts/agent-files-check.mjs acknowledge --base origin/main --reviewed-by NAME --reason TEXT`.
3. Commit `governance/agent-files-ack.json` in the same pull request.

The record holds each path's content before and after, so it passes that change only; if the branch's side moves, write it again. When the default branch changed one of the same files, `acknowledge` says so: redo the change on a new branch from it. The file holds one record, so when two pull requests each carry one, the second to land conflicts there: keep either side and write it again. For the rolling `bot/governance-bump` pull request, don't commit to its branch: add `--head origin/bot/governance-bump`, land the record in its own pull request, then use "Update branch" (the merge option) on the rolling one. Auto-merge waits only for the checks the repository's branch rules require.

Sources: [Claude Code memory](https://code.claude.com/docs/en/memory), [Claude Code subagents](https://code.claude.com/docs/en/sub-agents), [Claude Code hooks](https://code.claude.com/docs/en/hooks), [Codex instructions](https://learn.chatgpt.com/docs/agent-configuration/agents-md), [Codex hooks](https://learn.chatgpt.com/docs/hooks), [Cursor skills](https://cursor.com/docs/skills), [Cursor subagents](https://cursor.com/docs/context/subagents), [Claude Code skills](https://code.claude.com/docs/en/skills), [Codex subagents](https://developers.openai.com/codex/subagents).
