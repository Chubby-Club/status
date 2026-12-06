/**
 * db-tiers.mjs — canonical Tier-1 database table allowlist + SQL detection.
 *
 * Single source of truth for:
 *   - Which tables require a pre-mutation snapshot (Tier-1)
 *   - Which Tier-2/3/4 tables have an alternative recovery path
 *   - The regex used to detect a destructive operation in raw SQL
 *   - The `-- snapshot-skip:` override comment parser
 *
 * Imported by:
 *   - scripts/snapshot-before.mjs       (CLI snapshot tool)
 *   - scripts/agent-hooks/snapshot-guard.mjs (Cursor, Codex and Claude Code hooks)
 *
 * If you add a Tier-1 table here, also update:
 *   - supabase/migrations/<ts>_backup_infrastructure.sql (the snapshot_table SQL fn)
 *   - .github/workflows/db-backup.yml (the restore-test verification block)
 *
 * The hook is failClosed:true — if this module ever fails to import, the
 * Supabase MCP execute_sql tool gets blocked, not allowed through. That is
 * the right semantic for security-critical infrastructure.
 */

// ── Tier-1 allowlist ────────────────────────────────────────────────────────
// Tables with NO upstream replay source. A row deleted or mutated here
// without a snapshot is gone unless we restore from the previous nightly
// R2 dump. Every entry below is documented with WHY it's non-replayable in
// AGENTS.md > Tier-1 allowlist.
export const TIER1_TABLES = new Set([
  // TODO: add non-replayable tables — see docs/DATA_ARCHITECTURE.md and your reference repo for examples
])

// ── Tier-2/3/4 replay/sync/refresh recovery hints ──────────────────────────
// Shown when the snapshot CLI is called for a non-Tier-1 table so the
// user knows the correct recovery path. Also useful in hook deny messages
// so the agent knows where to redirect.
export const REPLAY_HINTS = {
  // Add table-specific replay hints as you wire integrations (see docs/DATA_ARCHITECTURE.md).
  stripe_charges: 'run your payment reconcile cron documented in docs/DATA_ARCHITECTURE.md',
  stripe_subscriptions: 'run your payment reconcile cron documented in docs/DATA_ARCHITECTURE.md',
}

// ── SQL detection ──────────────────────────────────────────────────────────
// Conservative bias: false positives (extra snapshot, unnecessary block) are
// cheap; false negatives (silently destroyed data) are catastrophic.
//
// We catch:
//   - DDL : ALTER TABLE, DROP TABLE, TRUNCATE (multi-table list aware)
//   - DML : UPDATE, DELETE FROM, INSERT INTO, MERGE INTO
//   - Bulk: COPY <table> FROM
//
// We handle:
//   - Quoted identifiers   "locations" → locations
//   - Mixed-quoted schema  "app"."locations" → locations
//   - ANY schema prefix    public.locations / app.locations / locations
//   - Whitespace/comments around the schema separator: public /* note */ . locations
//   - Multi-table lists    TRUNCATE TABLE foo, locations, protected_records
//   - Comments / strings   stripped before regex (incl. dollar-quoted)
//
// We do NOT catch (acceptable false negatives — documented in hook design notes):
//   - SELECT ... FROM app.locations (read-only)
//   - SQL hidden inside a procedural function body that's invoked later via
//     SELECT / CALL (the body is stripped as a dollar-quoted string).
//     Concrete bypass: CREATE FUNCTION sneaky() AS $$ TRUNCATE locations $$
//     LANGUAGE plpgsql;  SELECT sneaky();
//   - Identifiers that contain unquoted special chars (Postgres requires
//     quotes for those, which we strip — so we still catch them)
//
// Why not libpg_query (full Postgres parser) today?
//   The threat model is "agent forgets to snapshot", not "agent deliberately
//   wraps mutation in a function to evade the gate". The wrapped-function
//   bypass requires intentional multi-step setup that a normal LLM agent
//   would not stumble into. Cost of upgrading: +3 MB WASM dep, +50–200 ms
//   cold-start per Supabase MCP call (vs. the current ~5 ms regex pass),
//   plus more surface area to maintain.
//
// Escalate to libpg_query if ANY of these triggers fire:
//   1. .cursor/hook-log.jsonl shows a CREATE FUNCTION / CREATE PROCEDURE
//      whose body contains a Tier-1 mutation that was followed (in a later
//      MCP call) by a SELECT / CALL invocation of that function.
//   2. We start writing migrations that wrap Tier-1 mutations in PL/pgSQL
//      blocks (DO $$ … $$ or CREATE FUNCTION … invoked inline) — at that
//      point auto-detect in CI also has the same gap.
//   3. We add a new threat surface (e.g. partner-supplied SQL templates,
//      direct DB access for non-staff roles) where adversarial-not-just-
//      accidental bypass becomes plausible.
//
// Until then: the forensic log + every-decision audit trail in
// .cursor/hook-log.jsonl is the backstop. Hook architecture supports a
// drop-in swap of preprocessSql + the patterns below without touching the
// snapshot CLI, the migration auto-detect, or the hook itself.

