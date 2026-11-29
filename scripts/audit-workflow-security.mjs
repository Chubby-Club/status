#!/usr/bin/env node
/**
 * audit-workflow-security.mjs — actionlint and zizmor over .github/workflows,
 * ratcheted per workflow file and rule (CLUB-7180, from the CLUB-7156 org audit).
 *
 * Why: the 2026-11 audit's two high findings were CI trust failures — a
 * `workflow_run` job that checked out the triggering head and ran it with the
 * production DB password, and CI jobs on a runner app that held production
 * secrets. zizmor flags the first class (dangerous-triggers, template
 * injection, credential persistence, over-broad permissions); actionlint
 * catches broken expressions, unknown runner labels and shell errors.
 *
 * Both tools must be on PATH (the workflow pins and installs them:
 * actionlint 1.7.12, zizmor 1.31.1). zizmor runs `--offline` so the result
 * does not depend on a GitHub token; actionlint's shellcheck runs at
 * warning severity and up (`SHELLCHECK_OPTS=-S warning`). shellcheck must be
 * on PATH too, on every run (CLUB-7209): actionlint skips it silently, so a
 * run without it would see no shellcheck finding, new ones included, and pass.
 * GitHub's ubuntu runners ship it.
 *
 * CLUB-7184: zizmor runs a second time as the auditor persona, keeping only
 * `secrets-outside-env` (a job that reads a secret with no `environment:`).
 * Invariant 5 puts write credentials only in main-only environments, and the
 * regular persona never reports this rule. A read-only secret that stays a
 * repository secret gets `# zizmor: ignore[secrets-outside-env]` with the
 * reason. zizmor can't see an environment's branch policy: the environment a
 * job names must allow deployments from main only. A baseline written before
 * the rule (no `rules` entry for it) reports its findings without failing,
 * so a pack upgrade never turns a consumer red; `--write-baseline` adopts it.
 *
 * Ratchet: `governance/workflow-security-baseline.json` maps
 * `<workflow file>::<tool>/<rule>` to the count that predates the check.
 * A key whose count grows (or a new key) fails. A count that shrinks is
 * reported but passes, so the PRs fixing these findings in parallel never go
 * red on each other; `--write-baseline` records the lower counts.
 *
 * Usage: node scripts/audit-workflow-security.mjs [--baseline <path>] [--write-baseline]
 *
 * Exit codes: 0 — nothing grew (or no workflows); 1 — new findings; 2 — a tool is
 * missing, crashed or was killed by a signal, or the baseline is not valid JSON.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const WORKFLOW_DIR = '.github/workflows'
// Composite actions run inside the workflows, so zizmor scans them too.
const ACTIONS_DIR = '.github/actions'

/** actionlint `-oneline` → [{ file, line, rule, message }]. */
export function parseActionlint(text) {
  const out = []
  for (const line of text.split('\n')) {
    const m = line.match(/^(.+?):(\d+):\d+: (.*) \[([\w-]+)\]$/)
    if (m) out.push({ file: m[1], line: Number(m[2]), rule: `actionlint/${m[4]}`, message: m[3] })
  }
  return out
}

/** zizmor `--format json` → [{ file, line, rule, message }] (unsuppressed findings only). */
export function parseZizmor(json) {
  const out = []
  for (const f of JSON.parse(json || '[]')) {
    if (f.ignored) continue
    const primary = f.locations?.find((l) => l.symbolic?.kind === 'Primary') ?? f.locations?.[0]
    const file = primary?.symbolic?.key?.Local?.verbatim_path ?? primary?.symbolic?.key?.Local?.given_path
    if (!file) continue
    out.push({
      file,
      line: (primary.concrete?.location?.start_point?.row ?? 0) + 1,
      rule: `zizmor/${f.ident}`,
      message: `${f.desc} (${f.determinations?.severity ?? '?'})`,
    })
  }
  return out
}

const SECRETS_OUTSIDE_ENV = 'zizmor/secrets-outside-env'
/** Rules added after the first baselines; a baseline gates one only once its `rules` lists it. */
export const LATER_RULES = Object.freeze([SECRETS_OUTSIDE_ENV])

