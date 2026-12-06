/**
 * Resolve the canonical Linear issue id from a commit's subject/body/note.
 *
 * Prefers magic-word close lines (`Closes CLUB-568`) over incidental prose
 * mentions (`CLUB-57 regression class`) so post-merge follow-up pairing
 * does not false-positive (CLUB-714).
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Kept literal for the standalone pack's existing prefix rendering. Loading a
// repo policy is explicit: unrelated hub/pack consumers keep their old grammar.
const DEFAULT_PREFIX_PATTERN = '(?:CLUB|CHU)'
const PREFIX_RE = /^[A-Za-z][A-Za-z0-9]{1,9}$/

function policyFor(prefixes = []) {
  const defaults = DEFAULT_PREFIX_PATTERN.match(/[A-Z][A-Z0-9]*/g)
  const group = `(?:${[...new Set([...defaults, ...prefixes])].join('|')})`
  const id = `${group}-\\d+`
  return {
    id,
    full: new RegExp(`^${id}(?![\\s\\S])`, 'i'),
    token: new RegExp(`\\b${id}\\b`, 'gi'),
    subject: new RegExp(`\\b${id}\\b`, 'i'),
    design: new RegExp(`^${id}\\.md$`, 'i'),
    magic: new RegExp(`\\b(?:Closes|Close|Closed|Fixes|Fix|Fixed|Resolves|Resolve|Resolved)\\s+(${id})\\b`, 'gi'),
    refs: new RegExp(`\\bRefs?\\s+(${id})\\b`, 'gi'),
    bare: new RegExp(`\\[(${group})-(\\d+)\\]`, 'gi'),
  }
}
const DEFAULT_POLICY = policyFor()
export const MAGIC_RE = DEFAULT_POLICY.magic
export const REFS_RE = DEFAULT_POLICY.refs
export const BARE_RE = DEFAULT_POLICY.bare

function optionalFile(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return ''
    throw new Error(`Cannot read issue-prefix configuration: ${path}`, { cause: error })
  }
}

function parsePrefixScalar(raw, key) {
  const scalar = /^(?:"([^"\\]*)"|'([^']*)'|([^'"#]*?))\s*(?:#.*)?$/.exec(raw)
  const plain = scalar?.[3]?.trim()
  // Only quoted values may start with YAML collection, alias, tag or block
  // indicators. In particular, an unquoted [skip-name] is a sequence.
  if (!scalar || /^(?:null|true|false|~)$/i.test(plain ?? '') || /^[[\]{},&*!|>]/.test(plain ?? '')) {
    throw new Error(`Invalid issue-prefix scalar: ${key}`)
  }
  return (scalar[1] ?? scalar[2] ?? scalar[3]).trim()
}

/**
 * Read only the three top-level project prefix scalars and persisted SOURCE
 * prefix. These accept literal prefixes/pipe-separated prefixes, never regex
 * programs or YAML aliases/collections. Other project settings are untouched.
 * Missing config retains CLUB/CHU. An explicit standalone SOURCE prefix wins
 * over project values, matching installation; legacy IDs remain recognized.
 */
function loadProjectFields(repoRoot, keys) {
  const config = optionalFile(join(repoRoot, 'config/project.yaml'))
  const fields = new Map()
  // YAML root mappings may share a nonzero indentation. Compare against that
  // root indentation so nested settings cannot impersonate top-level prefixes.
  const lines = config
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim() && !/^\s*#/.test(line))
  if (lines[0]?.trim() === '---') lines.shift()
  if (lines.at(-1)?.trim() === '...') lines.pop()
  if (lines.some((line) => /^(?:---|\.\.\.)$/.test(line.trim()))) {
    throw new Error('Invalid project configuration: expected one YAML mapping')
  }
  if (lines.some((line) => /^ *\t/.test(line))) throw new Error('Invalid project configuration: tab indentation')
  const rootIndent = lines.length ? Math.min(...lines.map((line) => /^ */.exec(line)[0].length)) : 0
  for (const rawLine of lines) {
    if (/^ */.exec(rawLine)[0].length !== rootIndent) continue
    const line = rawLine.slice(rootIndent)
    const entry = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line)
    if (!entry) throw new Error('Invalid project configuration: expected top-level key: value')
    const [, key, raw] = entry
    if (!keys.includes(key)) continue
    if (fields.has(key)) throw new Error(`Duplicate issue-prefix configuration: ${key}`)
    fields.set(key, parsePrefixScalar(raw, key))
  }
  return fields
}

