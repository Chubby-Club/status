#!/usr/bin/env node
/**
 * CLUB-5411: merge the base branch into an open branch across the format adoption
 * (scripts/format-adopt.mjs), ported from the hub's CLUB-5401 script.
 *
 * The adoption reformats every code file in one layout-only commit. A plain merge of the base into
 * an older branch then conflicts on every line the branch and the reformat both touched. This makes
 * that one merge instead:
 *
 *   1. `git merge --no-commit <base>`, as usual;
 *   2. for each code file the branch changed, put it in the base's layout:
 *      - git merged it cleanly: format git's result with the base's config;
 *      - it conflicted: merge it again with all three sides in the base's layout (the branch's
 *        version and the merge base formatted, the base's as is), so only real conflicts remain;
 *   3. commit the merge if nothing is left to resolve, and check the files are Prettier-clean.
 *
 * On a branch that already contains the reformat it only formats the branch's own changed files, in
 * a `style:` commit. It commits locally and never pushes: run your checks, then push.
 *
 * Run it from the branch with a clean tree and Prettier installed. The branch predates this file, so
 * copy the base's version under node_modules (ignored by Git):
 *
 *   git fetch origin && mkdir -p node_modules/.cache
 *   git show origin/main:scripts/prettier-sync-pr.mjs > node_modules/.cache/prettier-sync-pr.mjs
 *   node node_modules/.cache/prettier-sync-pr.mjs [--base origin/main] [--reformat <commit>] [--issue ABC-1]
 *
 * --reformat defaults to the last commit in the base's .git-blame-ignore-revs (format-adopt.mjs
 * --record). Commit messages end with `Closes <issue>`; --issue defaults to the ABC-123 in the branch
 * name. Exit status: 0 done, 1 a check failed, 2 stopped for you to resolve conflicts (listed).
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const POLICY = 'scripts/lib/format-policy.json'

const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 30 }).trimEnd()
const gitTry = (args) => spawnSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 30 })
const isAncestor = (a, b) => gitTry(['merge-base', '--is-ancestor', a, b]).status === 0
const unmergedPaths = () => git(['diff', '--name-only', '--diff-filter=U']).split('\n').filter(Boolean)

function showAt(ref, path) {
  const result = gitTry(['show', `${ref}:${path}`])
  return result.status === 0 ? result.stdout : null
}

export function parseArgs(argv) {
  const opts = { base: 'origin/main', reformat: null, issue: null }
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].startsWith('--') ? argv[i].slice(2) : null
    if (!['base', 'reformat', 'issue'].includes(key)) throw new Error(`unknown option: ${argv[i]}`)
    if (argv[i + 1] == null || argv[i + 1].startsWith('--')) throw new Error(`${argv[i]} needs a value`)
    opts[key] = argv[++i]
  }
  return opts
}

/** The last commit listed in `ref`'s .git-blame-ignore-revs. */
export function recordedReformat(ref) {
  const lines = (showAt(ref, '.git-blame-ignore-revs') ?? '').split(/\r?\n/).map((line) => line.trim())
  const revs = lines.filter((line) => /^[0-9a-f]{40,64}$/.test(line))
  if (!revs.length) throw new Error(`${ref} records no reformat in .git-blame-ignore-revs; pass --reformat <commit>`)
  return revs.at(-1)
}

/** Files the branch changed since `from`, renames split into delete + add. */
function ownChanges(from) {
  return git(['diff', '--no-renames', '--name-status', from, 'HEAD'])
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [status, path] = line.split('\t')
      return { status, path }
    })
}

async function loadPrettier(root) {
  try {
    const entry = createRequire(pathToFileURL(join(root, 'package.json'))).resolve('prettier')
    const loaded = await import(pathToFileURL(entry).href)
    return loaded.default ?? loaded
  } catch {
    return null
  }
}

/**
 * A formatter with `ref`'s config and ignore files. Paths resolve under a temp directory holding
 * those files, so ignore patterns and overrides match the repository-relative path. It returns null
 * for ignored and non-code files.
 */
