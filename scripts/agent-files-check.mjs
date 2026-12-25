#!/usr/bin/env node
/**
 * CLUB-12116: a change to files a sandboxed worker can't write strands no open pull request unnoticed.
 *
 * club-waitlist#1532 switched its install to `--agents all` and so added `.claude/` files to main. A sandboxed
 * worker can't write those, so taking main into an older branch that conflicts is refused, and each such branch
 * then waits for the operator. The pack version says nothing about it, so this reads what a change does: the base
 * commit against the head commit, path by path.
 *
 *   node scripts/agent-files-check.mjs check --base REV [--head REV] [--repo OWNER/NAME --branch BASE --pull N]
 *   node scripts/agent-files-check.mjs acknowledge --base REV [--head REV] --reviewed-by NAME --reason TEXT
 *
 * `check` passes when no protected path differs, or when the head's governance/agent-files-ack.json lists exactly
 * the protected paths that do, each with the mode and blob it had before and has after. So a record passes one
 * change only: another path, another content or a later update needs a new review. Without a matching record it
 * passes only when, told which pull request this is, it finds by trial merges that no open one would be stranded
 * (see `stranded`). Anything unreadable fails. `acknowledge` writes the record into the working tree, to be reviewed
 * and committed.
 *
 * It only reports. It merges nothing and changes no protected file.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The protected paths, at any depth. This is the only list: the installer's warning and the check both read it.
 * It was probed in a sandboxed worker on 2026-12-23. Claude Code's public docs only give examples of protected
 * paths, not the full list, so probe again before changing it.
 */
export const PROTECTED = Object.freeze({
  directories: Object.freeze(['.claude', '.vscode', '.idea']),
  files: Object.freeze(['.mcp.json']),
})
export const ACK = 'governance/agent-files-ack.json'
const SCRIPT = 'node scripts/agent-files-check.mjs'
const USAGE = `Usage: ${SCRIPT} check --base REV [--head REV] [--repo OWNER/NAME --branch BASE --pull N] | acknowledge --base REV [--head REV] --reviewed-by NAME --reason TEXT`
/** One full page of open pull requests. More than fit on it may be open, so a full one can't be judged. */
const PAGE = 100
/** The governance updater's branch, and the identity it commits with. It rebuilds that branch from the default one. */
export const REBUILT = 'bot/governance-bump'
const HUB_BOT = '41898282+github-actions[bot]@users.noreply.github.com'

/** Whether a sandboxed worker can't write `path`. A Mac's file system ignores case, so this does too. */
export function isProtected(path) {
  const parts = path.toLowerCase().split('/')
  // The last part counts as a directory too: `.claude` itself can be a symlink or a submodule.
  return parts.some((part) => PROTECTED.directories.includes(part)) || PROTECTED.files.includes(parts.at(-1))
}

/** A path as one printable line: a name can hold a newline, which would start a new line in the CI log. */
const shown = (path) => (/[\p{Cc}\u2028\u2029]/u.test(path) ? JSON.stringify(path) : path)

/** What a change to `paths` costs, for the check's failure and the installer's note. */
export function warning(paths) {
  return [
    `This change touches ${paths.length} path(s) that sandboxed workers can't write:`,
    ...paths.map((path) => `  ${shown(path)}`),
    'Once it merges, every older open branch that conflicts with the default branch needs a merge the operator clears.',
    'Land or close those branches first where you can.',
  ].join('\n')
}

/** `git diff-tree --raw -z` output as [{ path, from, to }]; from and to are "mode:blob", or null for no file. */
export function parseRaw(output) {
  const fields = output.split('\0')
  if (fields.pop() !== '' || fields.length % 2) throw new Error('Unexpected git diff-tree output')
  const side = (mode, blob) => (/^0+$/.test(mode) ? null : `${mode}:${blob}`)
  const changes = []
  for (let i = 0; i < fields.length; i += 2) {
    const match = /^:(\d{6}) (\d{6}) ([0-9a-f]{40,64}) ([0-9a-f]{40,64}) [A-Z]\d*$/.exec(fields[i])
    if (!match || !fields[i + 1]) throw new Error('Unexpected git diff-tree output')
    changes.push({ path: fields[i + 1], from: side(match[1], match[3]), to: side(match[2], match[4]) })
  }
  return changes
}