/** Read a literal configured exemption; absent policy retains the hub default. */
export function loadIssueSkipMarker(repoRoot) {
  const value = loadProjectFields(repoRoot, ['skip_issue_ref']).get('skip_issue_ref')
  if (value === undefined) return '[skip-chu]'
  if (!/^\[skip-[a-z0-9-]+\]$/i.test(value)) {
    throw new Error('Invalid skip_issue_ref: expected a literal [skip-name] marker')
  }
  return value.toLowerCase()
}

export function loadLinearIdPolicy(repoRoot) {
  const fields = loadProjectFields(repoRoot, ['issue_prefix', 'issue_prefix_alt', 'issue_prefixes_regex'])
  const prefix = (raw, key) => {
    const value = raw.replace(/-$/, '')
    if (!PREFIX_RE.test(value)) throw new Error(`Invalid issue-prefix configuration: ${key}`)
    return value.toUpperCase()
  }
  const configured = []
  for (const [key, value] of fields) {
    if (!value && key === 'issue_prefix_alt') continue
    if (key === 'issue_prefixes_regex') {
      // Empty optional regex uses the declared primary/alternate prefix.
      if (value)
        for (const part of value.split('|')) {
          if (!PREFIX_RE.test(part)) throw new Error(`Invalid issue-prefix configuration: ${key}`)
          configured.push(part.toUpperCase())
        }
    } else configured.push(prefix(value, key))
  }
  const persisted = optionalFile(join(repoRoot, 'governance/SOURCE'))
    .split(/\r?\n/)
    .filter((line) => /^issue_prefix\s*=/.test(line))
  if (persisted.length > 1) throw new Error('Duplicate issue-prefix configuration: governance/SOURCE')
  const selected = persisted.length
    ? [prefix(persisted[0].slice(persisted[0].indexOf('=') + 1).trim(), 'governance/SOURCE')]
    : configured
  return policyFor(selected)
}

export function canonicalizeLinearId(raw) {
  return raw.toUpperCase().replace(/^CHU-/, 'CLUB-')
}

/**
 * @param {{ subject?: string, body?: string, note?: string }} parts
 * @returns {string | null}
 */
export function findFeatLinearId({ subject = '', body = '', note = '' } = {}, policy = DEFAULT_POLICY) {
  const combined = `${subject}\n${body}\n${note}`

  const magicMatches = [...combined.matchAll(policy.magic)]
  if (magicMatches.length > 0) {
    return canonicalizeLinearId(magicMatches[magicMatches.length - 1][1])
  }

  const refsMatches = [...combined.matchAll(policy.refs)]
  if (refsMatches.length > 0) {
    return canonicalizeLinearId(refsMatches[refsMatches.length - 1][1])
  }

  const subjectBare = subject.match(new RegExp(policy.bare.source, 'i'))
  if (subjectBare) {
    return canonicalizeLinearId(`${subjectBare[1]}-${subjectBare[2]}`)
  }

  const bareMatches = [...combined.matchAll(policy.bare)]
  if (bareMatches.length > 0) {
    const last = bareMatches[bareMatches.length - 1]
    return canonicalizeLinearId(`${last[1]}-${last[2]}`)
  }

  const subjectId = subject.match(policy.subject)
  if (subjectId) return canonicalizeLinearId(subjectId[0])

  return null
}

