import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { answers, main, pacificTime, toNotice, type Issue } from '../scripts/notices.ts'
import { parseNotices, type Notice } from '../src/notices.ts'
import { SERVICES } from '../src/services.ts'
import { DAY, HOUR } from '../src/time.ts'

const NOW = Date.parse('2026-12-24T20:00:00Z')
const body = (over: Record<string, string> = {}) =>
  Object.entries({
    Message: 'Booking is off while we move.',
    Services: 'Reservations, PLUS',
    Starts: '2026-12-25 2:00 PM',
    Ends: '2026-12-25 4:30 pm',
    ...over,
  })
    .map(([question, answer]) => `### ${question}\r\n\r\n${answer || '_No response_'}`)
    .join('\r\n\r\n')
const issue = (over: Partial<Issue> = {}): Issue => ({
  number: 9,
  title: 'Moving reservations',
  body: body(),
  created_at: '2026-12-24T18:00:00Z',
  closed_at: null,
  user: { login: 'staff' },
  labels: [{ name: 'maintenance' }],
  ...over,
})

test('reads Pacific times, in winter and in summer', () => {
  const iso = (text: string) => {
    const at = pacificTime(text)
    return at === null ? null : new Date(at).toISOString()
  }
  assert.equal(iso('2026-12-25 2:00 PM'), '2026-12-25T22:00:00.000Z')
  assert.equal(iso('2026-07-04 2:00 pm'), '2026-07-04T21:00:00.000Z')
  assert.equal(iso('2026-12-25 14:30'), '2026-12-25T22:30:00.000Z')
  assert.equal(iso('2026-12-25 12 AM'), '2026-12-25T08:00:00.000Z')
  assert.equal(iso('2026-12-25 12:15 pm'), '2026-12-25T20:15:00.000Z')
  // The hour that daylight saving skips, impossible dates, and other ways to write a time.
  for (const bad of ['2026-03-08 2:30 AM', '2026-02-30 1:00 PM', '2026-12-25 14:00 PM', 'tomorrow', '12/25/26', '']) {
    assert.equal(iso(bad), null, bad)
  }
})

test('planned work becomes a notice the page accepts', () => {
  const notice = toNotice(issue(), [{ created_at: '2026-12-25T23:00:00Z', body: 'Half way.' }], NOW) as Notice
  assert.deepEqual(notice.sites, ['reservations', 'plus'])
  assert.equal(notice.from, Date.parse('2026-12-25T22:00:00Z'))
  assert.equal(notice.to, Date.parse('2026-12-26T00:30:00Z'))
  assert.deepEqual(parseNotices([notice], new Set(SERVICES.map((s) => s.slug))), [notice])
})

test('closing planned work ends it early, or cancels it', () => {
  const early = toNotice(issue({ closed_at: '2026-12-25T23:00:00Z' }), [], NOW) as Notice
  assert.equal(early.to, Date.parse('2026-12-25T23:00:00Z'))
  assert.equal(toNotice(issue({ closed_at: '2026-12-25T21:00:00Z' }), [], NOW), null)
})

test('a notice runs from when it was posted until it is closed', () => {
  const posted = issue({ labels: [{ name: 'notice' }], body: body({ Services: '', Starts: '', Ends: '' }) })
  const notice = toNotice(posted, [], NOW) as Notice
  assert.deepEqual([notice.kind, notice.from, notice.to, notice.sites], ['notice', NOW - 2 * HOUR, null, []])
  assert.equal(toNotice({ ...posted, closed_at: new Date(NOW - 91 * DAY).toISOString() }, [], NOW), null)
})

test('says what to correct', () => {
  const problem = (over: Record<string, string>) => String(toNotice(issue({ body: body(over) }), [], NOW))
  assert.match(problem({ Starts: 'at noon' }), /like 2026-12-25 2:00 PM/)
  assert.match(problem({ Ends: '2026-12-25 1:00 PM' }), /after the start/)
  assert.match(problem({ Services: 'Google' }), /no service called Google/)
  assert.match(problem({ Services: '' }), /at least one service/)
  assert.match(problem({ Message: '' }), /message is empty/)
  assert.match(problem({ Message: 'x'.repeat(5_001) }), /message is longer than 5000/)
  assert.match(String(toNotice(issue({ title: 'x'.repeat(201) }), [], NOW)), /title is longer than 200/)
  assert.match(String(toNotice(issue({ body: null }), [], NOW)), /message is empty/)
})

test('the forms ask what the script reads, and list every service', () => {
  const read = (name: string) => readFileSync(new URL(`../../.github/ISSUE_TEMPLATE/${name}`, import.meta.url), 'utf8')
  const [work, notice] = [read('planned-work.yml'), read('notice.yml')]
  for (const form of [work, notice]) {
    const listed = [...form.matchAll(/^ {8}- (.+)$/gm)].map((m) => m[1])
    assert.deepEqual(
      listed,
      SERVICES.map((s) => s.name)
    )
    for (const question of Object.keys(answers(body())).slice(0, 2))
      assert.match(form, new RegExp(`label: ${question}$`, 'm'))
  }
  for (const question of ['Starts', 'Ends']) assert.match(work, new RegExp(`label: ${question}$`, 'm'))
  assert.match(work, /^labels: \[maintenance\]$/m)
  assert.match(notice, /^labels: \[notice\]$/m)
})

/** Runs the whole script against a pretend GitHub, and returns the notices it sent to the page. */
async function run(github: (path: string) => [number, unknown] | undefined) {
  const real = globalThis.fetch
  let sent: Notice[] | null = null
  Object.assign(process.env, {
    REPOSITORY: 'o/r',
    STATUS_URL: 'https://page.test',
    ACTIONS_ID_TOKEN_REQUEST_URL: 'https://identity.test/?a=1',
  })
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url.startsWith('https://identity.test')) return Response.json({ value: 'token' })
    if (url === 'https://page.test/api/notices') {
      sent = JSON.parse(String(init!.body))
      return Response.json({})
    }
    const path = url.replace('https://api.github.com/repos/o/r', '')
    const [status, answer] = github(path) ?? [200, path.startsWith('/issues?labels=maintenance') ? [issue()] : []]
    return Response.json(answer, { status })
  }
  try {
    await main()
  } finally {
    globalThis.fetch = real
  }
  return sent as Notice[] | null
}
const permission =
  (status: number, value = '') =>
  (path: string): [number, unknown] | undefined =>
    path.startsWith('/collaborators/') ? [status, { permission: value }] : undefined

test('only people who can write here are heard', async () => {
  assert.equal((await run(permission(200, 'write')))?.length, 1)
  assert.equal((await run(permission(200, 'read')))?.length, 0)
  assert.equal((await run(permission(404)))?.length, 0)
})

test('when GitHub fails, or a label is missing, the page keeps the notices it has', async () => {
  await assert.rejects(run(permission(502)), /502/)
  await assert.rejects(
    run((path) => (path === '/labels/notice' ? [404, {}] : permission(200, 'write')(path))),
    /404/
  )
})
