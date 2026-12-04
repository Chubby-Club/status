#!/usr/bin/env node
/**
 * pre-push-foreign-commit-guard.mjs — reject pushing a club-NNN feature branch
 * that carries commits closing a DIFFERENT CLUB issue (CLUB-1026).
 *
 * Why: the per-commit commit-msg parity hook (commit-branch-club-parity.mjs)
 * cannot see commits INHERITED from a dirty fork point — branching off a HEAD
 * that already carries another issue's commit puts foreign work on the new
 * branch undetected. PR #79 shipped a 1,400-line DatePicker feat (CLUB-1021)
 * on the CLUB-1022 steward branch exactly this way, tripping the PR-size cap.
 *
 * Called by scripts/git-hooks/pre-push on the feature-branch path.
 * Scans origin/<default>..HEAD, where <default> is the remote's default branch
 * from origin/HEAD, falling back to main when origin/HEAD is not set (CLUB-8479:
 * a repository whose default is not main must not be judged against a stale
 * main). Exit 0 = ok, 1 = reject (message on stderr).
 *
 * Fail-open cases (exit 0): detached HEAD / no branch, branch carries no
 * club-NNN id, origin/<default> unknown locally (fresh clone before first fetch).
 * Fail-closed case (exit 1): the issue-prefix configuration cannot be read
 * (CLUB-4721) — one line on stderr, never a stack trace.
 * Escape hatch: [skip-branch-club-parity] in the foreign commit's message
 * (intentional bundled EPIC closes), same as the commit-msg layer.
 */

import { loadLinearIdPolicy } from './lib/linear-commit-id.mjs'
import { execFileSync } from 'node:child_process'
import { findForeignClosingCommits, extractBranchClubId } from './lib/commit-branch-club-parity.mjs'

const RECORD_SEP = '\u001e'
const FIELD_SEP = '\u0000'

// No shell: the default-branch name comes from the remote's HEAD symref, and a
// ref name may hold shell metacharacters, so it is passed as an argument only.
function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

/** The remote's default branch name (origin/HEAD without the remote prefix), else main. */
function resolveDefaultBranch() {
  try {
    const ref = git('symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD').trim()
    const name = ref.startsWith('origin/') ? ref.slice('origin/'.length) : ref
    if (name) return name
  } catch {
    // origin/HEAD not set (cloned before it existed, or `git remote set-head` never ran)
  }
  return 'main'
}

function main() {
  let branchName = ''
  try {
    branchName = git('branch', '--show-current').trim()
  } catch {
    process.exit(0) // detached HEAD or not a repo — nothing to guard
  }
  let policy
  try {
    policy = loadLinearIdPolicy(process.cwd())
  } catch (err) {
    // Fail closed: a malformed prefix config must still block the push (CLUB-4721).
    console.error(`PUSH REJECTED — foreign-commit guard: ${err?.message ?? err}`)
    process.exit(1)
  }
  if (extractBranchClubId(branchName, policy) == null) process.exit(0)

  const defaultBranch = resolveDefaultBranch()
  const base = `origin/${defaultBranch}`
  try {
    git('rev-parse', '--verify', '--quiet', base)
  } catch {
    process.exit(0) // origin/<default> unknown (fresh clone) — fail-open, CI gates the PR
  }

  // %x00 / %x1e are git-side escapes for NUL / RS — raw control characters
  // cannot survive a process argument (NUL truncates C strings).
  let raw = ''
  try {
    raw = git('log', '--no-merges', '--format=%H%x00%B%x1e', `${base}..HEAD`)
  } catch {
    process.exit(0)
  }

  const commits = raw
    .split(RECORD_SEP)
    .map((r) => r.replace(/^\s+/, ''))
    .filter((r) => r.includes(FIELD_SEP))
    .map((r) => {
      const [sha, ...rest] = r.split(FIELD_SEP)
      return { sha, message: rest.join(FIELD_SEP).trim() }
    })

  const foreign = findForeignClosingCommits({ branchName, commits, policy })
  if (foreign.length === 0) process.exit(0)

  const lines = foreign
    .map((f) => `  ${f.sha}  ${f.subject}  (closes ${f.foreignIds.map((id) => `CLUB-${id}`).join(', ')})`)
    .join('\n')
  const firstForeign = foreign[0].foreignIds[0]

  console.error(`
==============================================================================
PUSH REJECTED — foreign commits on this club branch (CLUB-1026)

Branch "${branchName}" carries commits that close a DIFFERENT CLUB issue:

${lines}

These usually arrive from a dirty fork point (branching off a HEAD that
already carried another issue's commit). Split them onto their own branch:

  git checkout ${defaultBranch} && git pull
  git checkout -b <name>/club-${firstForeign}-<slug>
  git cherry-pick <sha>
  git checkout ${branchName}
  git rebase --onto ${base} <sha> ${branchName}

Intentional bundled EPIC closes: add [skip-branch-club-parity] to the
foreign commit's message. Bypass entirely: git push --no-verify.

Reference: .cursor/rules/branch-discipline.mdc
==============================================================================
`)
  process.exit(1)
}

main()