/**
 * Collect EVERY Linear id a feat commit closes (all magic-word matches),
 * deduped and order-preserved. A feat that does `Closes CLUB-681` then
 * `Closes CLUB-633` returns both — so the post-merge gate / nudge can
 * pair an audit referencing EITHER id, instead of only the last-resolved
 * one (`findFeatLinearId`). Falls back to the single-id resolution chain
 * (refs / bare / subject) when there are no magic-word closes.
 *
 * CLUB-796: the last-`Closes`-wins behaviour of `findFeatLinearId`
 * mis-attributed a multi-close feat's audit obligation to a courtesy
 * `Closes CLUB-PARENT` (an already-closed, unassigned EPIC). Tracking the
 * full set fixes that class.
 *
 * @param {{ subject?: string, body?: string, note?: string }} parts
 * @returns {string[]}
 */
export function findAllFeatLinearIds({ subject = '', body = '', note = '' } = {}, policy = DEFAULT_POLICY) {
  const combined = `${subject}\n${body}\n${note}`
  const ids = []
  const seen = new Set()
  for (const m of combined.matchAll(policy.magic)) {
    const id = canonicalizeLinearId(m[1])
    if (!seen.has(id)) {
      seen.add(id)
      ids.push(id)
    }
  }
  if (ids.length > 0) return ids
  const single = findFeatLinearId({ subject, body, note }, policy)
  return single ? [single] : []
}

/**
 * Collect EVERY Linear id a feat commit references, by ANY grammar — magic-word
 * closes, `Refs`, every bare `[CLUB-XXX]` bracket, and a subject id — deduped and
 * order-preserved.
 *
 * This differs from findAllFeatLinearIds, which intentionally narrows to
 * magic-word closes (falling back to a SINGLE bare/refs/subject id) so the
 * post-merge follow-up obligation isn't mis-paired (CLUB-714 / CLUB-796). That
 * narrowing means a feat referencing several issues via brackets
 * (e.g. `[CLUB-931] [CLUB-930]`) resolves to only the last one — which made an
 * explicit manual audit request for CLUB-931 fail to match its own feat commit
 * (CLUB-933). The post-merge audit RUNNER uses this complete-set variant so an
 * explicit, operator-named issue id resolves whenever the feat references it at
 * all. Prose-only mentions (no brackets / magic word / subject id) are still
 * excluded — same safety as the narrowed variant.
 *
 * @param {{ subject?: string, body?: string, note?: string }} parts
 * @returns {string[]}
 */
export function findAllReferencedLinearIds({ subject = '', body = '', note = '' } = {}, policy = DEFAULT_POLICY) {
  const combined = `${subject}\n${body}\n${note}`
  const ids = []
  const seen = new Set()
  const add = (id) => {
    if (!seen.has(id)) {
      seen.add(id)
      ids.push(id)
    }
  }
  for (const m of combined.matchAll(policy.magic)) add(canonicalizeLinearId(m[1]))
  for (const m of combined.matchAll(policy.refs)) add(canonicalizeLinearId(m[1]))
  for (const m of combined.matchAll(policy.bare)) add(canonicalizeLinearId(`${m[1]}-${m[2]}`))
  const subjectId = subject.match(policy.subject)
  if (subjectId) add(canonicalizeLinearId(subjectId[0]))
  return ids
}

/**
 * Collect every Linear id referenced in an audit/fix(audit) commit.
 * @param {string} text
 * @returns {string[]}
 */
export function findAuditLinearIds(text, policy = DEFAULT_POLICY) {
  const ids = new Set()
  if (!text) return []
  for (const m of text.matchAll(policy.magic)) {
    ids.add(canonicalizeLinearId(m[1]))
  }
  for (const m of text.matchAll(policy.bare)) {
    ids.add(canonicalizeLinearId(`${m[1]}-${m[2]}`))
  }
  const subject = text.split('\n')[0] ?? ''
  const subjId = subject.match(policy.subject)
  if (subjId) ids.add(canonicalizeLinearId(subjId[0]))
  return [...ids]
}