/** The auditor-persona run's findings → only secrets-outside-env (the other auditor rules stay off). */
export function keepSecretsOutsideEnv(findings) {
  return findings.filter((f) => f.rule === SECRETS_OUTSIDE_ENV)
}

/** Splits off the findings of later rules the baseline doesn't list yet: those are reported, never gating. */
export function splitUnadopted(findings, adoptedRules = []) {
  const pending = new Set(LATER_RULES.filter((r) => !adoptedRules.includes(r)))
  return {
    gated: findings.filter((f) => !pending.has(f.rule)),
    unadopted: findings.filter((f) => pending.has(f.rule)),
  }
}

/** Findings → { '<file>::<rule>': count }. */
export function countFindings(findings) {
  const counts = {}
  for (const f of findings) counts[`${f.file}::${f.rule}`] = (counts[`${f.file}::${f.rule}`] ?? 0) + 1
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)))
}

/** { grew: [{ key, was, now }], shrank: [{ key, was, now }] } against the baseline counts. */
export function compareCounts(current, baseline) {
  const grew = []
  const shrank = []
  for (const [key, now] of Object.entries(current)) {
    const was = baseline[key] ?? 0
    if (now > was) grew.push({ key, was, now })
  }
  for (const [key, was] of Object.entries(baseline)) {
    const now = current[key] ?? 0
    if (now < was) shrank.push({ key, was, now })
  }
  return { grew, shrank }
}

function run(cmd, args, env) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } })
  if (r.error) throw new Error(`${cmd} could not run (${r.error.code ?? r.error.message}); install it first`)
  // Killed by a signal (OOM, timeout): status is null and the output is partial, never "no findings".
  if (r.status === null) throw new Error(`${cmd} was killed by ${r.signal ?? 'a signal'} before it finished`)
  return r
}

/** `runner` is injectable so tests can stand in for the tools. */
export function collectFindings(runner = run) {
  const al = runner('actionlint', ['-oneline', '-no-color'], { SHELLCHECK_OPTS: '-S warning' })
  // actionlint exits 0 clean, 1 when it found something, >1 on a crash or bad config;
  // null means a signal ended it, so its output can't be trusted as complete.
  if (al.status === null) throw new Error(`actionlint was killed by ${al.signal ?? 'a signal'} before it finished`)
  if (al.status > 1) throw new Error(`actionlint failed: ${al.stderr.trim()}`)
  // --no-exit-codes: findings exit 0, so any other status is a crash.
  const zizmor = (...persona) => {
    const zz = runner('zizmor', [
      '--offline',
      '--no-progress',
      '--no-exit-codes',
      ...persona,
      '--format',
      'json',
      '--min-severity',
      'medium',
      WORKFLOW_DIR,
      ...(existsSync(ACTIONS_DIR) ? [ACTIONS_DIR] : []),
    ])
    if (zz.status === null) throw new Error(`zizmor was killed by ${zz.signal ?? 'a signal'} before it finished`)
    if (zz.status !== 0) throw new Error(`zizmor failed: ${zz.stderr.trim()}`)
    return parseZizmor(zz.stdout)
  }
  // The regular run drops the rule, so a zizmor release that moves it out of the auditor persona can't count it twice.
  const regular = zizmor().filter((f) => f.rule !== SECRETS_OUTSIDE_ENV)
  return [...parseActionlint(al.stdout), ...regular, ...keepSecretsOutsideEnv(zizmor('--persona', 'auditor'))]
}

/** The stored baseline ({} when the file is missing); throws a readable error on bad JSON or shape. */
export function readBaseline(path) {
  if (!existsSync(path)) return {}
  let body
  try {
    body = JSON.parse(readFileSync(path, 'utf8'))
  } catch (err) {
    throw new Error(`${path} is not valid JSON (${err.message}). Fix it, or rewrite it with --write-baseline.`, {
      cause: err,
    })
  }
  const fix = 'Fix it, or rewrite it with --write-baseline.'
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error(`${path} must be a JSON object. ${fix}`)
  const { counts = {}, rules = [] } = body
  if (
    !counts ||
    typeof counts !== 'object' ||
    Array.isArray(counts) ||
    Object.values(counts).some((n) => !Number.isInteger(n))
  )
    throw new Error(`${path}: "counts" must map file::rule keys to whole numbers. ${fix}`)
  if (!Array.isArray(rules) || rules.some((r) => typeof r !== 'string'))
    throw new Error(`${path}: "rules" must be a list of rule names. ${fix}`)
  return body
}

