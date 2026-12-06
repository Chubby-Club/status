#!/usr/bin/env node
/**
 * snapshot-guard.mjs — blocks Supabase MCP `execute_sql` / `apply_migration`
 * calls that would mutate Tier-1 (non-replayable) database tables without a
 * recent pre-mutation snapshot.
 *
 * Cursor runs this file directly as a `beforeMCPExecution` hook. Codex and
 * Claude Code reach the same decision through pre-tool-use.mjs. Hooks are
 * guardrails: CI, branch protection and code owners are the enforcement.
 *
 * Decision flow:
 *   1. Read JSON from stdin: { tool_name, tool_input, ... }
 *   2. If the call is not a Supabase mutating tool → ALLOW (out of scope)
 *   3. Parse SQL from tool_input.query
 *   4. Detect Tier-1 mutations using scripts/db-tiers.mjs
 *      → If no Tier-1 mutations → ALLOW + log
 *   5. Look for `-- snapshot-skip: <reason citing a project issue>` directive
 *      → If present + valid → ALLOW (override) + log
 *      → If present but invalid (no issue citation) → DENY + log
 *   6. Look for snapshot tokens in .cursor/.snapshot-tokens.jsonl
 *      → If every Tier-1 table being mutated has a token < 1h old → ALLOW + log
 *      → Else → DENY + log
 *
 * Forensic log: every decision gets one line of policy metadata in
 * .cursor/hook-log.jsonl (never SQL or override prose).
 *
 * Fail-closed: the Cursor registration sets failClosed:true, and a crash or
 * unreadable payload denies the call.
 */

import { Buffer } from 'node:buffer'
import { realpathSync } from 'node:fs'
import { readFile, appendFile, mkdir, stat, rename } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..', '..') // scripts/agent-hooks → repository root
const SNAPSHOT_TOKEN_FILE = resolve(ROOT, '.cursor', '.snapshot-tokens.jsonl')
const HOOK_LOG_FILE = resolve(ROOT, '.cursor', 'hook-log.jsonl')
const HOOK_LOG_OLD_FILE = resolve(ROOT, '.cursor', 'hook-log.jsonl.old')
const TOKEN_TTL_MS = 60 * 60 * 1000

// Rotate hook-log.jsonl into a single .old sidecar once it crosses HOOK_LOG_ROTATE_BYTES.
// crosses 10 MB. Single-rotation is intentional — the file is local-only
// forensic, not shipped anywhere, so retaining the prior rotation is enough
// for "what happened in the last few weeks of MCP calls" without ever
// growing past 20 MB total. Renaming is atomic on POSIX so the next
// appendFile always lands on a fresh file.
const HOOK_LOG_ROTATE_BYTES = 10 * 1024 * 1024

// Tools whose `query` payload may mutate Tier-1 tables. apply_migration
// runs DDL, execute_sql runs DML/DDL — both gated.
const GATED_TOOLS = new Set(['execute_sql', 'apply_migration'])

// The project-owned policy loads only for gated tools, so a broken
// scripts/db-tiers.mjs blocks database writes but never other MCP tools.
let tiers = null

/**
 * Rotate when the active log crosses HOOK_LOG_ROTATE_BYTES.
 * Best-effort — any stat/rename error is swallowed so logging stays advisory.
 * stat() returns ENOENT before the first write; we treat that as "no rotation
 * needed" rather than an error.
 */
async function maybeRotateHookLog() {
  try {
    const st = await stat(HOOK_LOG_FILE)
    if (st.size < HOOK_LOG_ROTATE_BYTES) return
    await rename(HOOK_LOG_FILE, HOOK_LOG_OLD_FILE)
  } catch {
    // ENOENT (first write) or rename race — either is fine, appendFile recreates.
  }
}

async function logDecision(entry) {
  try {
    await mkdir(dirname(HOOK_LOG_FILE), { recursive: true })
    await maybeRotateHookLog()
    // Only policy metadata is retained: SQL, override prose, parser errors and
    // arbitrary tool names can contain credentials or personal data.
    const safe = {
      timestamp: new Date().toISOString(),
      scope: entry.scope,
      decision: entry.decision,
      reason: entry.reason,
    }
    if (entry.toolName !== undefined) safe.toolName = GATED_TOOLS.has(entry.toolName) ? entry.toolName : 'other'
    for (const field of ['tier1Tables', 'missing']) {
      if (Array.isArray(entry[field]) && tiers)
        safe[field] = entry[field].filter((table) => tiers.TIER1_TABLES.has(table))
    }
    const line = JSON.stringify(safe) + '\n'
    await appendFile(HOOK_LOG_FILE, line, 'utf8')
  } catch {
    // Forensic log is advisory — never let a log failure break the hook.
  }
}

