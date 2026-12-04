#!/usr/bin/env node
/**
 * readme-sync.mjs — the governance pack's README generator (CLUB-6424).
 *
 * A repository README is hand-written prose plus GENERATED blocks, each fenced by
 *
 *   <!-- readme-sync:start <name> -->
 *   ...generated...
 *   <!-- readme-sync:end <name> -->
 *
 * The README chooses its blocks by carrying their markers; this script rebuilds
 * only those, each from the repository's own files (never a database, a network
 * call or a hand-kept list):
 *
 *   stack     package.json: framework and language majors, engines.node, the
 *             platform services it depends on, the @chubby-club packages it uses
 *   routes    Next.js App Router pages and route handlers (app/ or src/app/), or
 *             Astro pages and endpoints (src/pages/), with handler methods
 *   env       .env.example: every variable name, grouped by its section header or
 *             by the comment that explains it (values never reach the output)
 *   platform  how the hub knows this repository: satellite.config.json for a
 *             satellite, or lib/zone.ts plus its row in lib/hub-topology.json for
 *             a hub-service zone
 *   docs      top-level docs/*.md pages and their titles
 *
 * Only majors are shown, so routine dependency bumps never make the README stale.
 * The governance-readme workflow runs `--check` on every PR: it reports and passes
 * while README.md has no markers, and fails with the fix command once it has them
 * and they no longer match the sources.
 *
 * Usage
 *   node scripts/readme-sync.mjs                 rewrite README.md in place
 *   node scripts/readme-sync.mjs --check         exit 1 if README.md is stale
 *   node scripts/readme-sync.mjs --root <dir>    run against another checkout
 *
 * Shipped by the governance pack and owned by the installer: change it in the
 * hub's governance/shared/scripts/readme-sync.mjs, not in a consumer repository.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const README_PATH = 'README.md'
export const FIX_COMMAND = 'node scripts/readme-sync.mjs'

/** Folded into a <details> element above this many rows so long inventories stay skimmable. */
export const COLLAPSE_AFTER = 25

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']
const ENV_FILES = ['.env.example', '.env.local.example', '.env.sample']

/** Framework and language rows: dependency name → label (major version appended). */
const FRAMEWORKS = [
  ['next', 'Next.js'],
  ['astro', 'Astro'],
  ['vite', 'Vite'],
  ['react', 'React'],
  ['typescript', 'TypeScript'],
  ['tailwindcss', 'Tailwind CSS'],
]

/** Platform services, detected from the dependency that integrates each one. */
const SERVICES = [
  [['@supabase/supabase-js', '@supabase/ssr'], 'Supabase'],
  [['inngest'], 'Inngest'],
  [['@upstash/redis', '@upstash/ratelimit'], 'Upstash Redis'],
  [['stripe', '@stripe/stripe-js'], 'Stripe'],
  [['@sentry/nextjs', '@sentry/astro', '@sentry/node', '@sentry/react'], 'Sentry'],
  [['posthog-js', 'posthog-node'], 'PostHog'],
  [['twilio'], 'Twilio'],
  [['resend'], 'Resend'],
  [['@anthropic-ai/sdk'], 'Anthropic'],
  [['@vercel/blob'], 'Vercel Blob'],
  [['@vercel/analytics', '@vercel/speed-insights'], 'Vercel Analytics'],
]

const TEST_TOOLS = [
  [['vitest'], 'Vitest'],
  [['@playwright/test'], 'Playwright'],
  [['@testing-library/react'], 'Testing Library'],
]

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** Code-point order, so CI and every laptop agree whatever the locale. */
export const byString = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/** Major version from a semver range such as `^16.4.0`, `22.x` or `>=22`. */
export function majorOf(range) {
  const match = String(range ?? '').match(/(\d+)/)
  return match ? match[1] : null
}

/** A markdown table cell: one line, pipes escaped. */
export const cell = (s) =>
  String(s ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\s+/g, ' ')
    .trim()

