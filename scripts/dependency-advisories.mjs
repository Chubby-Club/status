#!/usr/bin/env node
/**
 * CLUB-11966: the npm and pnpm half of the governance advisory gate (.github/workflows/governance-advisories.yml).
 * Installed and owned by governance (cursor-agent-starter); edit it there, not here.
 *
 *   node scripts/dependency-advisories.mjs diff --base <dir> [--head <dir>]   fail on advisories the change adds
 *   node scripts/dependency-advisories.mjs allow-ghsas                         the allowed GHSA ids, comma-separated
 *   node scripts/dependency-advisories.mjs pnpm-version                        the pnpm to install, or nothing
 *
 * `diff` audits every package-lock.json and pnpm-lock.yaml Git tracks in the head tree and in the base tree, and
 * fails when the head has a high or critical advisory (a package and a GHSA id) that the base does not. So a pull
 * request, a merge-queue group or a push to the default branch can't add one, while an advisory
 * published against dependencies the base already ships never fails an unrelated change: the hub's Upkeep ledger
 * reads every open Dependabot alert in the organization and routes it as work (a5box CLUB-9850, CLUB-9851), and
 * CLUB-11874 decided that inherited advisories never block. A base tree without a lockfile has no advisories, so a
 * new lockfile is audited in full. Neither audit installs anything or needs a registry token.
 *
 * A package-lock.json is audited with `npm audit --package-lock-only --json` beside it. A pnpm-lock.yaml (CLUB-11970)
 * is copied alone into a temporary folder, with an empty package.json, and audited there with `pnpm audit --json`:
 * pnpm reads only the lockfile, and the copy keeps the repository's own pnpm settings out, since
 * `auditConfig.ignoreGhsas` (pnpm 12: `audit.ignore`) in pnpm-workspace.yaml or package.json would hide an advisory
 * with no reason or expiry. Only lockfileVersion 9 (pnpm 9 and later) is read: pnpm 10 and 11 report no advisory at
 * all for an older lockfile, so one in the head fails the check; one in the base warns and counts as having no
 * advisories, so the change that upgrades it is audited in full and can land. `pnpm-version` prints the version the workflow installs: the one
 * the root package.json's `packageManager` names, or DEFAULT_PNPM when it names none; nothing when no pnpm-lock.yaml
 * is tracked.
 *
 * It fails closed: an audit that can't finish (no network, a registry error, an unreadable or old lockfile) fails the
 * check rather than pass a change it could not compare.
 *
 * governance/advisories-allow.json is the repository's own, never written by the installer. It is the only way past
 * an advisory a change must add (no patched version yet, or a verified false positive):
 *
 *   { "allow": [ { "ghsa": "GHSA-xxxx-xxxx-xxxx", "reason": "why, and the issue tracking it", "expires": "2027-01-31" } ] }
 *
 * Each entry names one GHSA id, a reason and an expiry date at most 366 days away; it stops applying the day after
 * it expires. A malformed file fails the check.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ALLOW_FILE = 'governance/advisories-allow.json'
export const BLOCKING = new Set(['high', 'critical'])
const GHSA = /^GHSA(?:-[23456789cfghjmpqrvwx]{4}){3}$/
const MAX_ALLOW_DAYS = 366
const DAY_MS = 86_400_000
const AUDIT_TIMEOUT_MS = 180_000

const cell = (value) =>
  String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[|`]/g, (c) => `\\${c}`)
// Workflow commands end at a newline and treat % specially; a property value also ends at `,` or `:`.
const property = (value) =>
  String(value ?? '')
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A')
    .replace(/,/g, '%2C')
    .replace(/:/g, '%3A')
const annotation = (value) =>
  String(value ?? '')
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A')

const tracked = (dir, pathspecs, git) =>
  git('git', ['ls-files', '-z', '--', ...pathspecs], {
    cwd: dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter((rel) => rel && !rel.split('/').includes('node_modules') && existsSync(join(dir, rel)))

/**
 * The package-lock.json files Git tracks under `dir` (relative, `/`-separated), present on disk, never in
 * node_modules, each with a package.json beside it. Without one, npm would walk up to the nearest package.json and
 * audit another lockfile (in the base checkout, the head's), so such a lockfile is left out.
 */
export function lockfiles(dir, git = execFileSync) {
  return [...new Set(tracked(dir, ['package-lock.json', '**/package-lock.json'], git))]
    .filter((rel) => existsSync(join(dir, dirname(rel), 'package.json')))
    .sort()
}