/** SQL lexical helpers keep literal comment markers out of the comment scanner. */
function quotedEnd(sql, start, quote, backslash) {
  for (let i = start + 1; i < sql.length; i++) {
    if (backslash && sql[i] === '\\') {
      i++
      continue
    }
    if (sql[i] !== quote) continue
    if (sql[i + 1] === quote) {
      i++
      continue
    }
    return i + 1
  }
  return sql.length
}

function blockCommentEnd(sql, start) {
  let depth = 1,
    i = start + 2
  while (i < sql.length && depth) {
    if (sql.startsWith('/*', i)) {
      depth++
      i += 2
    } else if (sql.startsWith('*/', i)) {
      depth--
      i += 2
    } else i++
  }
  return i
}

function lineCommentEnd(sql, start) {
  let end = start + 2
  while (end < sql.length && sql[end] !== '\n' && sql[end] !== '\r') end++
  return end
}

/**
 * Mask SQL values and comments before matching mutation keywords. Directive
 * detection retains real line comments but masks quoted identifiers as values.
 * Dollar-quoted procedural bodies remain intentionally outside detection.
 */
function preprocessSql(sql, keepLineComments = false) {
  let out = '',
    i = 0
  while (i < sql.length) {
    const char = sql[i]
    if (char === "'" || char === '"') {
      const escaped = char === "'" && /[eE]/.test(sql[i - 1] ?? '') && (i < 2 || !/[A-Za-z0-9_$]/.test(sql[i - 2]))
      const end = quotedEnd(sql, i, char, escaped)
      out += char === '"' && !keepLineComments ? sql.slice(i + 1, end - 1).replace(/""/g, '"') : "''"
      i = end
    } else if (sql.startsWith('--', i)) {
      const next = lineCommentEnd(sql, i)
      out += keepLineComments ? sql.slice(i, next) : ' '
      i = next
    } else if (sql.startsWith('/*', i)) {
      i = blockCommentEnd(sql, i)
      out += ' '
    } else if (char === '$' && (i === 0 || !/[A-Za-z0-9_$]/.test(sql[i - 1]))) {
      const delimiter = sql.slice(i).match(/^\$(?:[A-Za-z_]\w*)?\$/)?.[0]
      if (!delimiter) {
        out += sql[i++]
        continue
      }
      const end = sql.indexOf(delimiter, i + delimiter.length)
      i = end < 0 ? sql.length : end + delimiter.length
      out += '$$'
    } else out += sql[i++]
  }
  return out
}

// Identifier in a comma-separated table list: optional ANY-schema prefix + table name.
// Used to scan inside the captured TRUNCATE/DROP table-list span.
const ID_WITH_SCHEMA_GLOBAL = /(?:[A-Za-z_]\w*\s*\.\s*)?(\w+)/g

// Single-table mutation keywords. Captures `[schema.]table` as one chunk so
// the same scanList helper can extract the bare table name uniformly.
const SINGLE_TABLE_PATTERN =
  /(?:ALTER\s+TABLE|UPDATE|DELETE\s+FROM|INSERT\s+INTO|MERGE\s+INTO|COPY)\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?([A-Za-z_]\w*(?:\s*\.\s*\w+)?)/gi

