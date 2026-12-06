/**
 * governance/INSTALLATION.json: the channel, version, selected agents and the
 * sha256 of every file the installer owns. Merged files (AGENTS.md, CLAUDE.md,
 * package.json, .gitignore, hook configuration) and project-owned files are
 * not hashed; verification checks only the part the installer manages.
 * Digests are written `sha256:<hex>`: a bare 64-hex value after a path named
 * like `sentry` or `credentials` matches gitleaks' default secret rules
 * (CLUB-8157). Records written before that hold bare hex; both forms are read.
 * Shared by the installer and the verification scripts installed in consumers.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const AGENTS = ['claude', 'codex', 'cursor']
export const CHANNELS = ['satellite', 'standalone', 'hub-service']
export const STATE_PATH = 'governance/INSTALLATION.json'

const ALIASES = { both: ['codex', 'cursor'], all: AGENTS }

/**
 * Paths the installer never hashes or deletes: merged files, the instruction
 * archives and project-owned safety configuration that older versions recorded.
 */
const MERGED = new Set([
  'AGENTS.md',
  'CLAUDE.md',
  'PROJECT_AGENTS_REFERENCE.md',
  'docs/PROJECT_AGENTS_REFERENCE.md',
  '.gitignore',
  'package.json',
  'governance/SOURCE',
  'governance/ADOPTED_VERSION',
  '.cursor/hooks.json',
  '.codex/hooks.json',
  '.claude/settings.json',
])
export function neverDelete(rel) {
  return (
    MERGED.has(rel) ||
    /^(config\/project\.yaml|docs\/(DANGER_ZONES|ENVIRONMENT_SECRETS|BUG_TAXONOMY)\.md|scripts\/(db-tiers\.mjs|lib\/public-routes\.allowlist\.json)|lib\/governance\/blast-radius\.mjs|lib\/postmerge\/(danger|partner)-paths\.mjs)$/.test(
      rel
    )
  )
}

/** Parse `cursor,codex`, `both` or `all` into a sorted, de-duplicated list. */
export function parseAgents(value) {
  const names = String(value ?? '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean)
  const agents = new Set()
  for (const name of names) {
    for (const agent of ALIASES[name] ?? [name]) {
      if (!AGENTS.includes(agent))
        throw new Error(`Unknown agent: ${name} (expected ${AGENTS.join(', ')}, both or all)`)
      agents.add(agent)
    }
  }
  if (!agents.size) throw new Error('Select at least one agent')
  return [...agents].sort()
}

const DIGEST_PREFIX = 'sha256:'
const RECORDED_DIGEST = /^(?:sha256:)?[a-f0-9]{64}$/

/** The bare hex of a recorded digest, written with or without the `sha256:` prefix. */
export const bareDigest = (value) => (value.startsWith(DIGEST_PREFIX) ? value.slice(DIGEST_PREFIX.length) : value)

function validFiles(files) {
  return (
    files &&
    typeof files === 'object' &&
    !Array.isArray(files) &&
    Object.values(files).every((hash) => typeof hash === 'string' && RECORDED_DIGEST.test(hash))
  )
}

const mapDigests = (object, map) => Object.fromEntries(Object.entries(object).map(([rel, hash]) => [rel, map(hash)]))

/**
 * Read and normalize the installation record; schema 1 records map `agent` to `agents`, and every digest comes
 * back as bare hex whichever form the record holds.
 */
export function readInstallation(root) {
  const path = join(root, STATE_PATH)
  if (!existsSync(path)) return null
  let state
  try {
    state = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw new Error(`Invalid ${STATE_PATH}`)
  }
  if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error(`Invalid ${STATE_PATH}`)
  if (Object.hasOwn(state, 'projectProfileSha256'))
    throw new Error(
      'This repository uses a reviewed project-specific adoption procedure; generic installation cannot replace project-managed policy'
    )
  let agents
  if (state.schema === 1) {
    if (!['cursor', 'codex', 'both'].includes(state.agent)) throw new Error(`Invalid ${STATE_PATH}: agent`)
    agents = parseAgents(state.agent)
  } else if (state.schema === 2) {
    if (!Array.isArray(state.agents)) throw new Error(`Invalid ${STATE_PATH}: agents`)
    agents = parseAgents(state.agents.join(','))
    if (agents.join(',') !== state.agents.join(','))
      throw new Error(`Invalid ${STATE_PATH}: agents must be sorted and unique`)
  } else throw new Error(`Unsupported ${STATE_PATH} schema: ${state.schema}`)
  if (!CHANNELS.includes(state.channel)) throw new Error(`Invalid ${STATE_PATH}: channel`)
  if (!Number.isSafeInteger(state.version) || state.version < 1) throw new Error(`Invalid ${STATE_PATH}: version`)
  if (!validFiles(state.files)) throw new Error(`Invalid ${STATE_PATH}: files`)
  const blocks = state.schema === 2 ? (state.blocks ?? {}) : {}
  if (!validFiles(blocks)) throw new Error(`Invalid ${STATE_PATH}: blocks`)
  return {
    schema: state.schema,
    channel: state.channel,
    version: state.version,
    agents,
    files: mapDigests(state.files, bareDigest),
    blocks: mapDigests(blocks, bareDigest),
  }
}

/**
 * Updaters installed before schema 2 read `agent` (cursor, codex or both), so
 * the record repeats the Cursor/Codex part of the selection there.
 */
export function legacyAgent(agents) {
  const cursor = agents.includes('cursor')
  const codex = agents.includes('codex')
  return cursor && codex ? 'both' : cursor ? 'cursor' : codex ? 'codex' : undefined
}

/**
 * The record as committed. Digests are written `sha256:<hex>` (CLUB-8157); the schema stays 2 because every
 * reader that can meet this record (the installer, the updater's checks and the verification scripts installed in
 * the same change) accepts both forms.
 */
export function serializeInstallation({ channel, version, agents, files, blocks }) {
  const sorted = (object) =>
    mapDigests(
      Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
      (hash) => `${DIGEST_PREFIX}${bareDigest(hash)}`
    )
  const record = {
    schema: 2,
    channel,
    version,
    agents,
    agent: legacyAgent(agents),
    files: sorted(files),
    blocks: sorted(blocks),
  }
  return `${JSON.stringify(record, null, 2)}\n`
}