// ── Snapshot token check ───────────────────────────────────────────────────
async function readRecentSnapshotTokens() {
  try {
    const raw = await readFile(SNAPSHOT_TOKEN_FILE, 'utf8')
    const now = Date.now()
    const cutoff = now - TOKEN_TTL_MS
    const fresh = new Set()
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      let entry
      try {
        entry = JSON.parse(line)
      } catch {
        continue
      }
      if (!entry?.table || !entry?.timestamp) continue
      const t = Date.parse(entry.timestamp)
      if (Number.isFinite(t) && t >= cutoff && t <= now) {
        fresh.add(String(entry.table).replace(/^[A-Za-z_][A-Za-z0-9_$]*\./, ''))
      }
    }
    return fresh
  } catch (err) {
    if (err.code !== 'ENOENT') {
      // Any other read error: treat as no tokens (fail-closed at the policy
      // layer — the hook will deny, the agent will see why).
      await logDecision({ scope: 'token-read-failure' })
    }
    return new Set()
  }
}

// ── Tool-input parsing ─────────────────────────────────────────────────────
// Cursor docs say tool_input is a "json params string". Accept both shapes
// (already-parsed object or string) so we never fail-closed on a benign
// schema variation.
function extractSqlFromInput(toolInput) {
  if (toolInput == null) return null
  let obj = toolInput
  if (typeof toolInput === 'string') {
    try {
      obj = JSON.parse(toolInput)
    } catch {
      return null
    }
  }
  if (typeof obj !== 'object') return null
  const q = obj.query
  return typeof q === 'string' ? q : null
}

// ── Decision ───────────────────────────────────────────────────────────────
/**
 * Decide one tool call. Returns `{ permission: 'allow' | 'deny', user_message?, agent_message? }`
 * in Cursor's hook format. Tool names may carry an MCP server prefix
 * (`mcp__supabase__execute_sql`); only the final segment is policy-relevant.
 */
