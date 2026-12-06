#!/usr/bin/env node
/**
 * CLUB-5411 — `format` and `format:check` for a repository on the governance pack's format policy
 * (scripts/lib/format-policy.json): Prettier over the policy's code-file glob, with the policy's
 * ignore files. Runs the version package.json pins (the policy's before adoption): the repository's
 * own Prettier when it is that version, or else through npx. A different installed Prettier, such as a
 * copy another dependency brings in, is never used (CLUB-7580). Until the root .prettierrc.json is
 * installed (at adoption), the pack's copy of the config (scripts/format/prettierrc.json) is the config.
 *
 *   node scripts/format-repo.mjs --write   reformat
 *   node scripts/format-repo.mjs --check   fail on unformatted code
 *   node scripts/format-repo.mjs --ci      --check once package.json records the adoption
 *                                          (format-status.mjs); before that, report and exit 0.
 *                                          Needs no installed dependencies.
 *
 * Run from the repository root (npm and pnpm run scripts there).
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { formatEnforced, pinnedPrettier } from './lib/format-status.mjs'

const POLICY = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'lib/format-policy.json'), 'utf8'))
const MODES = new Set(['--write', '--check', '--ci'])
const PACK_CONFIG = 'scripts/format/prettierrc.json'

/** The repository's own Prettier: its CLI entry and version, or null when it is not installed. */
export function localPrettier(root) {
  try {
    const manifest = createRequire(pathToFileURL(join(root, 'package.json'))).resolve('prettier/package.json')
    const { bin, version } = JSON.parse(readFileSync(manifest, 'utf8'))
    const entry = typeof bin === 'string' ? bin : bin?.prettier
    return entry ? { bin: join(dirname(manifest), entry), version } : null
  } catch {
    return null
  }
}

/** The repository's own Prettier CLI entry, or null when it is not installed. */
export function localPrettierBin(root) {
  return localPrettier(root)?.bin ?? null
}

/** The Prettier arguments for `mode` (--write or --check) under the policy, in `root`. */
export function prettierArgs(mode, root) {
  const packConfig = !existsSync(join(root, '.prettierrc.json')) && existsSync(join(root, PACK_CONFIG))
  return [
    mode,
    ...(packConfig ? ['--config', PACK_CONFIG] : []),
    '--log-level',
    'warn',
    '--no-error-on-unmatched-pattern',
    ...POLICY.ignoreFiles.flatMap((file) => ['--ignore-path', file]),
    POLICY.codeGlob,
  ]
}

/** Run the policy's Prettier in `root`; returns the process exit code. */
export function runFormat(root, mode) {
  if (!MODES.has(mode)) throw new Error(`format-repo: expected one of ${[...MODES].join(', ')}`)
  const packageJson = existsSync(join(root, 'package.json'))
    ? JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    : {}
  const enforced = formatEnforced(packageJson)
  const version = (enforced && pinnedPrettier(packageJson)) || POLICY.prettier
  const local = localPrettier(root)
  const bin = local?.version === version ? local.bin : null
  // Locally, an adopted repository formats with its installed pin; CI needs no installed dependencies.
  if (enforced && !bin && mode !== '--ci') {
    const found = local ? `prettier ${local.version} is installed` : 'it is not installed'
    console.error(`format-repo: package.json pins prettier ${version} but ${found}; install the dependencies first`)
    return 1
  }
  const args = prettierArgs(mode === '--write' ? '--write' : '--check', root)
  const [command, commandArgs] = bin
    ? [process.execPath, [bin, ...args]]
    : ['npx', ['--yes', `prettier@${version}`, ...args]]
  const result = spawnSync(command, commandArgs, { cwd: root, stdio: 'inherit' })
  const status = result.status ?? 1
  if (mode !== '--ci' || enforced || status === 0) return status
  console.log(
    'format-repo: report only — this repository has not adopted the format policy yet. ' +
      'Run `node scripts/format-adopt.mjs` to pin Prettier, reformat and enforce.'
  )
  return 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  process.exitCode = runFormat(process.cwd(), process.argv[2])
}
