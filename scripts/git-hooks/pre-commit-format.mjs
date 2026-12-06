#!/usr/bin/env node
/**
 * CLUB-5405 — pre-commit: format the staged JS/TS code files with Prettier and stage the result, so
 * every commit matches what CI's `format:check` expects.
 *
 * - A file that needs formatting but also has unstaged changes stops the commit: formatting it would
 *   stage those changes too. Run `npm run format`, or stage the whole file, then commit again.
 * - Merge commits are left alone (main is already formatted; `scripts/prettier-sync-pr.mjs` moves a
 *   branch across the reformat).
 * - It formats only once package.json records the format adoption (scripts/format-adopt.mjs: an exact
 *   `prettier` devDependency and `"governance": { "format": "enforced" }`), and only with that pinned
 *   Prettier, never a copy another dependency happens to install. Before adoption it formats nothing
 *   and says so; `npm run format` formats with the policy's Prettier (CLUB-7580).
 * - When the pinned Prettier is not installed, or on a file Prettier cannot parse, it warns and lets
 *   the commit through; CI still checks the format.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CODE_RE, formatCode, loadPinnedPrettier, notFormattingReason } from '../lib/format-code-file.mjs'

const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 << 20 })
const list = (args) => git(args).split('\0').filter(Boolean)

const root = git(['rev-parse', '--show-toplevel']).trim()
// Git runs hooks from the top of the worktree; pin that so every path below is root-relative.
process.chdir(root)
if (existsSync(git(['rev-parse', '--path-format=absolute', '--git-path', 'MERGE_HEAD']).trim())) process.exit(0)

// `--raw -z` gives ":<old mode> <new mode> <old sha> <new sha> <status>\0<path>\0" per entry. Symlinks
// (mode 120000) are skipped: their blob is the link target, not code.
const raw = list(['diff', '--cached', '--raw', '--no-renames', '--no-relative', '--diff-filter=ACM', '-z'])
const staged = []
for (let i = 0; i + 1 < raw.length; i += 2) {
  const newMode = raw[i].split(' ')[1]
  if (newMode !== '120000' && CODE_RE.test(raw[i + 1])) staged.push(raw[i + 1])
}
if (staged.length === 0) process.exit(0)

const loaded = await loadPinnedPrettier(root)
if (!loaded.prettier) {
  // Before adoption this is expected, not a warning.
  ;(loaded.notAdopted ? console.log : console.warn)(`[pre-commit] ${notFormattingReason(loaded)}`)
  process.exit(0)
}
const { prettier } = loaded

const unstaged = new Set(list(['diff', '--name-only', '--no-relative', '-z']))
const formatted = []
const mixed = []
for (const path of staged) {
  const text = git(['show', `:${path}`])
  let out
  try {
    out = await formatCode(prettier, root, path, text)
  } catch (err) {
    console.warn(`[pre-commit] Prettier could not format ${path}: ${String(err?.message ?? err).split('\n')[0]}`)
    continue
  }
  if (out == null || out === text) continue
  if (!existsSync(join(root, path))) {
    console.warn(`[pre-commit] ${path} is staged but deleted from the working tree; not formatted`)
    continue
  }
  if (unstaged.has(path)) {
    mixed.push(path)
    continue
  }
  writeFileSync(join(root, path), out)
  formatted.push(path)
}

if (mixed.length) {
  console.error(
    '[pre-commit] These files need Prettier formatting but also have unstaged changes:\n' +
      mixed.map((p) => `  ${p}`).join('\n') +
      '\nRun `npm run format` (or stage the whole file), then commit again.'
  )
  process.exit(1)
}
if (formatted.length) {
  git(['add', '--', ...formatted])
  console.log(`[pre-commit] Formatted with Prettier: ${formatted.join(', ')}`)
}