/** A repository-relative link target: each segment percent-encoded, so `(group)` and `[id]` survive. */
export const linkPath = (rel) =>
  rel
    .split('/')
    .map((seg) => encodeURIComponent(seg).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join('/')

export const fileLink = (rel) => `[\`${rel}\`](${linkPath(rel)})`

/** Block names the README carries, in document order. */
export function blockNames(text) {
  return [...text.matchAll(/<!-- readme-sync:start ([\w-]+) -->/g)].map((m) => m[1])
}

/** Replace each named block's body; throws when a start marker has no end marker. */
export function applyBlocks(text, blocks) {
  let out = text
  for (const [name, body] of Object.entries(blocks)) {
    const re = new RegExp(`(<!-- readme-sync:start ${name} -->)[\\s\\S]*?(<!-- readme-sync:end ${name} -->)`)
    if (!re.test(out)) throw new Error(`README.md is missing the end marker for the "${name}" block`)
    out = out.replace(re, (_, open, close) => `${open}\n${body.trim()}\n${close}`)
  }
  return out
}

/** Wrap a long table in <details> so the README stays readable. */
export function collapsible(summary, table, rows) {
  if (rows <= COLLAPSE_AFTER) return table
  return `<details>\n<summary>${summary}</summary>\n\n${table}\n\n</details>`
}

/**
 * The first sentence of a comment, without internal ticket references, at most
 * 160 characters. Empty when nothing readable is left.
 */
export function firstSentence(text) {
  const plain = cell(text)
    .replace(/\(\s*(?:refs?\s+)?CLUB-\d+[^)]*\)/gi, '')
    .replace(/\bCLUB-\d+(?:\s*[/,]\s*CLUB-\d+)*\s*:?\s*/g, '')
    .replace(/\s*[,;/—–-]\s*\)/g, ')')
    .replace(/\(\s*\)/g, '')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    // Only stray space before punctuation that ends a word: `used by .github/x.yml` keeps its space.
    .replace(/\s+([.,;:])(?=\s|$)/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
  // A period inside e.g. / i.e. / etc. / vs. does not end the sentence.
  const masked = plain.replace(/\b(e\.g|i\.e|etc|vs)\./gi, (m) => m.replace(/\./g, '\u0000'))
  const end = masked.search(/[.!?](\s|$)/)
  const sentence = (end === -1 ? plain : plain.slice(0, end + 1)).replace(/:$/, '.')
  if (sentence.length <= 160) return sentence
  return `${sentence.slice(0, 157).replace(/\s+\S*$/, '')}…`
}

/** HTTP methods a route-handler or endpoint module exports. */
export function exportedMethods(source) {
  const found = new Set()
  const direct = /export\s+(?:async\s+)?(?:function\s*\*?|const|let|var)\s+([A-Z]+)\b/g
  for (const m of source.matchAll(direct)) if (METHODS.includes(m[1])) found.add(m[1])
  for (const m of source.matchAll(/export\s+(?:const|let|var)\s*\{([^}]*)\}\s*=|export\s*\{([^}]*)\}/g)) {
    for (const part of (m[1] ?? m[2]).split(',')) {
      const name = part
        .trim()
        .split(/\s+as\s+|\s*:\s*/)
        .pop()
      if (METHODS.includes(name)) found.add(name)
    }
  }
  return METHODS.filter((method) => found.has(method))
}

/**
 * The URL path of an App Router file, or null when the folder never routes:
 * private `_folders`, parallel `@slots` and intercepting `(.)` segments.
 * Route groups `(name)` drop out of the path.
 */
export function appRoutePath(segments) {
  const parts = []
  for (const seg of segments) {
    if (seg.startsWith('_') || seg.startsWith('@') || /^\(\.{1,3}\)/.test(seg)) return null
    if (/^\(.+\)$/.test(seg)) continue
    parts.push(seg)
  }
  return `/${parts.join('/')}`
}

/** The URL path of an Astro page file (segments include the file name without extension). */
export function astroRoutePath(segments) {
  if (segments.some((seg) => seg.startsWith('_'))) return null
  const parts = segments.at(-1) === 'index' ? segments.slice(0, -1) : segments
  return `/${parts.join('/')}`
}

