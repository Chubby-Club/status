/** Where pack files are installed, shared by the updater's post-install checks. */
import { CHANNELS, parseAgents } from './install-state.mjs'

const agentList = (agents) => parseAgents(Array.isArray(agents) ? agents.join(',') : agents)

/**
 * Skill directories for the selected clients. Claude Code reads only
 * .claude/skills; Codex reads .agents/skills; Cursor reads both, so it needs
 * .agents/skills only when Claude Code is not selected.
 */
export function skillRoots(agents) {
  const selected = new Set(agentList(agents))
  return [
    ...(selected.has('claude') ? ['.claude/skills'] : []),
    ...(selected.has('codex') || (selected.has('cursor') && !selected.has('claude')) ? ['.agents/skills'] : []),
  ]
}

/** Installed paths for one pack destination; rule and agent files exist only for Cursor. */
export function installedPackPaths(dest, agents = ['cursor']) {
  const selected = agentList(agents)
  if (
    typeof dest !== 'string' ||
    !dest ||
    dest.includes('\\') ||
    [...dest].some((char) => char.codePointAt(0) < 32 || char.codePointAt(0) === 127) ||
    dest.split('/').some((part) => !part || part === '.' || part === '..')
  )
    throw new Error('Invalid pack destination')
  if (/^rules\/[^/]+\.md$/.test(dest))
    return selected.includes('cursor') ? [`.cursor/${dest.replace(/\.md$/, '.mdc')}`] : []
  if (/^agents\/[^/]+\.md$/.test(dest)) return selected.includes('cursor') ? [`.cursor/${dest}`] : []
  if (/^skills\/[A-Za-z0-9._-]+\/.+$/.test(dest))
    return skillRoots(selected).map((root) => `${root}/${dest.slice('skills/'.length)}`)
  if (/^stubs\/[^/]+\.md$/.test(dest)) return [`docs/stubs/governance/${dest.slice(6)}`]
  if (dest.startsWith('scripts/')) return [dest]
  if (dest === 'STANDARDS.md') return ['docs/STANDARDS.md']
  if (dest === '.github/CODEOWNERS' || dest === 'AGENTS.md') return [dest]
  throw new Error('Unsupported pack destination')
}

/** Single-path form from earlier releases; consumer tests still import it. */
export function installedPackPath(dest, agent = 'cursor') {
  return installedPackPaths(dest, agent)[0] ?? null
}

export function requiredPackPaths(manifest, agents, channel = 'satellite') {
  if (!CHANNELS.includes(channel)) throw new Error('Invalid pack channel')
  if (
    !Number.isSafeInteger(manifest?.governance_version) ||
    manifest.governance_version < 1 ||
    !Array.isArray(manifest.inputs) ||
    !manifest.inputs.length
  )
    throw new Error('Invalid pack manifest')
  const seen = new Set()
  return manifest.inputs.flatMap((input) => {
    const paths = installedPackPaths(input?.dest, agents)
    if (seen.has(input.dest)) throw new Error('Duplicate pack destination')
    seen.add(input.dest)
    // Only satellites receive the hub contract rule.
    if (channel !== 'satellite' && input.dest === 'rules/hub-contracts.md') return []
    return paths
  })
}
