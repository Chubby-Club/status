#!/usr/bin/env node
/**
 * The local half of the governance Secret scan (CLUB-11637): the git hooks run gitleaks before a value leaves the
 * machine, so a flagged value stops at the commit or the push instead of in CI's secret-scan/diff.
 * Installed and owned by governance (cursor-agent-starter); edit it there, not here.
 *
 *   node scripts/secret-scan-hook.mjs staged              pre-commit: scan the staged changes
 *   node scripts/secret-scan-hook.mjs push [<remote>]     pre-push: scan the commits the push sends (ref lines on stdin)
 *
 * It scans as CI does: gitleaks' default rules extended by this repository's .gitleaks.toml (passed explicitly, so a
 * GITLEAKS_CONFIG in the environment cannot replace it), this repository's .gitleaksignore, findings redacted. It
 * exits 1 on a finding, so the hook refuses the commit or push. Without gitleaks (GITLEAKS_BIN, or `gitleaks` on
 * PATH) it prints a notice and skips the scan: CI still scans. A gitleaks error is a warning, never a block.
 *
 * A deliberate fake (a test fixture, a doc example) takes a `gitleaks:allow` comment on its line. A real secret is
 * removed and rotated. A .gitleaksignore fingerprint is only for a commit already on the default branch: CI fails a
 * change that fingerprints one of its own commits (CLUB-11926), so a push doing that is refused here too.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const TAG = '[secret-scan]'
const FINDINGS = 2 // gitleaks' exit code on a finding; 1 stays its error code
const ZERO = /^0+$/

function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 64 << 20 })
  return result.status === 0 ? result.stdout.trimEnd() : null
}

/** The gitleaks command, or null when none runs. */
function scanner() {
  const binary = process.env.GITLEAKS_BIN || 'gitleaks'
  const probe = spawnSync(binary, ['version'], { encoding: 'utf8' })
  return probe.status === 0 ? binary : null
}

/** One gitleaks run over `root`: 'clean', 'found' or 'error'. */
function scan(binary, root, args) {
  const config = join(root, '.gitleaks.toml')
  const env = { ...process.env }
  // CI reads the repository's own config, or gitleaks' defaults without one: never one from the environment.
  delete env.GITLEAKS_CONFIG
  delete env.GITLEAKS_CONFIG_TOML
  const result = spawnSync(
    binary,
    [
      'git',
      ...args,
      ...(existsSync(config) ? ['--config', config] : []),
      '--gitleaks-ignore-path',
      root,
      '--redact',
      '--no-banner',
      '--no-color',
      '--verbose',
      '--log-level',
      'warn',
      '--exit-code',
      String(FINDINGS),
      root,
    ],
    { cwd: root, env, stdio: ['ignore', 'inherit', 'inherit'] }
  )
  if (result.status === 0) return 'clean'
  if (result.status === FINDINGS) return 'found'
  return 'error'
}

/** The `--log-opts` of each pushed ref: the commits it sends that the remote does not have. */
function pushRanges(input, remote) {
  // Git passes the remote's name, or the URL for a push to a URL: then every remote-tracking ref stands in for it.
  const named = remote && /^[\w.-]+$/.test(remote) && git(['config', '--get', `remote.${remote}.url`]) !== null
  const exclude = named ? `--remotes=${remote}` : '--remotes'
  const ranges = []
  for (const line of input.split('\n')) {
    const [localRef, localSha, , remoteSha] = line.trim().split(/\s+/)
    // A deletion sends nothing; notes hold no code.
    if (!localRef || !localSha || ZERO.test(localSha) || localRef.startsWith('refs/notes/')) continue
    const known = remoteSha && !ZERO.test(remoteSha) && git(['cat-file', '-e', `${remoteSha}^{commit}`]) !== null
    ranges.push(known ? `${remoteSha}..${localSha}` : `${localSha} --not ${exclude}`)
  }
  return ranges
}

/**
 * The pushed heads' .gitleaksignore entries that name a commit not on the default branch yet, as `line N names <sha>`:
 * the entry itself is never printed, since a note beside it could hold the value. CI compares with the pull request's
 * base, which a push does not know, so both the remote's HEAD and its main count as landed here.
 */
