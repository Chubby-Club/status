# Agent efficiency and task continuity

This playbook applies to both Cursor and Codex. Tool availability, background
notifications and turn resumption depend on the active client. Inspect that
client's tool documentation instead of assuming another client's behavior.

## Continue the task

Starting a process, delegating a review or opening a PR leaves work pending.
Keep progressing toward the user's authorized outcome while independent work
remains. Retain a handle for each running process or review and check its actual
result before using it as evidence. Explain a required user action or external
blocker precisely; do not silently change the objective or claim completion.

Ending a turn is an appropriate wait only when the current runtime guarantees
that the completion event starts another turn, or an authorized follow-up has
been confirmed. Otherwise keep the task active and use its supported wait
mechanism. Do not assume that a background shell command wakes an idle Codex
conversation. Do not invent a scheduled continuation or claim an automation is
active without checking it.

## Choose the wait mechanism

| Work | Action |
|---|---|
| Short command | Use the normal command call and read its exit status. |
| Longer command | Keep the returned session handle and use that tool's bounded wait/poll operation. |
| Review or delegated task | Use the client task-wait API when available; retain each actual verdict and reviewed commit. |
| GitHub CI | Prefer `gh pr checks <N> --watch` or a verified repository watch helper; retain its process handle. |
| Development server | Start once, verify readiness, perform the intended checks, then clean up the server you started. |
| Required user input | Ask a concise question, preserve the blocker and continue independent work. Time passing is not approval. |

Choose wait intervals that allow user updates and new input. A watcher waiting
for a state change is different from repeatedly fetching unchanged state. Never
use a wait API without its required handle. A failed or expired process requires
diagnosis before a bounded retry; repeated retries are not verification.

## Reduce unnecessary work

Batch independent reads and checks where the client supports it. Keep dependent
operations, file mutations and approvals sequential. Prefer targeted searches
and relevant source sections over repeated repository scans. Run meaningful
checks for the change and required repository gates; broaden testing when a
failure or unresolved risk justifies it. Keep passed, skipped and failed results
separate, including checks that could not start because the environment lacks a
required capability.

Use the project's index or knowledge graph when required and available, then a
bounded source search when the index cannot answer the question. Do not claim
that an unavailable tool ran. Delegate only within the user's authorization and
the current environment's agent rules.

## Keep review independent

Follow the Ship gate in `AGENTS.md`. A non-trivial change gets one independent
read-only review: the repository's CI reviewer if it has one, otherwise the
`reviewer` agent. Reviewers report only verified findings with file:line and a
concrete failure scenario; P0/P1 block, P2 is fixed now if cheap or filed, P3
never blocks. Allow at most two review rounds, the second on the fix only. Never
fabricate a verdict. The PR description, the review and CI results are the
record: do not create stamps, review packets, receipts, hashes or evidence files.

## Checkpoint and report

Record the branch and commit, process/task handles, current PR state, verification
outcomes, concrete blocker and next action locally. Send external comments or
messages only when the user authorized that communication. During active work,
share concise updates on findings and the next decision. Report completion only
after the requested outcome and its required verification are complete.

Related repository-root rules: `.cursor/rules/graphify.mdc`,
`.cursor/rules/no-hallucination.mdc`, `.cursor/rules/project-orchestration.mdc`,
and `.cursor/rules/agent-continuity.mdc`. These are repository-root paths, not
paths relative to this installed document.