export async function decide(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    await logDecision({ scope: 'guard', decision: 'deny', reason: 'bad-json' })
    return {
      permission: 'deny',
      user_message: 'snapshot-guard hook could not read its payload — refusing the call.',
      agent_message: 'Internal hook error reading the hook payload. Retry the call with a valid payload.',
    }
  }

  const toolName = String(payload.tool_name || '')
    .split('__')
    .at(-1)

  // 2. Tool out of scope: allow without inspection.
  if (!GATED_TOOLS.has(toolName)) {
    await logDecision({ scope: 'guard', decision: 'allow', reason: 'tool-not-gated', toolName })
    return { permission: 'allow' }
  }

  try {
    tiers ??= await import('../db-tiers.mjs')
  } catch {
    await logDecision({ scope: 'guard', decision: 'deny', reason: 'policy-unavailable', toolName })
    return {
      permission: 'deny',
      user_message: 'snapshot-guard could not load scripts/db-tiers.mjs — refusing the database call.',
      agent_message:
        'The database snapshot policy (scripts/db-tiers.mjs) is missing or fails to load, so this database write was blocked. Fix or restore that file; other tools are unaffected.',
    }
  }
  const { TIER1_TABLES, detectTier1MutationsInSql, hasSnapshotSkipDirective, snapshotSkipReasonIsValid } = tiers

  const sql = extractSqlFromInput(payload.tool_input)
  if (sql == null) {
    // Gated tool with no query field: allow (the tool will reject for us)
    // but log it.
    await logDecision({ scope: 'guard', decision: 'allow', reason: 'no-query-field', toolName })
    return { permission: 'allow' }
  }

  // 4. Detect Tier-1 mutations
  const tier1Hits = detectTier1MutationsInSql(sql)
  if (tier1Hits.size === 0) {
    await logDecision({ scope: 'guard', decision: 'allow', reason: 'no-tier1-mutation', toolName })
    return { permission: 'allow' }
  }

  const tier1List = [...tier1Hits].sort()

  // 5. Check for emergency override directive
  const skipReason = hasSnapshotSkipDirective(sql)
  if (skipReason !== null) {
    if (snapshotSkipReasonIsValid(skipReason)) {
      await logDecision({ scope: 'guard', decision: 'allow', reason: 'override', toolName, tier1Tables: tier1List })
      return {
        permission: 'allow',
        agent_message: `Snapshot guard: override accepted. Operation logged to .cursor/hook-log.jsonl for audit. Tier-1 tables touched: ${tier1List.join(', ')}.`,
      }
    }
    // Override comment present but does not cite an issue id
    await logDecision({
      scope: 'guard',
      decision: 'deny',
      reason: 'invalid-override',
      toolName,
      tier1Tables: tier1List,
    })
    return {
      permission: 'deny',
      user_message: 'snapshot-guard: -- snapshot-skip directive missing a configured project issue citation.',
      agent_message: [
        'Your -- snapshot-skip directive is missing an issue citation accepted by scripts/db-tiers.mjs, so the guard rejected it.',
        '',
        `Tier-1 tables this SQL would mutate: ${tier1List.join(', ')}`,
        '',
        'Fix one of two ways:',
        `  1. PREFERRED: take a snapshot first via \`npm run snapshot:before -- ${tier1List.join(' ')} --reason "<project-issue-id> <description>"\`, then re-run.`,
        '  2. If you have a recent manual snapshot, change your override to: `-- snapshot-skip: <project-issue-id> <reason>` (must match scripts/db-tiers.mjs).',
        '',
        'Forensic log: .cursor/hook-log.jsonl',
      ].join('\n'),
    }
  }

  // 6. Check for fresh snapshot tokens covering every touched Tier-1 table
  const freshTokens = await readRecentSnapshotTokens()
  const missing = tier1List.filter((t) => !freshTokens.has(t))
  if (missing.length === 0) {
    await logDecision({
      scope: 'guard',
      decision: 'allow',
      reason: 'fresh-snapshot-token',
      toolName,
      tier1Tables: tier1List,
    })
    return {
      permission: 'allow',
      agent_message: `Snapshot guard: recent snapshots found for all touched Tier-1 tables (${tier1List.join(', ')}). Allowed.`,
    }
  }

  // 7. Block — no snapshot, no valid override
  await logDecision({
    scope: 'guard',
    decision: 'deny',
    reason: 'no-snapshot',
    toolName,
    tier1Tables: tier1List,
    missing,
  })
  return {
    permission: 'deny',
    user_message: `snapshot-guard blocked execute_sql touching Tier-1 tables without a recent snapshot: ${missing.join(', ')}`,
    agent_message: [
      'BLOCKED: this SQL mutates Tier-1 (non-replayable) tables that have no recent snapshot.',
      '',
      `Tier-1 tables in the query: ${tier1List.join(', ')}`,
      'Tables MISSING a fresh snapshot (≤1h):',
      missing.map((t) => `  - ${t}`).join('\n'),
      '',
      'Resolution options (pick ONE):',
      '',
      '1. PREFERRED — take a snapshot first, then re-run the SQL:',
      `   npm run snapshot:before -- ${missing.join(' ')} --reason "<project-issue-id> <one-line description>"`,
      '   The script writes a token to .cursor/.snapshot-tokens.jsonl — the hook will allow your next call within 1h.',
      '',
      '2. If you have already snapshotted manually (or this is a recovery procedure), prepend an override comment to your SQL:',
      '   -- snapshot-skip: <project-issue-id> <reason explaining why>',
      '   <your SQL>',
      '   The override is logged to .cursor/hook-log.jsonl for audit.',
      '',
      'Reminder of Tier-1 tables (canonical list: scripts/db-tiers.mjs):',
      `  ${[...TIER1_TABLES].sort().join(', ')}`,
      '',
      'For Tier-2/3/4 tables you would replay/sync/refresh instead — see scripts/db-tiers.mjs REPLAY_HINTS.',
    ].join('\n'),
  }
}

// ── Cursor CLI ─────────────────────────────────────────────────────────────
async function main() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  // Cursor on Windows prefixes the payload with a UTF-8 byte-order mark, which JSON.parse rejects.
  const stdin = Buffer.concat(chunks)
    .toString('utf8')
    .replace(/^\uFEFF/, '')
  let payload = null
  try {
    payload = JSON.parse(stdin)
  } catch {
    // An empty or unparseable payload is denied by decide().
  }
  const { permission, user_message, agent_message } = await decide(payload)
  const out = { permission }
  if (user_message) out.user_message = user_message
  if (agent_message) out.agent_message = agent_message
  process.stdout.write(JSON.stringify(out))
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (process.argv[1] && isMain()) {
  main().catch(async () => {
    // Top-level failure: deny the call. failClosed:true on the Cursor
    // registration also blocks if the script aborts before replying.
    process.stdout.write(
      JSON.stringify({
        permission: 'deny',
        user_message: 'snapshot-guard hook crashed — refusing the MCP call (fail-closed).',
        agent_message:
          'Internal hook error.\n\nThis is fail-closed by design. Inspect scripts/agent-hooks/snapshot-guard.mjs and .cursor/hook-log.jsonl.',
      })
    )
    await logDecision({ scope: 'guard', decision: 'deny', reason: 'crash' })
    process.exitCode = 0 // emit 0 so Cursor uses our JSON deny instead of the exit-2 path
  })
}