function ownFingerprints(input, remote) {
  const from = remote && /^[\w.-]+$/.test(remote) ? remote : 'origin'
  const landed = [`refs/remotes/${from}/HEAD`, `refs/remotes/${from}/main`].filter(
    (ref) => git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]) !== null
  )
  if (!landed.length) return []
  const entries = new Set()
  for (const line of input.split('\n')) {
    const [localRef, localSha] = line.trim().split(/\s+/)
    if (!localRef || !localSha || ZERO.test(localSha) || localRef.startsWith('refs/notes/')) continue
    const ignore = git(['cat-file', 'blob', `${localSha}:.gitleaksignore`])
    if (!ignore) continue
    const own = new Set((git(['rev-list', localSha, '--not', ...landed]) ?? '').split('\n'))
    for (const [index, entry] of ignore.split('\n').entries()) {
      // <commit>:<file>:<rule>:<line> names a commit; <file>:<rule>:<line> and # comments do not.
      const commit = /^\s*([0-9a-f]{40}):.*:.*:/.exec(entry)?.[1]
      if (commit && own.has(commit)) entries.add(`line ${index + 1} names ${commit.slice(0, 10)}`)
    }
  }
  return [...entries]
}

function refuseFingerprints(entries) {
  console.error(
    [
      '',
      `${TAG} Push refused: .gitleaksignore names a commit of this branch, which CI's secret-scan/diff fails:`,
      ...entries.map((entry) => `    ${entry}`),
      '  A squash merge gives the change a new commit, so the fingerprint would never match on the default branch.',
      '  Remove the entry. In the commit that added the value (amend or rebase), use one that does not look like a',
      '  key, or add a `gitleaks:allow` comment on its line.',
      '  If that commit is already on the base branch, your remote refs are stale: run `git fetch` and push again.',
      '',
    ].join('\n')
  )
}

function refuse(mode) {
  const [step, where] =
    mode === 'staged' ? ['Commit', 'the staged change'] : ['Push', 'the commit that added it (amend or rebase)']
  console.error(
    [
      '',
      `${TAG} ${step} refused: gitleaks found a possible secret (redacted above); CI's secret-scan/diff would fail too.`,
      `  - A real secret: remove it from ${where}, then revoke and rotate it.`,
      '  - A deliberate fake (a test fixture, a doc example): use a value that does not look like a key, or add a',
      `    \`gitleaks:allow\` comment on its line${mode === 'push' ? ', in the commit that added it: a later commit does not clear it' : ''}.`,
      '  - Not a fingerprint in .gitleaksignore: those are only for commits already on the default branch.',
      '',
    ].join('\n')
  )
}

/** The ref lines Git writes to the pre-push hook; nothing when run by hand at a terminal. */
function readStdin() {
  if (process.stdin.isTTY) return ''
  try {
    return readFileSync(0, 'utf8')
  } catch {
    return ''
  }
}

function main(argv) {
  const [mode, remote] = argv
  if (mode !== 'staged' && mode !== 'push') {
    console.error(`${TAG} usage: secret-scan-hook.mjs staged | push [<remote>]`)
    return 2
  }
  const root = git(['rev-parse', '--show-toplevel'])
  if (!root) {
    console.error(`${TAG} not inside a Git work tree; skipped.`)
    return 0
  }
  const input = mode === 'push' ? readStdin() : ''
  const own = ownFingerprints(input, remote)
  if (own.length) {
    refuseFingerprints(own)
    return 1
  }
  const runs =
    mode === 'staged' ? [['--pre-commit', '--staged']] : pushRanges(input, remote).map((range) => ['--log-opts', range])
  if (!runs.length) return 0
  const binary = scanner()
  if (!binary) {
    console.error(
      `${TAG} gitleaks is not installed, so the local secret scan was skipped; CI's secret-scan/diff still runs. ` +
        'Install it (brew install gitleaks, or https://github.com/gitleaks/gitleaks/releases) to scan before pushing.'
    )
    return 0
  }
  let found = false
  for (const args of runs) {
    const outcome = scan(binary, root, args)
    if (outcome === 'found') found = true
    if (outcome === 'error')
      console.error(
        `${TAG} warning: gitleaks failed before finishing the scan; not blocking. CI's secret-scan/diff still runs.`
      )
  }
  if (!found) return 0
  refuse(mode)
  return 1
}

process.exitCode = main(process.argv.slice(2))
