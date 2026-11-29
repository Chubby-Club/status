#!/usr/bin/env node
/**
 * audit-session-fail-closed.mjs — member writes read the session fail-closed
 * (CLUB-7180, from the CLUB-7156 org audit; the class is CLUB-5230).
 *
 * Why: the member session reader fails OPEN — when the sign-out store can't be
 * read, a session that "sign out everywhere" revoked still reads as valid. That
 * is the right trade for pages and reads, and wrong for writes: an erased,
 * merged or signed-out member's stolen cookie could still change their data
 * during a store outage. Writes use a reader built with
 * `signOutFailMode: 'closed'` (the satellite template's `writeSessions`).
 * The 2026-11 audit found five satellites whose write routes still read through
 * the fail-open reader, mostly one helper deep.
 *
 * What it checks, per repository:
 *   - Readers: each `createSatelliteSessions(…)` instance is fail-closed when
 *     its arguments say `signOutFailMode: 'closed'` or use `STAFF_PRESET`, else
 *     fail-open. A hand-rolled function named like `readRequestSession`,
 *     `getRequestSession`, `readSession` or `readSessionToken` whose body
 *     touches a cookie, token or verifier is fail-open unless its body uses a
 *     fail-closed instance or says `failMode: 'closed'` or
 *     `signOutFailMode: 'closed'` (so a Stripe `getCheckoutSession` is not a
 *     reader). Only code counts (CLUB-7209): a commented-out argument, or any
 *     other `'closed'` string such as `state === 'closed'`, does not.
 *   - A hand-rolled reader that denies on a store outage (it checks the session
 *     in a database and returns no session, or an "unavailable" result its
 *     callers deny, when the store can't be read) carries
 *     `session-read: fail-closed <reason>` in a comment inside its body or on
 *     the line above its declaration. It is then not a fail-open reader, and
 *     neither are its callers. The marker counts only on a function named like
 *     a reader (above), never on a write handler, needs a reason on the same
 *     line, and is ignored inside a string and on a reader that reaches a
 *     fail-open `createSatelliteSessions` instance, directly or through
 *     helpers. The reviewer contract checks the
 *     reason: a store outage must never yield a session.
 *   - Any function that calls a fail-open reader (by name, through any number
 *     of helpers) is fail-open too.
 *   - Write handlers: exported POST, PUT, PATCH and DELETE in any `route.*` under `app/`,
 *     and every exported function of a `'use server'` file. One that reaches a
 *     fail-open reader is a finding.
 *   A deliberate exception (a write that must work while signed out, such as
 *   sign-out itself) carries `session-read: fail-open-ok <reason>` in a comment
 *   inside the handler or on the line above it.
 *
 * It is a name-based scan, not a type checker: same-named functions in two
 * files are merged, and a reader passed around as a value is not followed
 * (`const reader = isWrite ? writeSessions : sessions` is the pattern the
 * template uses, and is not flagged). The reviewer contract covers the rest.
 *
 * Ratchet: `governance/session-fail-closed-baseline.json` holds findings that
 * predate this check. A new finding fails; so does a baseline entry that no
 * longer fires (run `--write-baseline` to shrink it). A repository with no
 * session reader has nothing to check and passes.
 *
 * Usage: node scripts/audit-session-fail-closed.mjs [--root .]
 *        [--baseline governance/session-fail-closed-baseline.json] [--write-baseline]
 *
 * Exit codes: 0 — no new finding; 1 — findings.
 */
import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

// Dot directories (VCS data, build caches, agent worktrees) never hold the app's routes.
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', 'out'])
const CODE_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/
// Test files, `__tests__/` and `e2e/` anywhere, `test/` or `tests/` only at the root
// (so a real `app/api/test/route.ts` is still scanned).
const TEST_RE = /(?:\.test|\.spec)\.[cm]?[jt]sx?$|(?:^|\/)(?:__tests__|e2e)\/|^tests?\//
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const READER_NAME_RE = /^(?:read|get)\w*Session(?:Token)?$/
const READER_BODY_RE = /cookie|token|jwt|jose|verify|signOut|revok/i
const MARKER_RE = /session-read:\s*fail-open-ok\b\s*\S/
// A reason word must follow on the same line: `/* session-read: fail-closed */` and `fail-closed-ok` have none.
const READER_MARKER_RE = /session-read:[ \t]*fail-closed[ \t]+\w/
const COMMENT_OR_STRING_RE =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\[\s\S]|[^`\\])*`/g
const blank = (m) => m.replace(/[^\n]/g, ' ')
// A fail-closed mode in code (CLUB-7209): the option, not any `'closed'` string.
const FAIL_CLOSED_RE = /\b(?:signOutF|f)ailMode\s*:\s*['"]closed['"]/

/** Blank out comments and string literals, same length, so offsets and line numbers hold. */
export function maskJs(src) {
  return src.replace(COMMENT_OR_STRING_RE, blank)
}

/** Blank out string literals only, so a marker counts only inside a comment. */
function maskStrings(src) {
  return src.replace(COMMENT_OR_STRING_RE, (m) => (m.startsWith('/') ? m : blank(m)))
}

/** Blank out comments only, so a commented-out option never counts but a string value still reads. */
export function maskComments(src) {
  return src.replace(COMMENT_OR_STRING_RE, (m) => (m.startsWith('/') ? blank(m) : m))
}

/** Index of the bracket that closes the one at `open` (masked text), or -1. */
function matchBracket(text, open) {
  const pairs = { '(': ')', '{': '}', '[': ']' }
  const close = pairs[text[open]]
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === text[open]) depth++
    else if (text[i] === close && --depth === 0) return i
  }
  return -1
}