/** The acknowledgement in `text`; throws when it isn't a complete one. */
export function parseAck(text) {
  const isMap = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  const isSide = (value) => value === null || (typeof value === 'string' && /^\d{6}:[0-9a-f]{40,64}$/.test(value))
  let ack
  try {
    ack = JSON.parse(text)
  } catch {
    throw new Error(`${ACK} is not valid JSON`)
  }
  if (!isMap(ack) || ack.schema !== 1 || !isMap(ack.paths)) throw new Error(`${ACK} is not a schema 1 acknowledgement`)
  for (const field of ['reviewed_by', 'reason'])
    if (typeof ack[field] !== 'string' || !ack[field].trim()) throw new Error(`${ACK} has no ${field}`)
  for (const [path, entry] of Object.entries(ack.paths))
    if (!isMap(entry) || !isSide(entry.from) || !isSide(entry.to) || entry.from === entry.to)
      throw new Error(`${ACK} has an invalid entry for ${shown(path)}`)
  return ack
}

/**
 * Judge a change from its paths and the head's acknowledgement text (null when it has none). `findStranded` is asked
 * only when the acknowledgement doesn't settle it; what it throws leaves the acknowledgement required. Without it
 * the open pull requests count as not checked. Returns { ok, message, notice }; a notice is worth showing on a pass.
 */
export function judge(changes, ackText, findStranded = null) {
  const touched = changes.filter(({ path }) => isProtected(path))
  if (!touched.length) return { ok: true, message: 'No path that sandboxed workers cannot write is touched.' }
  const kind = ({ from, to }) => (from === null ? 'added' : to === null ? 'deleted' : 'changed')
  const named = touched.map((change) => `${change.path} (${kind(change)})`)
  const problems = []
  let ack = null
  if (ackText === null) problems.push(`${ACK} does not exist.`)
  else
    try {
      ack = parseAck(ackText)
    } catch (error) {
      problems.push(`${error.message}.`)
    }
  if (ack) {
    for (const { path, from, to } of touched) {
      const entry = Object.hasOwn(ack.paths, path) ? ack.paths[path] : null
      if (!entry) problems.push(`Not acknowledged: ${shown(path)}`)
      else if (entry.from !== from || entry.to !== to) problems.push(`Acknowledged for other content: ${shown(path)}`)
    }
    const paths = new Set(touched.map(({ path }) => path))
    for (const path of Object.keys(ack.paths))
      if (!paths.has(path)) problems.push(`Acknowledged, but this change does not touch it: ${shown(path)}`)
  }
  if (!problems.length)
    return {
      ok: true,
      message: `${touched.length} protected path(s) changed, acknowledged in ${ACK} by ${shown(ack.reviewed_by)}: ${shown(ack.reason)}`,
    }
  let finding = 'The open pull requests were not checked: that needs --repo, --branch and --pull.'
  if (findStranded)
    try {
      const { stuck, tried, skipped, elsewhere, tip } = findStranded()
      const scope = [
        `${tried} open pull request(s) tried against ${tip}`,
        ...(skipped.length ? [`not tried, since the governance updater rebuilds it: ${refs(skipped)}`] : []),
        ...(elsewhere.length ? [`not tried, since they go into another branch: ${refs(elsewhere)}`] : []),
      ].join('; ')
      if (!stuck.length)
        return {
          ok: true,
          notice: true,
          message: [
            `This change touches ${touched.length} path(s) that sandboxed workers can't write, and merging it now would strand no open pull request (${scope}):`,
            ...named.map((path) => `  ${shown(path)}`),
            ...(tried
              ? ['One that conflicts later still needs a merge the operator clears: update them once this has merged.']
              : []),
          ].join('\n'),
        }
      finding = `Merging it now would strand ${refs(stuck)}: each would conflict and need protected files written (${scope}).`
    } catch (error) {
      finding = `The open pull requests could not be checked, so any of them may be stranded: ${error.message}`
    }
  return {
    ok: false,
    message: [
      warning(named),
      '',
      finding,
      `While that stands, it passes only with a reviewed acknowledgement of exactly these paths and contents in ${ACK}:`,
      ...problems.map((problem) => `  ${problem}`),
      'After reviewing the paths and the open branches, commit the changes, then write the record and commit it too:',
      `  ${SCRIPT} acknowledge --base origin/main --reviewed-by NAME --reason TEXT`,
    ].join('\n'),
  }
}