/**
 * Variables in a .env example. Each carries its section (the last `# ── Name ──`
 * header above it) and its group: the variables under one comment, up to the next
 * blank line or comment, share it and its first sentence. A commented-out
 * assignment (`# NAME=`) is an optional variable.
 */
export function parseEnvExample(text) {
  const vars = []
  const seen = new Set()
  let section = ''
  let comment = []
  let group = 0
  let purpose = ''
  let open = false
  const add = (name, optional) => {
    if (comment.length || !open) {
      group += 1
      purpose = firstSentence(comment.join(' ')).replace(/^optional\s*[.:]\s*/i, '')
      comment = []
      open = true
    }
    if (seen.has(name)) return
    seen.add(name)
    vars.push({ name, optional, section, group, purpose })
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) {
      comment = []
      open = false
      continue
    }
    const assignment = line.match(/^(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/)
    if (assignment) {
      add(assignment[1], false)
      continue
    }
    if (!line.startsWith('#')) continue
    const body = line.replace(/^#+\s?/, '')
    const commented = body.match(/^(?:export\s+)?([A-Z][A-Z0-9_]*)=/)
    if (commented) {
      add(commented[1], true)
      continue
    }
    open = false
    if (/^\s*[─━═\-=*#~_]{3,}/.test(body) || /[─━═]{2,}/.test(body)) {
      const title = body.replace(/[─━═]+|[=*#~_]{3,}/g, ' ').replace(/^[\s-]+|[\s-]+$/g, '')
      if (title) section = firstSentence(title).replace(/\.$/, '')
      comment = []
      continue
    }
    comment.push(body)
  }
  return vars
}

// ---------------------------------------------------------------------------
// Sources (read the repository)
// ---------------------------------------------------------------------------

function readJson(root, rel) {
  return JSON.parse(readFileSync(join(root, rel), 'utf8'))
}

/** Files under `dir` (repository-relative, `/`-separated), skipping node_modules and dot-folders. */
function walk(root, dir) {
  const out = []
  const visit = (rel) => {
    for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
      const child = `${rel}/${entry.name}`
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
        visit(child)
      } else if (entry.isFile()) out.push(child)
    }
  }
  if (existsSync(join(root, dir))) visit(dir)
  return out.sort(byString)
}

function packageJson(root) {
  if (!existsSync(join(root, 'package.json'))) throw new Error('package.json not found (needed by the "stack" block)')
  return readJson(root, 'package.json')
}

export function collectStack(root) {
  const pkg = packageJson(root)
  const deps = { ...pkg.devDependencies, ...pkg.dependencies }
  const has = (names) => names.some((name) => name in deps)
  const framework = FRAMEWORKS.filter(([name]) => name in deps).map(([name, label]) => {
    const major = majorOf(deps[name])
    const appRouter = name === 'next' && (existsSync(join(root, 'app')) || existsSync(join(root, 'src/app')))
    return `${label}${major ? ` ${major}` : ''}${appRouter ? ' (App Router)' : ''}`
  })
  const node = majorOf(pkg.engines?.node)
  if (node) framework.push(`Node ${node}`)
  return {
    framework,
    services: SERVICES.filter(([names]) => has(names)).map(([, label]) => label),
    packages: Object.keys(deps)
      .filter((name) => name.startsWith('@chubby-club/'))
      .sort(byString),
    tests: TEST_TOOLS.filter(([names]) => has(names)).map(([, label]) => label),
  }
}

export function collectRoutes(root) {
  const appDir = ['app', 'src/app'].find((dir) => existsSync(join(root, dir)))
  if (appDir) {
    const pages = []
    const handlers = []
    for (const file of walk(root, appDir)) {
      const segments = file.slice(appDir.length + 1).split('/')
      const name = segments.pop()
      const isPage = /^page\.(tsx|ts|jsx|js|mdx|md)$/.test(name)
      const isHandler = /^route\.(ts|tsx|js|mjs)$/.test(name)
      if (!isPage && !isHandler) continue
      const path = appRoutePath(segments)
      if (path === null) continue
      if (isPage) pages.push({ path, file })
      else handlers.push({ path, file, methods: exportedMethods(readFileSync(join(root, file), 'utf8')) })
    }
    return { kind: 'next', pages, handlers }
  }
  if (existsSync(join(root, 'src/pages'))) {
    const pages = []
    const handlers = []
    for (const file of walk(root, 'src/pages')) {
      const match = file.slice('src/pages/'.length).match(/^(.*)\.(astro|md|mdx|html|ts|js)$/)
      if (!match) continue
      const path = astroRoutePath(match[1].split('/'))
      if (path === null) continue
      if (['ts', 'js'].includes(match[2])) {
        handlers.push({ path, file, methods: exportedMethods(readFileSync(join(root, file), 'utf8')) })
      } else pages.push({ path, file })
    }
    return { kind: 'astro', pages, handlers }
  }
  throw new Error('no app/, src/app/ or src/pages/ directory (needed by the "routes" block)')
}

export function collectEnv(root) {
  const file = ENV_FILES.find((name) => existsSync(join(root, name)))
  if (!file) throw new Error(`none of ${ENV_FILES.join(', ')} found (needed by the "env" block)`)
  return { file, vars: parseEnvExample(readFileSync(join(root, file), 'utf8')) }
}

export function collectPlatform(root) {
  if (existsSync(join(root, 'satellite.config.json'))) {
    const config = readJson(root, 'satellite.config.json')
    return { kind: 'satellite', config }
  }
  if (existsSync(join(root, 'lib/zone.ts')) && existsSync(join(root, 'lib/hub-topology.json'))) {
    const zoneSource = readFileSync(join(root, 'lib/zone.ts'), 'utf8')
    const zoneId = zoneSource.match(/export const ZONE_ID = '([^']+)'/)?.[1]
    if (!zoneId) throw new Error('lib/zone.ts has no ZONE_ID (needed by the "platform" block)')
    const topology = readJson(root, 'lib/hub-topology.json')
    const zone = topology.zones?.find((row) => row.id === zoneId) ?? null
    return { kind: 'zone', zoneId, hubOrigin: topology.hubOrigin ?? null, zone }
  }
  throw new Error(
    'neither satellite.config.json nor lib/zone.ts + lib/hub-topology.json found (needed by the "platform" block)'
  )
}

export function collectDocs(root) {
  if (!existsSync(join(root, 'docs'))) throw new Error('no docs/ directory (needed by the "docs" block)')
  return readdirSync(join(root, 'docs'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => {
      const rel = `docs/${entry.name}`
      const heading = readFileSync(join(root, rel), 'utf8').match(/^#\s+(.+)$/m)?.[1]
      return { rel, title: heading ? cell(heading.replace(/[`*_]/g, '')) : entry.name.replace(/\.md$/, '') }
    })
    .sort((a, b) => byString(a.rel, b.rel))
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const list = (items) => items.join(' · ')

export function renderStack(stack) {
  const rows = [['Framework', list(stack.framework)]]
  if (stack.services.length) rows.push(['Platform services', list(stack.services)])
  if (stack.packages.length) rows.push(['Chubby Club packages', list(stack.packages.map((p) => `\`${p}\``))])
  if (stack.tests.length) rows.push(['Tests', list(stack.tests)])
  return ['| | |', '|---|---|', ...rows.map(([k, v]) => `| **${k}** | ${v || '—'} |`)].join('\n')
}

export function renderRoutes(routes) {
  const out = []
  const noun = (n, one, many) => `${n} ${n === 1 ? one : many}`
  const pageNoun = (n) => noun(n, 'page', 'pages')
  const handlerNoun = (n) =>
    routes.kind === 'astro' ? noun(n, 'endpoint', 'endpoints') : noun(n, 'API route', 'API routes')
  const pages = [...routes.pages].sort((a, b) => byString(a.path, b.path) || byString(a.file, b.file))
  const handlers = [...routes.handlers].sort((a, b) => byString(a.path, b.path) || byString(a.file, b.file))
  if (pages.length) {
    const table = [
      '| Path | Source |',
      '|---|---|',
      ...pages.map((p) => `| \`${p.path}\` | ${fileLink(p.file)} |`),
    ].join('\n')
    out.push(`**${pageNoun(pages.length)}**`, '', collapsible(`All ${pageNoun(pages.length)}`, table, pages.length))
  }
  if (handlers.length) {
    const table = [
      '| Path | Methods | Source |',
      '|---|---|---|',
      ...handlers.map((h) => `| \`${h.path}\` | ${h.methods.join(', ') || '—'} | ${fileLink(h.file)} |`),
    ].join('\n')
    if (out.length) out.push('')
    out.push(
      `**${handlerNoun(handlers.length)}**`,
      '',
      collapsible(`All ${handlerNoun(handlers.length)}`, table, handlers.length)
    )
  }
  return out.length ? out.join('\n') : '_No routes._'
}

/**
 * Sectioned files (two or more `# ── Name ──` headers) read best as one row per
 * section; otherwise one row per comment group, explained by its first sentence.
 */
export function renderEnv(env) {
  if (!env.vars.length) return `_\`${env.file}\` declares no variables._`
  const name = (v) => `\`${v.name}\`${v.optional ? ' (optional)' : ''}`
  const rows = new Map()
  const sections = new Set(env.vars.map((v) => v.section).filter(Boolean))
  const bySection = sections.size >= 2
  for (const v of env.vars) {
    const key = bySection ? v.section || 'General' : v.group
    if (!rows.has(key)) rows.set(key, { label: bySection ? key : v.purpose || v.section, vars: [] })
    rows.get(key).vars.push(v)
  }
  const body = [...rows.values()].map((row) =>
    bySection
      ? `| ${cell(row.label)} | ${row.vars.map(name).join(' · ')} |`
      : `| ${row.vars.map(name).join(' · ')} | ${cell(row.label) || '—'} |`
  )
  const table = [bySection ? '| Area | Variables |' : '| Variables | What they are for |', '|---|---|', ...body].join(
    '\n'
  )
  return [
    `${env.vars.length} ${env.vars.length === 1 ? 'variable' : 'variables'}, declared in [\`${env.file}\`](${linkPath(env.file)}). Names only: values come from the secret manager.`,
    '',
    collapsible(`All ${rows.size} groups`, table, rows.size),
  ].join('\n')
}

const host = (url) =>
  String(url)
    .replace(/^https?:\/\//, '')
    .replace(/\/$/, '')
const routeList = (routes) =>
  [...routes]
    .sort((a, b) => byString(a.pathname, b.pathname))
    .map((r) => `\`${[(r.methods ?? []).join('/'), r.pathname].filter(Boolean).join(' ')}\``)
    .join(', ')

function satelliteRows(c) {
  const rows = []
  const identity = c.identity ?? {}
  // Only claim hub access the template capability turns on (a static site such as legal has none).
  const kind = c.capabilities?.hub === true ? 'its own deployment that calls the hub API' : 'its own deployment'
  rows.push(['Kind', `Satellite app (${kind})`])
  if (identity.name) rows.push(['Name', cell(identity.name)])
  if (identity.description) rows.push(['Description', cell(identity.description)])
  if (identity.origin) {
    // A satellite served under another site's path (`basePath`) lives at that path, not the origin.
    const address = `${String(identity.origin).replace(/\/$/, '')}${identity.basePath ?? ''}`
    rows.push(['Address', `[${host(address)}](${address})`])
  }
  if (c.audience) rows.push(['Audience', `\`${c.audience}\``])
  if (c.preset) rows.push(['Template preset', `\`${c.preset}\``])
  const caps = Object.entries(c.capabilities ?? {})
    .filter(([, on]) => on === true)
    .map(([name]) => `\`${name}\``)
  if (caps.length) rows.push(['Template capabilities', caps.join(', ')])
  const nav = (c.navigation ?? []).map((n) => `${cell(n.label)} (\`${n.href}\`)`)
  if (nav.length) rows.push(['Navigation', nav.join(', ')])
  rows.push(['Source', fileLink('satellite.config.json')])
  return rows
}

function zoneRows(platform) {
  const z = platform.zone
  const rows = [
    ['Kind', 'Hub-service zone (served inside the hub domain, behind the hub session)'],
    ['Zone id', `\`${platform.zoneId}\``],
  ]
  if (!z) {
    rows.push(['Hub registry row', `not in \`lib/hub-topology.json\` yet`])
  } else {
    const origin = platform.hubOrigin ? host(platform.hubOrigin) : 'the hub'
    rows.push(['Mounted at', (z.pagePrefixes ?? []).map((p) => `\`${origin}${p}\``).join(', ') || '—'])
    if (z.apiPrefixes?.length) rows.push(['API prefixes', z.apiPrefixes.map((p) => `\`${p}\``).join(', ')])
    if (z.apiRoutes?.length) rows.push(['API routes', routeList(z.apiRoutes)])
    if (z.publicRoutes?.length) rows.push(['Public routes', routeList(z.publicRoutes)])
    if (z.hubOnlyRoutes?.length) rows.push(['Hub-only routes', routeList(z.hubOnlyRoutes)])
    if (z.assetPrefix) rows.push(['Asset prefix', `\`${z.assetPrefix}\``])
    if (z.healthPath) rows.push(['Liveness probe', `\`${z.healthPath}\``])
  }
  rows.push(['Source', `${fileLink('lib/zone.ts')}, ${fileLink('lib/hub-topology.json')}`])
  return rows
}

export function renderPlatform(platform) {
  const rows = platform.kind === 'satellite' ? satelliteRows(platform.config) : zoneRows(platform)
  return ['| | |', '|---|---|', ...rows.map(([k, v]) => `| **${k}** | ${v} |`)].join('\n')
}

export function renderDocs(docs) {
  if (!docs.length) return '_No pages in `docs/`._'
  return ['| Page | Title |', '|---|---|', ...docs.map((d) => `| ${fileLink(d.rel)} | ${d.title} |`)].join('\n')
}

export const BLOCKS = {
  stack: (root) => renderStack(collectStack(root)),
  routes: (root) => renderRoutes(collectRoutes(root)),
  env: (root) => renderEnv(collectEnv(root)),
  platform: (root) => renderPlatform(collectPlatform(root)),
  docs: (root) => renderDocs(collectDocs(root)),
}

/** Render every block the README carries; unknown names are an error. */
export function renderBlocks(root, names) {
  const unknown = names.filter((name) => !(name in BLOCKS))
  if (unknown.length) {
    throw new Error(`unknown readme-sync block(s): ${unknown.join(', ')} (known: ${Object.keys(BLOCKS).join(', ')})`)
  }
  return Object.fromEntries(names.map((name) => [name, BLOCKS[name](root)]))
}

export function syncReadme({ root, check = false }) {
  const path = join(root, README_PATH)
  if (!existsSync(path)) return { names: [], stale: false }
  const current = readFileSync(path, 'utf8')
  const names = [...new Set(blockNames(current))]
  if (!names.length) return { names, stale: false }
  const next = applyBlocks(current, renderBlocks(root, names))
  const stale = next !== current
  if (stale && !check) writeFileSync(path, next)
  return { names, stale }
}

export function main(argv = process.argv.slice(2), cwd = process.cwd()) {
  const check = argv.includes('--check')
  const rootAt = argv.indexOf('--root')
  const root = resolve(cwd, rootAt === -1 ? '.' : (argv[rootAt + 1] ?? '.'))
  let result
  try {
    result = syncReadme({ root, check })
  } catch (err) {
    console.error(`✖ readme-sync: ${err.message}`)
    return 1
  }
  if (!result.names.length) {
    console.log('readme-sync: README.md has no readme-sync blocks; nothing to check.')
    return 0
  }
  if (check && result.stale) {
    console.error(`✖ README.md generated blocks are out of date. Run \`${FIX_COMMAND}\` and commit README.md.`)
    return 1
  }
  console.log(
    result.stale
      ? `✔ README.md regenerated (${result.names.join(', ')}).`
      : `✔ README.md generated blocks are current (${result.names.join(', ')}).`
  )
  return 0
}

function isEntry() {
  if (!process.argv[1]) return false
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
  } catch {
    return false
  }
}

if (isEntry()) process.exit(main())
