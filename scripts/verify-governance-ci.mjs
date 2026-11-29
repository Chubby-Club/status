#!/usr/bin/env node
// CI uses committed artifacts without privileged upstream credentials or local hooks.
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

const root = realpathSync.native(resolve(process.argv[2] || '.'))
try {
  const adopted = readFileSync(join(root, 'governance/ADOPTED_VERSION'), 'utf8').trim()
  if (!/^[1-9][0-9]*$/.test(adopted) || !Number.isSafeInteger(Number(adopted)))
    throw new Error('Invalid ADOPTED_VERSION')
  // The installer writes this script together with the installation record, and both
  // published templates carry one (CLUB-4314 step 4), so a missing record is a broken install.
  if (!existsSync(join(root, 'governance/INSTALLATION.json')))
    throw new Error('Missing governance/INSTALLATION.json; re-run the starter installer')
  execFileSync(process.execPath, [join(root, 'scripts/verify-managed-install.mjs'), root, '--artifacts-only'], {
    stdio: 'inherit',
  })
} catch (error) {
  console.error(`Governance CI artifacts: FAIL: ${error.message}`)
  process.exitCode = 1
}
