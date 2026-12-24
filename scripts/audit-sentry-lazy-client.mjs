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
 * Opt-in: the check runs only when the repository is lazy, found one of two ways:
 *   - Shim: it has `lib/sentry-lazy.*` or `src/lib/sentry-lazy.*`. That file is
 *     the loader, whether it holds a copied loader or is a thin shim over the
 *     shared `@chubby-club/shell/sentry-lazy` subpath (CLUB-11530). Client
 *     modules may also import the subpath's `captureException` directly.
 *   - Direct (CLUB-11530): no such file, but a module imports `installLazySentry`
 *     from `@chubby-club/shell/sentry-lazy` at runtime (instrumentation-client.ts
 *     passing a `load` that dynamically imports lib/sentry-client, say). Each such
 *     module (tests, e2e, mocks and fixtures aside) is a loader. Its dynamic local
 *     imports of a module that imports the SDK at runtime are the client init;
 *     other modules it lazy-loads are ordinary code. A repository that imports
 *     the subpath but never `installLazySentry` is still lazy, with no loader:
 *     it gets the warning below.
 * A satellite that keeps the eager pattern (`Sentry.init` in
 * `instrumentation-client.ts`) has neither, so this prints a skip line and passes.
 *
 * What it checks, in a lazy repository:
 *   - Client entry modules: every `'use client'` file in the repository (outside
 *     node_modules, build output, tests, `.claude/` and any nested checkout or
 *     worktree, i.e. a subdirectory with its own `.git`), plus
 *     `instrumentation-client.*` and the loaders. The client init a loader imports
 *     dynamically is never an entry, even when it is marked `'use client'`.
 *   - From each, it follows static runtime imports of local modules (relative
 *     paths and the `@/` alias) and flags any reached module that imports
 *     `@sentry/nextjs`, `@sentry/browser` or `@sentry/react` at runtime:
 *     a value import, a side-effect import, a value re-export or `require`.
 *     `import type`, `import { type X }` and `export type` are fine.
 *   - Dynamic imports are not followed: that is what keeps a chunk out of
 *     first-load JS. Only a loader may dynamically import the client init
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
 * double quoted strings end at a line break, which bounds it). A direct loader is
 * found by a static import that binds `installLazySentry` from the subpath (a
 * named import, or a namespace import used as `ns.installLazySentry`); a dynamic
 * import of the subpath is not. A lazy repository whose loaders dynamically
 * import no client init gets a warning, since then none is known.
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
/** The shared loader subpath (CLUB-11530). */
const SHELL_LAZY = '@chubby-club/shell/sentry-lazy'
/** Tests, mocks and fixtures (repository-relative POSIX path) never make a loader. */
const TEST_PATH = /(^|\/)(e2e|tests?|__mocks__|fixtures?)\/|\.(test|spec)\.[cm]?[jt]sx?$/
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

/** The repository's `lib/sentry-lazy` shim or loader file, or null when it has none. */
export function findLazyLoader(root) {
  return resolveFile(join(root, 'lib', 'sentry-lazy')) ?? resolveFile(join(root, 'src', 'lib', 'sentry-lazy'))
}

/**
 * How one module uses `@chubby-club/shell/sentry-lazy`: 'installer' when it imports
 * the subpath at runtime and names `installLazySentry`, 'user' for any other runtime
 * import of it, null when it has none. Pure.
 */
export function shellLazyUse(text) {
  if (!text.includes(SHELL_LAZY)) return null
  const runtime = parseImports(text).some((i) => i.kind === 'static' && !i.typeOnly && i.specifier === SHELL_LAZY)
  if (!runtime) return null
  return importsInstaller(stripComments(text)) ? 'installer' : 'user'
}

const SHELL_LAZY_FROM = String.raw`from\s*['"]@chubby-club/shell/sentry-lazy['"]`

/**
 * True when `installLazySentry` is bound from the subpath: a named import of it
 * (aliased or not), or a namespace import whose `ns.installLazySentry` is used. A
 * local wrapper of the same name, or the name in a string, does not count. Pure.
 */
function importsInstaller(src) {
  const named = new RegExp(String.raw`import\s*\{[^}]*\binstallLazySentry\b[^}]*\}\s*${SHELL_LAZY_FROM}`)
  if (named.test(src)) return true
  const ns = new RegExp(String.raw`import\s*\*\s*as\s+([\w$]+)\s+${SHELL_LAZY_FROM}`).exec(src)
  return Boolean(
    ns && new RegExp(String.raw`(^|[^\w$.])${ns[1].replace(/\$/g, '\\$')}\s*\.\s*installLazySentry\b`).test(src)
  )
}

/**
 * The repository's loaders: `{ lazy, shim, loaders }`. A `lib/sentry-lazy` file wins
 * (the shim); otherwise every non-test module that installs the shared loader
 * directly. `lazy` is also true when modules use the subpath but none installs it.
 */
