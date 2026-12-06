#!/usr/bin/env node
/**
 * audit-migration-rls.mjs — every table a migration creates turns on row level
 * security in the migrations (CLUB-7180, from the CLUB-7156 org audit).
 *
 * Why: a Supabase table without RLS is readable and writable by the anon and
 * authenticated roles through PostgREST as soon as its schema is exposed and
 * the default grants apply. The CLUB-7156 audit found one (a5survey
 * `server_ratings`) that was only safe because someone had turned RLS on by
 * hand in the dashboard; a fresh project built from the migrations would not
 * be. Turning RLS on costs nothing for service-role access (it bypasses RLS).
 *
 * Rule: for every `CREATE TABLE` in `supabase/migrations/*.sql` (file order),
 * some migration runs `ALTER TABLE … ENABLE ROW LEVEL SECURITY` on that table,
 * unless a later migration drops it. `ALTER TABLE … DISABLE ROW LEVEL SECURITY`
 * turns it back off: the last enable or disable for a table wins (CLUB-7845), also
 * as one action of a multi-action `ALTER TABLE x ADD COLUMN …, ENABLE ROW LEVEL SECURITY`.
 * `ALTER TABLE … RENAME TO` and `ALTER TABLE … SET SCHEMA` carry the state over.
 * Temporary tables are skipped.
 *
 * Unqualified names follow the search_path a statement-level `SET [SESSION|LOCAL]
 * search_path`, `RESET search_path` or `SELECT set_config('search_path', …)` sets:
 * CREATE TABLE lands in the first schema on the path (skipping `"$user"`), and
 * other statements name the first schema on the path that holds the table. Each
 * migration file starts at the default path (`"$user", public`). A `SET
 * search_path` clause of CREATE/ALTER FUNCTION is the function's own setting, not
 * a statement, and changes nothing here.
 * A table that deliberately has no RLS carries `-- rls: off <reason>` on the
 * CREATE TABLE line or the line above it; the marker exempts the table even if
 * a later migration disables RLS.
 *
 * Ratchet: `governance/migration-rls-baseline.json` lists the tables that
 * predate this audit. A new table missing RLS fails; so does a baseline entry
 * that now has RLS or no longer exists (run `--write-baseline` to shrink it).
 * Tables turned on by dynamic SQL (`EXECUTE format(…)`) are not seen; list
 * them in the baseline or use the marker.
 *
 * Usage: node scripts/audit-migration-rls.mjs [--dir supabase/migrations]
 *        [--baseline governance/migration-rls-baseline.json] [--write-baseline]
 *
 * Exit codes: 0 — no new table without RLS (or no migrations dir); 1 — findings;
 * 2 — the baseline file is not valid JSON or has the wrong shape.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const IDENT = String.raw`(?:"[^"]+"|[A-Za-z_][\w$]*)`
const NAME = String.raw`(${IDENT}(?:\s*\.\s*${IDENT})?)`
const CREATE_RE = new RegExp(
  String.raw`\bcreate\s+(?:(?:global|local)\s+)?(temp|temporary|unlogged)?\s*table\s+(?:if\s+not\s+exists\s+)?${NAME}`,
  'gi'
)
// One ALTER TABLE statement and its action list (ENABLE/DISABLE can sit among other actions).
const ALTER_RE = new RegExp(String.raw`\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${NAME}\s*\*?([^;]*)`, 'gi')
const RLS_ACTION_RE = /(?:^|,)\s*(enable|disable)\s+row\s+level\s+security\b/gi
// Statement-level search_path changes only: at the start of the text or right after a `;`.
const SET_PATH_RE = /(?:^|;)\s*(?:set\s+(?:session\s+|local\s+)?search_path\s*(?:=|\bto\b)|(reset)\s+search_path\b)/gi
const SET_CONFIG_RE = /(?:^|;)\s*select\s+(?:pg_catalog\s*\.\s*)?set_config\s*\(/gi
const RENAME_RE = new RegExp(
  String.raw`\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${NAME}\s+rename\s+to\s+(${IDENT})`,
  'gi'
)
const SET_SCHEMA_RE = new RegExp(
  String.raw`\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${NAME}\s+set\s+schema\s+(${IDENT})`,
  'gi'
)
const DROP_RE = new RegExp(
  String.raw`\bdrop\s+table\s+(?:if\s+exists\s+)?(${NAME.slice(1, -1)}(?:\s*,\s*${NAME.slice(1, -1)})*)`,
  'gi'
)
const MARKER_RE = /--\s*rls:\s*off\b\s*\S/i

/** `Foo` → `foo`, `"Foo"` → `Foo`; unqualified names land in `public`. */
export function normalizeTableName(raw, schemaOf = 'public') {
  const parts = raw.split(/\s*\.\s*/).map(unquote)
  return parts.length === 1 ? `${schemaOf}.${parts[0]}` : `${parts[0]}.${parts[1]}`
}

function unquote(ident) {
  return ident.startsWith('"') ? ident.slice(1, -1).replace(/""/g, '"') : ident.toLowerCase()
}

