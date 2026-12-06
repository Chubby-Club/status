#!/usr/bin/env node
/**
 * satellite-preflight.mjs — portable local CI mirror for satellites (CLUB-1729).
 *
 * Runs each of lint, typecheck, build and test that package.json defines (CLUB-9024:
 * a missing one prints a skip line, and none defined at all fails), then the packed
 * ship audits (PR size, PR description when a draft body exists, fix-class on main,
 * and the hub-contract, sentry-lazy-client and link-preview audits when installed).
 * Shipped in the governance pack — satellites wire `npm run preflight` to this.
 */
import { execSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

function hasPkgScript(name) {
  try {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
    return typeof pkg.scripts?.[name] === 'string'
  } catch {
    return false
  }
}

function run(label, cmd, { optional = false } = {}) {
  console.log(`\n▶ satellite-preflight: ${label}`)
  try {
    execSync(cmd, { stdio: 'inherit' })
  } catch (err) {
    if (optional) {
      console.log(`  (optional step failed — ${label}; continuing)`)
      return
    }
    throw err
  }
}

// The code gates, in order. Each runs only when package.json defines it, so a satellite
// without (say) a lint script still runs the gates it has (CLUB-9024).
const CODE_GATES = ['lint', 'typecheck', 'build', 'test']

function main() {
  const defined = CODE_GATES.filter((name) => hasPkgScript(name))
  if (defined.length === 0) {
    console.error(
      `satellite-preflight: package.json defines none of ${CODE_GATES.join(', ')}; preflight needs at least one code gate.`
    )
    process.exit(1)
  }
  for (const name of CODE_GATES) {
    if (defined.includes(name)) run(name, `npm run ${name}`)
    else console.log(`satellite-preflight: skipping ${name}: no package.json script`)
  }

  run('audit-pr-size', 'node scripts/audit-pr-size.mjs')

  const bodyFile = '.github/.pr-body-draft.md'
  if (existsSync(bodyFile)) {
    run('audit-pr-description', `node scripts/audit-pr-description.mjs --body-file ${bodyFile}`)
  } else {
    console.log(
      'satellite-preflight: no .github/.pr-body-draft.md — skipping audit-pr-description (CI validates the PR body).'
    )
  }

  run('audit-fix-class', 'node scripts/audit-fix-class.mjs', { optional: true })

  // CLUB-1736 / CLUB-1466: iron-rule scanner (no-op on hub; hard-fail on spoke DB access).
  if (existsSync('scripts/audit-hub-contract.mjs')) {
    run('audit-hub-contract', 'node scripts/audit-hub-contract.mjs')
  }

  // CLUB-4938: once the Sentry browser SDK is lazy, no client module imports it at
  // runtime (skips itself in a repository without lib/sentry-lazy).
  if (existsSync('scripts/audit-sentry-lazy-client.mjs')) {
    run('audit-sentry-lazy-client', 'node scripts/audit-sentry-lazy-client.mjs')
  }

  // CLUB-8574: the root page ships a link-preview card (rules/link-preview.md).
  // A finding fails preflight (the fleet adopted the card; req-9153).
  if (existsSync('scripts/audit-link-preview.mjs')) {
    run('audit-link-preview', 'node scripts/audit-link-preview.mjs')
  }

  console.log('\nsatellite-preflight: OK')
}

main()