function findLoaders(absRoot, files, read) {
  const shim = findLazyLoader(absRoot)
  if (shim) return { lazy: true, shim: true, loaders: [shim] }
  let lazy = false
  const loaders = []
  for (const f of files) {
    const use = TEST_PATH.test(toPosix(relative(absRoot, f))) ? null : shellLazyUse(read(f))
    if (use) lazy = true
    if (use === 'installer') loaders.push(f)
  }
  return { lazy, shim: false, loaders }
}

/** True when a module imports the Sentry browser SDK at runtime (the client init does). */
const importsSdk = (text) => parseImports(text).some((i) => i.kind === 'static' && !i.typeOnly && SDK.test(i.specifier))

/**
 * The client init, reached only through a loader's dynamic import. The shim's
 * dynamic local imports all count; a direct loader (usually
 * instrumentation-client.ts) may lazy-load other modules too, so there only a
 * target that imports the SDK at runtime is the client init.
 */
function clientInitOf(absRoot, { shim, loaders }, read) {
  const clientInit = new Set()
  for (const loader of loaders) {
    for (const imp of parseImports(read(loader))) {
      if (imp.kind !== 'dynamic') continue
      const target = resolveLocal(absRoot, loader, imp.specifier)
      if (target && (shim || importsSdk(read(target)))) clientInit.add(target)
    }
  }
  return clientInit
}

function noClientInitWarning(loaderNames, shim) {
  if (loaderNames.length === 0) {
    return `client code imports ${SHELL_LAZY} but no module imports its installLazySentry, so no client init is known; static imports of it are not checked`
  }
  const what = shim ? 'no local module' : 'no local module that imports the Sentry SDK'
  return `${loaderNames.join(', ')} dynamically imports ${what}, so no client init is known; static imports of it are not checked`
}

/**
 * Findings for one repository: `{ lazy, findings }`. `lazy` is false (and findings
 * empty) when there is no loader. Each finding is `{ file, line, message }` with a
 * repository-relative POSIX path.
 */
export function auditSentryLazyClient(root) {
  const absRoot = resolve(root)
  const sources = new Map()
  const read = (f) => {
    if (!sources.has(f)) sources.set(f, readFileSync(f, 'utf8'))
    return sources.get(f)
  }
  const files = walk(absRoot)
  const found = findLoaders(absRoot, files, read)
  if (!found.lazy) return { lazy: false, findings: [] }
  const { loaders } = found

  const rel = (f) => toPosix(relative(absRoot, f))
  const loaderNames = loaders.map(rel)
  const clientInit = clientInitOf(absRoot, found, read)
  const warnings = clientInit.size === 0 ? [noClientInitWarning(loaderNames, found.shim)] : []

  const entries = new Set(loaders)
  for (const name of ['instrumentation-client', join('src', 'instrumentation-client')]) {
    const f = resolveFile(join(absRoot, name))
    if (f) entries.add(f)
  }
  for (const f of files) {
    if (!clientInit.has(f) && isClientModule(read(f))) entries.add(f)
  }

  const findings = []
  const seen = new Map() // file -> chain of files from an entry
  const queue = []
  for (const f of [...entries].sort()) {
    seen.set(f, [f])
    queue.push(f)
  }
  const ctx = {
    absRoot,
    loaders: new Set(loaders),
    loaderText: loaderNames.join(', ') || 'none found',
    clientInit,
    rel,
  }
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
  return { lazy: true, loaders: loaderNames, findings, warnings }
}

/**
 * One runtime import of a file client code reaches: `{ message }` for a finding,
 * `{ follow }` for a local module to walk next, or `{}` when there is nothing to do.
 * Kept apart from the walk so each function stays within the starter's complexity cap.
 */
function classifyImport({ absRoot, loaders, loaderText, clientInit, rel }, file, imp, via) {
  const isSdk = SDK.test(imp.specifier)
  const target = isSdk ? null : resolveLocal(absRoot, file, imp.specifier)
  if (imp.kind === 'dynamic') {
    if (loaders.has(file) || !(isSdk || (target && clientInit.has(target)))) return {}
    return {
      message: `dynamic import of ${imp.specifier} outside the lazy loader ${loaderText}; report through the loader instead`,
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
      message: `static import of the client init ${rel(target)}, which only the lazy loader ${loaderText} may load (dynamically)${via}`,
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
    console.log(
      `audit-sentry-lazy-client: skipped — no lib/sentry-lazy loader and no import of ${SHELL_LAZY} (eager Sentry pattern).`
    )
    return 0
  }
  if (result.findings.length === 0) {
    console.log(
      `audit-sentry-lazy-client: OK — client code reaches the Sentry SDK only through ${result.loaders.join(', ') || 'no loader'}.`
    )
    return 0
  }
  console.error(`audit-sentry-lazy-client: ${result.findings.length} finding(s):`)
  for (const f of result.findings) console.error(`  ${f.file}:${f.line} — ${f.message}`)
  return 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2))
}
