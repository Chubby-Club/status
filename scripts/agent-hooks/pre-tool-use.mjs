#!/usr/bin/env node
// PreToolUse adapter for Codex and Claude Code. Database writes go through the
// snapshot guard; every other tool call passes through. Hooks are guardrails:
// CI, branch protection and code owners remain the enforcement.
import { Buffer } from 'node:buffer'
import process from 'node:process'

const SQL_TOOL = /(?:^|__)(execute_sql|apply_migration)$/
const deny = (reason) => ({
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
})
const output = (value) => process.stdout.write(JSON.stringify(value))

let raw = ''
let event
try {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  // Windows clients may prefix the payload with a UTF-8 byte-order mark, which JSON.parse rejects.
  raw = Buffer.concat(chunks)
    .toString('utf8')
    .replace(/^\uFEFF/, '')
  event = JSON.parse(raw || '{}')
} catch {
  event = null
}

try {
  if (event === null || typeof event !== 'object' || Array.isArray(event)) {
    // Unreadable input: block only if it names a database write tool. Never echo it.
    output(
      /execute_sql|apply_migration/.test(raw)
        ? deny(
            'The hook could not read this database request, so the snapshot policy could not be checked. Retry the call.'
          )
        : {}
    )
  } else if (
    (event.hook_event_name ?? 'PreToolUse') === 'PreToolUse' &&
    typeof event.tool_name === 'string' &&
    SQL_TOOL.test(event.tool_name)
  ) {
    // Database writes are always checked, even when optional event fields are missing.
    // Import lazily so a missing policy module denies the call instead of crashing open.
    const { decide } = await import('./snapshot-guard.mjs')
    const decision = await decide({ tool_name: event.tool_name, tool_input: event.tool_input })
    output(
      decision.permission === 'allow'
        ? {}
        : deny(decision.agent_message || decision.user_message || 'The database snapshot policy denied this SQL.')
    )
  } else {
    output({})
  }
} catch {
  output(
    deny(
      'The database snapshot guard failed, so this database request was blocked. Check scripts/agent-hooks and scripts/db-tiers.mjs.'
    )
  )
}