const refs = (numbers) => numbers.map((number) => `#${number}`).join(', ')

/** Run a command; returns its output, or throws with the first line it printed on stderr. */
function output(command, args, name, env = {}) {
  try {
    return execFileSync(command, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, ...env },
    })
  } catch (error) {
    const reason = String(error.stderr || error.message)
      .trim()
      .split('\n')[0]
    throw new Error(`${name} failed: ${reason}`, { cause: error })
  }
}

const gitWith = (env, root, ...args) =>
  output('git', ['--no-replace-objects', '-C', root, ...args], `git ${args[0]}`, env)
const git = (root, ...args) => gitWith({}, root, ...args)

/** The full commit id of `rev`; throws when it, or its tree, can't be read here. */
function commit(root, rev, name) {
  try {
    const id = git(root, 'rev-parse', '--verify', '--end-of-options', `${rev}^{commit}`).trim()
    git(root, 'cat-file', '-e', `${id}^{tree}`)
    return id
  } catch (error) {
    throw new Error(`Cannot read the ${name} ${shown(rev)}, so nothing was compared (${error.message})`, {
      cause: error,
    })
  }
}

// The flag keeps a submodule in the list whatever `ignore` the repository's own .gitmodules gives it.
const DIFF = ['diff-tree', '-r', '-z', '--raw', '--no-abbrev', '--no-renames', '--ignore-submodules=none']
const changesBetween = (root, base, head) => parseRaw(git(root, ...DIFF, base, head))

/** The repository's open pull requests as GitHub lists them. `gh` reads its token from GH_TOKEN. */
function openPulls(repo) {
  return JSON.parse(output('gh', ['api', `repos/${repo}/pulls?state=open&per_page=${PAGE}`], 'gh api'))
}

/** The listed pull requests; throws on one it can't read, or on a full page, which may leave some out. */
function readPulls(listed) {
  if (!Array.isArray(listed)) throw new Error('Unexpected list of open pull requests')
  if (listed.length >= PAGE) throw new Error(`${PAGE} or more pull requests are open`)
  for (const pull of listed)
    if (
      !Number.isSafeInteger(pull?.number) ||
      pull.number < 1 ||
      typeof pull.base?.ref !== 'string' ||
      typeof pull.head?.ref !== 'string'
    )
      throw new Error('Unexpected list of open pull requests')
  return listed
}

/**
 * Whether this pull request's branch is built again from the default branch, so it is never stranded: the governance
 * updater's, in this repository, in a pull request GitHub says an app opened, with no commit but the updater's since
 * it left `tip`, since the updater leaves a branch somebody else committed to alone. No other bot's branch is exempt:
 * the hub merges the default branch into its other `bot/` branches and stops on a conflict, and Dependabot and
 * Renovate stop following the default branch after a while or another's commit.
 */
function isRebuilt(root, pull, repo, tip) {
  if (pull.head.ref !== REBUILT || pull.user?.type !== 'Bot') return false
  if (pull.head.repo?.full_name?.toLowerCase() !== repo.toLowerCase()) return false
  const emails = git(root, 'log', '--no-mailmap', '--format=%ae%n%ce', `${tip}..refs/agent-files/${pull.number}`)
  return emails.split('\n').every((email) => !email || email === HUB_BOT)
}

/** Fetch the branch and each pull request's head, with their whole history, as refs/agent-files/{base,N}. */
function fetchHeads(root, branch, numbers) {
  const isShallow = () => git(root, 'rev-parse', '--is-shallow-repository').trim() !== 'false'
  const token = process.env.GH_TOKEN
  const env = { GIT_TERMINAL_PROMPT: '0' }
  // In the environment, so the token is on no command line and in no file. The checkout keeps none.
  if (token)
    Object.assign(env, {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `http.${process.env.GITHUB_SERVER_URL || 'https://github.com'}/.extraheader`,
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
    })
  gitWith(
    env,
    root,
    'fetch',
    '--quiet',
    '--no-tags',
    '--no-recurse-submodules',
    ...(isShallow() ? ['--unshallow'] : []),
    'origin',
    `+refs/heads/${branch}:refs/agent-files/base`,
    ...numbers.map((number) => `+refs/pull/${number}/head:refs/agent-files/${number}`)
  )
  // A trial merge on a cut history can find the wrong common ancestor.
  if (isShallow()) throw new Error('The history is still incomplete after the fetch')
}

