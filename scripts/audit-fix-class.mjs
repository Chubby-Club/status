#!/usr/bin/env node
/**
 * audit-fix-class.mjs — CI-side gate that every `fix:` commit on main
 * carries a `[class:NAME]` tag from the bug taxonomy.
 *
 * Why this exists
 * ---------------
 * Quality Playbook Phase 5 (learning loop) needs a reliable monthly
 * count of which bug classes we keep shipping. The `commit-msg` hook
 * is the local gate; this audit is the second-line check that
 * catches commits made with `--no-verify`, via the GitHub UI, or by
 * a contributor on a fresh clone before postinstall ran.
 *
 * Rule
 * ----
 *   For every `fix:` (or `fix(scope):`) commit on `main` since the
 *   rollout cutoff (see ROLLOUT_CUTOFF_MS below), the commit message
 *   OR a `git notes show <sha>` retroactive note MUST contain ONE of:
 *     - `[class:NAME]` where NAME is in KNOWN_CLASSES, OR
 *     - `[skip-fix-class]` for genuinely cosmetic-only fixes.
 *
 * Retroactive tagging via git notes
 * ---------------------------------
 * Force-pushing to main is forbidden (see AGENTS.md), so commits that
 * landed without a class tag can be tagged retroactively without
 * rewriting history:
 *
 *   git notes append <sha> -m "[class:security]"
 *   git push origin refs/notes/commits   # share with CI + teammates
 *
 * The audit reads `git notes show <sha>` for every fix: commit and
 * unions it with the commit body. If a note carries a class tag the
 * commit is treated as tagged. This was added 2026-05-12 to handle
 * the CHU-411 / CHU-416 backlog without requiring a force-push.
 *
 * KNOWN_CLASSES comes from the shared lib/fix-class-taxonomy.mjs registry.
 * Update the registry and docs/BUG_TAXONOMY.md (installed in other repositories
 * as docs/stubs/governance/bug-taxonomy.md) in the same reviewed PR.
 *
 * Modes
 *   - Default: scans `main` since the rollout cutoff.
 *   - `--since <iso-date>`: override the cutoff for ad-hoc audits.
 *
 * Exit codes
 *   0 — every fix: in scope is properly tagged.
 *   1 — at least one fix: lacks a class tag.
 */

import { execFileSync, spawn } from 'node:child_process'

import { KNOWN_CLASSES } from './lib/fix-class-taxonomy.mjs'
export { KNOWN_CLASSES } from './lib/fix-class-taxonomy.mjs'

// Quality Playbook rollout cutoff — same date as the post-merge
// follow-up gate so the two land together. Move forward with future
// tightenings; never backward.
//
// 2026-05-12 ratchet: the Phase 1 backfill sweep (CLUB-309..CLUB-403)
// also retroactively classified every fix: commit on main from
// 2026-05-06 onwards via git notes. The first taxonomy tally now
// shows: env(25), ui(5), security(4), parity(3), nullhandling(2),
// race(2), cosmetic(2), accuracy(1), external(1), perf(1) — the
// `env` cluster (mostly CI/devDeps churn around CHU-383/328/329) is
// the obvious follow-up signal.
//
// 2026-05-12 ratchet #2 (cutoff advanced to 2026-04-24, the Inngest
// cutover date): the CLUB-442 umbrella covers the 87 no-CHU commits in
// the 2026-04-24..2026-05-05 window. Every fix: commit in that window
// has been retroactively classified via git notes (see audit doc
// docs/audit/CLUB-442-postmerge-2026-05-12.md for the per-commit
// table). Adds ~25 new fix taxonomy entries to the rolling tally.
const ROLLOUT_CUTOFF_ISO = '2026-04-24T00:00:00Z'

function arg(name) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

function git(args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
}

try {
  git(['rev-parse', '--git-dir'])
  const shallow = git(['rev-parse', '--is-shallow-repository']).trim()
  if (shallow !== 'false') throw new Error(`shallow or unavailable repository history (${shallow})`)
} catch (error) {
  console.error(`audit-fix-class: required Git repository inspection failed (${error.message}).`)
  process.exit(1)
}

function optionalMainRef(ref) {
  try {
    git(['show-ref', '--verify', '--quiet', ref])
  } catch (error) {
    if (error.status === 1) return null // documented missing-ref result
    throw error
  }
  return git(['rev-parse', '--verify', `${ref}^{commit}`]).trim()
}

let mainRef
try {
  mainRef =
    optionalMainRef('refs/remotes/origin/main') ||
    optionalMainRef('refs/remotes/upstream/main') ||
    optionalMainRef('refs/heads/main')
} catch (error) {
  console.error(`audit-fix-class: required Git main ref inspection failed (${error.message}).`)
  process.exit(1)
}

if (!mainRef) {
  console.log('audit-fix-class: no main ref available. Skipping.')
  process.exit(0)
}

const sinceArg = arg('since') || ROLLOUT_CUTOFF_ISO
const sinceMs = Date.parse(sinceArg)
if (!Number.isFinite(sinceMs)) {
  console.error(`audit-fix-class: invalid --since "${sinceArg}". Use ISO-8601.`)
  process.exit(1)
}
const sinceDate = new Date(sinceMs).toISOString().slice(0, 10)

const FIX_RE = /^fix(\([^)]+\))?:\s*/i
const CLASS_RE = new RegExp(`\\[class:(${KNOWN_CLASSES.join('|')})\\]`, 'i')
const SKIP_RE = /\[skip-fix-class\]/i

function parseLogRecord(raw) {
  const [sha, ctsStr, subject, ...bodyParts] = raw.split('\t')
  return {
    sha,
    ts: parseInt(ctsStr, 10) * 1000,
    subject: subject ?? '',
    body: bodyParts.join('\t'),
  }
}

