#!/bin/sh
# pre-push hook — notes-before-refs ordering (CLUB-903) + direct-push rejection
# for main and the repository's default branch (CLUB-8479).
#
# CLUB-1025: the heavy local gates (Opus stamp via audit-review-gate.mjs,
# forced `npm run preflight:auto`, and the auth-path smoke:e2e) were REMOVED
# from this hook. With the CLUB-1016 team PR flow, `main` and the default
# branch (origin/HEAD, CLUB-8479) are reached ONLY via a merged PR, where the
# repository's required CI checks are the single canonical gate — the old
# heavy path for direct pushes to them was unreachable code guarding a push
# the base ruleset rejects server-side anyway.
#
#   - `npm run preflight` / `npm run preflight:pr` (hub also has `npm run
#     precheck`) remain the recommended local mirrors of CI before opening a PR.
#   - Review: one independent review per the ship gate (hub: the required
#     `pr-opus-review` check; other repositories: the local `reviewer`). No local review
#     stamps are required (CLUB-3692).
#
# What this hook still does:
#   1. Rejects direct pushes to refs/heads/main and to the default branch
#      (origin/HEAD; main when it is not set, CLUB-8479) with a fast local
#      message (the CLUB-1016 base ruleset rejects them server-side regardless).
#   2. Skips notes-to-notes pushes (CLUB-904 — avoid nested hook recursion).
#   3. Pushes refs/notes/commits BEFORE branch refs leave this machine so the
#      first CI run sees retroactive [class:*] / [CLUB-XXX] tags
#      (CLUB-903 fix-class race) — now also for feature-branch pushes.
#
# Bypass: `git push --no-verify` (operator-intent only).
#
# Maintained in scripts/lib/pre-push.sh; the scripts/git-hooks/pre-push wrapper
# runs it, and scripts/install-hooks.sh installs that wrapper.

refs_input="$(cat)"
# CLUB-8479: the protected branch is the remote's default (origin/HEAD), not
# always main; main stays protected too. origin/HEAD unset → main only.
default_branch=$(git symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null)
default_branch=${default_branch#origin/}
[ -n "$default_branch" ] || default_branch=main
notes_only=1
had_ref=0
protected_target=
while IFS=' ' read -r local_ref local_sha remote_ref remote_sha; do
  [ -z "$local_ref" ] && continue
  had_ref=1
  case "$local_ref:$remote_ref" in
    refs/notes/*:refs/notes/*) ;;
    *) notes_only=0 ;;
  esac
  case "$remote_ref" in
    refs/heads/main) protected_target=main ;;
    "refs/heads/$default_branch") protected_target=$default_branch ;;
  esac
done <<EOF
$refs_input
EOF

# Reject a protected destination before the notes shortcut, including
# notes-to-main. The server-side ruleset also rejects direct pushes (CLUB-1016).
if [ -n "$protected_target" ]; then
  cat >&2 <<ERR

==============================================================================
PUSH REJECTED — direct pushes to $protected_target are not allowed (CLUB-1016)

$protected_target is reached only via a PR: branch (name/club-NN-slug), push,
open a PR, and let the repository's required CI checks gate the merge.

Bypass (operator-intent only; the server-side ruleset will still reject
unless you have an explicit exemption): git push --no-verify
==============================================================================
ERR
  exit 1
fi

if [ "$had_ref" = 1 ] && [ "$notes_only" = 1 ]; then
  echo "[pre-push] notes-only push — skipping (CLUB-904)."
  exit 0
fi

# had_ref=0 (unknown refs, e.g. manual invocation)
# falls through to the notes push below — fail-open, the ruleset is the gate.

# CLUB-1026 — foreign-commit guard: on a club-NNN branch, reject pushing
# commits that close a DIFFERENT CLUB issue (inherited from a dirty fork
# point — the per-commit commit-msg parity hook structurally cannot see
# these). Fail-open when node is unavailable; the script itself fail-opens
# on detached HEAD / missing origin/<default> / non-club branches.
if command -v node >/dev/null 2>&1 && [ -f scripts/pre-push-foreign-commit-guard.mjs ]; then
  if ! node scripts/pre-push-foreign-commit-guard.mjs; then
    exit 1
  fi
fi

# CLUB-4550 — repository-local push gates: a repository that ships
# scripts/pre-push-local-gates.mjs gets its fast PR-metadata gates run on the
# pushed refs before CI (hub: design-doc blocks, PR size only warns; the
# blocking PR-size gate stays removed, CLUB-1726). Absent elsewhere; fail-open
# when node is unavailable.
if command -v node >/dev/null 2>&1 && [ -f scripts/pre-push-local-gates.mjs ]; then
  if ! printf '%s\n' "$refs_input" | node scripts/pre-push-local-gates.mjs; then
    exit 1
  fi
fi

# Feature-branch push (or unknown refs): push notes first so CI's fix-class /
# postmerge audits see retroactive tags on the very first run (CLUB-903).
# --no-verify on the nested push — it re-invokes this hook with notes-only
# stdin, which the guard above would catch, but skipping re-entry is cheaper.
#
# Multi-contributor resilience: if the remote notes ref diverged (someone else
# pushed a note since our last fetch), the push is non-fast-forward. Recover by
# fetching the remote notes into a staging ref, merging with cat_sort_uniq
# (notes are append-only annotations — union semantics are correct), and
# retrying once. Only hard-fail if the retry also fails.
if git rev-parse --verify refs/notes/commits >/dev/null 2>&1; then
  echo "[pre-push] Pushing git notes before branch refs (fix-class / postmerge audits)..."
  if ! git push --no-verify origin refs/notes/commits 2>/dev/null; then
    echo "[pre-push] notes push rejected — merging remote notes and retrying (CLUB-903)..."
    git fetch origin '+refs/notes/commits:refs/notes/origin-commits' 2>/dev/null \
      && git notes merge -s cat_sort_uniq refs/notes/origin-commits 2>/dev/null
    if ! git push --no-verify origin refs/notes/commits; then
      cat >&2 <<'ERR'

==============================================================================
PUSH REJECTED — could not push refs/notes/commits (even after notes merge)

CI will fail audit-fix-class if a fix: commit is tagged only via git notes and
notes are not on origin before the branch lands. Fix your network/auth, then:

  git fetch origin '+refs/notes/commits:refs/notes/origin-commits'
  git notes merge -s cat_sort_uniq refs/notes/origin-commits
  git push origin refs/notes/commits
  git push origin <your-branch>

Reference: CLUB-903
==============================================================================
ERR
      exit 1
    fi
  fi
fi

echo "[pre-push] feature-branch push — heavy gates run in CI on the PR (CLUB-1016/CLUB-1025)."
exit 0
