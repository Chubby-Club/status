#!/usr/bin/env node
// Verify this repository's governance installation. --artifacts-only skips the
// local Git hook activation check (CI checkouts have no local hooks).
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { requireWorktreeRoot } from './lib/git-hooks-install.mjs'
import { verifyInstallation } from './lib/install-checks.mjs'

try {
  const args = process.argv.slice(2)
  const artifactsOnly = args.includes('--artifacts-only')
  const positional = args.filter((arg) => arg !== '--artifacts-only')
  if (positional.length > 1 || positional.some((arg) => arg.startsWith('--')))
    throw new Error('Usage: verify-managed-install.mjs [ROOT] [--artifacts-only]')
  const root = requireWorktreeRoot(realpathSync.native(resolve(positional[0] || '.')))
  const summary = verifyInstallation(root, { artifactsOnly })
  console.log(`Governance installation: PASS (${summary})${artifactsOnly ? '; Git hook activation not checked' : ''}`)
} catch (error) {
  console.error(`Governance installation: FAIL: ${error.message}`)
  process.exitCode = 1
}