const DEFAULT_PATH = ['$user', 'public']

/**
 * A search_path value as written after `SET search_path =` or inside
 * set_config's string: `<HUB_APP>, public`, `'<HUB_APP>', 'public'`, `"Mixed", x`, `''`.
 * Bare names fold to lower case; quoted ones (either quote) keep their case.
 * `DEFAULT` is the default path.
 */
export function parseSearchPath(value) {
  const text = value.trim()
  if (/^default$/i.test(text)) return [...DEFAULT_PATH]
  const out = []
  for (const m of text.matchAll(/'((?:[^']|'')*)'|"((?:[^"]|"")*)"|([^\s,'"]+)/g)) {
    // A string element is one schema name taken as written (Postgres quotes it): 'Ops' is Ops, '' is none.
    if (m[1] !== undefined) out.push(...(m[1] === '' ? [] : [m[1].replace(/''/g, "'")]))
    else if (m[2] !== undefined) out.push(m[2].replace(/""/g, '"'))
    else out.push(m[3].toLowerCase())
  }
  return out
}

/** The schema an unqualified CREATE TABLE lands in: the first on the path, `"$user"` skipped. */
function createSchema(path) {
  return path.find((s) => s !== '$user') ?? 'public'
}

/**
 * Blank out comments and string literals (kept the same length so offsets and
 * line numbers hold), including E'…' strings with backslash escapes. Dollar-quoted bodies (functions, DO blocks) hold real DDL
 * that runs, so their text stays, masked the same way: DDL built inside a
 * string for EXECUTE is dynamic and not seen.
 */
export function maskSql(sql) {
  // E'…' strings take backslash escapes (E'it\'s'), so \' does not end them.
  const re =
    /--[^\n]*|\/\*[\s\S]*?\*\/|(?<![\w$])[eE]'(?:[^'\\]|\\[\s\S]|'')*'|'(?:[^']|'')*'|\$(\w*)\$([\s\S]*?)\$\1\$/g
  return sql.replace(re, (m, tag, body) => {
    if (body !== undefined) return `$${tag}$${maskSql(body)}$${tag}$`
    return m.replace(/[^\n]/g, ' ')
  })
}

function lineAt(text, offset) {
  return text.slice(0, offset).split('\n').length
}

/** One migration's statements as events in source order: path changes, creates, RLS actions, renames, drops. */
function migrationEvents(sql) {
  const masked = maskSql(sql)
  const rawLines = sql.split('\n')
  const events = []
  for (const m of masked.matchAll(SET_PATH_RE)) {
    if (m[1]) {
      events.push({ at: m.index, kind: 'path', path: [...DEFAULT_PATH] })
      continue
    }
    // The value's string literals are blanked in `masked`; read them from the source (same offsets).
    const from = m.index + m[0].length
    const stop = masked.indexOf(';', from)
    events.push({ at: m.index, kind: 'path', path: parseSearchPath(sql.slice(from, stop < 0 ? undefined : stop)) })
  }
  for (const m of masked.matchAll(SET_CONFIG_RE)) {
    const args = /^\s*'search_path'\s*,\s*'((?:[^']|'')*)'/i.exec(sql.slice(m.index + m[0].length))
    if (args) events.push({ at: m.index, kind: 'path', path: parseSearchPath(args[1].replace(/''/g, "'")) })
  }
  for (const m of masked.matchAll(CREATE_RE)) {
    if (m[1] && /^temp/i.test(m[1])) continue
    const line = lineAt(masked, m.index)
    const marked = MARKER_RE.test(rawLines[line - 1] ?? '') || MARKER_RE.test(rawLines[line - 2] ?? '')
    events.push({ at: m.index, kind: 'create', raw: m[2], line, marked })
  }
  for (const m of masked.matchAll(ALTER_RE)) {
    // The last ENABLE or DISABLE action in one statement wins, like the statement itself.
    for (const a of m[2].matchAll(RLS_ACTION_RE)) events.push({ at: m.index, kind: a[1].toLowerCase(), raw: m[1] })
  }
  for (const m of masked.matchAll(RENAME_RE))
    events.push({ at: m.index, kind: 'rename', raw: m[1], name: unquote(m[2]) })
  for (const m of masked.matchAll(SET_SCHEMA_RE))
    events.push({ at: m.index, kind: 'rename', raw: m[1], schema: unquote(m[2]) })
  for (const m of masked.matchAll(DROP_RE)) {
    for (const part of m[1].split(/\s*,\s*/)) events.push({ at: m.index, kind: 'drop', raw: part })
  }
  // Stable sort keeps the actions of one ALTER statement in their written order.
  return events.sort((a, b) => a.at - b.at)
}

/** An unqualified name in ALTER/DROP is the first schema on the path that holds it. */
function resolveTable(tables, raw, path) {
  const parts = raw.split(/\s*\.\s*/).map(unquote)
  if (parts.length === 2) return `${parts[0]}.${parts[1]}`
  const hit = path.find((s) => s !== '$user' && tables.has(`${s}.${parts[0]}`))
  return `${hit ?? createSchema(path)}.${parts[0]}`
}

