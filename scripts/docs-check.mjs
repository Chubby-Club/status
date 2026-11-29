#!/usr/bin/env node
/**
 * docs-check.mjs — the governance pack's docs accuracy check (CLUB-7045).
 *
 * Docs drift when the code, the scripts or the config they describe change and
 * nobody touches the doc. This check reads every tracked Markdown doc in the
 * repository (the working tree, so it sees the PR's own changes) and reports:
 *
 *   dead-link         a relative link whose target file is not in the repository
 *   dead-anchor       a link to a heading (`file.md#heading` or `#heading`) that
 *                     the target doc does not have
 *   dead-npm-script   `npm run <name>` (or `pnpm run`, `yarn run`) where no package.json in the
 *                     repository defines <name>, on a line that names no other
 *                     repository (`the hub's`, `in chubby-packages`, `Chubby-Club/<repo>`)
 *   live-state-claim  a sentence saying whether a value is set, unset, live or
 *                     enabled right now ("unset everywhere", "as of 2026-11-04 it
 *                     is", "currently disabled"). Config changes outside git, so a
 *                     doc says where the state lives (Doppler project/config,
 *                     Vercel environment, code default), never what it is today.
 *
 * Skipped: historic records (design docs, ADRs, plans, postmortems, dated or
 * audit files, changelogs), files the governance pack or a template manages
 * (they are fixed at their source), fenced code, and ranges between
 * `<!-- doc-freshness: skip-refs -->` and `<!-- doc-freshness: end-skip -->`.
 * A line that must keep a dated state as history ends with
 * `<!-- docs-check: history -->`.
 *
 * Ratchet: findings already listed in governance/docs-check-baseline.json pass;
 * a new finding fails, and so does a listed one that is gone (shrink the list).
 *
 *   node scripts/docs-check.mjs                   report and exit 1 on new or stale entries
 *   node scripts/docs-check.mjs --write-baseline  record today's findings as the baseline
 *   node scripts/docs-check.mjs --json            findings as JSON lines
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const BASELINE = 'governance/docs-check-baseline.json'
const args = process.argv.slice(2)
const writeBaseline = args.includes('--write-baseline')
const asJson = args.includes('--json')
const root = process.cwd()

// The working tree: tracked and new files the repository does not ignore, minus files deleted but not yet staged.
const tracked = execFileSync('git', ['ls-files', '-z', '-co', '--exclude-standard'], {
  cwd: root,
  maxBuffer: 1e9,
  encoding: 'utf8',
})
  .split('\0')
  .filter((f) => f && fs.existsSync(path.join(root, f)))
const exists = new Set(tracked)
const dirs = new Set()
for (const f of tracked) for (let d = path.posix.dirname(f); d !== '.'; d = path.posix.dirname(d)) dirs.add(d)
const present = (p) => exists.has(p) || dirs.has(p.replace(/\/$/, '')) || p === ''

const managed = new Set()
for (const manifest of ['governance/INSTALLATION.json', 'MANIFEST.json']) {
  if (!exists.has(manifest)) continue
  try {
    const json = JSON.parse(fs.readFileSync(path.join(root, manifest), 'utf8'))
    for (const f of Object.keys(json.files ?? {})) managed.add(f)
    for (const input of json.inputs ?? []) if (input.dest) managed.add(input.dest)
  } catch {
    // An unreadable manifest manages nothing; the pack's own checks report it.
  }
}

const SKIP = [
  /(^|\/)(node_modules|dist|build|\.next|vendor|coverage|graphify-out|\.turbo)\//,
  /(^|\/)\.claude\//,
  /(^|\/)governance\//,
  /(^|\/)CHANGELOG[^/]*\.md$/i,
  /(^|\/)(LICENSE|NOTICE)(\.[^/]*)?$/i,
  /(^|\/)docs\/(?:[^/]+\/)*(adr|adrs|decisions|postmortems?|incidents?|audits?|archive|history)\//i,
  /(^|\/)docs\/(?:[^/]+\/)*(design|designs|plans?|proposals?|rfcs?|retros?|spikes?|reports?|research|investigations?)\//i,
  /(^|\/)ADR-[^/]*\.md$/i,
  // Whole words only: RELEASE_PLAN.md and AUDIT-2026.md are records, docs/reporting.md is a living doc.
  /(^|[/_-])(PLAN|PROPOSAL|RETRO|POSTMORTEM|POST_MORTEM|AUDIT|REPORT|SPIKE|FINDINGS)([_.-][^/]*)?\.md$/i,
  /\d{4}-\d{2}-\d{2}/,
  /(^|\/)(audit|audits|reports)\//i,
  /(^|\/)(integration\/[^/]*template[^/]*|templates?|template-seed[^/]*)\//i,
]
const docs = tracked.filter((f) => /\.(md|mdx|mdc)$/i.test(f) && !managed.has(f) && !SKIP.some((re) => re.test(f)))

const scripts = new Set()
for (const f of tracked.filter((p) => path.posix.basename(p) === 'package.json' && !/node_modules\//.test(p))) {
  try {
    for (const name of Object.keys(JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')).scripts ?? {}))
      scripts.add(name)
  } catch {
    // A package.json that does not parse defines no scripts here; npm itself reports it.
  }
}

/** GitHub's heading slug. */
function slugify(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*~]/g, '')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-')
}