/**
 * Merge commit `from` into commit `into` without a checkout: { clean, tree, conflicted }. It takes merge attributes
 * from `into`, as a merge on that branch would, and not from the .gitattributes this change checked out.
 */
function trialMerge(root, into, from) {
  const args = ['--write-tree', '--allow-unrelated-histories', '--no-messages', '--name-only', '-z', into, from]
  let clean = true
  let text
  try {
    text = gitWith({ GIT_ATTR_SOURCE: into }, root, 'merge-tree', ...args)
  } catch (error) {
    // Status 1 is a conflict; any other is a failure.
    if (error.cause?.status !== 1) throw error
    clean = false
    text = error.cause.stdout
  }
  const [tree, ...conflicted] = text.split('\0').filter(Boolean)
  if (!/^[0-9a-f]{40,64}$/.test(tree ?? '')) throw new Error('Unexpected git merge-tree output')
  return { clean, tree, conflicted }
}

/** Whether taking `from` into `into` conflicts and also writes a protected file: what only the operator can clear. */
function needsOperator(root, into, from) {
  const { clean, tree, conflicted } = trialMerge(root, into, from)
  return (
    !clean && (conflicted.some(isProtected) || changesBetween(root, into, tree).some(({ path }) => isProtected(path)))
  )
}

/**
 * The open pull requests that merging `head` into `branch` would strand: those that could take the branch as it is
 * now, but afterwards would conflict with it and need protected files written. Returns
 * { stuck, tried, skipped, elsewhere, tip }; anything it can't read throws.
 *
 * - `head` is tried on the branch's present tip, as the one squash commit the fleet lands, so a re-run is current.
 * - It reads who opened a pull request, its branches and its commits. Never its text: that is a claim.
 * - A pull request without a recent commit counts too. Its age says nothing about whether it is wanted, an author
 *   sets a commit's date, and the acknowledgement is there for one that is not.
 * - Pull requests stacked on one into `branch`, this one included, count: they come to `branch` next.
 * - It is true when it runs. One opened or pushed later is not in it, as it is not in a reviewer's acknowledgement
 *   either; it costs that one an operator's merge. Re-run the check before merging when that matters. And one that
 *   is clean now is stranded when a later change to `branch` conflicts with it, unless it was updated before.
 */
export function stranded(root, { head, repo, branch, pull, list = openPulls }) {
  const open = readPulls(list(repo))
  const into = new Set([branch])
  for (let size = 0; size < into.size;) {
    size = into.size
    for (const { base, head: source } of open) if (into.has(base.ref)) into.add(source.ref)
  }
  const others = open.filter(({ number }) => number !== pull).sort((a, b) => a.number - b.number)
  const numbers = (keep) => others.filter(keep).map(({ number }) => number)
  const elsewhere = numbers(({ base }) => !into.has(base.ref))
  fetchHeads(root, branch, [pull, ...numbers(({ base }) => into.has(base.ref))])

  const tip = commit(root, 'refs/agent-files/base', 'base branch')
  const skipped = numbers((other) => into.has(other.base.ref) && isRebuilt(root, other, repo, tip))
  const tried = numbers(({ number, base }) => into.has(base.ref) && !skipped.includes(number))
  const trial = trialMerge(root, tip, head)
  if (!trial.clean) throw new Error(`This change conflicts with ${shown(branch)} as it is now`)
  const identity = ['-c', 'user.name=agent-files-check', '-c', 'user.email=agent-files-check@localhost']
  const merged = git(root, ...identity, 'commit-tree', '-p', tip, '-m', 'trial', trial.tree).trim()
  const stuck = tried.filter((number) => {
    const other = commit(root, `refs/agent-files/${number}`, 'pull request')
    return needsOperator(root, other, merged) && !needsOperator(root, other, tip)
  })
  return { stuck, tried: tried.length, skipped, elsewhere, tip }
}

/**
 * Check `head` against `base` (both commits), with the acknowledgement `head` carries. With `repo`, `branch` and
 * `pull` (the pull request `head` belongs to), it passes without one when no open pull request would be stranded.
 */
