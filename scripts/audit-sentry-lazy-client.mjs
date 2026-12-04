#!/usr/bin/env node
/**
 * audit-sentry-lazy-client.mjs — once a satellite loads the Sentry browser SDK
 * lazily, no client module puts it back in first-load JS (CLUB-4938).
 *
 * Why: the browser SDK is about 83 KB gzip. A lazy satellite installs a loader
 * (`lib/sentry-lazy.ts`) from `instrumentation-client.ts` that queues early
 * reports and dynamically imports the client init (`lib/sentry-client.ts`) on
 * idle, the first interaction or the first error. One static runtime import of
 * the SDK from any client module — or of a local module that imports it, such
 * as the server logger — moves the whole SDK back into first-load JS with no
 * failing test. rules/sentry-integration.md states the rule; this checks it.
 *
 * Opt-in: the check runs only when the repository has the lazy loader
 * (`lib/sentry-lazy.*` or `src/lib/sentry-lazy.*`). A satellite that keeps the
 * eager pattern (`Sentry.init` in `instrumentation-client.ts`) has no loader,
 * so this prints a skip line and passes.
 *
 * What it checks, in a lazy repository:
 *   - Client entry modules: every `'use client'` file in the repository (outside
 *     node_modules, build output, tests, `.claude/` and any nested checkout or
 *     worktree, i.e. a subdirectory with its own `.git`), plus
 *     `instrumentation-client.*` and the loader. The client init the loader imports dynamically is never an
 *     entry, even when it is marked `'use client'`.
 *   - From each, it follows static runtime imports of local modules (relative
 *     paths and the `@/` alias) and flags any reached module that imports
 *     `@sentry/nextjs`, `@sentry/browser` or `@sentry/react` at runtime:
 *     a value import, a side-effect import, a value re-export or `require`.
 *     `import type`, `import { type X }` and `export type` are fine.
 *   - Dynamic imports are not followed: that is what keeps a chunk out of
 *     first-load JS. Only the loader may dynamically import the client init
 *     or the SDK; a dynamic import of either anywhere else in client code is a
 *     finding, as is a static import of the client init from client code.
 *   - Server code is not scanned unless client code imports it: API routes,
 *     server components, `instrumentation.ts`, `sentry.server.config.ts`,
 *     `sentry.edge.config.ts` and `lib/logger.ts` keep their static imports.
 *   - A `'use server'` module (Server Actions: the directive is its first
 *     statement) is a server boundary. Client code that imports one gets
 *     server-reference stubs, never the module's own imports, so the walk does
 *     not enter it: it and what it imports (the server logger, the SDK) stay
 *     server code. A module without the directive is still followed.
 *
 * It reads import statements, not types or the bundler's graph: other path
 * aliases, package re-exports and imports built from strings are not
 * followed. Comment stripping knows strings but not regex literals or JSX
 * text, so a stray quote there can misread the rest of that line (single and
 * double quoted strings end at a line break, which bounds it). A loader with no
 * dynamic local import gets a warning, since then no client init is known.
 * The bundle-size budget and the reviewer cover the rest.
 *
 * Usage: node scripts/audit-sentry-lazy-client.mjs [--root .]
 *
 * Exit codes: 0 — skipped or clean; 1 — findings.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const SDK = /^@sentry\/(nextjs|browser|react)(\/|$)/
const CODE_EXT = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']
const SKIP_DIRS = new Set([
  'node_modules',
  '.next',
  '.git',
  // Agent worktrees live in .claude/worktrees/ and may sit on older branches.
  '.claude',
  '.vercel',
  '.turbo',
  'coverage',
  'dist',
  'build',
  'out',
  '__tests__',
])

const toPosix = (p) => p.split(sep).join('/')

/** Blank out comments, keeping string literals and line breaks (so line numbers hold). Pure. */
export function stripComments(text) {
  let out = ''
  let i = 0
  while (i < text.length) {
    const c = text[i]
    const next = text[i + 1]
    if (c === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++
    } else if (c === '/' && next === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') out += '\n'
        i++
      }
      i += 2
    } else if (c === '"' || c === "'" || c === '`') {
      const quote = c
      out += c
      i++
      // A single or double quoted string ends at a line break, so a stray quote
      // (in a regex literal or JSX text) misreads at most the rest of its line.
      while (i < text.length && text[i] !== quote && (quote === '`' || text[i] !== '\n')) {
        if (text[i] === '\\') {
          out += text[i] + (text[i + 1] ?? '')
          i += 2
          continue
        }
        out += text[i]
        i++
      }
      if (text[i] === quote) {
        out += quote
        i++
      }
    } else {
      out += c
      i++
    }
  }
  return out
}