/**
 * The pnpm-lock.yaml files Git tracks under `dir`, present on disk, never in node_modules. Each is audited alone (see
 * runPnpmAudit), so it needs no package.json beside it.
 */
export function pnpmLockfiles(dir, git = execFileSync) {
  return [...new Set(tracked(dir, ['pnpm-lock.yaml', '**/pnpm-lock.yaml'], git))].sort()
}

/** Every lockfile `diff` audits: npm's and pnpm's. */
export const auditedLockfiles = (dir, git = execFileSync) => [...lockfiles(dir, git), ...pnpmLockfiles(dir, git)].sort()

/** Lockfiles of other package managers, which this check does not audit (Yarn, Bun). */
export const OTHER_LOCKFILES = ['yarn.lock', 'bun.lock', 'bun.lockb']
export function otherLockfiles(dir, git = execFileSync) {
  return [
    ...new Set(
      tracked(
        dir,
        OTHER_LOCKFILES.flatMap((name) => [name, `**/${name}`]),
        git
      )
    ),
  ].sort()
}

/** Throws when npm wrote its report for an error, or wrote none. */
function checkReport(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) throw new Error('npm audit wrote no report')
  if (report.error) {
    const { code, summary } = report.error
    throw new Error(
      `npm audit failed${code ? ` (${code})` : ''}${summary ? `: ${String(summary).split('\n')[0]}` : ''}`
    )
  }
  if (!report.vulnerabilities || typeof report.vulnerabilities !== 'object')
    throw new Error('npm audit wrote a report without vulnerabilities')
}

/** npm's `fixAvailable` in words. */
function fixText(fix) {
  if (fix && typeof fix === 'object') return `${fix.name}@${fix.version}${fix.isSemVerMajor ? ' (major)' : ''}`
  return fix === true ? 'npm audit fix' : 'none yet'
}

/**
 * The blocking advisories in one `npm audit --json` report, one per package and GHSA id. Only an advisory's own
 * entry counts (an object in `via`); a string in `via` names the package it comes through, which has its own entry.
 * Throws on a report npm wrote for an error.
 */
export function findings(report, lockfile) {
  checkReport(report)
  const out = []
  for (const vulnerability of Object.values(report.vulnerabilities)) {
    for (const via of Array.isArray(vulnerability?.via) ? vulnerability.via : []) {
      if (!via || typeof via !== 'object' || !BLOCKING.has(via.severity)) continue
      out.push({
        lockfile,
        package: String(via.name ?? vulnerability.name ?? ''),
        ghsa: String(via.url ?? '').match(/GHSA(?:-[0-9a-z]{4}){3}/i)?.[0] ?? `npm-${via.source}`,
        severity: via.severity,
        title: String(via.title ?? ''),
        range: String(via.range ?? ''),
        url: String(via.url ?? ''),
        fix: fixText(vulnerability.fixAvailable),
      })
    }
  }
  return out
}

const GHSA_IN = /GHSA(?:-[0-9a-z]{4}){3}/i
export const OLD_PNPM_LOCKFILE = 'OLD_PNPM_LOCKFILE'

/**
 * The blocking advisories in one `pnpm audit --json` report, one per package and GHSA id. pnpm 10, 11 and 12 write
 * the same `advisories` map (checked 2026-12-23 against pnpm 10.34.10, 11.29.1 and 12.30.1): `module_name`,
 * `severity`, `github_advisory_id`, `url`, `vulnerable_versions` and `patched_versions`. An advisory without a
 * GHSA id keys on `npm-<id>`, as npm's does, so a package moving between the two lockfiles adds nothing.
 * Throws on a report pnpm wrote for an error (`{ "error": { "code", "message" } }`), or on none.
 */
export function pnpmFindings(report, lockfile) {
  checkPnpmReport(report)
  return Object.values(report.advisories)
    .filter((advisory) => advisory && typeof advisory === 'object' && BLOCKING.has(advisory.severity))
    .map((advisory) => pnpmFinding(advisory, lockfile))
}

/** Throws when pnpm wrote its report for an error, or wrote none. */
function checkPnpmReport(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) throw new Error('pnpm audit wrote no report')
  if (report.error) {
    const { code, message } = report.error
    throw new Error(
      `pnpm audit failed${code ? ` (${code})` : ''}${message ? `: ${String(message).split('\n')[0]}` : ''}`
    )
  }
  if (!report.advisories || typeof report.advisories !== 'object' || Array.isArray(report.advisories))
    throw new Error('pnpm audit wrote a report without advisories')
}

