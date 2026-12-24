/**
 * Sends the staff notices to the status page. Run by .github/workflows/notices.yml, never by hand.
 *
 * A notice is a GitHub issue made from one of the two forms in .github/ISSUE_TEMPLATE. The repository
 * is public, so only issues and comments by people who can write to it count.
 */
import type { Notice } from '../src/notices.ts'
import { SERVICES } from '../src/services.ts'
import { AUDIENCE } from '../src/notices.ts'
import { DAY, HOUR, MINUTE } from '../src/time.ts'

export interface Issue {
  number: number
  title: string
  body: string | null
  created_at: string
  closed_at: string | null
  user: { login: string }
  labels: { name: string }[]
  pull_request?: unknown
}

export interface Comment {
  created_at: string
  body: string
}

/** Longest a finished notice stays in the page's history. */
const KEEP = 90 * DAY
const MAX = 30

const pacific = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
})

/** "2026-12-25 2:00 PM" in Pacific time, or null when it is not a real time written that way. */
export function pacificTime(text: string): number | null {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T,]+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(text.trim())
  if (!match) return null
  const [year, month, day, hour, minute] = match.slice(1, 6).map((n) => Number(n ?? 0)) as [
    number,
    number,
    number,
    number,
    number,
  ]
  const half = match[6]?.toLowerCase()
  if (half && (hour < 1 || hour > 12)) return null
  const hours = half ? (hour % 12) + (half === 'pm' ? 12 : 0) : hour
  // Pacific is 7 or 8 hours behind UTC. The right one reads back as the time that was written.
  for (const offset of [7, 8]) {
    const at = Date.UTC(year, month - 1, day, hours, minute) + offset * HOUR
    const read = Object.fromEntries(pacific.formatToParts(at).map((p) => [p.type, Number(p.value)]))
    if (read.month === month && read.day === day && read.hour === hours && read.minute === minute) return at
  }
  return null
}

/** The answers in an issue made from a form: GitHub writes each as "### Question" and the answer below. */
export function answers(body: string): Record<string, string> {
  const parts = body
    .replaceAll('\r\n', '\n')
    .split(/^### (.+)$/m)
    .slice(1)
  const found: Record<string, string> = {}
  for (let i = 0; i < parts.length; i += 2) {
    const answer = parts[i + 1]!.trim()
    found[parts[i]!.trim()] = answer === '_No response_' ? '' : answer
  }
  return found
}

/** The notice in an issue, null when it has nothing to show, or what the author must correct. */
export function toNotice(issue: Issue, comments: Comment[], now: number): Notice | string | null {
  const kind = issue.labels.some((l) => l.name === 'maintenance') ? 'maintenance' : 'notice'
  const given = answers(issue.body ?? '')
  const closed = issue.closed_at ? Date.parse(issue.closed_at) : null

  const text = given['Message']
  if (!text) return 'The message is empty. Use one of the two forms, and keep its headings.'
  const names = (given['Services'] ?? '').split(',').flatMap((n) => n.trim() || [])
  const sites = names.map((name) => SERVICES.find((s) => s.name === name)?.slug)
  const unknown = names.filter((_, i) => !sites[i])
  if (unknown.length) return `There is no service called ${unknown.join(', ')}. Pick from the list in the form.`

  let from = Date.parse(issue.created_at)
  let to = closed
  if (kind === 'maintenance') {
    const [start, end] = [pacificTime(given['Starts'] ?? ''), pacificTime(given['Ends'] ?? '')]
    if (start === null || end === null) {
      return 'Write the start and the end in Pacific time, like 2026-12-25 2:00 PM.'
    }
    if (end <= start) return 'The end must be after the start.'
    if (!sites.length) return 'Planned work needs at least one service.'
    if (closed !== null && closed <= start) return null
    from = start
    to = closed === null ? end : Math.min(end, closed)
  }
  if (to !== null && to < now - KEEP) return null
  const updates = comments.map((c) => ({ at: Date.parse(c.created_at), text: c.body.slice(0, 5_000) })).slice(-50)
  return { id: issue.number, kind, title: issue.title, text, from, to, sites: sites as string[], updates }
}

// ---- Talking to GitHub and to the status page ----

async function main() {
  const { GH_TOKEN, REPOSITORY, ISSUE, STATUS_URL, ACTIONS_ID_TOKEN_REQUEST_URL, ACTIONS_ID_TOKEN_REQUEST_TOKEN } =
    process.env
  const github = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(`https://api.github.com/repos/${REPOSITORY}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${GH_TOKEN}`, accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(20_000),
    })
    if (!response.ok) throw new Error(`GitHub answered ${response.status} to ${init.method ?? 'GET'} ${path}`)
    return response.json()
  }

  const writers = new Map<string, Promise<boolean>>()
  const canWrite = (login: string) => {
    const known = writers.get(login)
    if (known) return known
    const asked = github(`/collaborators/${encodeURIComponent(login)}/permission`).then(
      ({ permission }) => permission === 'admin' || permission === 'write',
      () => false
    )
    writers.set(login, asked)
    return asked
  }

  const now = Date.now()
  const since = new Date(now - KEEP).toISOString()
  const lists = await Promise.all(
    ['maintenance', 'notice'].map((label) => github(`/issues?labels=${label}&state=all&since=${since}&per_page=100`))
  )
  const issues = [...new Map(lists.flat().map((issue: Issue) => [issue.number, issue])).values()]
  const notices: Notice[] = []
  let problem = false
  for (const issue of issues.sort((a, b) => b.number - a.number)) {
    if (issue.pull_request || !(await canWrite(issue.user.login))) continue
    const all: (Comment & { user: { login: string } })[] = await github(`/issues/${issue.number}/comments?per_page=100`)
    const staff = await Promise.all(all.map((c) => canWrite(c.user.login)))
    const notice = toNotice(
      issue,
      all.filter((_, i) => staff[i]),
      now
    )
    if (typeof notice === 'string') {
      problem ||= issue.closed_at === null
      console.log(`::error::Issue ${issue.number}: ${notice}`)
      if (String(issue.number) === ISSUE && issue.closed_at === null) {
        const body = `This is not on the status page yet. ${notice} Edit the issue and it is sent again.`
        await github(`/issues/${issue.number}/comments`, { method: 'POST', body: JSON.stringify({ body }) })
      }
    } else if (notice) notices.push(notice)
  }

  const identity = await fetch(`${ACTIONS_ID_TOKEN_REQUEST_URL}&audience=${encodeURIComponent(AUDIENCE)}`, {
    headers: { authorization: `Bearer ${ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
    signal: AbortSignal.timeout(20_000),
  })
  if (!identity.ok) throw new Error(`GitHub gave no identity token: ${identity.status}`)
  const { value } = (await identity.json()) as { value: string }
  const sent = await fetch(`${STATUS_URL}/api/notices`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${value}`, 'content-type': 'application/json' },
    body: JSON.stringify(notices.slice(0, MAX)),
    signal: AbortSignal.timeout(20_000),
  })
  if (!sent.ok) throw new Error(`The status page answered ${sent.status}: ${(await sent.text()).slice(0, 300)}`)
  console.log(`Sent ${Math.min(notices.length, MAX)} notices. The page shows them within ${MINUTE / 1000} seconds.`)
  if (problem) process.exitCode = 1
}

if (import.meta.main) await main()
