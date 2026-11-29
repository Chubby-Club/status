import { KNOWN_CLASSES } from './fix-class-taxonomy.mjs'
import { fileURLToPath } from 'node:url'
import { loadIssueSkipMarker, loadLinearIdPolicy } from './linear-commit-id.mjs'
/**
 * linear-commit-reference.mjs — shared Linear (CLUB/CHU) reference checks for
 * scripts/git-hooks/commit-msg and .github/workflows/chu-reference.yml.
 *
 * Keep regex + exempt subjects in sync across local hook and CI.
 */

export const EXEMPT_SUBJECT_RE = /^(?:Merge |Revert |Initial commit|fixup! |squash! )/

const FIX_CLASS_RE = /^fix(\([^)]+\))?:/i
const FIX_CLASS_TAG_RE = new RegExp(`\\[class:(${KNOWN_CLASSES.join('|')})\\]`, 'i')

export function stripCommentLines(text) {
  return text
    .split('\n')
    .filter((line) => !line.startsWith('#'))
    .join('\n')
}

export function hasLinearReference(message) {
  return (
    loadLinearIdPolicy(fileURLToPath(new URL('../../', import.meta.url))).subject.test(message) ||
    hasIssueSkipMarker(message)
  )
}

/** Honor the declared marker; keep [skip-chu] as the existing compatibility exemption. */
export function hasIssueSkipMarker(message) {
  const marker = loadIssueSkipMarker(fileURLToPath(new URL('../../', import.meta.url)))
  return /\[skip-chu\]/i.test(message) || message.toLowerCase().includes(marker)
}

export function isExemptSubject(subject) {
  return EXEMPT_SUBJECT_RE.test(subject ?? '')
}

export function validateFixClass(message) {
  const subject = message.split('\n')[0] ?? ''
  if (!FIX_CLASS_RE.test(subject)) return { ok: true }
  if (/\[skip-fix-class\]/i.test(message)) return { ok: true }
  if (FIX_CLASS_TAG_RE.test(message)) return { ok: true }
  return {
    ok: false,
    reason: 'fix: commit missing [class:NAME] tag',
  }
}

/**
 * @param {{ subject: string, body: string }} commit
 * @returns {{ ok: boolean, reason?: string, warning?: boolean }}
 */
export function validateCommitReference(commit) {
  const { subject, body } = commit
  const message = `${subject}\n${body}`.trim()
  if (isExemptSubject(subject)) return { ok: true }
  const fixClass = validateFixClass(message)
  if (!fixClass.ok) return { ok: false, reason: fixClass.reason }
  if (hasIssueSkipMarker(message)) return { ok: true }
  // Issue grammar and branch policy share the persisted project prefix.
  if (loadLinearIdPolicy(fileURLToPath(new URL('../../', import.meta.url))).subject.test(message)) return { ok: true }
  return { ok: false, reason: 'missing Linear (CLUB) issue reference' }
}

/**
 * Squash-aware range check (G7e): PR title + body must carry the CLUB ref that
 * becomes the squash commit; per-commit gaps are warnings only.
 *
 * @param {object} opts
 * @param {string} opts.range — git revision range, e.g. `origin/main..HEAD`
 * @param {string} [opts.prTitle]
 * @param {string} [opts.prBody]
 * @param {(args: string[]) => string} opts.git — argument-array Git adapter
 */
export function validateCommitRange({ range, prTitle = '', prBody = '', git }) {
  const squashText = `${prTitle}\n${prBody}`.trim()
  const squashOk = squashText.length > 0 && hasLinearReference(squashText)
  if (!squashOk) {
    return {
      ok: false,
      hardFailures: ['PR title/body missing Linear (CLUB) reference (squash commit becomes the title)'],
      warnings: [],
    }
  }

  const shas = git(['log', '--format=%H', '--end-of-options', range, '--'])
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)

  const warnings = []
  for (const sha of shas) {
    const subject = git(['log', '-1', '--format=%s', '--end-of-options', sha, '--'])
    const body = git(['log', '-1', '--format=%B', '--end-of-options', sha, '--'])
    const result = validateCommitReference({ subject, body })
    if (!result.ok && !isExemptSubject(subject)) {
      warnings.push(`${sha.slice(0, 8)} — ${result.reason}: ${subject}`)
    }
  }

  return { ok: true, hardFailures: [], warnings }
}