async function formatterAt(prettier, ref, tmp) {
  const policy = JSON.parse(showAt(ref, POLICY) ?? 'null')
  if (!policy) throw new Error(`${ref} has no ${POLICY}`)
  const config = showAt(ref, '.prettierrc.json')
  if (config == null) throw new Error(`${ref} has no .prettierrc.json; it has not adopted the format policy`)
  const extensions = policy.codeGlob
    .match(/\{([^}]+)\}/)[1]
    .split(',')
    .join('|')
  const code = new RegExp(`\\.(?:${extensions})$`)
  const dir = mkdtempSync(join(tmp, 'config-'))
  writeFileSync(join(dir, '.prettierrc.json'), config)
  const ignorePath = policy.ignoreFiles.map((rel) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), showAt(ref, rel) ?? '')
    return join(dir, rel)
  })
  return async (path, text) => {
    if (!code.test(path)) return null
    const virtual = join(dir, path)
    const info = await prettier.getFileInfo(virtual, { ignorePath })
    if (info.ignored || !info.inferredParser) return null
    const options = await prettier.resolveConfig(virtual, {
      config: join(dir, '.prettierrc.json'),
      editorconfig: false,
    })
    return prettier.format(text, { ...options, filepath: virtual })
  }
}

/** Three-way merge of texts with `git merge-file`; returns { text, conflicts }. */
function mergeTexts(tmp, path, ours, base, theirs) {
  const dir = mkdtempSync(join(tmp, 'merge-'))
  for (const [name, text] of Object.entries({ ours, base, theirs })) writeFileSync(join(dir, name), text)
  const labels = ['-L', `${path} (your branch)`, '-L', `${path} (merge base)`, '-L', `${path} (base)`]
  const result = gitTry(['merge-file', '-p', ...labels, join(dir, 'ours'), join(dir, 'base'), join(dir, 'theirs')])
  // A signal (status null) or an error status means stdout may be partial.
  if (result.error || result.signal || result.status == null || result.status > 127)
    throw new Error(`git merge-file failed on ${path}: ${result.stderr}`)
  return { text: result.stdout, conflicts: result.status }
}

/** Format the branch's own changed code files in a `style:` commit (branches that have the reformat). */
async function tidy(base, issue, format) {
  const written = []
  for (const { status, path } of ownChanges(git(['merge-base', 'HEAD', base]))) {
    if (status === 'D' || !existsSync(path)) continue
    const before = readFileSync(path, 'utf8')
    const after = await format(path, before)
    if (after == null || after === before) continue
    writeFileSync(path, after)
    written.push(path)
  }
  if (!written.length) {
    console.log('Already on the new layout; nothing to do.')
    return 0
  }
  gitTry(['add', '--', ...written])
  const result = gitTry(['commit', '-q', '-m', `style: format this branch's own files with Prettier (Closes ${issue})`])
  if (result.status !== 0) throw new Error(`git commit failed:\n${result.stdout}${result.stderr}`)
  console.log(`Formatted ${written.length} file(s).`)
  return 0
}

/** Format cleanly merged files and re-merge conflicted ones in the new layout; returns the failures. */
async function relayout({ changes, conflicted, format, tmp, head, mergeBase, base }) {
  const failures = []
  for (const { path } of changes) {
    try {
      if (!conflicted.has(path)) {
        if (!existsSync(path)) continue
        const formatted = await format(path, readFileSync(path, 'utf8'))
        if (formatted != null) writeFileSync(path, formatted)
        continue
      }
      const theirs = showAt(base, path)
      if (theirs == null) continue // The base deleted or moved it: leave git's conflict.
      const ours = await format(path, showAt(head, path))
      const ancestor = showAt(mergeBase, path)
      const common = ancestor == null ? '' : await format(path, ancestor)
      if (ours == null || common == null) continue // Prettier ignores it: leave git's conflict.
      const merged = mergeTexts(tmp, path, ours, common, theirs)
      writeFileSync(path, merged.text)
      if (!merged.conflicts) conflicted.delete(path)
    } catch (error) {
      failures.push(`${path}: ${error.message}`)
    }
  }
  return failures
}