// The history log grows with every commit and passed execFileSync's 16 MB
// maxBuffer on 2026-11-24 (CLUB-8956). Stream it and parse record by record: the
// read buffers at most the one record in progress (its whole body), and keeps the
// subject and body of every fix: commit, so memory scales with fix commits rather
// than with total history. A failure reports the last STDERR_TAIL_CHARS of
// git's stderr (CLUB-8959).
const STDERR_TAIL_CHARS = 2000
async function logSince(ref) {
  const child = spawn('git', ['log', ref, `--since=${sinceDate}`, '--pretty=format:%H%x09%ct%x09%s%x09%b%x1e'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderrTail = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk).slice(-STDERR_TAIL_CHARS)
  })
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal }))
  })
  exited.catch(() => {}) // a spawn error is rethrown by the await below, not left unhandled mid-read

  const fixes = []
  let total = 0
  const take = (raw) => {
    const record = raw.trim()
    if (!record) return
    total++
    const commit = parseLogRecord(record)
    if (FIX_RE.test(commit.subject)) fixes.push(commit)
  }
  let pending = ''
  child.stdout.setEncoding('utf8')
  for await (const chunk of child.stdout) {
    const parts = (pending + chunk).split('\x1e')
    pending = parts.pop()
    for (const part of parts) take(part)
  }
  take(pending)
  const { code, signal } = await exited
  if (code !== 0) {
    const detail = stderrTail.trim()
    throw new Error(`git log ${ref} exited with ${signal ?? `status ${code}`}${detail ? `: ${detail}` : ''}`)
  }
  return { fixes, total }
}

let fixCommits
try {
  const onMain = await logSince(mainRef)
  const head = git(['rev-parse', '--verify', 'HEAD']).trim()
  let ahead = { fixes: [], total: 0 }
  if (head !== mainRef) {
    const mergeBase = git(['merge-base', mainRef, 'HEAD']).trim()
    if (!mergeBase) throw new Error('Missing merge base for branch history')
    ahead = await logSince(`${mergeBase}..HEAD`)
  }
  const bySha = new Map()
  for (const c of [...onMain.fixes, ...ahead.fixes]) {
    bySha.set(c.sha, c)
  }
  fixCommits = [...bySha.values()]
  if (ahead.total > 0) {
    console.log(
      `audit-fix-class: included ${ahead.total} commit(s) ahead of ${mainRef.slice(0, 8)} (pre-push backstop).`
    )
  }
} catch (err) {
  console.error(`audit-fix-class: required Git history collection failed (${err.message}).`)
  process.exit(1)
}

// Inventory distinguishes an absent note from an unavailable/corrupt notes tree.
let notes
try {
  notes = new Map()
  for (const line of git(['notes', 'list']).trim().split('\n').filter(Boolean)) {
    const match = /^([0-9a-f]{40}) ([0-9a-f]{40})$/.exec(line)
    if (!match || notes.has(match[2])) throw new Error('Malformed notes inventory')
    notes.set(match[2], match[1])
  }
} catch (error) {
  console.error(`audit-fix-class: required Git notes inventory failed (${error.message}).`)
  process.exit(1)
}

const untagged = []
const skipped = []
const tally = Object.fromEntries(KNOWN_CLASSES.map((k) => [k, 0]))

for (const c of fixCommits) {
  if (c.ts < sinceMs) continue
  let note = ''
  try {
    if (notes.has(c.sha)) note = git(['cat-file', 'blob', notes.get(c.sha)])
  } catch (error) {
    console.error(`audit-fix-class: required Git note read failed for ${c.sha} (${error.message}).`)
    process.exit(1)
  }
  const allText = `${c.subject}\n${c.body}\n${note}`
  const match = allText.match(CLASS_RE)
  if (!match) {
    // A cosmetic subcommit's waiver in a squash body must not hide a valid class.
    if (SKIP_RE.test(allText)) skipped.push(c)
    else untagged.push(c)
    continue
  }
  const cls = match[1].toLowerCase()
  if (cls in tally) tally[cls]++
}

console.log(`audit-fix-class: scanned ${fixCommits.length} fix: commit(s) on ${mainRef} since ${sinceDate}.`)
console.log('  Tally by class:')
for (const cls of KNOWN_CLASSES) {
  if (tally[cls] > 0) console.log(`    ${cls.padEnd(14)} ${tally[cls]}`)
}
console.log(`  skipped (skip-fix-class): ${skipped.length}`)
console.log(`  untagged (FAILS): ${untagged.length}`)

if (untagged.length === 0) {
  console.log('audit-fix-class: ✅ every fix: commit is tagged.')
  process.exit(0)
}

console.error('')
console.error(`❌ audit-fix-class FAILED — ${untagged.length} commit(s) missing a [class:*] tag:`)
console.error('')
for (const c of untagged) {
  console.error(`  • ${c.sha.slice(0, 8)}  ${c.subject}`)
}
console.error('')
console.error('Resolution paths:')
console.error('  1. For an unpublished fix, include a supported class tag:')
for (let i = 0; i < KNOWN_CLASSES.length; i += 4) {
  console.error(
    '     ' +
      KNOWN_CLASSES.slice(i, i + 4)
        .map((name) => `[class:${name}]`)
        .join(' | ')
  )
}
console.error(
  '  2. For published history, review the classification and use the documented Git-notes process; never rewrite published commits.'
)
console.error('  3. If the fix is genuinely cosmetic-only, use [skip-fix-class] instead.')
console.error('')
console.error(
  'Reference: docs/stubs/governance/bug-taxonomy.md (hub: docs/BUG_TAXONOMY.md, docs/QUALITY_PLAYBOOK.md §Phase 5).'
)
console.error('')
process.exit(1)