/** One blocking advisory of a pnpm report, in the shape npm's findings take. */
function pnpmFinding(advisory, lockfile) {
  const own = String(advisory.github_advisory_id ?? '')
  const patched = String(advisory.patched_versions ?? '').trim()
  return {
    lockfile,
    package: String(advisory.module_name ?? ''),
    ghsa: (GHSA.test(own) ? own : String(advisory.url ?? '').match(GHSA_IN)?.[0]) ?? `npm-${advisory.id}`,
    severity: advisory.severity,
    title: String(advisory.title ?? ''),
    range: String(advisory.vulnerable_versions ?? ''),
    url: String(advisory.url ?? ''),
    // npm's registry writes `<0.0.0` for an advisory no version fixes.
    fix: patched && patched !== '<0.0.0' ? `${advisory.module_name} ${patched}` : 'none yet',
  }
}

/** Parses an audit's JSON and turns it into findings, naming the lockfile in any error. */
function parsed(tool, lockfile, result, toFindings) {
  if (result.error)
    throw new Error(`${tool} audit could not run for ${lockfile}: ${result.error.message}`, { cause: result.error })
  let report
  try {
    report = JSON.parse(result.stdout)
  } catch {
    const detail = String(result.stderr ?? '')
      .trim()
      .split('\n')
      .pop()
    throw new Error(`${tool} audit wrote no JSON for ${lockfile} (exit ${result.status})${detail ? `: ${detail}` : ''}`)
  }
  try {
    return toFindings(report, lockfile)
  } catch (error) {
    throw new Error(`${error.message} (${lockfile})`, { cause: error })
  }
}

/**
 * Throws unless every YAML document in a pnpm-lock.yaml says lockfileVersion 9 (pnpm 9 and later; pnpm 10's lockfile
 * can hold two documents, its package manager's and the project's). pnpm 10 and 11 report no advisory at all for a
 * lockfileVersion 6 file (pnpm 8), and pnpm 12 can't load it, so an older or unrecognised lockfile fails the check.
 * The error carries `code` OLD_PNPM_LOCKFILE: on the base alone, main reads such a lockfile as having no advisories.
 */
export function checkPnpmLockfile(text, lockfile) {
  const versions = [...String(text).matchAll(/^lockfileVersion:\s*['"]?([^'"\s]+)['"]?\s*$/gm)].map((m) => m[1])
  const old = versions.find((v) => !/^9(?:\.\d+)?$/.test(v))
  if (!versions.length || old !== undefined)
    throw Object.assign(
      new Error(
        `${lockfile} has lockfileVersion ${old ?? 'none'}; this check reads lockfileVersion 9 (pnpm 9 and later), so upgrade it with pnpm install`
      ),
      { code: OLD_PNPM_LOCKFILE }
    )
}

/**
 * `pnpm audit --json` on a copy of one pnpm-lock.yaml, alone in a temporary folder with an empty package.json: the
 * package.json stops pnpm from walking up to another project, and none of the repository's pnpm settings (an
 * `auditConfig.ignoreGhsas`, a `packageManager` pin) come along. pnpm exits 1 when it finds advisories, so the JSON
 * decides.
 */
