#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { realpathSync, chmodSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { hookPlan, activateHooks } from './lib/git-hooks-install.mjs'
const cwd = realpathSync(process.cwd())
const scriptRoot = realpathSync(fileURLToPath(new URL('../', import.meta.url)))
// An archive must not install hooks into a different checkout used as its caller.
if (!existsSync(join(scriptRoot, '.git'))) {
  console.log('install-hooks: not a Git checkout; skipping')
  process.exit(0)
}
let root
try {
  root = realpathSync(execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).replace(/\r?\n$/, ''))
} catch {
  console.log('install-hooks: not a Git checkout; skipping')
  process.exit(0)
}
// Generated seeds are validated inside the hub; never activate enclosing hooks.
if (root !== cwd || root !== scriptRoot) {
  console.log('install-hooks: nested fixture; skipping')
  process.exit(0)
}
const plan = hookPlan(cwd, join(cwd, 'scripts/git-hooks'))
if (plan.length !== 2) throw new Error('install-hooks: commit-msg and pre-push sources are required')
// Generated sources may have mode0644. Dispatchers execute the tracked sources.
// Plan first so a conflicting hook manager fails before any mode changes.
for (const name of ['commit-msg', 'pre-push']) chmodSync(join(cwd, 'scripts/git-hooks', name), 0o755)
activateHooks(plan)
console.log('install-hooks: activated commit-msg and pre-push hooks')