/** True when the file's first statement is the `'use client'` directive. Pure. */
export function isClientModule(text) {
  return /^\s*(['"])use client\1/.test(stripComments(text))
}

/**
 * True when the file's first statement is the `'use server'` directive: a Server
 * Actions module, whose own imports never reach client JS. Pure.
 */
export function isServerActionsModule(text) {
  return /^\s*(['"])use server\1/.test(stripComments(text))
}

const lineOf = (text, index) => text.slice(0, index).split('\n').length

/** Line of a statement match whose first group is the separator before it (skips leading blank lines). */
const statementLine = (text, m) => {
  const rest = m[0].slice(m[1].length)
  return lineOf(text, m.index + m[1].length + (rest.length - rest.trimStart().length))
}

/** A named clause like `{ type A, type B as C }` with every specifier type-only. Pure. */
function allTypeSpecifiers(clause) {
  const inner = clause.trim().replace(/^\{|\}$/g, '')
  const names = inner
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return names.length > 0 && names.every((s) => /^type\s/.test(s))
}

/**
 * Every import of one module's source: `{ specifier, kind, typeOnly, line }`, where
 * kind is 'static' (import, side-effect import, export-from, require) or 'dynamic'.
 * Comments are ignored; an `import` inside a string is not matched because the
 * patterns need a statement shape around it. Pure.
 */
export function parseImports(text) {
  const src = stripComments(text)
  const found = []
  // The clause stops at an `import` or `export` keyword, so one statement's clause
  // never runs into the next statement's `from`.
  const fromRe =
    /(^|[;\n}])\s*(import|export)\s+(type\s+)?((?:(?!\b(?:import|export)\b)[\w*$\s{},])+?)\s+from\s+(['"])([^'"\n]+)\5/g
  for (const m of src.matchAll(fromRe)) {
    const clause = m[4].trim()
    const typeOnly = Boolean(m[3]) || (clause.startsWith('{') && allTypeSpecifiers(clause))
    found.push({ specifier: m[6], kind: 'static', typeOnly, line: statementLine(src, m) })
  }
  const bareRe = /(^|[;\n}])\s*import\s+(['"])([^'"\n]+)\2/g
  for (const m of src.matchAll(bareRe)) {
    found.push({ specifier: m[3], kind: 'static', typeOnly: false, line: statementLine(src, m) })
  }
  const requireRe = /\brequire\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g
  for (const m of src.matchAll(requireRe)) {
    found.push({ specifier: m[2], kind: 'static', typeOnly: false, line: lineOf(src, m.index) })
  }
  const dynamicRe = /(^|[^\w$.])import\s*\(\s*(['"])([^'"\n]+)\2/g
  for (const m of src.matchAll(dynamicRe)) {
    // `typeof import('…')` is a type position, not a load.
    if (/\btypeof\s*$/.test(src.slice(0, m.index + m[1].length))) continue
    found.push({ specifier: m[3], kind: 'dynamic', typeOnly: false, line: lineOf(src, m.index + m[1].length) })
  }
  return found.sort((a, b) => a.line - b.line)
}

function resolveFile(base) {
  const candidates = [base, ...CODE_EXT.map((e) => base + e), ...CODE_EXT.map((e) => join(base, `index${e}`))]
  for (const c of candidates) {
    try {
      if (statSync(c).isFile()) return c
    } catch {
      // not this candidate
    }
  }
  return null
}

/** A local import specifier to an absolute file, or null for a package or an unresolved path. */
function resolveLocal(root, fromFile, specifier) {
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    return resolveFile(resolve(dirname(fromFile), specifier))
  }
  if (specifier.startsWith('@/')) {
    const rest = specifier.slice(2)
    return resolveFile(join(root, rest)) ?? resolveFile(join(root, 'src', rest))
  }
  return null
}

/** A subdirectory with its own `.git` (file or folder) is another checkout or worktree. */
const isNestedCheckout = (dir) => existsSync(join(dir, '.git'))

function walk(dir, files = []) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return files
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const sub = join(dir, entry.name)
      if (!SKIP_DIRS.has(entry.name) && !isNestedCheckout(sub)) walk(sub, files)
    } else if (entry.isFile() && CODE_EXT.some((e) => entry.name.endsWith(e)) && !/\.d\.ts$/.test(entry.name)) {
      files.push(join(dir, entry.name))
    }
  }
  return files
}

/** The repository's lazy loader file, or null when it keeps the eager pattern. */
export function findLazyLoader(root) {
  return resolveFile(join(root, 'lib', 'sentry-lazy')) ?? resolveFile(join(root, 'src', 'lib', 'sentry-lazy'))
}

/**
 * Findings for one repository: `{ lazy, findings }`. `lazy` is false (and findings
 * empty) when there is no loader. Each finding is `{ file, line, message }` with a
 * repository-relative POSIX path.
 */
export function auditSentryLazyClient(root) {
  const absRoot = resolve(root)
  const loader = findLazyLoader(absRoot)
  if (!loader) return { lazy: false, findings: [] }

  const rel = (f) => toPosix(relative(absRoot, f))
  const sources = new Map()
  const read = (f) => {
    if (!sources.has(f)) sources.set(f, readFileSync(f, 'utf8'))
    return sources.get(f)
  }

  // The loader's dynamic import targets are the client init: reached only that way.
  const clientInit = new Set()
  for (const imp of parseImports(read(loader))) {
    if (imp.kind !== 'dynamic') continue
    const target = resolveLocal(absRoot, loader, imp.specifier)
    if (target) clientInit.add(target)
  }

  const warnings = []
  if (clientInit.size === 0) {
    warnings.push(
      `${rel(loader)} dynamically imports no local module, so no client init is known; static imports of it are not checked`
    )
  }

  const entries = new Set([loader])
  for (const name of ['instrumentation-client', join('src', 'instrumentation-client')]) {
    const f = resolveFile(join(absRoot, name))
    if (f) entries.add(f)
  }
  for (const f of walk(absRoot)) {
    if (!clientInit.has(f) && isClientModule(read(f))) entries.add(f)
  }

  const findings = []
  const seen = new Map() // file -> chain of files from an entry
  const queue = []
  for (const f of [...entries].sort()) {
    seen.set(f, [f])
    queue.push(f)
  }
  const ctx = { absRoot, loader, clientInit, rel }
  while (queue.length > 0) {
    const file = queue.shift()
    const chain = seen.get(file)
    const via = chain.length > 1 ? ` (client code reaches it: ${chain.map(rel).join(' → ')})` : ''
    for (const imp of parseImports(read(file))) {
      if (imp.typeOnly) continue
      const { message, follow } = classifyImport(ctx, file, imp, via)
      if (message) findings.push({ file: rel(file), line: imp.line, message })
      // A 'use server' module is a server boundary: client code gets stubs, not its imports.
      else if (follow && !seen.has(follow) && !isServerActionsModule(read(follow))) {
        seen.set(follow, [...chain, follow])
        queue.push(follow)
      }
    }
  }
  findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)
  return { lazy: true, loader: rel(loader), findings, warnings }
}

/**
 * One runtime import of a file client code reaches: `{ message }` for a finding,
 * `{ follow }` for a local module to walk next, or `{}` when there is nothing to do.
 * Kept apart from the walk so each function stays within the starter's complexity cap.
 */
function classifyImport({ absRoot, loader, clientInit, rel }, file, imp, via) {
  const isSdk = SDK.test(imp.specifier)
  const target = isSdk ? null : resolveLocal(absRoot, file, imp.specifier)
  if (imp.kind === 'dynamic') {
    if (file === loader || !(isSdk || (target && clientInit.has(target)))) return {}
    return {
      message: `dynamic import of ${imp.specifier} outside the lazy loader ${rel(loader)}; report through the loader instead`,
    }
  }
  if (isSdk) {
    return {
      message: `runtime import of ${imp.specifier} puts the Sentry browser SDK back in first-load JS${via}; use the browser reporter, or \`import type\``,
    }
  }
  if (!target) return {}
  if (clientInit.has(target)) {
    return {
      message: `static import of the client init ${rel(target)}, which only the lazy loader may load (dynamically)${via}`,
    }
  }
  return { follow: target }
}

function main(argv) {
  const rootIdx = argv.indexOf('--root')
  const root = rootIdx >= 0 ? argv[rootIdx + 1] : '.'
  if (!root || !existsSync(root)) {
    console.error(`audit-sentry-lazy-client: no such root ${root}`)
    return 1
  }
  const result = auditSentryLazyClient(root)
  for (const w of result.warnings ?? []) console.warn(`audit-sentry-lazy-client: warning — ${w}`)
  if (!result.lazy) {
    console.log('audit-sentry-lazy-client: skipped — no lib/sentry-lazy loader (eager Sentry pattern).')
    return 0
  }
  if (result.findings.length === 0) {
    console.log(`audit-sentry-lazy-client: OK — client code reaches the Sentry SDK only through ${result.loader}.`)
    return 0
  }
  console.error(`audit-sentry-lazy-client: ${result.findings.length} finding(s):`)
  for (const f of result.findings) console.error(`  ${f.file}:${f.line} — ${f.message}`)
  return 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2))
}
