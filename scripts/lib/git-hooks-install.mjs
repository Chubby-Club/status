/** Plan and transactionally activate governance Git hooks without replacing unknown managers. */
import { execFileSync } from 'node:child_process'
import {
  realpathSync,
  existsSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  chmodSync,
  lstatSync,
  statSync,
  unlinkSync,
} from 'node:fs'
import { join, resolve, dirname, relative } from 'node:path'
export function requireWorktreeRoot(root) {
  root = realpathSync.native(root)
  const top = execFileSync('git', ['-C', root, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).replace(
    /\r?\n$/,
    ''
  )
  if (relative(root, realpathSync.native(top)) !== '')
    throw new Error('Governance target must be the Git worktree root')
  return root
}
// The dispatcher every managed hook gets; it runs the tracked hook.
const plainDispatcher = (name) =>
  `#!/bin/sh\n# governance-dispatch v1\nROOT=$(git rev-parse --show-toplevel) || exit 1\nexec "$ROOT/scripts/git-hooks/${name}" "$@"\n`
// The pre-commit dispatcher (the Prettier format hook) exits 0 when the tracked hook is
// absent, as on a branch cut before it existed: every worktree shares one hooks directory.
const optionalDispatcher = (name) =>
  `#!/bin/sh\n# governance-dispatch v1 optional\nROOT=$(git rev-parse --show-toplevel) || exit 1\n` +
  `HOOK="$ROOT/scripts/git-hooks/${name}"\n[ -x "$HOOK" ] || exit 0\nexec "$HOOK" "$@"\n`
const OPTIONAL_HOOKS = new Set(['pre-commit'])
// The pre-push dispatcher for a repository that uses Git LFS: the tracked hook first, then
// the LFS upload, both reading the same ref lines. Without git-lfs it refuses the push, as
// git-lfs's own hook does, so pointer files never reach the remote without their objects.
const lfsDispatcher = () =>
  '#!/bin/sh\n# governance-dispatch v1 lfs\nROOT=$(git rev-parse --show-toplevel) || exit 1\n' +
  'HOOK="$ROOT/scripts/git-hooks/pre-push"\n' +
  'command -v git-lfs >/dev/null 2>&1 || { printf >&2 "\\n%s\\n\\n" "This repository uses Git LFS but \'git-lfs\' was not found on your path. Install git-lfs, then push again."; exit 2; }\n' +
  'REFS=$(cat)\n[ -n "$REFS" ] || exec "$HOOK" "$@"\n' +
  'printf \'%s\\n\' "$REFS" | "$HOOK" "$@" || exit\nprintf \'%s\\n\' "$REFS" | git lfs pre-push "$@"\n'
/** Every hook text that is a governance dispatcher for `name`. */
export function dispatcherContents(name) {
  if (OPTIONAL_HOOKS.has(name)) return [optionalDispatcher(name)]
  return name === 'pre-push' ? [plainDispatcher(name), lfsDispatcher()] : [plainDispatcher(name)]
}
// The hook git-lfs installs by itself ("git lfs install", or on checkout of LFS content):
// a git-lfs presence guard, then "git lfs <name>". The dispatcher replaces it and keeps its work.
export function isLfsHook(name, text) {
  const lines = String(text ?? '')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter(Boolean)
  return (
    name === 'pre-push' &&
    lines.length === 3 &&
    lines[0] === '#!/bin/sh' &&
    /^command -v git-lfs >\/dev\/null 2>&1 \|\| \{ .* exit 2; \}$/.test(lines[1]) &&
    lines[2] === `git lfs ${name} "$@"`
  )
}
// Whether the work tree uses LFS: its root .gitattributes declares the LFS filter (as
// `git lfs track` writes it, before any LFS file is committed), or a tracked file has it.
// A Git that cannot evaluate the attr pathspec counts as no LFS, the earlier behaviour.
function tracksLfs(root) {
  try {
    const attributes = readFileSync(join(root, '.gitattributes'), 'utf8').split('\n')
    if (attributes.some((line) => !line.trimStart().startsWith('#') && /(^|\s)filter=lfs(\s|$)/.test(line))) return true
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
  try {
    return (
      execFileSync('git', ['-C', root, 'ls-files', '-z', '--', ':(attr:filter=lfs)'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }) !== ''
    )
  } catch {
    return false
  }
}
export function hookPlan(root, source, names = ['commit-msg', 'pre-push']) {
  root = requireWorktreeRoot(root)
  const dest = execFileSync('git', ['-C', root, 'rev-parse', '--path-format=absolute', '--git-path', 'hooks'], {
    encoding: 'utf8',
  }).replace(/\r?\n$/, '')
  if (names.some((name) => !['commit-msg', 'pre-push', 'post-commit', 'pre-commit'].includes(name)))
    throw new Error('Unsupported managed Git hook')
  return names
    .filter((name) => existsSync(join(source, name)))
    .map((name) => {
      const path = join(dest, name),
        tracked = join(root, 'scripts/git-hooks', name)
      // Refuse symlinks, including dangling ones and symlinked directories.
      for (let p = path; p !== dirname(p); p = dirname(p)) {
        try {
          if (lstatSync(p).isSymbolicLink()) throw new Error(`Existing hook symlink: ${p}`)
        } catch (e) {
          if (e.code !== 'ENOENT') throw e
        }
      }
      const direct = resolve(path) === resolve(tracked)
      const old = existsSync(path) ? readFileSync(path, 'utf8') : null
      const known = dispatcherContents(name)
      // Repositories without LFS keep the plain dispatcher byte for byte.
      const lfs = name === 'pre-push' && (isLfsHook(name, old) || old === known[1] || tracksLfs(root))
      const content = lfs ? known[1] : known[0]
      if (
        !direct &&
        old !== null &&
        !known.includes(old) &&
        !isLfsHook(name, old) &&
        (!existsSync(tracked) || old !== readFileSync(tracked, 'utf8'))
      )
        throw new Error(`Existing hook manager conflict: ${path}; integrate governance dispatch explicitly`)
      return {
        path,
        direct,
        content,
        old,
        mode: old === null ? null : lstatSync(path).mode,
      }
    })
}
// A hook already executable as 0755 needs no chmod.
const isExecutable = (path) => (statSync(path).mode & 0o7777) === 0o755
/** Activate a plan; a hook already in its final state is left untouched, so a no-op install writes nothing. */
export function activateHooks(plan) {
  const written = []
  const rollback = () => {
    const errors = []
    for (const p of [...written].reverse()) {
      try {
        if (p.direct) {
          if (p.mode !== null) chmodSync(p.path, p.mode)
          continue
        }
        if (p.old === null) {
          if (existsSync(p.path)) unlinkSync(p.path)
        } else {
          if (!existsSync(p.path) || readFileSync(p.path, 'utf8') !== p.old) writeFileSync(p.path, p.old)
          chmodSync(p.path, p.mode)
        }
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length) throw new AggregateError(errors, 'Git hook rollback incomplete')
  }
  try {
    for (const p of plan) {
      // Direct sources were updated by the file transaction; never dispatch to self.
      if (p.direct) {
        if (isExecutable(p.path)) continue
        written.push(p)
        chmodSync(p.path, 0o755)
        continue
      }
      const now = existsSync(p.path) ? readFileSync(p.path, 'utf8') : null
      if (now !== p.old) throw new Error(`Hook changed during installation: ${p.path}`)
      if (now === p.content && isExecutable(p.path)) continue
      mkdirSync(dirname(p.path), { recursive: true })
      written.push(p)
      writeFileSync(p.path, p.content)
      chmodSync(p.path, 0o755)
    }
    return rollback
  } catch (e) {
    try {
      rollback()
    } catch (error) {
      throw new AggregateError([e, error], 'Git hook activation and rollback failed', { cause: error })
    }
    throw e
  }
}
