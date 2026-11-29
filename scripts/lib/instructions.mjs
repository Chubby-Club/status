/**
 * Shared instructions. AGENTS.md keeps the project's own text and one managed
 * governance block. CLAUDE.md imports AGENTS.md, because Claude Code reads
 * CLAUDE.md instead of AGENTS.md whenever a CLAUDE.md exists.
 */
import { createHash } from 'node:crypto'

export const START = '<!-- governance:begin -->'
export const END = '<!-- governance:end -->'
export const AGENTS_LIMIT = 16384
export const ARCHIVE = 'PROJECT_AGENTS_REFERENCE.md'
export const LEGACY_ARCHIVE = 'docs/PROJECT_AGENTS_REFERENCE.md'
export const ARCHIVE_POINTER =
  '# Project instructions\n\nRead `PROJECT_AGENTS_REFERENCE.md` before editing; it contains the preserved project-specific instructions.\n'

const bytes = (text) => Buffer.byteLength(text)
const sha256 = (text) => createHash('sha256').update(text).digest('hex')

/** Split a document into its text outside the managed block and the block body. */
export function splitManagedBlock(text, file) {
  const a = text.indexOf(START)
  const b = text.indexOf(END)
  if (a < 0 !== b < 0 || a > b || text.indexOf(START, a + 1) !== -1 || text.indexOf(END, b + 1) !== -1)
    throw new Error(`Malformed governance block in ${file}; keep exactly one ${START} … ${END} pair`)
  if (a < 0) return { local: text, block: null }
  return { local: text.slice(0, a) + text.slice(b + END.length), block: text.slice(a + START.length, b).trim() }
}

export const blockDigest = (block) => sha256(block.trim())

/**
 * Render AGENTS.md: the project's text first, then the managed block. When the
 * result would exceed 16 KiB, the project text moves to PROJECT_AGENTS_REFERENCE.md
 * (appended to any earlier archive) and AGENTS.md keeps a pointer to it.
 */
export function renderAgentsMd(core, current, currentArchive) {
  if (bytes(core) > AGENTS_LIMIT) throw new Error('Shared governance block exceeds 16 KiB')
  let { local } = splitManagedBlock(current ?? '', 'AGENTS.md')
  const render = (text) => `${text.trim()}\n\n${START}\n${core.trim()}\n${END}\n`.trimStart()
  let archive = null
  if (bytes(render(local)) > AGENTS_LIMIT) {
    archive = currentArchive ? `${currentArchive}\n\n${local}` : local
    local = ARCHIVE_POINTER
  }
  const agents = render(local)
  if (bytes(agents) > AGENTS_LIMIT) throw new Error('Shared governance and the archive pointer exceed 16 KiB')
  return { agents, archive, block: core.trim() }
}

/** Remove fenced code blocks and code spans, where Claude Code does not expand imports. */
function withoutCode(text) {
  return text.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, '').replace(/`[^`\n]*`/g, '')
}

export function importsAgentsMd(text) {
  return /(?:^|\s)@(?:\.\/)?AGENTS\.md(?=\s|$)/.test(withoutCode(text))
}

/**
 * Render CLAUDE.md. An existing `@AGENTS.md` import is kept as it is; otherwise
 * a managed import block goes at the top so AGENTS.md loads first.
 */
export function renderClaudeMd(current) {
  const block = `${START}\n@AGENTS.md\n${END}\n`
  if (current == null) return block
  const { local, block: existing } = splitManagedBlock(current, 'CLAUDE.md')
  if (existing !== null) {
    const a = current.indexOf(START)
    return current.slice(0, a) + block.trimEnd() + current.slice(current.indexOf(END) + END.length)
  }
  if (importsAgentsMd(local)) return current
  return `${block}\n${current}`
}
