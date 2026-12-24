#!/usr/bin/env node
/**
 * CLUB-7161: the reporting half of the governance Secret scan workflow (.github/workflows/secret-scan.yml).
 * Installed and owned by governance (cursor-agent-starter); edit it there, not here.
 *
 *   node scripts/secret-scan-report.mjs summary <gitleaks.json> <ref>   redacted Markdown report on stdout
 *   node scripts/secret-scan-report.mjs file <gitleaks.json>            open, or comment on, this repository's issue
 *   node scripts/secret-scan-report.mjs resolve                         close it after a clean scan
 *   node scripts/secret-scan-report.mjs file-with-key <report.md>       the same two, with LINEAR_API_KEY, for a
 *   node scripts/secret-scan-report.mjs resolve-with-key                repository whose default branch is not main
 *
 * The report holds the rule, file, line, commit, date and gitleaks fingerprint of each finding, never the match or
 * the secret. A fingerprint names a commit, and the history scan reports only commits on the default branch, so
 * triaging one into .gitleaksignore holds. A pull request's own commits never reach that branch under a squash merge:
 * a finding there takes a `gitleaks:allow` comment on its line, and the workflow's diff job fails a PR whose
 * .gitleaksignore names one of its own commits (CLUB-11926).
 *
 * `file` and `resolve` go through the hub, which holds the one Linear credential (CLUB-8677): the job requests its
 * GitHub Actions OIDC token for the hub route's own audience and POSTs to
 * https://api.chubbyclub.com/api/v1/integration/linear/secret-scan. The repository holds no Linear key. The hub
 * verifies the token (this repository's `.github/workflows/secret-scan.yml` on refs/heads/main, a schedule or
 * workflow_dispatch run, a GitHub-hosted runner), takes the repository and run from it, and writes the CLUB issue,
 * its marker, title, report and run link itself. `file` sends each finding as five fields only (rule, file, line,
 * commit, date), at most 200 rows plus the total, and the install's `linear_project=` name when it has one; never the
 * match or the secret.
 * Env: ACTIONS_ID_TOKEN_REQUEST_URL and ACTIONS_ID_TOKEN_REQUEST_TOKEN (set by the runner when the job has
 * `id-token: write`), GITHUB_REPOSITORY. A 429 means Linear's rate limit: rerun the workflow with workflow_dispatch.
 *
 * The project of a new issue is the same on both paths (CLUB-9466): the team's project named by governance/SOURCE
 * `linear_project=`, or else the one named after the repository. Without a `linear_project=` line and without a
 * project of the repository's name, it goes into the hub's project (`a5box`) with a workflow warning naming the fix
 * (req-15486: a5-pnl and other installs have no project of their own); through the hub, that is a second request
 * naming `a5box` after the hub answers `unmapped`, which it does before writing anything. A `linear_project=` naming no
 * project, or a name matching several, fails rather than leave the issue outside every project.
 *
 * The hub accepts only refs/heads/main, so a repository whose default branch has another name keeps the previous
 * path until the hub has a successor for it: `file-with-key` and `resolve-with-key` call Linear with the repository's
 * own LINEAR_API_KEY (env LINEAR_API_KEY, GITHUB_REPOSITORY, GITHUB_RUN_URL; the team is the install's issue prefix,
 * governance/SOURCE `issue_prefix=`, CLUB by default). One Linear issue per repository either way: its description
 * starts with the same marker, so a run comments on the open one instead of filing another, and a clean run closes
 * it. Without the key they warn naming the run (a notice for a clean run) and exit 0; the workflow's last step still
 * fails the run on a finding, so a finding is never green.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const HUB_URL = 'https://api.chubbyclub.com/api/v1/integration/linear/secret-scan'
export const AUDIENCE = 'urn:chubby-club:a5box:linear-secret-scan'
const ROWS = 200
const OIDC_TIMEOUT_MS = 30_000
// The hub answers within its 60-second route limit.
const HUB_TIMEOUT_MS = 75_000
/** The project a new issue goes into when the repository has neither a `linear_project=` line nor a same-named project. */
export const FALLBACK_PROJECT = 'a5box'
const HINT = "name this repository's project with linear_project= in governance/SOURCE"
const SOURCE_TEXT = () => (existsSync('governance/SOURCE') ? readFileSync('governance/SOURCE', 'utf8') : '')

const cell = (value) =>
  String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[|`]/g, (c) => `\\${c}`)
// A backslash is literal inside a code span, so a backtick there becomes a quote; GFM tables still read `\|`.
const code = (value) =>
  `\`${String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/`/g, "'")
    .replace(/\|/g, '\\|')}\``