export function runPnpmAudit(dir, lockfile, spawn = spawnSync) {
  checkPnpmLockfile(readFileSync(join(dir, lockfile), 'utf8'), lockfile)
  const work = mkdtempSync(join(tmpdir(), 'governance-advisories-'))
  try {
    copyFileSync(join(dir, lockfile), join(work, 'pnpm-lock.yaml'))
    writeFileSync(join(work, 'package.json'), '{ "name": "governance-advisories-audit", "private": true }\n')
    const result = spawn('pnpm', ['audit', '--json', '--audit-level', 'low'], {
      cwd: work,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      timeout: AUDIT_TIMEOUT_MS,
    })
    return parsed('pnpm', lockfile, result, pnpmFindings)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

/** `npm audit --package-lock-only --json` beside one lockfile. npm exits 1 when it finds advisories, so the JSON decides. */
export function runAudit(dir, lockfile, spawn = spawnSync) {
  const result = spawn('npm', ['audit', '--package-lock-only', '--json'], {
    cwd: join(dir, dirname(lockfile)),
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    timeout: AUDIT_TIMEOUT_MS,
  })
  return parsed('npm', lockfile, result, findings)
}

/** One lockfile's audit, by its package manager. */
export const auditLockfile = (dir, lockfile, spawn = spawnSync) =>
  basename(lockfile) === 'pnpm-lock.yaml' ? runPnpmAudit(dir, lockfile, spawn) : runAudit(dir, lockfile, spawn)

/** Every blocking advisory under `dir`, from each lockfile Git tracks there. */
export function auditTree(dir, { audit = auditLockfile, list = auditedLockfiles } = {}) {
  return list(dir).flatMap((lockfile) => audit(dir, lockfile))
}

/** One key per package and advisory, wherever the lockfile is: moving a lockfile adds nothing. */
export const keyOf = (finding) => `${finding.package}\t${finding.ghsa}`

/** The pnpm the workflow installs when the root package.json's `packageManager` names none (lockfile v9, like 10 and 11). */
export const DEFAULT_PNPM = '12.30.1'
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

/**
 * The pnpm version to install for `dir`: nothing without a tracked pnpm-lock.yaml, else the exact version the root
 * package.json's `packageManager` names (`pnpm@11.28.7`, any `+sha512.…` hash dropped), else DEFAULT_PNPM.
 * `warn` hears why a `packageManager` was not used.
 */
export function pnpmVersion(dir, { git = execFileSync, warn = () => {} } = {}) {
  if (!pnpmLockfiles(dir, git).length) return ''
  const path = join(dir, 'package.json')
  let manager
  try {
    manager = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8'))?.packageManager : undefined
  } catch {
    warn(`package.json is not valid JSON, so pnpm ${DEFAULT_PNPM} audits pnpm-lock.yaml.`)
    return DEFAULT_PNPM
  }
  if (typeof manager !== 'string' || !manager.startsWith('pnpm@')) return DEFAULT_PNPM
  const version = manager.slice('pnpm@'.length).split('+')[0]
  if (VERSION.test(version)) return version
  warn(`packageManager "${manager}" names no exact pnpm version, so pnpm ${DEFAULT_PNPM} audits pnpm-lock.yaml.`)
  return DEFAULT_PNPM
}

/** The repository's allow list, checked. Returns { active: Set<ghsa>, expired: entries }. Throws on a bad file. */
export function readAllow(text, today = new Date()) {
  if (text === null || text === undefined) return { active: new Set(), expired: [] }
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error(`${ALLOW_FILE} is not valid JSON`)
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.allow))
    throw new Error(`${ALLOW_FILE} must be an object with an "allow" list`)
  const day = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())
  const active = new Set()
  const expired = []
  data.allow.forEach((entry, i) => {
    const where = `${ALLOW_FILE} entry ${i + 1}`
    if (!entry || typeof entry !== 'object') throw new Error(`${where} is not an object`)
    if (typeof entry.ghsa !== 'string' || !GHSA.test(entry.ghsa)) throw new Error(`${where} needs a "ghsa" id`)
    if (typeof entry.reason !== 'string' || !entry.reason.trim()) throw new Error(`${where} needs a "reason"`)
    const expires =
      typeof entry.expires === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(entry.expires)
        ? Date.parse(`${entry.expires}T00:00:00Z`)
        : NaN
    if (!Number.isFinite(expires) || new Date(expires).toISOString().slice(0, 10) !== entry.expires)
      throw new Error(`${where} needs an "expires" date (YYYY-MM-DD)`)
    if (expires - day > MAX_ALLOW_DAYS * DAY_MS)
      throw new Error(`${where} expires more than ${MAX_ALLOW_DAYS} days from today`)
    if (expires < day) expired.push(entry)
    else active.add(entry.ghsa)
  })
  return { active, expired }
}

const readAllowFile = (dir) => {
  const path = join(dir, ALLOW_FILE)
  return existsSync(path) ? readFileSync(path, 'utf8') : null
}

/** The advisories in `head` that `base` does not have and the allow list does not cover. */
export function compare(head, base, allowed = new Set()) {
  const before = new Set(base.map(keyOf))
  const seen = new Set()
  const added = []
  const allowedHits = []
  for (const finding of head) {
    const key = keyOf(finding)
    if (before.has(key) || seen.has(key)) continue
    seen.add(key)
    if (allowed.has(finding.ghsa)) allowedHits.push(finding)
    else added.push(finding)
  }
  return { added, allowed: allowedHits, inherited: new Set(head.filter((f) => before.has(keyOf(f))).map(keyOf)).size }
}

