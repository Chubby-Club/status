import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyRun, emptyState, type Incident, type Result, type State } from '../src/engine.ts'
import { DAY, HOUR, MINUTE } from '../src/time.ts'

const START = Date.parse('2026-12-24T20:00:00Z')

/** Runs one check a minute. Each letter is a run: `.` good, `x` bad, `s` slow and `b` a run that proves nothing. */
function play(script: Record<string, string>, { from = START, paused = [] as string[], state = emptyState() } = {}) {
  const incidents = new Map<number, Incident>()
  const days: { day: string; tally: State['tally'] }[] = []
  const length = Math.max(...Object.values(script).map((s) => s.length))
  for (let i = 0; i < length; i++) {
    const letters = Object.entries(script).map(([slug, s]) => [slug, s[i] ?? '.'] as const)
    const results = letters.map(([slug, c]): Result => {
      if (c === 'x' || c === 'b') return { slug, ok: false, ms: 10_000, reason: 'timeout' }
      return { slug, ok: true, ms: c === 's' ? 6_000 : 200 }
    })
    const blind = letters.some(([, c]) => c === 'b')
    const step = applyRun(state, { at: from + i * MINUTE, results, blind }, new Set(paused))
    state = step.state
    days.push(...step.days)
    for (const incident of step.incidents) incidents.set(incident.id, incident)
  }
  return { state, incidents: [...incidents.values()], days }
}

const minute = (i: number) => START + i * MINUTE

test('one bad check is not an outage', () => {
  const { state, incidents } = play({ a: '..x..x..' })
  assert.equal(state.sites.a!.status, 'up')
  assert.deepEqual(incidents, [])
  assert.equal(state.tally.a![1], 0)
})

test('two bad runs in a row are, dated from the first', () => {
  const { state, incidents } = play({ a: '..xx' })
  assert.equal(state.sites.a!.status, 'down')
  assert.equal(state.sites.a!.since, minute(2))
  assert.equal(incidents[0]!.from, minute(2))
  assert.equal(incidents[0]!.to, null)
  assert.equal(state.tally.a![1], 2)
})

test('it ends after two good runs, dated from the first', () => {
  const { state, incidents } = play({ a: '.xxxx.x..' })
  assert.equal(state.sites.a!.status, 'up')
  assert.equal(incidents.length, 1)
  assert.equal(incidents[0]!.to, minute(7))
  assert.deepEqual(state.open, [])
  // Five bad checks out of nine.
  assert.deepEqual(state.tally.a!.slice(0, 2), [9, 5])
})

test('one good check in an outage does not end it', () => {
  assert.equal(play({ a: 'xx.' }).state.sites.a!.status, 'down')
})

test('services that go down together share an incident, which ends with the last of them', () => {
  const { incidents } = play({ a: '.xxx....', b: '..xxxx..' })
  assert.equal(incidents.length, 1)
  assert.deepEqual(
    incidents[0]!.sites.map((s) => [s.slug, s.from, s.to]),
    [
      ['a', minute(1), minute(4)],
      ['b', minute(2), minute(6)],
    ]
  )
  assert.equal(incidents[0]!.to, minute(6))
})

test('a later outage of another service is its own incident', () => {
  const { incidents } = play({ a: 'x'.repeat(30), b: `${'.'.repeat(20)}xx` })
  assert.deepEqual(
    incidents.map((i) => [i.id, i.sites.map((s) => s.slug)]),
    [
      [1, ['a']],
      [2, ['b']],
    ]
  )
})

test('a run on a broken connection of ours changes nothing', () => {
  const { state, incidents } = play({ a: '..bbbb' })
  assert.equal(state.lastRun, minute(1))
  assert.equal(state.sites.a!.status, 'up')
  assert.deepEqual(incidents, [])
})

test('bad checks far apart are not in a row', () => {
  const { state } = play({ a: '..x' })
  const late = play({ a: 'x' }, { from: minute(180), state })
  assert.equal(late.state.sites.a!.status, 'up')
  assert.deepEqual(late.incidents, [])
  const next = play({ a: 'x' }, { from: minute(181), state: late.state })
  assert.equal(next.incidents[0]!.from, minute(180))
})

test('a service taken off the list leaves its outage at its last check', () => {
  const { state } = play({ a: '.xxx', b: '....' })
  const later = play({ b: '..' }, { from: minute(4), state })
  assert.equal(later.incidents[0]!.to, minute(3))
  assert.deepEqual(later.state.open, [])
  assert.deepEqual(Object.keys(later.state.sites), ['b'])
})

test('an old or repeated run is ignored', () => {
  const { state } = play({ a: '...' })
  const run = { at: minute(1), results: [{ slug: 'a', ok: false, ms: 1, reason: 'network' as const }] }
  assert.equal(applyRun(state, run).state, state)
})

test('planned work is not an outage and costs no uptime', () => {
  const { state, incidents } = play({ a: '.xxxx' }, { paused: ['a'] })
  assert.equal(state.sites.a!.status, 'up')
  assert.deepEqual(incidents, [])
  assert.deepEqual(state.tally.a!.slice(0, 2), [1, 0])
})

test('planned work announced during an outage does not hide it, and the outage still ends', () => {
  const { state } = play({ a: 'xx' })
  const later = play({ a: 'xx..' }, { from: minute(2), paused: ['a'], state })
  assert.equal(later.incidents[0]!.to, minute(4))
})

test('slow is said after three slow runs, and taken back after three fast ones', () => {
  assert.equal(play({ a: 'ss.ss' }).state.sites.a!.status, 'up')
  assert.equal(play({ a: 'sss' }).state.sites.a!.status, 'slow')
  assert.equal(play({ a: 'sss..s...' }).state.sites.a!.status, 'up')
  assert.equal(play({ a: 'sss' }).incidents.length, 0)
})

test('a Pacific day is stored when the next begins, and an outage across midnight counts on both', () => {
  // 11:58 PM Pacific.
  const from = Date.parse('2026-12-25T07:58:00Z')
  const { state, days, incidents } = play({ a: 'xxxx' }, { from })
  assert.deepEqual(days, [{ day: '2026-12-24', tally: { a: [2, 2, 0, 0] } }])
  assert.equal(state.day, '2026-12-25')
  assert.deepEqual(state.tally.a!.slice(0, 2), [2, 2])
  assert.equal(incidents.length, 1)
})

test('an outage found just after midnight never counts more than the day it is in', () => {
  const { state } = play({ a: 'xx' }, { from: Date.parse('2026-12-25T07:59:00Z') })
  assert.deepEqual(state.tally.a!.slice(0, 2), [1, 1])
})

test('response times are kept by hour for a day', () => {
  let state = emptyState()
  for (let at = START; at < START + 2 * DAY; at += 30 * MINUTE) {
    state = applyRun(state, { at, results: [{ slug: 'a', ok: true, ms: 300 }] }).state
  }
  assert.equal(state.sites.a!.hours.length, 24)
  assert.deepEqual(state.sites.a!.hours.at(-1)!.slice(1), [600, 2])
  assert.ok(state.sites.a!.hours[0]![0] >= START + DAY - HOUR)
})
