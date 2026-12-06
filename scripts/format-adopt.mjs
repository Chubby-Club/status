#!/usr/bin/env node
/**
 * CLUB-5411: adopt the governance format policy (Prettier) in this repository, once.
 *
 *   node scripts/format-adopt.mjs
 *
 * 1. pins Prettier at the policy's version (scripts/lib/format-policy.json) as an exact dev
 *    dependency, with pnpm when the repository uses it and npm otherwise;
 * 2. records the adoption in package.json ("governance": { "format": "enforced" }): the CI format
 *    check then fails on unformatted code, and the next governance update registers the after-edit
 *    and pre-commit formatting hooks;
 * 3. installs the policy's .prettierrc.json and removes the other root Prettier configs;
 * 4. reformats every code file (node scripts/format-repo.mjs --write).
 *
 * Commit the result as one layout-only change. Once it has merged, record that commit so
 * `git blame` skips it, and commit .git-blame-ignore-revs:
 *
 *   node scripts/format-adopt.mjs --record <merged commit>
 *
 * Open branches move across the reformat with scripts/prettier-sync-pr.mjs.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FORMAT_POLICY_PATH, formatEnforced, pinnedPrettier } from './lib/format-status.mjs'

export const BLAME_IGNORE = '.git-blame-ignore-revs'
const PACK_CONFIG = 'scripts/format/prettierrc.json'
// Root configs Prettier would prefer to, or merge with, .prettierrc.json.
const OTHER_CONFIGS = [
  '.prettierrc',
  '.prettierrc.json5',
  '.prettierrc.yaml',
  '.prettierrc.yml',
  '.prettierrc.toml',
  ...['js', 'cjs', 'mjs', 'ts', 'cts', 'mts'].flatMap((ext) => [`.prettierrc.${ext}`, `prettier.config.${ext}`]),
]

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))

/** The command that adds `prettier@version` as an exact dev dependency: [command, args]. */
export function pinCommand(root, version) {
  const pkg = readJson(join(root, 'package.json'))
  const manager = String(pkg.packageManager ?? '').split('@')[0]
  const spec = `prettier@${version}`
  if (manager === 'pnpm' || existsSync(join(root, 'pnpm-lock.yaml'))) {
    const workspace = existsSync(join(root, 'pnpm-workspace.yaml')) ? ['--workspace-root'] : []
    return ['pnpm', ['add', '--save-dev', '--save-exact', ...workspace, spec]]
  }
  if (manager && manager !== 'npm') throw new Error(`format-adopt supports npm and pnpm, not ${manager}`)
  for (const lock of ['yarn.lock', 'bun.lock', 'bun.lockb'])
    if (existsSync(join(root, lock))) throw new Error(`format-adopt supports npm and pnpm; found ${lock}`)
  return ['npm', ['install', '--save-dev', '--save-exact', spec]]
}

function defaultRun(command, args, root) {
  // npm and pnpm are .cmd wrappers on Windows and need a shell; node itself must not get one, since
  // the shell would split an unquoted path such as C:\Program Files\nodejs\node.exe.
  const shell = process.platform === 'win32' && command !== process.execPath
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', shell })
  return result.status ?? 1
}

/** package.json text in the file's own indentation. */
function writePackage(path, pkg, text) {
  const indent = text.match(/^[ \t]+(?=")/m)?.[0] ?? '  '
  writeFileSync(path, `${JSON.stringify(pkg, null, indent)}\n`)
}

/** Steps 1–4 above. `run(command, args, root)` returns an exit status; tests replace it. */
export function adopt(root, run = defaultRun) {
  if (!existsSync(join(root, FORMAT_POLICY_PATH)) || !existsSync(join(root, PACK_CONFIG)))
    throw new Error(`${FORMAT_POLICY_PATH} is missing; install or update governance first`)
  const packagePath = join(root, 'package.json')
  if (!existsSync(packagePath)) throw new Error('package.json is missing')
  const { prettier: version } = readJson(join(root, FORMAT_POLICY_PATH))

  const [command, args] = pinCommand(root, version)
  if (run(command, args, root) !== 0) throw new Error(`${command} ${args.join(' ')} failed`)
  const text = readFileSync(packagePath, 'utf8')
  const pkg = JSON.parse(text)
  if (pinnedPrettier(pkg) !== version)
    throw new Error(`package.json does not pin prettier ${version} in devDependencies`)
  const removed = OTHER_CONFIGS.filter((rel) => existsSync(join(root, rel)))
  for (const rel of removed) rmSync(join(root, rel))
  if (Object.hasOwn(pkg, 'prettier')) {
    delete pkg.prettier
    removed.push('package.json "prettier"')
  }
  pkg.governance = {
    ...(pkg.governance && typeof pkg.governance === 'object' ? pkg.governance : {}),
    format: 'enforced',
  }
  if (!formatEnforced(pkg)) throw new Error('could not record the adoption in package.json')
  writePackage(packagePath, pkg, text)
  writeFileSync(join(root, '.prettierrc.json'), readFileSync(join(root, PACK_CONFIG)))

  if (run(process.execPath, ['scripts/format-repo.mjs', '--write'], root) !== 0)
    throw new Error('node scripts/format-repo.mjs --write failed; fix the reported files and run it again')
  return { version, removed }
}

/** Add the merged adoption commit to .git-blame-ignore-revs; returns its full id. */
export function record(root, rev) {
  const result = spawnSync('git', ['-C', root, 'rev-parse', '--verify', '--quiet', `${rev}^{commit}`], {
    encoding: 'utf8',
  })
  const sha = result.stdout.trim()
  if (result.status !== 0 || !/^[0-9a-f]{40,64}$/.test(sha)) throw new Error(`not a commit: ${rev}`)
  const path = join(root, BLAME_IGNORE)
  const current = existsSync(path) ? readFileSync(path, 'utf8') : ''
  if (current.split(/\r?\n/).includes(sha)) return sha
  const lead = current && !current.endsWith('\n') ? '\n' : ''
  writeFileSync(path, `${current}${lead}# Prettier format adoption (governance format policy)\n${sha}\n`)
  return sha
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const root = process.cwd()
  const [flag, rev, ...rest] = process.argv.slice(2)
  try {
    if (flag === '--record' && rev && !rest.length) {
      console.log(`Recorded ${record(root, rev)} in ${BLAME_IGNORE}; commit it. GitHub's blame view reads this file;`)
      console.log(`locally: git config blame.ignoreRevsFile ${BLAME_IGNORE}`)
    } else if (flag === undefined) {
      const { version, removed } = adopt(root)
      if (removed.length) console.log(`Removed other Prettier configs: ${removed.join(', ')}`)
      console.log(`Adopted the format policy with Prettier ${version}. Commit everything as one layout-only change.`)
      console.log(`After it merges: node scripts/format-adopt.mjs --record <merged commit>`)
    } else throw new Error('usage: node scripts/format-adopt.mjs [--record <commit>]')
  } catch (error) {
    console.error(`format-adopt: ${error.message}`)
    process.exitCode = 1
  }
}