// Multi-table keywords. We capture the WHOLE table-list span (everything
// up to the next clause keyword like CASCADE / RESTRICT / RESTART / CONTINUE,
// the next semicolon, or end-of-input) and then scan it for individual names.
const TRUNCATE_LIST_PATTERN =
  /TRUNCATE(?:\s+TABLE)?(?:\s+ONLY)?\s+([\s\S]*?)(?=\s+(?:CASCADE|RESTRICT|RESTART|CONTINUE)\b|;|$)/gi
const DROP_TABLE_LIST_PATTERN = /DROP\s+TABLE(?:\s+IF\s+EXISTS)?\s+([\s\S]*?)(?=\s+(?:CASCADE|RESTRICT)\b|;|$)/gi

/**
 * Returns the set of Tier-1 table names that this SQL would mutate.
 * Empty set means the SQL is either read-only, mutates only Tier-2/3/4
 * tables (replayable), or mutates the snapshot infrastructure itself.
 *
 * @param {string} sql — raw SQL string (may contain multiple statements
 *   separated by semicolons; comments, strings, and quoted identifiers
 *   are normalised before pattern matching)
 * @returns {Set<string>} bare table names (no schema prefix), lowercased
 */
export function detectTier1MutationsInSql(sql) {
  if (typeof sql !== 'string' || sql.length === 0) return new Set()

  const cleaned = preprocessSql(sql)
  const found = new Set()

  function scanTableList(list) {
    if (!list) return
    ID_WITH_SCHEMA_GLOBAL.lastIndex = 0
    let m
    while ((m = ID_WITH_SCHEMA_GLOBAL.exec(list)) !== null) {
      const tableName = m[1].toLowerCase()
      if (TIER1_TABLES.has(tableName)) found.add(tableName)
    }
  }

  // 1. Multi-table TRUNCATE: capture full table-list span, then scan
  TRUNCATE_LIST_PATTERN.lastIndex = 0
  let m
  while ((m = TRUNCATE_LIST_PATTERN.exec(cleaned)) !== null) scanTableList(m[1])

  // 2. Multi-table DROP TABLE: same approach
  DROP_TABLE_LIST_PATTERN.lastIndex = 0
  while ((m = DROP_TABLE_LIST_PATTERN.exec(cleaned)) !== null) scanTableList(m[1])

  // 3. Single-table operations (ALTER / UPDATE / DELETE / INSERT / MERGE / COPY)
  SINGLE_TABLE_PATTERN.lastIndex = 0
  while ((m = SINGLE_TABLE_PATTERN.exec(cleaned)) !== null) scanTableList(m[1])

  return found
}

/**
 * Parse the `-- snapshot-skip: <reason>` override directive from a
 * SQL string. Returns the reason if present, null otherwise.
 *
 * The directive must:
 *   - appear as a `--` line comment (block comments are NOT recognised
 *     to prevent accidental triggering inside slash-star block comments)
 *   - have any leading whitespace before `--`
 *   - cite an issue id matching snapshotSkipReasonIsValid() in the reason
 *     (verified separately by the hook to fail-closed on operator
 *     mistakes)
 *
 * Examples that match:
 *   -- snapshot-skip: PROJ-300 manual snapshot taken via SQL
 *      -- snapshot-skip: PROJ-415 recovery procedure
 *
 * @param {string} sql
 * @returns {string|null} the reason text, or null if no directive present
 */
export function hasSnapshotSkipDirective(sql) {
  if (typeof sql !== 'string') return null
  const m = preprocessSql(sql, true).match(/^[ \t]*--[ \t]*snapshot-skip:[ \t]*(.+?)[ \t]*$/im)
  if (!m) return null
  return m[1]
}

/**
 * Verify the snapshot-skip reason cites one of this project's issue ids
 * (forensic linkage). The installer seeds the accepted prefixes.
 *
 * @param {string} reason
 * @returns {boolean}
 */
export function snapshotSkipReasonIsValid(reason) {
  return typeof reason === 'string' && new RegExp(`\\b(?:CLUB|CHU)-\\d+\\b`, 'i').test(reason)
}
