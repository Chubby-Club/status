#!/usr/bin/env node
/**
 * CLUB-7161: the reporting half of the governance Secret scan workflow (.github/workflows/secret-scan.yml).
 * Installed and owned by governance (cursor-agent-starter); edit it there, not here.
 *
 *   node scripts/secret-scan-report.mjs summary <gitleaks.json> <ref>   redacted Markdown report on stdout
 *   node scripts/secret-scan-report.mjs file <report.md>                open, or comment on, this repository's issue
 *   node scripts/secret-scan-report.mjs resolve                         close it after a clean scan
 *
 * The report holds the rule, file, line, commit, date and gitleaks fingerprint of each finding, never the match or
 * the secret. One Linear issue per repository: its description starts with a marker naming the repository, so the
 * weekly run comments on the open one instead of filing another, and a clean run closes it.
 *
 * Env: LINEAR_API_KEY, GITHUB_REPOSITORY, GITHUB_RUN_URL. The Linear team is the install's issue prefix
 * (governance/SOURCE `issue_prefix=`, CLUB by default). A new issue goes into the team's project named by
 * governance/SOURCE `linear_project=`, or else the one named after the repository (CLUB-9466). Without a
 * `linear_project=` line and without a project of the repository's name, it goes into the hub's project (`a5box`)
 * with a workflow warning naming the fix (req-15486: a5-pnl and other installs have no project of their own). A
 * `linear_project=` naming no project, or a name matching several, fails rather than leave the issue outside every
 * project.
 *
 * Without LINEAR_API_KEY, `file` writes a workflow warning naming the run (`resolve` a notice) and exits 0: most repositories
 * hold no copy and get no new one (CLUB-8743), and keyless filing through the hub is CLUB-8677. The workflow's last
 * step still fails the run on a finding, so a finding is never green.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const LINEAR = 'https://api.linear.app/graphql'
const OPEN = ['triage', 'backlog', 'unstarted', 'started']
const ROWS = 200
/** The project a new issue goes into when the repository has neither a `linear_project=` line nor a same-named project. */
export const FALLBACK_PROJECT = 'a5box'

/** The marker that starts this repository's issue description. */
export const marker = (repository) => `<!-- governance-secret-scan:${repository} -->`

/** Linear stores Markdown and saves `_` as `\_`, so a marker is compared in both spellings. */
const startsWithMarker = (description, fingerprint) =>
  String(description ?? '')
    .trimStart()
    .replace(/\\_/g, '_')
    .startsWith(fingerprint)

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
    "(an example, a test fixture, a digest) goes into this repository's `.gitleaksignore` by its fingerprint."
  )
  return `${out.join('\n')}\n`
}

/** The Linear team key: the install's issue prefix. */
export function teamKey(source = existsSync('governance/SOURCE') ? readFileSync('governance/SOURCE', 'utf8') : '') {
  const line = source.split(/\r?\n/).find((l) => l.startsWith('issue_prefix='))
  return line ? line.slice('issue_prefix='.length).trim() : 'CLUB'
}

/**
 * The Linear project name: the install's `linear_project=` (governance/SOURCE), else the repository's name. An empty
 * line counts as none, as the installer drops it.
 */
export function projectName(
  repository,
  source = existsSync('governance/SOURCE') ? readFileSync('governance/SOURCE', 'utf8') : ''
) {
  const line = source.split(/\r?\n/).find((l) => l.startsWith('linear_project='))
  const name =
    line?.slice('linear_project='.length).trim() ||
    String(repository ?? '')
      .split('/')
      .pop()
  if (!name) throw new Error('no Linear project name: set linear_project= in governance/SOURCE')
  return name
}

/** Whether the install names its project with a non-empty `linear_project=` line. */
export function namesProject(
  source = existsSync('governance/SOURCE') ? readFileSync('governance/SOURCE', 'utf8') : ''
) {
  const line = source.split(/\r?\n/).find((l) => l.startsWith('linear_project='))
  return Boolean(line?.slice('linear_project='.length).trim())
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

const HINT = "name this repository's project with linear_project= in governance/SOURCE"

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
      {
        id: issue.id,
        state: done.id,
      }
    )
  }
  return open.map((issue) => issue.identifier)
}

/**
 * What `file` or `resolve` reports when the repository has no LINEAR_API_KEY: a workflow annotation (stderr) naming
 * the run, a warning for an unfiled finding and a notice for a clean run, and a line for the step summary (stdout).
 * Workflow command data escapes `%`, CR and LF.
 */
export function missingKey(command, runUrl) {
  const run = runUrl || 'this workflow run'
  const why =
    'This repository has no LINEAR_API_KEY (CLUB-8743 adds no new copies); keyless filing through the hub is CLUB-8677.'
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

async function main([command, ...args]) {
  if (command === 'summary') {
    const [path, ref = ''] = args
    const findings = path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : []
    process.stdout.write(summary(findings, ref))
    return
  }
  if (command !== 'file' && command !== 'resolve') throw new Error('usage: secret-scan-report.mjs summary|file|resolve')
  const apiKey = process.env.LINEAR_API_KEY ?? ''
  const repository = process.env.GITHUB_REPOSITORY ?? ''
  const runUrl = process.env.GITHUB_RUN_URL ?? ''
  if (!repository) throw new Error('GITHUB_REPOSITORY is required')
  if (!apiKey) {
    const { annotation, summary: line } = missingKey(command, runUrl)
    console.error(annotation)
    console.log(line)
    return
  }
  const api = (query, variables) => graphql(apiKey, query, variables)
  const key = teamKey()
  if (command === 'file') {
    const result = await fileIssue(api, { repository, report: readFileSync(args[0], 'utf8'), runUrl, key })
    console.log(`**Linear issue (${result.action}):** [${result.identifier}](${result.url})`)
  } else {
    const closed = await resolveIssue(api, { repository, runUrl, key })
    console.log(closed.length ? `Closed ${closed.join(', ')}` : 'No open secret scan issue to close.')
  }
}

const invoked = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
if (invoked)
  main(process.argv.slice(2)).catch((error) => {
    console.error(`::error::${error.message}`)
    process.exit(1)
  })