/** Markdown for the step summary. */
export function summary({ added, allowed, inherited, lockfiles: files }) {
  const out = ['## Dependency advisories', '']
  if (!files.length)
    return `${[...out, 'No pnpm-lock.yaml, and no package-lock.json with a package.json beside it, is tracked here, so there is nothing to audit.'].join('\n')}\n`
  out.push(`Audited ${files.map((f) => `\`${f}\``).join(', ')} at the change and at its base.`, '')
  if (added.length) {
    out.push(
      `**${added.length} high or critical advisory(ies) added by this change:**`,
      '',
      '| Package | Advisory | Severity | Vulnerable | Fix | Lockfile |',
      '| --- | --- | --- | --- | --- | --- |'
    )
    for (const f of added)
      out.push(
        `| ${cell(f.package)} | [${cell(f.ghsa)}](${f.url.replace(/[()\s]/g, '')}) ${cell(f.title)} | ${cell(f.severity)} | ${cell(f.range)} | ${cell(f.fix)} | ${cell(f.lockfile)} |`
      )
    out.push(
      '',
      "Move to a patched version (or an `overrides` entry: package.json for npm, pnpm-workspace.yaml for pnpm), or drop the dependency. Only when there is no fix and it can't wait: a time-boxed entry in `governance/advisories-allow.json` with the reason."
    )
  } else out.push('This change adds no high or critical advisory.')
  if (allowed.length)
    out.push('', `Allowed by ${ALLOW_FILE}: ${allowed.map((f) => `${cell(f.package)} ${cell(f.ghsa)}`).join(', ')}.`)
  if (inherited)
    out.push(
      '',
      `${inherited} high or critical advisory(ies) are already on the base. They don't fail this check: the hub's Upkeep ledger tracks every open Dependabot alert and routes it as work.`
    )
  return `${out.join('\n')}\n`
}

function parseArgs(argv) {
  const [command, ...rest] = argv
  const options = { command, head: '.' }
  for (let i = 0; i < rest.length; i += 1) {
    const flag = rest[i]
    if (flag === '--base' || flag === '--head') {
      const value = rest[(i += 1)]
      if (!value) throw new Error(`${flag} needs a directory`)
      options[flag.slice(2)] = value
    } else throw new Error(`unknown argument: ${flag}`)
  }
  return options
}

export function main(argv = process.argv.slice(2), { log = console.log, error = console.error, audit, today } = {}) {
  let options
  try {
    options = parseArgs(argv)
    if (options.command === 'allow-ghsas') {
      log([...readAllow(readAllowFile(options.head), today).active].sort().join(','))
      return 0
    }
    if (options.command === 'pnpm-version') {
      log(
        pnpmVersion(options.head, {
          warn: (message) => error(`::warning title=Dependency advisories::${annotation(message)}`),
        })
      )
      return 0
    }
    if (options.command !== 'diff' || !options.base)
      throw new Error('usage: dependency-advisories.mjs diff --base <dir> [--head <dir>] | allow-ghsas | pnpm-version')
  } catch (e) {
    error(`::error title=Dependency advisories::${annotation(e.message)}`)
    return 2
  }
  try {
    const { active, expired } = readAllow(readAllowFile(options.head), today)
    for (const entry of expired)
      error(
        `::warning title=Dependency advisories::${ALLOW_FILE} allows ${entry.ghsa} only until ${entry.expires}; it no longer applies.`
      )
    const files = auditedLockfiles(options.head)
    const others = otherLockfiles(options.head)
    if (others.length)
      error(
        `::warning title=Dependency advisories::${annotation(`This check audits npm and pnpm lockfiles only, so ${others.join(', ')} ${others.length > 1 ? 'are' : 'is'} not checked for advisories.`)}`
      )
    const head = auditTree(options.head, { audit })
    // An old pnpm lockfile on the base must not block the change that upgrades it: the base's copy counts as having
    // no advisories, so the head's is audited in full. On the head it still fails.
    const baseAudit = (dir, lockfile) => {
      try {
        return (audit ?? auditLockfile)(dir, lockfile)
      } catch (e) {
        if (e?.code !== OLD_PNPM_LOCKFILE) throw e
        error(
          `::warning title=Dependency advisories::${annotation(`The base's ${e.message.split(';')[0]}, which this check can't read, so every advisory in the change's ${lockfile} counts as added.`)}`
        )
        return []
      }
    }
    const base = existsSync(options.base) ? auditTree(options.base, { audit: baseAudit }) : []
    const result = compare(head, base, active)
    log(summary({ ...result, lockfiles: files }))
    for (const f of result.added)
      error(
        `::error file=${property(f.lockfile)},title=Dependency advisories::${annotation(`This change adds ${f.package} with ${f.ghsa} (${f.severity}): ${f.title}. Vulnerable ${f.range}; fix: ${f.fix}.`)}`
      )
    return result.added.length ? 1 : 0
  } catch (e) {
    error(
      `::error title=Dependency advisories::${annotation(`${e.message}. The check fails closed: rerun it once the registry answers.`)}`
    )
    return 2
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main()
}
