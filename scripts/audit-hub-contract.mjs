#!/usr/bin/env node
/**
 * audit-hub-contract.mjs — CLUB-1460 (Phase G.4) the portable "no spoke touches
 * the hub database" guard.
 *
 * Enforces the iron rule from `.cursor/rules/hub-contracts.mdc`: a spoke
 * (satellite) connects to the a5box hub ONLY through the three contracts (OIDC,
 * /api/v1, @chubby-club/* packages) and NEVER reads/writes the hub database
 * directly — no `a5box.*` schema reads, no cross-schema SECURITY DEFINER view
 * (the `linktree.a5box_locations_v` class of violation), no hub server imports.
 *
 * Dual-mode by design:
 *   - In the HUB (this repo) it is a NO-OP — the hub owns the database, so every
 *     `a5box.*` reference is legitimate. Hub-ness is detected structurally by the
 *     presence of `lib/integration/satellites.ts` (a hub-only file that is never
 *     shipped to a spoke), so the check is robust to governance-pack tokenization.
 *   - In a SPOKE it scans the spoke's own source for hub-DB access patterns and
 *     fails the build on a violation — catching a future linktree-style regression
 *     mechanically, not just in prose.
 *
 * Shipped to satellites via the governance pack with `raw: true` (CLUB-1736 /
 * CLUB-1466) so the literal `a5box` detection patterns are not tokenized away.
 * Wired into `scripts/satellite-preflight.mjs` when the file is present.
 *
 * False positives: annotate the offending line (or the line above it) with
 *   // hub-contract-allow: <reason>
 * and the scanner skips it. Use sparingly and only for genuinely non-DB matches.
 *
 * See `.cursor/rules/hub-contracts.mdc` and docs/platform-guide/README.md.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Directories a spoke keeps app/server code in (scanned when present). */
const SCAN_DIRS = ['app', 'lib', 'components', 'src', 'pages', 'server', 'supabase', 'db', 'migrations']

/** File extensions worth scanning (code + SQL; never lockfiles/binaries). */
const SCAN_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.sql'])

/** Never descend into these. */
const SKIP_DIRS = new Set(['node_modules', '.next', '.git', 'dist', 'build', 'out', 'coverage', '.turbo', '.vercel'])

/**
 * Cross-schema views/objects that select from the hub schema. A spoke reading any
 * of these is reading the hub DB through a side door. Extend as new ones appear.
 */
const HUB_VIEW_DENYLIST = ['a5box_locations_v']

const ALLOW_MARKER = 'hub-contract-allow:'

/**
 * Violation patterns. Each entry: { id, re, why }. `re` is matched per-line.
 * Kept deliberately concrete to avoid false positives on prose/comments.
 */
const PATTERNS = [
  {
    id: 'schema-a5box',
    re: /\.schema\(\s*['"`]a5box['"`]\s*\)/,
    why: "Supabase .schema('a5box') — a spoke must not query the hub schema. Use /api/v1.",
  },
  {
    id: 'from-hub-view',
    re: new RegExp(
      `\\.from\\(\\s*['"\`](?:${HUB_VIEW_DENYLIST.map((v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})['"\`]`
    ),
    why: 'Reading a cross-schema hub view (e.g. a5box_locations_v). Replace with a local replicated cache synced from /api/v1.',
  },
  {
    id: 'sql-a5box-schema',
    // SQL that references the hub schema by name: `a5box.<ident>` in FROM/JOIN/AS
    // or a CREATE VIEW selecting from it. Only fires in .sql files.
    // CLUB-8368: `a5box.` right after a word character, `/` or `-` is part of a
    // URL or another name, and `a5box.<tld>` (`order.a5box.com`, `'a5box.com'`)
    // is a hostname; neither is a schema reference. A `.` before `a5box` is not
    // exempt, so a three-part name (`mydb.a5box.locations`) is still caught.
    re: /(?<![\w/-])a5box\.(?!(?:com|net|org|io|co|app|dev|club)\b)[a-z_][a-z0-9_]*/i,
    sqlOnly: true,
    why: 'SQL references the hub schema (a5box.*). A spoke owns no objects in the hub schema and must not read it cross-schema.',
  },
]

const violations = []

function isHub() {
  // Hub-only marker — never present in a spoke, never shipped in the pack.
  return fs.existsSync(path.join(REPO_ROOT, 'apps/hub/lib/integration/satellites.ts'))
}

function walk(dir) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') && entry.name !== '.well-known') {
      if (SKIP_DIRS.has(entry.name)) continue
    }
    if (SKIP_DIRS.has(entry.name)) continue
    const abs = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walk(abs)
    } else if (SCAN_EXTS.has(path.extname(entry.name))) {
      scanFile(abs)
    }
  }
}

/**
 * The patterns one source line violates (CLUB-8368: exported so the patterns
 * are tested in-process). `isSql` enables the SQL-only patterns.
 */
export function lineViolations(line, isSql) {
  return PATTERNS.filter((p) => (!p.sqlOnly || isSql) && p.re.test(line))
}

function scanFile(abs) {
  const rel = path.relative(REPO_ROOT, abs)
  // The guard itself + the rule + the guide legitimately name these patterns.
  if (rel === 'scripts/audit-hub-contract.mjs') return
  const isSql = path.extname(abs) === '.sql'
  let text
  try {
    text = fs.readFileSync(abs, 'utf8')
  } catch {
    return
  }
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const prev = i > 0 ? lines[i - 1] : ''
    if (line.includes(ALLOW_MARKER) || prev.includes(ALLOW_MARKER)) continue
    for (const p of lineViolations(line, isSql)) {
      violations.push({ rel, line: i + 1, id: p.id, why: p.why, text: line.trim().slice(0, 120) })
    }
  }
}

function main() {
  if (isHub()) {
    console.log('audit-hub-contract: ✅ hub repo — no-op (the hub owns the database).')
    process.exit(0)
  }

  for (const dir of SCAN_DIRS) {
    const abs = path.join(REPO_ROOT, dir)
    if (fs.existsSync(abs)) walk(abs)
  }

  if (violations.length === 0) {
    console.log('audit-hub-contract: ✅ no hub-database access found (spoke uses the three contracts).')
    process.exit(0)
  }

  console.error('')
  console.error(`❌ audit-hub-contract FAILED — ${violations.length} hub-database access violation(s):`)
  console.error('')
  for (const v of violations) {
    console.error(`  • ${v.rel}:${v.line} [${v.id}]`)
    console.error(`      ${v.text}`)
    console.error(`      → ${v.why}`)
  }
  console.error('')
  console.error('A spoke connects to the hub ONLY via OIDC, /api/v1, and @chubby-club/* packages — never the hub DB.')
  console.error("See .cursor/rules/hub-contracts.mdc and the Platform Builder's Guide.")
  console.error('False positive? Annotate the line with `// hub-contract-allow: <reason>`.')
  process.exit(1)
}

// Run only as a script, so tests can import lineViolations() without scanning or exiting.
// realpath on both sides: Node resolves symlinks in import.meta.url but not in argv[1].
// If argv[1] cannot be resolved but names this script (e.g. without its extension),
// run the audit rather than skip it silently; an importer with no such argv[1] never runs it.
function invokedAsScript() {
  const arg = process.argv[1]
  if (!arg) return false
  try {
    return fs.realpathSync(arg) === fs.realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return path.basename(arg).startsWith('audit-hub-contract')
  }
}
if (invokedAsScript()) main()
