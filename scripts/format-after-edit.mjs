#!/usr/bin/env node
/**
 * CLUB-5405 — after an agent edits a file, format it with Prettier the way `npm run format` would.
 * Claude Code runs it as a PostToolUse hook (`tool_input.file_path`), Cursor as an afterFileEdit
 * hook (`file_path`) and Codex as a PostToolUse hook on apply_patch (`tool_input.command`, the patch:
 * its Add, Update and Move-to paths, relative to the event's `cwd`; CLUB-5411). It formats only JS/TS
 * code files in this repository or its worktrees, with the edited checkout's config, and only with the
 * Prettier that checkout pins at the format adoption (CLUB-7580): before adoption, or with another
 * Prettier installed, it leaves the file alone. It never blocks an edit: any problem exits 0, and CI's
 * format check remains the gate.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CODE_RE, formatCode, loadPinnedPrettier } from './lib/format-code-file.mjs'

const here = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// Worktrees of one repository share a common git dir; Claude Code may run this from the main
// checkout while the edited file sits in a worktree.
const commonDir = (dir) =>
  realpathSync(
    execFileSync('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  )

/** The edited paths in a hook event: Claude Code and Cursor name one file, a Codex patch several. */
function editedFiles(event) {
  const file = event?.tool_input?.file_path ?? event?.file_path
  if (typeof file === 'string') return [file]
  const patch = event?.tool_input?.command
  if (typeof patch !== 'string' || !patch.includes('*** Begin Patch')) return []
  const base = typeof event?.cwd === 'string' ? event.cwd : process.cwd()
  return [...patch.matchAll(/^\*\*\* (?:Add File|Update File|Move to): (.+)$/gm)].map(([, path]) =>
    isAbsolute(path.trim()) ? path.trim() : resolve(base, path.trim())
  )
}

async function formatEdited(file) {
  const path = realpathSync(file)
  const root = execFileSync('git', ['-C', dirname(path), 'rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim()
  if (commonDir(root) !== commonDir(here)) return
  const { prettier } = await loadPinnedPrettier(root)
  if (!prettier) return
  const text = readFileSync(path, 'utf8')
  const out = await formatCode(prettier, root, path, text)
  if (out != null && out !== text) writeFileSync(path, out)
}

try {
  let input = ''
  for await (const chunk of process.stdin) input += chunk
  // Most edits are not code files: decide that before spawning any git process.
  for (const file of editedFiles(JSON.parse(input)).filter((path) => CODE_RE.test(path))) {
    try {
      await formatEdited(file)
    } catch (err) {
      console.error(`[format-after-edit] skipped ${file}: ${String(err?.message ?? err).split('\n')[0]}`)
    }
  }
} catch (err) {
  console.error(`[format-after-edit] skipped: ${String(err?.message ?? err).split('\n')[0]}`)
}
// Let stderr flush rather than exiting mid-write; the hook never blocks an edit.
process.exitCode = 0
