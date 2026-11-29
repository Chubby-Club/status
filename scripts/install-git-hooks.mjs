#!/usr/bin/env node
import { join, resolve, basename } from 'node:path'
import { accessSync, statSync, constants } from 'node:fs'
import { hookPlan, activateHooks } from './lib/git-hooks-install.mjs'
try {
  const args = process.argv.slice(2)
  const check = args.includes('--check')
  const positional = args.filter((arg) => arg !== '--check')
  if (positional.length > 2 || positional.some((arg) => arg.startsWith('--')))
    throw new Error('Usage: install-git-hooks.mjs [ROOT] [SOURCE] [--check]')
  const root = resolve(positional[0] || '.')
  const plan = hookPlan(root, resolve(positional[1] || join(root, 'scripts/git-hooks')))
  if (!plan.length) throw new Error('No governance hook sources found')
  for (const hook of plan) {
    const target = join(root, 'scripts/git-hooks', basename(hook.path))
    if (!statSync(target).isFile()) throw new Error(`Hook target is not a file: ${target}`)
    accessSync(target, constants.X_OK)
  }
  if (!check) activateHooks(plan)
  console.log(`git hooks: ${plan.length} ${check ? 'validated' : 'active'}`)
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
}