/** Applies one non-path event from migration `file` to the table map, under search path `path`. */
function applyTableEvent(tables, e, path, file) {
  if (e.kind === 'create') {
    const parts = e.raw.split(/\s*\.\s*/)
    const table = parts.length === 2 ? normalizeTableName(e.raw) : normalizeTableName(e.raw, createSchema(path))
    if (!tables.has(table)) tables.set(table, { file, line: e.line, rls: false, exempt: e.marked })
  } else if (e.kind === 'enable' || e.kind === 'disable') {
    const t = tables.get(resolveTable(tables, e.raw, path))
    if (t) t.rls = e.kind === 'enable'
  } else if (e.kind === 'rename') {
    const from = resolveTable(tables, e.raw, path)
    const t = tables.get(from)
    if (t) {
      const [schema, table] = from.split('.')
      tables.delete(from)
      tables.set(`${e.schema ?? schema}.${e.name ?? table}`, t)
    }
  } else if (e.kind === 'drop') {
    tables.delete(resolveTable(tables, e.raw, path))
  }
}

/**
 * Replays the migrations in order and returns the tables still missing RLS:
 * [{ table, file, line }].
 */
export function findTablesWithoutRls(files) {
  /** @type {Map<string, { file: string, line: number, rls: boolean, exempt: boolean }>} */
  const tables = new Map()
  for (const { name, sql } of files) {
    let path = [...DEFAULT_PATH]
    for (const e of migrationEvents(sql)) {
      if (e.kind === 'path') path = e.path
      else applyTableEvent(tables, e, path, name)
    }
  }
  return [...tables]
    .filter(([, t]) => !t.rls && !t.exempt)
    .map(([table, t]) => ({ table, file: t.file, line: t.line }))
    .sort((a, b) => a.table.localeCompare(b.table))
}

export function readMigrations(dir) {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => ({ name: join(dir, f), sql: readFileSync(join(dir, f), 'utf8') }))
}

/** Compares findings to the baseline: { added, fixed }. */
export function compareToBaseline(findings, baseline) {
  const known = new Set(baseline)
  const current = new Set(findings.map((f) => f.table))
  return {
    added: findings.filter((f) => !known.has(f.table)),
    fixed: baseline.filter((t) => !current.has(t)),
  }
}

/** The baseline's table list ([] when the file is missing); throws a readable error on bad JSON or shape. */
export function readBaseline(path) {
  if (!existsSync(path)) return []
  let body
  try {
    body = JSON.parse(readFileSync(path, 'utf8'))
  } catch (err) {
    throw new Error(`${path} is not valid JSON (${err.message}). Fix it, or rewrite it with --write-baseline.`, {
      cause: err,
    })
  }
  const tables = body?.tables ?? []
  if (!Array.isArray(tables) || tables.some((t) => typeof t !== 'string'))
    throw new Error(
      `${path}: "tables" must be a list of schema.table names. Fix it, or rewrite it with --write-baseline.`
    )
  return tables
}

export function main(argv = process.argv.slice(2)) {
  const arg = (flag, fallback) => {
    const i = argv.indexOf(flag)
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
  }
  const dir = arg('--dir', 'supabase/migrations')
  const baselinePath = arg('--baseline', 'governance/migration-rls-baseline.json')
  if (!existsSync(dir)) {
    console.log(`[audit-migration-rls] no ${dir} — nothing to check.`)
    return 0
  }
  const findings = findTablesWithoutRls(readMigrations(dir))
  if (argv.includes('--write-baseline')) {
    const body = {
      $comment:
        'Tables created without RLS before CLUB-7180. Only shrinks: enable RLS in a migration, then run node scripts/audit-migration-rls.mjs --write-baseline.',
      tables: findings.map((f) => f.table),
    }
    writeFileSync(baselinePath, `${JSON.stringify(body, null, 2)}\n`)
    console.log(`[audit-migration-rls] wrote ${findings.length} table(s) to ${baselinePath}.`)
    return 0
  }
  let baseline
  try {
    baseline = readBaseline(baselinePath)
  } catch (err) {
    console.error(`[audit-migration-rls] ${err.message}`)
    return 2
  }
  const { added, fixed } = compareToBaseline(findings, baseline)
  for (const f of added) {
    console.error(
      `[audit-migration-rls] ${f.file}:${f.line} creates ${f.table} without RLS. Add \`alter table ${f.table} enable row level security;\` (and revoke what anon/authenticated must not have), or mark a deliberate exception with \`-- rls: off <reason>\`.`
    )
  }
  for (const t of fixed) {
    console.error(
      `[audit-migration-rls] ${t} is in ${baselinePath} but has RLS now (or is gone). Run node scripts/audit-migration-rls.mjs --write-baseline.`
    )
  }
  if (added.length || fixed.length) return 1
  console.log(`[audit-migration-rls] OK — no new table without RLS (${baseline.length} baselined).`)
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(main())