/** Redacted Markdown for a gitleaks JSON report (an array of findings). Never includes Match or Secret. */
export function summary(findings, ref) {
  const rows = Array.isArray(findings) ? findings : []
  const out = [`## Secret scan: ${rows.length} finding(s) in the history of ${code(ref)}`, '']
  if (!rows.length) return `${out.join('\n')}\n`
  out.push('| Rule | File | Line | Commit | Date | Fingerprint |', '| --- | --- | --- | --- | --- | --- |')
  for (const r of rows.slice(0, ROWS))
    out.push(
      `| ${cell(r.RuleID)} | ${code(r.File)} | ${Number(r.StartLine) || ''} | ${cell(String(r.Commit ?? '').slice(0, 10))} | ${cell(String(r.Date ?? '').slice(0, 10))} | ${code(r.Fingerprint)} |`
    )
  if (rows.length > ROWS) out.push('', `${rows.length - ROWS} more finding(s) are in the workflow run's log.`)
  out.push(
    '',
    'Each is a real credential until shown otherwise: revoke and rotate it. A finding shown to be no credential',
    "(an example, a test fixture, a digest) goes into this repository's `.gitleaksignore` by its fingerprint, which",
    'names its commit. `.gitleaksignore` fingerprints only name commits already on the default branch: a pull',
    "request's own commits reach it under a new squash commit, so a finding in them takes a `gitleaks:allow` comment",
    'on its line instead (CLUB-11926).'
  )
  return `${out.join('\n')}\n`
}

/** The install's `linear_project=` name (governance/SOURCE), trimmed, or '' without one. */
export function sourceProject(source = SOURCE_TEXT()) {
  const line = source.split(/\r?\n/).find((l) => l.startsWith('linear_project='))
  return line?.slice('linear_project='.length).trim() ?? ''
}

/**
 * The `file` request body: each finding projected to the five fields the hub accepts, at most 200 rows, the total,
 * and `linearProject` when one is named. Built field by field, so gitleaks' Match, Secret or any other key never
 * leaves the runner.
 */
export function filePayload(findings, linearProject = '') {
  const rows = Array.isArray(findings) ? findings : []
  const text = (value) => (typeof value === 'string' ? value : undefined)
  return {
    action: 'file',
    findings: rows.slice(0, ROWS).map((r) => ({
      rule: text(r?.RuleID),
      // The hub shows a path over 300 characters as "(not shown)"; sending it would only grow the body.
      file: text(r?.File)?.length > 300 ? undefined : text(r?.File),
      line: Number.isInteger(r?.StartLine) ? r.StartLine : undefined,
      commit: text(r?.Commit),
      date: text(r?.Date),
    })),
    total: rows.length,
    ...(linearProject ? { linearProject } : {}),
  }
}

