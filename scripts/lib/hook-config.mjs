/**
 * Merge the governance database guard into each client's hook configuration
 * while keeping every operator handler and setting. Hooks are guardrails; CI,
 * branch protection and code owners are the enforcement.
 */
const GUARD = 'scripts/agent-hooks'

export const CURSOR_GUARD = { command: `node ${GUARD}/snapshot-guard.mjs`, failClosed: true, timeout: 5 }
export const CODEX_COMMAND = `node "$(git rev-parse --show-toplevel)/${GUARD}/pre-tool-use.mjs"`
export const CLAUDE_COMMAND = `node "$CLAUDE_PROJECT_DIR/${GUARD}/pre-tool-use.mjs"`
export const CLAUDE_MATCHER = 'mcp__.*__(execute_sql|apply_migration)'

// Handlers that earlier installer versions registered.
const RETIRED_CURSOR = ['node .cursor/hooks/governance-freshness-check.mjs', 'node .cursor/hooks/snapshot-guard.mjs']
const RETIRED_CODEX = ['node "$(git rev-parse --show-toplevel)/.codex/hooks/governance.mjs"']

function parseObject(text, file) {
  if (text == null || !text.trim()) return {}
  let value
  try {
    value = JSON.parse(text)
  } catch {
    throw new Error(`${file} is not valid JSON; fix it before installing`)
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${file} must contain a JSON object`)
  if (value.hooks !== undefined && (!value.hooks || typeof value.hooks !== 'object' || Array.isArray(value.hooks)))
    throw new Error(`${file}: "hooks" must be an object`)
  return value
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/** Keep the operator's bytes when nothing changed; otherwise write canonical JSON. */
function output(text, before, after) {
  return text != null && text.trim() && before === JSON.stringify(after) ? text : `${JSON.stringify(after, null, 2)}\n`
}

// CLUB-5411: once a repository adopts the format policy, each client formats the code files an agent edits.
const FORMAT = 'scripts/format-after-edit.mjs'
export const CURSOR_FORMAT = { command: `node ${FORMAT}`, failClosed: false, timeout: 10 }
export const CODEX_FORMAT_COMMAND = `node "$(git rev-parse --show-toplevel)/${FORMAT}"`
export const CLAUDE_FORMAT_COMMAND = `node "$CLAUDE_PROJECT_DIR/${FORMAT}"`
const CODEX_FORMAT = {
  matcher: 'apply_patch|Edit|Write',
  hooks: [{ type: 'command', command: CODEX_FORMAT_COMMAND, timeout: 15 }],
}
const CLAUDE_FORMAT = {
  matcher: 'Edit|MultiEdit|Write',
  hooks: [{ type: 'command', command: CLAUDE_FORMAT_COMMAND, timeout: 15 }],
}

/**
 * Cursor: put `entry` once under `event`, or with `install: false` remove it. Retired governance
 * handlers are removed; a registered entry is left where it is. Returns the number of handlers removed.
 */
function mergeCursorEntry(hooks, event, entry, install, retired) {
  const present = install && (hooks[event] ?? []).filter((item) => same(item, entry)).length === 1
  const remove = new Set([...retired, ...(present ? [] : [entry.command])])
  let removed = 0
  for (const [name, list] of Object.entries(hooks)) {
    if (!Array.isArray(list)) continue // Leave unrecognized operator config untouched.
    const kept = list.filter((item) => !remove.has(item?.command) || (present && same(item, entry)))
    removed += list.length - kept.length
    // Drop an event only when removing governance handlers emptied it.
    if (kept.length || !list.length) hooks[name] = kept
    else delete hooks[name]
  }
  if (install && !present) hooks[event] = [...(hooks[event] ?? []), { ...entry }]
  return removed
}

/**
 * Cursor: flat handler lists per event, `version: 1`. `install: false` only
 * removes governance handlers; `format` registers the after-edit formatter.
 */
export function mergeCursorHooks(text, install = true, format = false) {
  const config = parseObject(text, '.cursor/hooks.json')
  const before = JSON.stringify(config)
  const hooks = config.hooks ?? {}
  const removed =
    mergeCursorEntry(hooks, 'beforeMCPExecution', CURSOR_GUARD, install, RETIRED_CURSOR) +
    mergeCursorEntry(hooks, 'afterFileEdit', CURSOR_FORMAT, install && format, [])
  // A client that is not selected keeps its file untouched unless governance had registered something.
  if (!install && !removed) return text
  return output(text, before, { ...config, version: 1, hooks })
}

/** Codex and Claude Code: put one matcher group under `event`, or remove it. Returns the handlers removed. */
function mergeGroup(hooks, event, group, install, retired) {
  const command = group.hooks[0].command
  const present = install && (hooks[event] ?? []).filter((entry) => same(entry, group)).length === 1
  const remove = new Set([...retired, command])
  let removed = 0
  for (const [name, list] of Object.entries(hooks)) {
    if (!Array.isArray(list)) continue
    const kept = list.filter((entry) => {
      if (present && same(entry, group)) return true
      if (!Array.isArray(entry?.hooks)) return true
      const count = entry.hooks.length
      entry.hooks = entry.hooks.filter((handler) => !remove.has(handler?.command))
      removed += count - entry.hooks.length
      return entry.hooks.length > 0 || count === 0
    })
    if (kept.length || !list.length) hooks[name] = kept
    else delete hooks[name]
  }
  if (install && !present) hooks[event] = [...(hooks[event] ?? []), JSON.parse(JSON.stringify(group))]
  return removed
}

/** `groups`: [event, group, wanted] in order; a group is registered when the client is installed and it is wanted. */
function mergeGroupedHooks(text, file, retired, groups, install) {
  const config = parseObject(text, file)
  const before = JSON.stringify(config)
  const hooks = config.hooks ?? {}
  let removed = 0
  for (const [event, group, wanted] of groups) removed += mergeGroup(hooks, event, group, install && wanted, retired)
  if (!install && !removed) return text
  return output(text, before, { ...config, hooks })
}

export function mergeCodexHooks(text, install = true, format = false) {
  return mergeGroupedHooks(
    text,
    '.codex/hooks.json',
    RETIRED_CODEX,
    [
      ['PreToolUse', { hooks: [{ type: 'command', command: CODEX_COMMAND, timeout: 10 }] }, true],
      ['PostToolUse', CODEX_FORMAT, format],
    ],
    install
  )
}

export function mergeClaudeSettings(text, install = true, format = false) {
  return mergeGroupedHooks(
    text,
    '.claude/settings.json',
    [],
    [
      [
        'PreToolUse',
        { matcher: CLAUDE_MATCHER, hooks: [{ type: 'command', command: CLAUDE_COMMAND, timeout: 10 }] },
        true,
      ],
      ['PostToolUse', CLAUDE_FORMAT, format],
    ],
    install
  )
}

function hasGroupedHandler(config, command, matcher) {
  return (config.hooks?.PreToolUse ?? []).some(
    (group) =>
      (matcher === undefined || group?.matcher === matcher) &&
      group?.hooks?.some((handler) => handler?.type === 'command' && handler.command === command)
  )
}

/** Verification helpers: does the configuration register the governance guard? */
export function hasCursorGuard(text) {
  const config = parseObject(text, '.cursor/hooks.json')
  return (
    config.version === 1 &&
    (config.hooks?.beforeMCPExecution ?? []).some((entry) => entry?.command === CURSOR_GUARD.command)
  )
}
export const hasCodexGuard = (text) => hasGroupedHandler(parseObject(text, '.codex/hooks.json'), CODEX_COMMAND)
export const hasClaudeGuard = (text) =>
  hasGroupedHandler(parseObject(text, '.claude/settings.json'), CLAUDE_COMMAND, CLAUDE_MATCHER)

/** Script paths referenced by Cursor hook commands, for dangling-registration checks. */
export function cursorHookScripts(text) {
  const config = parseObject(text, '.cursor/hooks.json')
  const scripts = []
  for (const list of Object.values(config.hooks ?? {})) {
    if (!Array.isArray(list)) continue
    for (const entry of list) {
      for (const token of String(entry?.command ?? '')
        .trim()
        .split(/\s+/)) {
        const path = token.replace(/^['"]|['"]$/g, '')
        if (path && !path.startsWith('-') && /\.(mjs|cjs|js|py|sh)$/.test(path)) scripts.push(path)
      }
    }
  }
  return scripts
}