const shellcheckOnPath = () => spawnSync('sh', ['-c', 'command -v shellcheck']).status === 0

/** `hasShellcheck` is injectable for tests. */
export function main(argv = process.argv.slice(2), { hasShellcheck = shellcheckOnPath } = {}) {
  const i = argv.indexOf('--baseline')
  const baselinePath = i >= 0 && argv[i + 1] ? argv[i + 1] : 'governance/workflow-security-baseline.json'
  if (!existsSync(WORKFLOW_DIR)) {
    console.log(`[audit-workflow-security] no ${WORKFLOW_DIR} — nothing to check.`)
    return 0
  }
  // actionlint skips shellcheck silently when it is missing: a check run would
  // miss new shellcheck findings, and a baseline written without it would drop
  // every actionlint/shellcheck key. So every run needs it (CLUB-7209).
  if (!hasShellcheck()) {
    console.error(
      '[audit-workflow-security] shellcheck is not on PATH; actionlint skips it silently, so its findings would go unchecked. Install shellcheck (brew install shellcheck, apt-get install shellcheck).'
    )
    return 2
  }
  let findings
  try {
    findings = collectFindings()
  } catch (err) {
    console.error(`[audit-workflow-security] ${err.message}`)
    return 2
  }
  const current = countFindings(findings)
  if (argv.includes('--write-baseline')) {
    const body = {
      $comment:
        'actionlint + zizmor findings per workflow file and rule that predate CLUB-7180. `rules` lists the later rules this baseline gates (CLUB-7184: zizmor/secrets-outside-env). Counts only go down: fix a finding, then run node scripts/audit-workflow-security.mjs --write-baseline.',
      rules: LATER_RULES,
      counts: current,
    }
    writeFileSync(baselinePath, `${JSON.stringify(body, null, 2)}\n`)
    console.log(
      `[audit-workflow-security] wrote ${findings.length} finding(s) in ${Object.keys(current).length} key(s) to ${baselinePath}.`
    )
    return 0
  }
  let stored
  try {
    stored = readBaseline(baselinePath)
  } catch (err) {
    console.error(`[audit-workflow-security] ${err.message}`)
    return 2
  }
  const baseline = stored.counts ?? {}
  const { gated, unadopted } = splitUnadopted(findings, stored.rules ?? [])
  if (unadopted.length) {
    console.log(
      `[audit-workflow-security] ${unadopted.length} finding(s) of ${[...new Set(unadopted.map((f) => f.rule))].join(', ')} not gated: the baseline predates the rule; run --write-baseline to adopt it.`
    )
  }
  findings = gated
  const { grew, shrank } = compareCounts(countFindings(gated), baseline)
  for (const g of grew) {
    const [file, rule] = g.key.split('::')
    console.error(`[audit-workflow-security] ${file}: ${rule} went from ${g.was} to ${g.now}:`)
    for (const f of findings.filter((x) => x.file === file && x.rule === rule))
      console.error(`  ${f.file}:${f.line} ${f.message}`)
  }
  for (const s of shrank) {
    console.log(
      `[audit-workflow-security] ${s.key} went down from ${s.was} to ${s.now}; run --write-baseline to lock it in.`
    )
  }
  if (grew.length) {
    console.error(
      '[audit-workflow-security] Fix the new findings (zizmor and actionlint docs explain each rule). A deliberate exception gets a `# zizmor: ignore[<rule>]` comment with the reason on that line.'
    )
    return 1
  }
  console.log(`[audit-workflow-security] OK — ${findings.length} finding(s), none new.`)
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(main())
