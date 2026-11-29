/**
 * Verify a governance installation from committed files: owned files are
 * byte-identical, merged files still contain the managed part, each selected
 * client is wired, and nothing required is ignored by Git. Local edits outside
 * the managed parts (project text in AGENTS.md, other hooks, npm scripts,
 * .gitignore) never fail verification.
 */
import { createHash } from 'node:crypto'
import { accessSync, constants, existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { STATE_PATH, neverDelete, readInstallation } from './install-state.mjs'
import {
  AGENTS_LIMIT,
  ARCHIVE_POINTER,
  ARCHIVE,
  LEGACY_ARCHIVE,
  blockDigest,
  importsAgentsMd,
  splitManagedBlock,
} from './instructions.mjs'
import { cursorHookScripts, hasClaudeGuard, hasCodexGuard, hasCursorGuard } from './hook-config.mjs'
import { dispatcherContents } from './git-hooks-install.mjs'

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

function file(root, rel) {
  const path = resolve(root, rel)
  if (!path.startsWith(resolve(root) + sep)) throw new Error(`Invalid managed path: ${rel}`)
  return path
}
const text = (root, rel) => (existsSync(file(root, rel)) ? readFileSync(file(root, rel), 'utf8') : null)

function linksToAgents(root) {
  try {
    return (
      lstatSync(join(root, 'CLAUDE.md')).isSymbolicLink() &&
      realpathSync(join(root, 'CLAUDE.md')) === realpathSync(join(root, 'AGENTS.md'))
    )
  } catch {
    return false
  }
}

function requireFile(root, rel) {
  if (!existsSync(file(root, rel))) throw new Error(`Missing ${rel}`)
}

function checkInstructions(root, state) {
  const agents = text(root, 'AGENTS.md')
  if (agents === null) throw new Error('Missing AGENTS.md')
  if (Buffer.byteLength(agents) > AGENTS_LIMIT) throw new Error('AGENTS.md exceeds 16 KiB')
  const { local, block } = splitManagedBlock(agents, 'AGENTS.md')
  if (block === null || !block) throw new Error('AGENTS.md is missing the governance block')
  if (state.blocks['AGENTS.md'] && blockDigest(block) !== state.blocks['AGENTS.md'])
    throw new Error(
      'The governance block in AGENTS.md changed since installation; re-run the installer instead of editing it'
    )
  for (const archive of [ARCHIVE, LEGACY_ARCHIVE])
    if (local.includes(`Read \`${archive}\` before editing`)) requireFile(root, archive)
  if (local.trim() === ARCHIVE_POINTER.trim()) requireFile(root, ARCHIVE)
}

function checkClients(root, state) {
  const has = (agent) => state.agents.includes(agent)
  if (has('cursor')) {
    const hooks = text(root, '.cursor/hooks.json')
    if (hooks === null || !hasCursorGuard(hooks))
      throw new Error('.cursor/hooks.json does not register the governance database guard')
    for (const script of cursorHookScripts(hooks))
      if (!existsSync(isAbsolute(script) ? script : join(root, script)))
        throw new Error(`.cursor/hooks.json references a missing script: ${script}`)
  }
  if (has('codex')) {
    const hooks = text(root, '.codex/hooks.json')
    if (hooks === null || !hasCodexGuard(hooks))
      throw new Error('.codex/hooks.json does not register the governance database guard')
  }
  if (has('claude')) {
    const claude = text(root, 'CLAUDE.md')
    if (claude === null || !(importsAgentsMd(claude) || linksToAgents(root)))
      throw new Error('CLAUDE.md does not import AGENTS.md (@AGENTS.md)')
    const settings = text(root, '.claude/settings.json')
    if (settings === null || !hasClaudeGuard(settings))
      throw new Error('.claude/settings.json does not register the governance database guard')
  }
  requireFile(root, 'scripts/db-tiers.mjs')
  const pkg = text(root, 'package.json')
  if (pkg !== null) {
    let preflight
    try {
      preflight = JSON.parse(pkg)?.scripts?.preflight
    } catch {
      throw new Error('package.json is not valid JSON')
    }
    if (typeof preflight !== 'string' || !preflight.trim()) throw new Error('package.json has no "preflight" script')
  }
}

function checkNotIgnored(root, paths) {
  const result = spawnSync('git', ['-C', root, 'check-ignore', '--stdin', '-z'], {
    encoding: 'utf8',
    input: `${paths.join('\0')}\0`,
  })
  if (result.error || ![0, 1].includes(result.status))
    throw new Error('Cannot inspect Git ignore rules for governance files')
  if (result.status === 0) {
    const ignored = result.stdout.split('\0').filter(Boolean)
    throw new Error(
      `Governance files are ignored by Git: ${ignored.join(', ')}; adjust .gitignore so they can be committed`
    )
  }
}

function checkGitHooks(root) {
  const hooks = execFileSync('git', ['-C', root, 'rev-parse', '--path-format=absolute', '--git-path', 'hooks'], {
    encoding: 'utf8',
  }).replace(/\r?\n$/, '')
  for (const name of ['commit-msg', 'pre-push']) {
    const source = join(root, 'scripts/git-hooks', name)
    if (!existsSync(source)) continue
    accessSync(source, constants.X_OK)
    const hook = join(hooks, name)
    accessSync(hook, constants.X_OK)
    if (resolve(hook) !== resolve(source) && !dispatcherContents(name).includes(readFileSync(hook, 'utf8')))
      throw new Error(`Governance Git hook is not active: ${hook}; run node scripts/install-git-hooks.mjs`)
  }
}

/**
 * Throws on the first failed check. `state` lets the installer verify before it
 * writes the installation record; `artifactsOnly` skips local Git hook activation.
 */
export function verifyInstallation(root, { state = readInstallation(root), artifactsOnly = false } = {}) {
  if (!state) throw new Error(`Missing ${STATE_PATH}`)
  const adopted = text(root, 'governance/ADOPTED_VERSION')
  if (adopted === null || adopted.replace(/\r?\n$/, '') !== String(state.version))
    throw new Error('governance/ADOPTED_VERSION differs from the installation record')
  const channels = (text(root, 'governance/SOURCE') ?? '').split(/\r?\n/).filter((line) => line.startsWith('channel='))
  if (channels.length !== 1 || channels[0] !== `channel=${state.channel}`)
    throw new Error('governance/SOURCE channel differs from the installation record')
  for (const [rel, hash] of Object.entries(state.files)) {
    // Schema 1 records hashed merged and project files too; those are not owned.
    if (state.schema === 1 && neverDelete(rel)) continue
    if (!existsSync(file(root, rel))) throw new Error(`Missing managed file: ${rel}`)
    if (sha256(readFileSync(file(root, rel))) !== hash)
      throw new Error(
        `Managed file changed since installation: ${rel}; re-run the installer, or install with --force to replace it`
      )
  }
  checkInstructions(root, state)
  checkClients(root, state)
  // Only the selected clients' merged files must be committable.
  const clientFiles = {
    cursor: ['.cursor/hooks.json'],
    codex: ['.codex/hooks.json'],
    claude: ['CLAUDE.md', '.claude/settings.json'],
  }
  const required = [
    ...Object.keys(state.files).filter((rel) => state.schema === 2 || !neverDelete(rel)),
    'AGENTS.md',
    STATE_PATH,
    ...state.agents.flatMap((agent) => clientFiles[agent]),
  ]
  checkNotIgnored(root, [...new Set(required)])
  if (!artifactsOnly) checkGitHooks(root)
  return `${state.agents.join(', ')} on the ${state.channel} channel, v${state.version}`
}