/** The job's GitHub Actions OIDC token for the hub route's audience. */
export async function oidcToken(env = process.env, fetchImpl = fetch) {
  const url = env.ACTIONS_ID_TOKEN_REQUEST_URL
  const bearer = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN
  if (!url || !bearer)
    throw new Error('no GitHub Actions OIDC token: the history job needs `permissions: id-token: write`')
  const request = new URL(url)
  request.searchParams.set('audience', AUDIENCE)
  let res
  try {
    res = await fetchImpl(request, {
      headers: { Authorization: `Bearer ${bearer}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(OIDC_TIMEOUT_MS),
    })
  } catch (error) {
    throw new Error(`GitHub Actions OIDC token request failed: ${error?.name ?? 'error'}`, { cause: error })
  }
  const json = await res.json().catch(() => null)
  if (!res.ok || typeof json?.value !== 'string' || !json.value)
    throw new Error(`GitHub Actions OIDC token request failed: HTTP ${res.status}`)
  return json.value
}

/** The hub's error envelope as `code: message, request_id`, for an annotation; nothing else from the body. */
const hubError = (json) => {
  const error = json?.error
  const text = (v) => (typeof v === 'string' && v ? v : '')
  const detail = [text(error?.code), text(error?.message)].filter(Boolean).join(': ')
  const id = text(error?.request_id)
  return [detail, id]
    .filter(Boolean)
    .join(', ')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 300)
}

/** POST one action to the hub route with the OIDC token. Returns the hub's `data`. */
export async function postToHub(token, body, fetchImpl = fetch) {
  let res
  try {
    res = await fetchImpl(HUB_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(HUB_TIMEOUT_MS),
    })
  } catch (error) {
    throw new Error(
      `the hub could not be reached (${error?.name ?? 'error'}); rerun this workflow with workflow_dispatch`,
      { cause: error }
    )
  }
  const json = await res.json().catch(() => null)
  if (res.status === 429)
    throw new Error("Linear's rate limit was reached at the hub; rerun this workflow with workflow_dispatch")
  if (!res.ok || !json?.data) {
    const detail = hubError(json)
    const kind = json?.error?.details?.kind
    const message = json?.error?.message
    throw Object.assign(new Error(`the hub answered HTTP ${res.status}${detail ? ` (${detail})` : ''}`), {
      status: res.status,
      kind: typeof kind === 'string' ? kind : undefined,
      hubMessage: typeof message === 'string' ? message : '',
    })
  }
  return json.data
}

/**
 * File through the hub. When the install names no project and the hub finds no project named after the repository
 * (`unmapped` with "no CLUB project is named", answered before any write), file again into FALLBACK_PROJECT with a
 * warning, as the key path does. Several same-named projects stay ambiguous and fail, as on the key path.
 */
export async function fileThroughHub(findings, env = process.env, fetchImpl = fetch, source = SOURCE_TEXT()) {
  const named = sourceProject(source)
  const body = filePayload(findings, named)
  try {
    return await postToHub(await oidcToken(env, fetchImpl), body, fetchImpl)
  } catch (error) {
    if (named || error?.kind !== 'unmapped' || !/^no CLUB project is named\b/.test(error.hubMessage ?? '')) throw error
  }
  const name = String(env.GITHUB_REPOSITORY ?? '')
    .split('/')
    .pop()
  console.error(
    `::warning title=Secret scan Linear project::No Linear project named ${name || 'after this repository'} in team CLUB, so the issue goes into ${FALLBACK_PROJECT}. To file it elsewhere, ${HINT}.`
  )
  return postToHub(await oidcToken(env, fetchImpl), { ...body, linearProject: FALLBACK_PROJECT }, fetchImpl)
}

/** One step-summary line for the hub's answer. */
export function describe(data) {
  const issues = (Array.isArray(data?.issues) ? data.issues : [])
    .map((i) => `[${cell(i?.identifier)}](${String(i?.url ?? '').replace(/[()\s]/g, '')})`)
    .join(', ')
  const action = String(data?.action ?? 'unknown')
  if (action === 'none') return '**Linear issue:** none open; nothing to close.'
  return `**Linear issue (${cell(action)}, posted by the hub):** ${issues || 'none'}`
}

// The LINEAR_API_KEY path, for a repository whose default branch is not main (the hub accepts only main).
const LINEAR = 'https://api.linear.app/graphql'
const OPEN = ['triage', 'backlog', 'unstarted', 'started']

/** The marker that starts this repository's issue description; the hub writes the same one. */
export const marker = (repository) => `<!-- governance-secret-scan:${repository} -->`

/** Linear stores Markdown and saves `_` as `\_`, so a marker is compared in both spellings. */
const startsWithMarker = (description, fingerprint) =>
  String(description ?? '')
    .trimStart()
    .replace(/\\_/g, '_')
    .startsWith(fingerprint)

/** The Linear team key: the install's issue prefix. */
export function teamKey(source = existsSync('governance/SOURCE') ? readFileSync('governance/SOURCE', 'utf8') : '') {
  const line = source.split(/\r?\n/).find((l) => l.startsWith('issue_prefix='))
  return line ? line.slice('issue_prefix='.length).trim() : 'CLUB'
}

/**
 * The Linear project name: the install's `linear_project=` (governance/SOURCE), else the repository's name. An empty
 * line counts as none, as the installer drops it.
 */
export function projectName(repository, source = SOURCE_TEXT()) {
  const name =
    sourceProject(source) ||
    String(repository ?? '')
      .split('/')
      .pop()
  if (!name) throw new Error('no Linear project name: set linear_project= in governance/SOURCE')
  return name
}

/** Whether the install names its project with a non-empty `linear_project=` line. */
export function namesProject(source = SOURCE_TEXT()) {
  return Boolean(sourceProject(source))
}

export async function graphql(apiKey, query, variables, fetchImpl = fetch) {
  const res = await fetchImpl(LINEAR, {
    method: 'POST',
    headers: { Authorization: apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  })
  const json = await res.json().catch(() => null)
  if (!res.ok || !json || json.errors?.length)
    throw new Error(`Linear ${res.status}: ${JSON.stringify(json?.errors ?? json).slice(0, 300)}`)
  return json.data
}

async function findTeam(api, key) {
  const data = await api(`query ($key: String!) { teams(filter: { key: { eq: $key } }) { nodes { id } } }`, { key })
  const id = data?.teams?.nodes?.[0]?.id
  if (!id) throw new Error(`no Linear team with key ${key}`)
  return id
}

/** The projects of this team with this name (any case). */
async function teamProjects(api, team, name) {
  const data = await api(
    `query ($name: String!) { projects(filter: { name: { eqIgnoreCase: $name } }, first: 50) { nodes { id name teams { nodes { id } } } } }`,
    { name }
  )
  return (data?.projects?.nodes ?? []).filter((p) => p?.teams?.nodes?.some((t) => t?.id === team))
}

/**
 * The id of the one team project named `name`, or, when there is none and `fallback` is set, of the one named
 * `fallback` (reported through `warn`). Fails closed when the name it settles on matches no project or several.
 */
async function findProject(api, team, name, fallback, warn) {
  const matches = await teamProjects(api, team, name)
  if (matches.length === 1) return matches[0].id
  if (matches.length) throw new Error(`more than one Linear project named ${name} in the team; ${HINT}`)
  if (!fallback || fallback.toLowerCase() === name.toLowerCase())
    throw new Error(`no Linear project named ${name} in the team; ${HINT}`)
  const fallbacks = await teamProjects(api, team, fallback)
  if (fallbacks.length !== 1)
    throw new Error(
      `no Linear project named ${name} in the team, and ${fallbacks.length ? 'more than one' : 'none'} named ${fallback}; ${HINT}`
    )
  warn(
    `::warning title=Secret scan Linear project::No Linear project named ${name} in the team, so the issue goes into ${fallback}. To file it elsewhere, ${HINT}.`
  )
  return fallbacks[0].id
}

async function openIssues(api, team, fingerprint) {
  const escaped = fingerprint.replace(/_/g, '\\_')
  const description =
    escaped === fingerprint
      ? { description: { contains: fingerprint } }
      : { or: [{ description: { contains: fingerprint } }, { description: { contains: escaped } }] }
  const data = await api(
    `query ($filter: IssueFilter!) { issues(filter: $filter, first: 20) { nodes { id identifier url description } } }`,
    { filter: { team: { id: { eq: team } }, state: { type: { in: OPEN } }, ...description } }
  )
  return (data?.issues?.nodes ?? []).filter((n) => startsWithMarker(n.description, fingerprint))
}

const comment = (api, issueId, body) =>
  api(`mutation ($input: CommentCreateInput!) { commentCreate(input: $input) { success } }`, {
    input: { issueId, body },
  })

/**
 * Comment on this repository's open issue, or file one. Returns { action, identifier, url }. `fallback` is the project
 * a new issue goes into when `project` names none: the hub's, unless the install names its project itself.
 */
export async function fileIssue(
  api,
  {
    repository,
    report,
    runUrl,
    key,
    project = projectName(repository),
    fallback = namesProject() ? '' : FALLBACK_PROJECT,
    warn = (line) => console.error(line),
  }
) {
  const fingerprint = marker(repository)
  const team = await findTeam(api, key)
  const body = `${report}\nWorkflow run: ${runUrl}\n`
  const [open] = await openIssues(api, team, fingerprint)
  if (open) {
    await comment(api, open.id, body)
    return { action: 'commented', identifier: open.identifier, url: open.url }
  }
  const projectUuid = await findProject(api, team, project, fallback, warn)
  const date = new Date().toISOString().slice(0, 10)
  const data = await api(
    `mutation ($input: IssueCreateInput!) { issueCreate(input: $input) { issue { identifier url } } }`,
    {
      input: {
        teamId: team,
        projectId: projectUuid,
        title: `Secret scan: finding in ${repository} history (${date})`,
        description: `${fingerprint}\n\n${body}`,
        priority: 1,
      },
    }
  )
  const issue = data?.issueCreate?.issue
  if (!issue) throw new Error('Linear issueCreate returned no issue')
  return { action: 'created', ...issue }
}

/** Close this repository's open issue(s) after a clean scan. Returns the identifiers closed. */
export async function resolveIssue(api, { repository, runUrl, key }) {
  const fingerprint = marker(repository)
  const team = await findTeam(api, key)
  const open = await openIssues(api, team, fingerprint)
  if (!open.length) return []
  const data = await api(
    `query ($team: ID!) { workflowStates(filter: { team: { id: { eq: $team } }, type: { eq: "completed" } }) { nodes { id name } } }`,
    { team }
  )
  const states = data?.workflowStates?.nodes ?? []
  const done = states.find((s) => s.name === 'Done') ?? states[0]
  if (!done) throw new Error('the Linear team has no completed state')
  for (const issue of open) {
    await comment(
      api,
      issue.id,
      `Closed automatically: the weekly secret scan is clean again.\n\nPassing run: ${runUrl}`
    )
    await api(
      `mutation ($id: String!, $state: String!) { issueUpdate(id: $id, input: { stateId: $state }) { success } }`,
      { id: issue.id, state: done.id }
    )
  }
  return open.map((issue) => issue.identifier)
}

/**
 * What `file-with-key` or `resolve-with-key` reports when the repository has no LINEAR_API_KEY: a workflow annotation
 * (stderr) naming the run, a warning for an unfiled finding and a notice for a clean run, and a line for the step
 * summary (stdout). Workflow command data escapes `%`, CR and LF.
 */
export function missingKey(command, runUrl) {
  const run = runUrl || 'this workflow run'
  const why =
    "This repository's default branch is not main, which the hub's keyless filing (CLUB-8677) requires, and it has no LINEAR_API_KEY (CLUB-8743 adds no new copies)."
  const text =
    command === 'file'
      ? `No Linear issue was filed for the secret scan finding(s) in ${run}. ${why} Triage the findings from this run's summary; the run stays failed.`
      : `The secret scan in ${run} is clean, but no Linear issue was checked or closed. ${why}`
  const data = text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
  return {
    annotation:
      command === 'file'
        ? `::warning title=Secret scan Linear issue not filed::${data}`
        : `::notice title=Secret scan Linear issue not checked::${data}`,
    summary: `**Linear issue:** not ${command === 'file' ? 'filed' : 'checked'}. ${why}`,
  }
}

/** `file-with-key <report.md>` or `resolve-with-key`: the LINEAR_API_KEY path. */
async function withKey(command, args, env, fetchImpl) {
  const apiKey = env.LINEAR_API_KEY ?? ''
  const repository = env.GITHUB_REPOSITORY ?? ''
  const runUrl = env.GITHUB_RUN_URL ?? ''
  if (!repository) throw new Error('GITHUB_REPOSITORY is required')
  if (!apiKey) {
    const { annotation, summary: line } = missingKey(command, runUrl)
    console.error(annotation)
    console.log(line)
    return
  }
  const api = (query, variables) => graphql(apiKey, query, variables, fetchImpl)
  const key = teamKey()
  if (command === 'file') {
    const result = await fileIssue(api, { repository, report: readFileSync(args[0], 'utf8'), runUrl, key })
    console.log(`**Linear issue (${result.action}):** [${result.identifier}](${result.url})`)
  } else {
    const closed = await resolveIssue(api, { repository, runUrl, key })
    console.log(closed.length ? `Closed ${closed.join(', ')}` : 'No open secret scan issue to close.')
  }
}

/** The CLI: `summary`, `file`, `resolve` or their `-with-key` forms. Exported so tests run it with a fake fetch. */
export async function main([command, ...args], env = process.env, fetchImpl = fetch) {
  if (command === 'summary') {
    const [path, ref = ''] = args
    const findings = path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : []
    process.stdout.write(summary(findings, ref))
    return
  }
  if (command === 'file-with-key' || command === 'resolve-with-key')
    return withKey(command.replace('-with-key', ''), args, env, fetchImpl)
  if (command !== 'file' && command !== 'resolve')
    throw new Error('usage: secret-scan-report.mjs summary|file|resolve|file-with-key|resolve-with-key')
  if (command === 'resolve') {
    console.log(describe(await postToHub(await oidcToken(env, fetchImpl), { action: 'resolve' }, fetchImpl)))
    return
  }
  const [path] = args
  if (!path || !existsSync(path)) throw new Error('usage: secret-scan-report.mjs file <gitleaks.json>')
  const findings = JSON.parse(readFileSync(path, 'utf8'))
  if (!Array.isArray(findings) || !findings.length) throw new Error('the gitleaks report holds no finding to file')
  console.log(describe(await fileThroughHub(findings, env, fetchImpl)))
}

const invoked = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
if (invoked)
  main(process.argv.slice(2)).catch((error) => {
    console.error(
      `::error title=Secret scan Linear issue::${String(error.message).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`
    )
    process.exit(1)
  })