export function check(root, { base, head = 'HEAD', repo, branch, pull, list }) {
  const from = commit(root, base, 'base')
  const to = commit(root, head, 'head')
  const listed = git(root, 'ls-tree', '--full-tree', '-z', to, '--', ACK)
  const ack = listed ? git(root, 'cat-file', 'blob', `${to}:${ACK}`) : null
  return judge(
    changesBetween(root, from, to),
    ack,
    repo ? () => stranded(root, { head: to, repo, branch, pull, list }) : null
  )
}

/**
 * Write the acknowledgement of what `head` changes since it left `base`; returns the paths it lists. The check
 * compares the pull request's merge with the base as it is now. So a path the base has since changed the same way is
 * left out, and one it changed differently throws: no record written from this branch could match that merge.
 */
export function acknowledge(root, { base, head = 'HEAD', reviewedBy, reason }) {
  const to = commit(root, head, 'head')
  const now = commit(root, base, 'base')
  const from = git(root, 'merge-base', now, to).trim()
  const moved = new Map(changesBetween(root, from, now).map((change) => [change.path, change.to]))
  const touched = changesBetween(root, from, to).filter(
    (change) => isProtected(change.path) && !(moved.has(change.path) && moved.get(change.path) === change.to)
  )
  const both = touched.filter(({ path }) => moved.has(path)).map(({ path }) => shown(path))
  if (both.length)
    throw new Error(
      `${shown(base)} changed ${both.join(', ')} too since this branch left it, so no record written here can match. Redo the change on a new branch from ${shown(base)}, then acknowledge it`
    )
  if (!touched.length) return []
  const paths = Object.fromEntries(touched.map((change) => [change.path, { from: change.from, to: change.to }]))
  const text = `${JSON.stringify({ schema: 1, reviewed_by: reviewedBy, reason, paths }, null, 2)}\n`
  parseAck(text)
  const file = join(root, ACK)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
  return Object.keys(paths)
}

function parseArgs(argv) {
  const names = {
    '--base': 'base',
    '--head': 'head',
    '--repo': 'repo',
    '--branch': 'branch',
    '--pull': 'pull',
    '--reviewed-by': 'reviewedBy',
    '--reason': 'reason',
  }
  const [command, ...rest] = argv
  const options = {}
  for (let i = 0; i < rest.length; i += 2) {
    const name = Object.hasOwn(names, rest[i]) ? names[rest[i]] : null
    if (!name) throw new Error(`Unknown option: ${rest[i]}`)
    if (!rest[i + 1]?.trim()) throw new Error(`${rest[i]} requires a value`)
    options[name] = rest[i + 1]
  }
  const required = { check: ['base'], acknowledge: ['base', 'reviewedBy', 'reason'] }
  if (!Object.hasOwn(required, command ?? '') || required[command].some((name) => !options[name]))
    throw new Error(USAGE)
  const given = ['repo', 'branch', 'pull'].filter((name) => options[name])
  if (given.length) {
    if (command !== 'check' || given.length < 3) throw new Error(USAGE)
    if (!/^[\w.-]+\/[\w.-]+$/.test(options.repo)) throw new Error('--repo is not OWNER/NAME')
    if (!/^[1-9]\d{0,14}$/.test(options.pull)) throw new Error('--pull is not a pull request number')
    options.pull = Number(options.pull)
  }
  return { command, options }
}

export function main(argv, cwd = process.cwd()) {
  const { command, options } = parseArgs(argv)
  const root = git(cwd, 'rev-parse', '--show-toplevel').replace(/\r?\n$/, '')
  if (command === 'acknowledge') {
    const paths = acknowledge(root, options)
    console.log(
      paths.length
        ? `Wrote ${ACK} for ${paths.length} path(s). Review it, then commit it:\n${paths.map((path) => `  ${shown(path)}`).join('\n')}`
        : 'No protected path is changed; nothing to acknowledge.'
    )
    return 0
  }
  const { ok, message, notice } = check(root, options)
  const inActions = process.env.GITHUB_ACTIONS === 'true'
  if (ok) {
    console.log(message)
    if (notice && inActions) {
      const text = message.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
      console.log(`::notice title=Protected agent files::${text}`)
    }
  } else {
    console.error(message)
    if (inActions)
      console.error(
        `::error title=Protected agent files::This change touches paths sandboxed workers can't write, without a matching ${ACK}. The log lists them and any open pull request it would strand.`
      )
  }
  return ok ? 0 : 1
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    console.error(`Agent files check: FAIL: ${error.message}`)
    process.exitCode = 1
  }
}