/** The body span after a parameter list ending at `paramsClose`: `{…}` or an arrow's expression. */
function bodyAfterParams(text, paramsClose) {
  let angle = 0
  for (let i = paramsClose + 1; i < text.length; i++) {
    const c = text[i]
    if (c === '<') angle++
    else if (c === '>' && text[i - 1] !== '=') angle = Math.max(0, angle - 1)
    else if (c === '{' && angle === 0) {
      // `): { a: string } {` — a return type object; the body is the next brace.
      const end = matchBracket(text, i)
      if (end < 0) return null
      if (/^\s*:\s*$/.test(text.slice(paramsClose + 1, i))) {
        i = end
        continue
      }
      return { start: i, end: end + 1 }
    } else if (c === '{' || c === '(') {
      const end = matchBracket(text, i)
      if (end < 0) return null
      i = end
    } else if (angle === 0 && text.startsWith('=>', i)) {
      let j = i + 2
      while (/\s/.test(text[j] ?? '')) j++
      if (text[j] === '{') {
        const end = matchBracket(text, j)
        return end < 0 ? null : { start: j, end: end + 1 }
      }
      const stop = text.indexOf('\n', j)
      return { start: j, end: stop < 0 ? text.length : stop }
    }
  }
  return null
}

/** Named functions in one file: [{ name, exported, start, bodyStart, bodyEnd }]. */
export function functionsIn(masked) {
  const out = []
  const declRe = /(export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*(\w+)\s*(?:<[^(]*>)?\s*\(/g
  for (const m of masked.matchAll(declRe)) {
    const open = m.index + m[0].length - 1
    const close = matchBracket(masked, open)
    const body = close < 0 ? null : bodyAfterParams(masked, close)
    if (body)
      out.push({ name: m[2], exported: Boolean(m[1]), start: m.index, bodyStart: body.start, bodyEnd: body.end })
  }
  const arrowRe = /(export\s+)?(?:const|let)\s+(\w+)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:<[^(]*>)?\(/g
  for (const m of masked.matchAll(arrowRe)) {
    const open = m.index + m[0].length - 1
    const close = matchBracket(masked, open)
    if (close < 0) continue
    // Only arrow functions: `(…) =>` or `(…): T =>`.
    const after = masked.slice(close + 1, close + 200)
    if (!/^\s*(?::[^=]*)?=>/.test(after)) continue
    const body = bodyAfterParams(masked, close)
    if (body)
      out.push({ name: m[2], exported: Boolean(m[1]), start: m.index, bodyStart: body.start, bodyEnd: body.end })
  }
  return out
}

/** Session-reader instances: name → 'open' | 'closed'. */
export function readerInstances(files) {
  const instances = new Map()
  for (const f of files) {
    for (const m of f.masked.matchAll(/(?:const|let)\s+(\w+)\s*(?::[^=]+)?=\s*createSatelliteSessions\s*\(/g)) {
      const open = m.index + m[0].length - 1
      const close = matchBracket(f.masked, open)
      const end = close < 0 ? undefined : close + 1
      // The option on comment-stripped text (its value is a string); the preset on fully masked code.
      const closed =
        FAIL_CLOSED_RE.test(maskComments(f.src.slice(open, end))) || /\bSTAFF_PRESET\b/.test(f.masked.slice(open, end))
      // A name bound twice (two files) is fail-open if either binding is.
      if (instances.get(m[1]) !== 'open') instances.set(m[1], closed ? 'closed' : 'open')
    }
  }
  return instances
}

function lineAt(text, offset) {
  return text.slice(0, offset).split('\n').length
}

/**
 * Every named function in the files, with its masked and raw bodies, and its body and
 * the line above it with strings blanked (comments kept) for the reader marker.
 */
function collectFunctions(files) {
  const fns = []
  for (const f of files) {
    const commentsKept = maskStrings(f.src)
    const lines = commentsKept.split('\n')
    const { isRoute, isServerActions } = fileKind(f)
    for (const fn of functionsIn(f.masked)) {
      fns.push({
        ...fn,
        file: f.path,
        body: f.masked.slice(fn.bodyStart, fn.bodyEnd),
        rawBody: f.src.slice(fn.bodyStart, fn.bodyEnd),
        codeBody: maskComments(f.src.slice(fn.bodyStart, fn.bodyEnd)),
        commentBody: commentsKept.slice(fn.bodyStart, fn.bodyEnd),
        lineAbove: lines[lineAt(f.masked, fn.start) - 2] ?? '',
        handler: fn.exported && (isServerActions || (isRoute && WRITE_METHODS.has(fn.name))),
      })
    }
  }
  return fns
}

/** A regex matching a call to any of `names`, or null when there are none. */
function callsTo(names) {
  return names.length ? new RegExp(String.raw`(?<![\w.])(${names.join('|')})\s*\(`) : null
}

/** Names of functions that reach a fail-open `createSatelliteSessions` instance, through any helpers. */
function reachesOpenInstance(fns, openCallRe) {
  const reach = new Set(openCallRe ? fns.filter((fn) => openCallRe.test(fn.body)).map((fn) => fn.name) : [])
  for (let changed = true; changed;) {
    changed = false
    const callRe = callsTo([...reach])
    if (!callRe) break
    for (const fn of fns) {
      if (!reach.has(fn.name) && callRe.test(fn.body)) {
        reach.add(fn.name)
        changed = true
      }
    }
  }
  return reach
}

/**
 * A reader declared fail-closed by a `session-read: fail-closed <reason>` comment: named
 * like a reader, not a write handler, and not reaching a fail-open instance the scan can
 * see, directly or through helpers (there the claim is provably false).
 */
function markedFailClosed(fn, reachesOpen) {
  return (
    READER_NAME_RE.test(fn.name) &&
    !fn.handler &&
    !reachesOpen.has(fn.name) &&
    (READER_MARKER_RE.test(fn.commentBody) || READER_MARKER_RE.test(fn.lineAbove))
  )
}

/**
 * Fail-open functions, propagated through callers to a fixpoint: name → why. A reader
 * marked fail-closed is skipped, so the walk stops there; a same-named unmarked twin
 * in another file still counts.
 */
function failOpenFunctions(fns, openCallRe, usesClosed) {
  const failOpen = new Map()
  const reachesOpen = reachesOpenInstance(fns, openCallRe)
  const markedClosed = new Set(fns.filter((fn) => markedFailClosed(fn, reachesOpen)))
  for (const fn of fns) {
    if (markedClosed.has(fn)) continue
    if (openCallRe?.test(fn.body)) failOpen.set(fn.name, `${fn.body.match(openCallRe)[0].replace(/\s+/g, '')}…)`)
    else if (
      READER_NAME_RE.test(fn.name) &&
      READER_BODY_RE.test(fn.rawBody) &&
      !usesClosed(fn) &&
      !failOpen.has(fn.name)
    )
      failOpen.set(fn.name, 'a reader with no fail-closed mode')
  }
  for (let changed = true; changed;) {
    changed = false
    const callRe = callsTo([...failOpen.keys()])
    if (!callRe) break
    for (const fn of fns) {
      const m = !markedClosed.has(fn) && !failOpen.has(fn.name) && fn.body.match(callRe)
      if (m) {
        failOpen.set(fn.name, `${m[1]}() → ${failOpen.get(m[1])}`)
        changed = true
      }
    }
  }
  return failOpen
}

/** Which kind of write surface a file is: { isRoute, isServerActions }. */
function fileKind(f) {
  return {
    isRoute: /(?:^|\/)app\/(?:.*\/)?route\.[cm]?[jt]sx?$/.test(f.path),
    isServerActions: /^\s*['"]use server['"]/.test(f.src.replace(/^(?:\s*\/\/[^\n]*\n|\s*\/\*[\s\S]*?\*\/)*/, '')),
  }
}

/** How a handler reaches a fail-open reader (calls inside its body, not its own name), or null. */
function handlerVia(fn, openCallRe, callRe, failOpen) {
  const direct = openCallRe && fn.body.match(openCallRe)
  if (direct) return `${direct[0].replace(/\s+/g, '')}…)`
  if (!callRe) return null
  // Every call, skipping only the handler's own name (a self-reference before the real read).
  for (const m of fn.body.matchAll(new RegExp(callRe.source, 'g')))
    if (m[1] !== fn.name) return `${m[1]}() → ${failOpen.get(m[1])}`
  return null
}

/**
 * Scans a repository's files ([{ path, src }]) and returns the write handlers
 * that reach a fail-open session reader: [{ id, file, line, via }].
 */
export function findFailOpenWrites(rawFiles) {
  const files = rawFiles.map((f) => ({ ...f, masked: maskJs(f.src) }))
  const instances = readerInstances(files)
  const openInstances = [...instances].filter(([, mode]) => mode === 'open').map(([name]) => name)
  const closedInstances = [...instances].filter(([, mode]) => mode === 'closed').map(([name]) => name)
  const openCallRe = openInstances.length
    ? new RegExp(String.raw`(?<![\w.])(${openInstances.join('|')})\s*\.\s*(read\w*|check)\s*\(`)
    : null
  // Instance names in code only (fn.body is masked); the fail-closed option with strings kept, comments not.
  const usesClosed = (fn) =>
    closedInstances.some((n) => new RegExp(String.raw`(?<![\w.])${n}\b`).test(fn.body)) ||
    FAIL_CLOSED_RE.test(fn.codeBody)

  const fns = collectFunctions(files)
  const failOpen = failOpenFunctions(fns, openCallRe, usesClosed)
  const callRe = callsTo([...failOpen.keys()])

  const findings = []
  for (const f of files) {
    const { isRoute, isServerActions } = fileKind(f)
    if (!isRoute && !isServerActions) continue
    const lines = f.src.split('\n')
    for (const fn of fns.filter((x) => x.file === f.path && x.exported)) {
      if (isRoute && !isServerActions && !WRITE_METHODS.has(fn.name)) continue
      const via = handlerVia(fn, openCallRe, callRe, failOpen)
      if (!via) continue
      const line = lineAt(f.masked, fn.start)
      if (MARKER_RE.test(fn.rawBody) || MARKER_RE.test(lines[line - 2] ?? '')) continue
      findings.push({ id: `${f.path}#${fn.name}`, file: f.path, line, via })
    }
  }
  return findings.sort((a, b) => a.id.localeCompare(b.id))
}

/**
 * Tracked-looking source files under `root`, as [{ path, src }] with `/` paths. Skips
 * dot-folders (`.claude/worktrees/` among them), build output and nested checkouts.
 */
export function readRepoFiles(root) {
  const out = []
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (SKIP_DIRS.has(name) || name.startsWith('.')) continue
      const full = join(dir, name)
      // lstat: a symlinked directory (workspace links) could loop forever.
      const st = lstatSync(full)
      if (st.isSymbolicLink()) continue
      // A subdirectory with its own `.git` (file or folder) is another checkout or worktree.
      if (st.isDirectory()) {
        if (!existsSync(join(full, '.git'))) walk(full)
      } else if (CODE_RE.test(name)) {
        const path = relative(root, full).split(sep).join('/')
        if (!TEST_RE.test(path)) out.push({ path, src: readFileSync(full, 'utf8') })
      }
    }
  }
  walk(root)
  return out
}

export function main(argv = process.argv.slice(2)) {
  const arg = (flag, fallback) => {
    const i = argv.indexOf(flag)
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
  }
  const root = arg('--root', '.')
  const baselinePath = arg('--baseline', join(root, 'governance/session-fail-closed-baseline.json'))
  const findings = findFailOpenWrites(readRepoFiles(root))
  if (argv.includes('--write-baseline')) {
    const body = {
      $comment:
        'Write handlers that read the session fail-open, recorded when this check was installed. Only shrinks: switch the write to the fail-closed reader, then run node scripts/audit-session-fail-closed.mjs --write-baseline.',
      handlers: findings.map((f) => f.id),
    }
    writeFileSync(baselinePath, `${JSON.stringify(body, null, 2)}\n`)
    console.log(`[audit-session-fail-closed] wrote ${findings.length} handler(s) to ${baselinePath}.`)
    return 0
  }
  const baseline = existsSync(baselinePath) ? (JSON.parse(readFileSync(baselinePath, 'utf8')).handlers ?? []) : []
  const known = new Set(baseline)
  const current = new Set(findings.map((f) => f.id))
  const added = findings.filter((f) => !known.has(f.id))
  const fixed = baseline.filter((id) => !current.has(id))
  for (const f of added) {
    console.error(
      `[audit-session-fail-closed] ${f.file}:${f.line} ${f.id.split('#')[1]} writes for a session read fail-open: ${f.via}. Read it with the fail-closed reader (signOutFailMode: 'closed', the template's writeSessions), mark a hand-rolled reader that never yields a session on a store outage with \`// session-read: fail-closed <reason>\`, or mark a deliberate exception with \`// session-read: fail-open-ok <reason>\`.`
    )
  }
  for (const id of fixed) {
    console.error(
      `[audit-session-fail-closed] ${id} is in ${baselinePath} but no longer reads fail-open. Run node scripts/audit-session-fail-closed.mjs --write-baseline.`
    )
  }
  if (added.length || fixed.length) return 1
  console.log(`[audit-session-fail-closed] OK — no new fail-open write (${baseline.length} baselined).`)
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(main())
