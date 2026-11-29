/** Shared commit hook for the Hub, packs and Tier C. Only the Hub adds a plan gate. */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import {
  hasIssueSkipMarker,
  stripCommentLines,
  validateCommitRange,
  validateCommitReference,
  validateFixClass,
} from './linear-commit-reference.mjs'
import { loadLinearIdPolicy } from './linear-commit-id.mjs'
import { validateBranchClubParity } from './commit-branch-club-parity.mjs'

export function runCommitMessageHook({ repoRoot, planGate, args = process.argv.slice(2), env = process.env }) {
  const git = (argv) =>
    execFileSync('git', argv, {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  try {
    if (args[0] === '--check-range' && args.length === 2 && args[1]) {
      const result = validateCommitRange({ range: args[1], prTitle: env.PR_TITLE, prBody: env.PR_BODY, git })
      if (!result.ok) throw new Error(result.hardFailures.join('\n'))
      for (const warning of result.warnings)
        console.warn(`${warning} (warning only — squash commit uses PR title/body)`)
      console.log('Linear reference check passed (squash-aware)')
      return 0
    }
    if (args.length !== 1 || args[0].startsWith('--'))
      throw new Error('Usage: commit-msg <message-file> | --check-range <revision-range>')
    const message = stripCommentLines(readFileSync(args[0], 'utf8'))
    if (!message.trim()) return 0
    // An issue exemption never exempts bug classification or the Hub plan gate.
    const fix = validateFixClass(message)
    if (!fix.ok)
      throw new Error(
        `${fix.reason}; see docs/stubs/governance/bug-taxonomy.md (hub: docs/BUG_TAXONOMY.md) or use [skip-fix-class] for cosmetic fixes`
      )
    const plan = planGate?.({ git, repoRoot, message })
    if (plan && !plan.ok) throw new Error(`design doc required: ${plan.reason}`)
    if (hasIssueSkipMarker(message)) return 0
    const parity = validateBranchClubParity({
      branchName: git(['branch', '--show-current']),
      message,
      policy: loadLinearIdPolicy(repoRoot),
    })
    if (!parity.ok) throw new Error(parity.reason)
    const result = validateCommitReference({ subject: message.split('\n')[0], body: message })
    if (!result.ok) throw new Error(`${result.reason}; add Closes <issue-id> or the configured issue exemption`)
    return 0
  } catch (error) {
    console.error(`COMMIT REJECTED — ${error.message}`)
    return 1
  }
}