const anchorCache = new Map()
function anchorsOf(file) {
  if (anchorCache.has(file)) return anchorCache.get(file)
  const set = new Set()
  const counts = new Map()
  let inFence = false
  for (const line of fs.readFileSync(path.join(root, file), 'utf8').split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence
    if (inFence) continue
    const heading = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line)
    if (heading) {
      const explicit = /\{#([^}]+)\}\s*$/.exec(heading[1])
      if (explicit) set.add(explicit[1])
      const slug = slugify(heading[1].replace(/\s*\{#[^}]+\}\s*$/, ''))
      const n = counts.get(slug) ?? 0
      counts.set(slug, n + 1)
      set.add(n ? `${slug}-${n}` : slug)
    }
    for (const a of line.matchAll(/\b(?:id|name)=["']([^"']+)["']/gi)) set.add(a[1])
  }
  anchorCache.set(file, set)
  return set
}

/** The doc's lines with fenced code and skip-refs ranges blanked, so line numbers hold. */
function proseLines(text) {
  const skipped = text.replace(
    /<!--\s*doc-freshness:\s*skip-refs\s*-->[\s\S]*?(<!--\s*doc-freshness:\s*end-skip\s*-->|$)/gi,
    (m) => m.replace(/[^\n]/g, ' ')
  )
  let inFence = false
  return skipped.split('\n').map((line) => {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence
      return ''
    }
    return inFence ? '' : line
  })
}

const OTHER_REPO =
  /\b(the hub'?s?|hub repo|in (?:the )?(?:hub|chubby-packages|cursor-agent-starter)|chubby-packages|cursor-agent-starter|upstream|run (?:it )?there)\b|Chubby-Club\/[\w.-]+/i
const LIVE_STATE = [
  /\bas of (?:\d{4}-\d{2}-\d{2}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2},? \d{4}|today|now|this writing)\b/i,
  /\b(?:is|are) (?:currently|still|not yet) (?:unset|set|missing|empty|disabled|enabled|live|deployed|configured|unconfigured|provisioned)\b/i,
  /\b(?:unset|not set|missing) (?:everywhere|in (?:all|every|both|prod|production|staging|preview))\b/i,
  /\bcurrently (?:unset|not set|disabled|enabled|off|live|pending|blocked|empty|missing)\b/i,
  /\bnot (?:yet )?(?:set|configured|provisioned|deployed|live) (?:yet|in (?:prod|production|staging|preview))\b/i,
]

const findings = []
const add = (check, file, line, target) => findings.push({ check, file, line, target })

for (const file of docs) {
  const lines = proseLines(fs.readFileSync(path.join(root, file), 'utf8'))
  const dir = path.posix.dirname(file)
  lines.forEach((line, i) => {
    const n = i + 1
    for (const m of line.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
      const href = m[1]
      if (/^([a-z][a-z0-9+.-]*:|\/\/|mailto:|\{|\$)/i.test(href)) continue
      const [rawTarget, anchor] = href.split('#')
      let target
      try {
        target = decodeURIComponent(rawTarget)
      } catch {
        target = rawTarget
      }
      const resolved = target
        ? target.startsWith('/')
          ? target.slice(1)
          : path.posix.normalize(path.posix.join(dir, target))
        : file
      if (resolved.startsWith('..')) continue
      if (target && !present(resolved)) {
        add('dead-link', file, n, target)
        continue
      }
      if (anchor && /\.(md|mdx|mdc)$/i.test(resolved) && exists.has(resolved) && !anchorsOf(resolved).has(anchor))
        add('dead-anchor', file, n, `${target}#${anchor}`)
    }
    if (!OTHER_REPO.test(line))
      // Only an explicit `run`: `pnpm vitest` or `yarn workspace web build` name a binary or a subcommand, not a script.
      for (const m of line.matchAll(/\b(?:npm|pnpm|yarn) run\s+([a-z0-9][\w:.-]*)/gi))
        if (!scripts.has(m[1])) add('dead-npm-script', file, n, m[1])
    if (!/<!--\s*docs-check:\s*history\s*-->/.test(line))
      for (const re of LIVE_STATE) {
        const m = re.exec(line)
        if (m) {
          add('live-state-claim', file, n, m[0])
          break
        }
      }
  })
}

const key = (f) => `${f.check}|${f.file}|${f.target}`
if (writeBaseline) {
  const keys = [...new Set(findings.map(key))].sort()
  fs.mkdirSync(path.join(root, path.dirname(BASELINE)), { recursive: true })
  fs.writeFileSync(path.join(root, BASELINE), `${JSON.stringify(keys, null, 2)}\n`)
  console.log(`docs-check: wrote ${keys.length} entries to ${BASELINE}`)
  process.exit(0)
}

let baseline = []
if (fs.existsSync(path.join(root, BASELINE))) baseline = JSON.parse(fs.readFileSync(path.join(root, BASELINE), 'utf8'))
const known = new Set(baseline)
const seen = new Set(findings.map(key))
const fresh = findings.filter((f) => !known.has(key(f)))
const stale = baseline.filter((k) => !seen.has(k))

if (asJson) {
  for (const f of findings) console.log(JSON.stringify({ ...f, baseline: known.has(key(f)) }))
  process.exit(fresh.length || stale.length ? 1 : 0)
}

const HOW = {
  'dead-link': 'point it at where the file is now, or name the repository it lives in',
  'dead-anchor': 'link the heading as it is now spelled',
  'dead-npm-script': 'cite the script that does this now, or name the repository that has it',
  'live-state-claim':
    'say where the value lives (Doppler project/config, Vercel environment, code default), not whether it is set today; history keeps its date and ends with <!-- docs-check: history -->',
}
for (const f of fresh) console.log(`${f.file}:${f.line}  ${f.check}  ${f.target}\n    fix: ${HOW[f.check]}`)
for (const k of stale) console.log(`${BASELINE}: "${k}" is fixed; run \`node scripts/docs-check.mjs --write-baseline\``)
console.log(
  `docs-check: ${docs.length} docs, ${findings.length} findings (${findings.length - fresh.length} in the baseline), ${fresh.length} new, ${stale.length} stale baseline entries`
)
process.exit(fresh.length || stale.length ? 1 : 0)