async function mergeAcross({ opts, branch, issue, base, format, tmp }) {
  const mergeBase = git(['merge-base', 'HEAD', base])
  const head = git(['rev-parse', 'HEAD'])
  const changes = ownChanges(mergeBase).filter(({ status }) => status !== 'D')
  const message = `Merge ${opts.base} into ${branch} across the Prettier reformat (Closes ${issue})`
  const merge = gitTry(['merge', '--no-ff', '--no-commit', '-m', message, base])
  if (!existsSync(git(['rev-parse', '--git-path', 'MERGE_HEAD'])))
    throw new Error(`git merge failed:\n${merge.stdout}${merge.stderr}`)

  const conflicted = new Set(unmergedPaths())
  const failures = await relayout({ changes, conflicted, format, tmp, head, mergeBase, base })
  if (failures.length)
    console.log(`These files were left as git merged them:\n${failures.map((f) => `  ${f}`).join('\n')}`)
  const resolved = changes.map((change) => change.path).filter((path) => !conflicted.has(path) && existsSync(path))
  if (resolved.length) gitTry(['add', '--', ...resolved])

  const unmerged = unmergedPaths()
  if (unmerged.length) {
    console.log('These files have real conflicts, now shown in the new layout. Resolve them, then `git commit`:')
    for (const path of unmerged) console.log(`  ${path}`)
    return 2
  }
  const commit = gitTry(['commit', '-q', '--no-edit'])
  if (commit.status !== 0)
    throw new Error(`git commit failed (the merge is still in progress):\n${commit.stdout}${commit.stderr}`)
  const unformatted = []
  for (const { path } of changes) {
    if (!existsSync(path)) continue
    const now = readFileSync(path, 'utf8')
    const formatted = await format(path, now).catch(() => null)
    if (formatted != null && formatted !== now) unformatted.push(path)
  }
  if (unformatted.length) {
    console.log(
      `Merged, but these files are not Prettier-formatted; run the format script and check them:\n${unformatted.map((p) => `  ${p}`).join('\n')}`
    )
    return 1
  }
  console.log(
    `Done: merged ${opts.base} into ${branch}; ${changes.length} changed file(s) are in the new layout. Run your checks, then push.`
  )
  return 0
}

export async function main(argv) {
  const opts = parseArgs(argv)
  const root = git(['rev-parse', '--show-toplevel'])
  process.chdir(root)
  const branch = gitTry(['symbolic-ref', '--quiet', '--short', 'HEAD']).stdout.trim()
  if (!branch || ['main', 'master'].includes(branch)) throw new Error('check out your branch first')
  if (git(['status', '--porcelain', '--untracked-files=no'])) throw new Error('commit or stash your changes first')
  if (existsSync(git(['rev-parse', '--git-path', 'MERGE_HEAD']))) throw new Error('finish the merge in progress first')
  const issue = (opts.issue ?? branch.match(/[A-Za-z]+-\d+/)?.[0])?.toUpperCase()
  if (!issue) throw new Error('pass --issue ABC-123 (no issue id in the branch name)')
  const base = git(['rev-parse', '--verify', `${opts.base}^{commit}`])
  const reformat = git(['rev-parse', '--verify', `${opts.reformat ?? recordedReformat(base)}^{commit}`])
  if (!isAncestor(reformat, base)) throw new Error(`${opts.base} does not contain ${reformat}; fetch it first`)
  const prettier = await loadPrettier(root)
  if (!prettier)
    throw new Error(
      'Prettier is not installed; install the dependencies (or `npm install --no-save prettier@<pinned version>`)'
    )
  const tmp = mkdtempSync(join(tmpdir(), 'prettier-sync-'))
  try {
    const format = await formatterAt(prettier, base, tmp)
    if (isAncestor(reformat, 'HEAD')) return await tidy(base, issue, format)
    return await mergeAcross({ opts, branch, issue, base, format, tmp })
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code
    },
    (error) => {
      console.error(`prettier-sync-pr: ${error.message}`)
      process.exitCode = 1
    }
  )
}
