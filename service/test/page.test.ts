import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ceiling, feed, historyPage, home, incidentPage, notFound, servicePage, unavailable } from '../src/page.ts'
import { SERVICES } from '../src/services.ts'
import { duration, HOUR, MINUTE } from '../src/time.ts'
import { fitServices, publicData, summarize, uptime } from '../src/view.ts'
import { scene, SCENES } from './fixtures.ts'

const NOW = Date.parse('2026-12-24T23:12:00Z')
const at = (name: string) => SCENES[name]!(NOW)
const words = (html: string) =>
  html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')

test('the answer at the top, in every state', () => {
  const titles = Object.fromEntries(
    Object.entries(SCENES).map(([name, make]) => {
      const { view, now } = make(NOW)
      return [name, summarize(view, now).title]
    })
  )
  assert.deepEqual(titles, {
    up: 'Everything is working',
    history: 'Everything is working',
    down: 'Reservations is down',
    'down-many': '4 services are down',
    'down-all': 'Chubby Club is down',
    slow: 'Sign-in is slow',
    maintenance: 'Planned work is under way',
    planned: 'Everything is working',
    notice: 'Text messages with sign-in codes are late',
    stale: 'We can’t confirm right now',
    starting: 'Starting up',
  })
})

test('a view that has aged in the cache stops saying all is well', () => {
  const { view } = at('up')
  assert.equal(summarize(view, NOW + 4 * MINUTE).overall, 'up')
  assert.equal(summarize(view, NOW + 6 * MINUTE).overall, 'unknown')
  assert.match(words(home(view, NOW + 6 * MINUTE)), /Not confirmed/)
  assert.doesNotMatch(words(home(view, NOW + 6 * MINUTE)), /Working/)
})

test('an outage is said before a notice', () => {
  const { view } = at('down')
  const { notices } = at('notice').view
  assert.equal(summarize({ ...view, notices }, NOW).overall, 'down')
})

test('planned work does not hide an outage that was already running', () => {
  const from = NOW - HOUR
  const work = { id: 9, kind: 'maintenance' as const, title: 'Move', text: '', from, to: NOW + HOUR, updates: [] }
  const { view } = scene(NOW, {
    state: ({ sites }) => Object.assign(sites.plus!, { status: 'down', ok: false, since: from - HOUR }),
    notices: [{ ...work, sites: ['plus'] }],
  })
  assert.equal(summarize(view, NOW).title, 'PLUS is down')
})

test('a view from a version with other services still makes every page', () => {
  const { view } = at('down-many')
  const [, ...rest] = view.sites
  const other = fitServices({ ...view, sites: [...rest, { ...rest[0]!, slug: 'gone', status: 'down' }] })
  assert.deepEqual(
    other.sites.map((s) => s.slug),
    SERVICES.map((s) => s.slug)
  )
  assert.equal(other.sites[0]!.status, 'new')
  assert.match(home(other, NOW), /services are down/)
  assert.match(servicePage(SERVICES[0]!, other, NOW), /<h1/)
  assert.equal(publicData(other, NOW).services.length, SERVICES.length)
})

test('uptime never rounds an outage up to 100%', () => {
  assert.equal(uptime([[1440, 0, 0, 0]]), 100)
  assert.equal(uptime([...Array(89).fill([1440, 0, 0, 0]), [1440, 1, 0, 0]]), 99.99)
  assert.equal(uptime([[100, 50, 0, 0], undefined, [100, 0, 0, 0]]), 75)
  // Days brought over from Upptime claim no checks, only that no outage was recorded.
  assert.equal(uptime([[0, 0, 200, 1]]), 100)
  assert.equal(uptime([undefined]), null)
})

test('staff text is shown as text, never as HTML', () => {
  const { view } = at('notice')
  const notice = { ...view.notices[0]!, title: '<img src=x onerror=alert(1)>', text: '<script>alert(1)</script>"' }
  const page = home({ ...view, notices: [notice] }, NOW)
  assert.doesNotMatch(page, /<img src=x|<script>alert/)
  assert.match(page, /&lt;script&gt;alert\(1\)&lt;\/script&gt;&quot;/)
})

test('every page is one whole document with one h1, and every link goes somewhere', () => {
  const known = new Set(['/', '/history', '/feed.xml', '#main', ...SERVICES.map((s) => `/services/${s.slug}`)])
  for (const [name, make] of Object.entries(SCENES)) {
    const { view, now } = make(NOW)
    const pages = [
      home(view, now),
      historyPage(view, now),
      ...SERVICES.map((s) => servicePage(s, view, now)),
      ...view.incidents.map((i) => incidentPage(i, view, now)),
      notFound(),
      unavailable(),
    ]
    for (const page of pages) {
      assert.match(page, /^<!doctype html>/)
      assert.equal(page.match(/<h1/g)?.length, 1, name)
      assert.doesNotMatch(page, /undefined|NaN|\[object|Invalid Date| style="/, name)
      const ids = [...page.matchAll(/ id="([^"]+)"/g)].map((m) => m[1])
      assert.equal(new Set(ids).size, ids.length, name)
      for (const [, href] of page.matchAll(/<a [^>]*href="([^"]+)"/g)) {
        const incident = view.incidents.some((i) => href === `/incidents/${i.id}`)
        assert.ok(known.has(href!) || incident || /^https:\/\/(legal\.)?chubbyclub\.com/.test(href!), href)
      }
    }
  }
})

test('the outage page tells it from start to finish', () => {
  const { view } = at('history')
  const incident = view.incidents.find((i) => i.id === 3)!
  const text = words(incidentPage(incident, view, NOW))
  assert.match(text, /Join and PLUS were down|PLUS and Join were down/)
  assert.match(text, /It lasted 1 hour 35 minutes/)
  assert.match(text, /PLUS started answering with an error \(503\)/)
  assert.match(text, /PLUS is working again/)
})

test('the public data and the feed match the page', () => {
  const { view } = at('down')
  const data = publicData(view, NOW)
  assert.equal(data.status, 'down')
  assert.equal(data.services.length, SERVICES.length)
  assert.equal(data.services.find((s) => s.id === 'reservations')!.status, 'down')
  assert.equal(data.incidents[0]!.endedAt, null)
  assert.match(feed(view), /<title>Reservations is down<\/title>/)
  assert.match(feed(scene(NOW).view), /^<\?xml[\s\S]*<\/feed>$/)
})

test('times and scales read plainly', () => {
  assert.equal(duration(20_000), '1 minute')
  assert.equal(duration(125 * MINUTE), '2 hours 5 minutes')
  assert.equal(duration(50 * HOUR), '2 days 2 hours')
  assert.deepEqual([90, 401, 650, 3999].map(ceiling), [100, 600, 800, 4000])
})
