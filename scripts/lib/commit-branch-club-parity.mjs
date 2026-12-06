#!/usr/bin/env node
/**
 * commit-branch-club-parity.mjs — reject closing magic words for a different
 * CLUB issue than the feature branch name encodes (CLUB-1015 fix on
 * a name/club-1016-* branch).
 *
 * Used by scripts/git-hooks/commit-msg. Exit 0 = ok, 1 = reject (message on stderr).
 */

const CLOSING_RE = /\b(?:closes?|closed|fixes?|fixed|resolves?|resolved)\s+(CLUB|CHU)-(\d+)/gi
const BRANCH_CLUB_RE = /(?:^|\/)club-(\d+)(?:-|$)/i

/** A supplied policy extends the default grammar without ambient filesystem reads. */
export function extractBranchClubId(branchName, policy) {
  if (!branchName || branchName === 'main' || branchName === 'master') return null
  if (!policy) {
    const match = branchName.match(BRANCH_CLUB_RE)
    return match ? Number(match[1]) : null
  }
  const match = branchName.match(new RegExp(`(?:^|/)(${policy.id})(?:-|$)`, 'i'))
  return match ? Number(match[1].split('-').at(-1)) : null
}

export function extractClosingClubIds(message, policy) {
  return [
    ...new Set(
      [...message.matchAll(policy?.magic || CLOSING_RE)].map((match) =>
        Number(policy ? match[1].split('-').at(-1) : match[2])
      )
    ),
  ]
}

/**
 * @param {{ branchName: string, message: string, skipMarker?: boolean }} opts
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function validateBranchClubParity({ branchName, message, skipMarker = false, policy }) {
  if (skipMarker || /\[skip-branch-club-parity\]/i.test(message)) {
    return { ok: true }
  }

  const branchId = extractBranchClubId(branchName, policy)
  if (branchId == null) return { ok: true }

  const closingIds = extractClosingClubIds(message, policy)
  if (closingIds.length === 0) return { ok: true }

  const mismatched = closingIds.filter((id) => id !== branchId)
  if (mismatched.length === 0) return { ok: true }

  return {
    ok: false,
    reason:
      `Branch "${branchName}" tracks CLUB-${branchId}, but the commit closes ` +
      `${mismatched.map((id) => `CLUB-${id}`).join(', ')}. ` +
      `Create a branch named */club-${mismatched[0]}-* for that issue, or use ` +
      `[CLUB-${mismatched[0]}] without a closing magic word for mid-work commits. ` +
      `Bundled EPIC closes may append [skip-branch-club-parity].`,
  }
}

/**
 * CLUB-1026 — pre-push foreign-commit detection.
 *
 * The per-commit commit-msg parity check above structurally cannot see commits
 * INHERITED from a dirty fork point (branching off a HEAD that already carried
 * another issue's commit). This scans the whole about-to-be-pushed range
 * (origin/main..HEAD) and flags any commit whose closing magic words reference
 * a DIFFERENT CLUB id than the branch encodes.
 *
 * @param {{ branchName: string, commits: Array<{ sha: string, message: string }> }} opts
 * @returns {Array<{ sha: string, subject: string, foreignIds: number[] }>}
 *          empty array = clean (or branch carries no club id)
 */
export function findForeignClosingCommits({ branchName, commits, policy }) {
  const branchId = extractBranchClubId(branchName, policy)
  if (branchId == null) return []

  const foreign = []
  for (const { sha, message } of commits) {
    if (/\[skip-branch-club-parity\]/i.test(message)) continue
    const foreignIds = extractClosingClubIds(message, policy).filter((id) => id !== branchId)
    if (foreignIds.length > 0) {
      foreign.push({
        sha: sha.slice(0, 8),
        subject: message.split('\n', 1)[0],
        foreignIds,
      })
    }
  }
  return foreign
}

function main() {
  const branchName = process.argv[2] ?? ''
  const message = process.argv[3] ?? ''
  const result = validateBranchClubParity({ branchName, message })
  if (result.ok) process.exit(0)
  // The example keeps the current branch's owner prefix; `name` when it has none.
  const owner = /^([^/]+)\//.exec(branchName)?.[1] ?? 'name'
  console.error(`
==============================================================================
COMMIT REJECTED — branch / Closes CLUB-XX mismatch

${result.reason}

Example:
  git checkout -b ${owner}/club-${extractClosingClubIds(message)[0] ?? 'NNN'}-short-slug
  git cherry-pick <commit>

Reference: .cursor/rules/branch-discipline.mdc  •  CONTRIBUTING.md
==============================================================================
`)
  process.exit(1)
}

if (import.meta.url === new URL(process.argv[1], 'file:').href) {
  main()
}
