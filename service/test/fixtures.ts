/** Views in every state the page can show, for the page tests and for looking at them (scripts/preview.ts). */
import type { DayTally, Incident, SiteState, State } from '../src/engine.ts'
import type { Notice } from '../src/notices.ts'
import { SERVICES } from '../src/services.ts'
import { dayKey, daysEnding, HOUR, MINUTE } from '../src/time.ts'
import { buildView, type StoredDay, type View } from '../src/view.ts'

export interface Scene {
  view: View
  now: number
}

function siteState(at: number, i: number): SiteState {
  const hour = Math.floor(at / HOUR) * HOUR
  const hours = Array.from({ length: 24 }, (_, h): [number, number, number] => {
    const ms = 180 + i * 14 + Math.round(60 * Math.sin((h + i) / 3)) + (h === 17 ? 160 : 0)
    return [hour - (23 - h) * HOUR, ms * 60, 60]
  })
  const start = { status: 'up' as const, since: at - 40 * 24 * HOUR, at, ms: 180 + i * 14, ok: true }
  return { ...start, bad: 0, badSince: 0, good: 0, goodSince: 0, pace: 0, hours }
}

interface Change {
  state?: (state: State) => void
  incidents?: Incident[]
  notices?: Notice[]
  /** Minutes down, by service, on days before today. */
  downDays?: Record<string, Record<number, number>>
  age?: number
}

export function scene(now: number, change: Change = {}): Scene {
  const at = now - (change.age ?? 20_000)
  const today = dayKey(now)
  const days = daysEnding(today, 90)
  const tally = Object.fromEntries(SERVICES.map((s): [string, DayTally] => [s.slug, [900, 0, 900 * 220, 900]]))
  const state: State = {
    lastRun: at,
    day: today,
    tally,
    sites: Object.fromEntries(SERVICES.map((s, i) => [s.slug, siteState(at, i)])),
    open: [],
    nextIncident: 1,
  }
  change.state?.(state)
  // Watching began 57 days ago, as it really did.
  const stored = new Map<string, StoredDay>()
  days.slice(-58, -1).forEach((day, i) => {
    const daysAgo = 57 - i
    const entries = SERVICES.map((s): [string, DayTally] => {
      const down = change.downDays?.[s.slug]?.[daysAgo] ?? 0
      return [s.slug, [1440, down, (1440 - down) * 220, 1440 - down]]
    })
    stored.set(day, Object.fromEntries(entries))
  })
  const { incidents = [], notices = [] } = change
  return { now, view: buildView({ now, state, days, stored, incidents, notices, recordsFrom: days.at(-58)! }) }
}

const down = (state: State, slug: string, since: number) =>
  Object.assign(state.sites[slug]!, { status: 'down', since, ok: false, bad: 9, badSince: since })

const past = (id: number, from: number, minutes: number, slugs: string[]): Incident => ({
  id,
  from,
  to: from + minutes * MINUTE,
  sites: slugs.map((slug) => ({ slug, from, to: from + minutes * MINUTE, reason: 'http-503' })),
})

const work = (now: number, starts: number): Notice => ({
  id: 41,
  kind: 'maintenance',
  title: 'Moving reservations to a new database',
  text: 'Booking a table is off while we move.\n\nTables already booked are safe.',
  from: now + starts,
  to: now + starts + 2 * HOUR,
  sites: ['reservations'],
  updates: starts < 0 ? [{ at: now - 10 * MINUTE, text: 'The move is half way through.' }] : [],
})

export const SCENES: Record<string, (now: number) => Scene> = {
  up: (now) => scene(now),
  history: (now) =>
    scene(now, {
      downDays: { plus: { 6: 12, 21: 95 }, join: { 21: 95 }, hub: { 44: 4 }, legal: { 44: 4 } },
      incidents: [
        past(4, now - 6 * 24 * HOUR, 12, ['plus']),
        past(3, now - 21 * 24 * HOUR, 95, ['plus', 'join']),
        past(2, now - 44 * 24 * HOUR, 4, ['hub', 'legal']),
        past(1, now - 52 * 24 * HOUR, 3, ['chubby-club', 'join', 'plus', 'attend', 'legal']),
      ],
    }),
  down: (now) => {
    const from = now - 14 * MINUTE
    const sites = [{ slug: 'reservations', from, to: null, reason: 'http-503' as const }]
    return scene(now, {
      state: (state) => {
        down(state, 'reservations', from)
        state.tally['reservations']![1] = 14
      },
      incidents: [{ id: 5, from, to: null, sites }, past(4, now - 6 * 24 * HOUR, 12, ['plus'])],
      downDays: { plus: { 6: 12 } },
    })
  },
  'down-many': (now) => {
    const from = now - 95 * MINUTE
    const slugs = ['join', 'member-profile', 'plus', 'partners']
    const reasons = ['timeout', 'network', 'http-500', 'timeout'] as const
    return scene(now, {
      state: (state) => slugs.forEach((slug) => down(state, slug, from)),
      incidents: [
        { id: 5, from, to: null, sites: slugs.map((slug, i) => ({ slug, from, to: null, reason: reasons[i]! })) },
      ],
    })
  },
  'down-all': (now) => {
    const from = now - 3 * MINUTE
    return scene(now, {
      state: (state) => SERVICES.forEach((s) => down(state, s.slug, from)),
      incidents: [
        { id: 5, from, to: null, sites: SERVICES.map((s) => ({ slug: s.slug, from, to: null, reason: 'timeout' })) },
      ],
    })
  },
  slow: (now) =>
    scene(now, {
      state: (state) => Object.assign(state.sites['sign-in-service']!, { status: 'slow', ms: 6400, since: now - HOUR }),
    }),
  maintenance: (now) =>
    scene(now, {
      notices: [work(now, -30 * MINUTE)],
      state: (state) => Object.assign(state.sites['reservations']!, { ok: false }),
    }),
  planned: (now) => scene(now, { notices: [work(now, 30 * HOUR)] }),
  notice: (now) =>
    scene(now, {
      notices: [
        {
          id: 42,
          kind: 'notice',
          title: 'Text messages with sign-in codes are late',
          text: 'Codes can take up to ten minutes. Signing in with a passkey works as usual.',
          from: now - 25 * MINUTE,
          to: null,
          sites: ['sign-in-service'],
          updates: [{ at: now - 5 * MINUTE, text: 'Our text message provider is working on it.' }],
        },
      ],
    }),
  stale: (now) => scene(now, { age: 17 * MINUTE }),
  starting: (now) => {
    const { view } = scene(now)
    const sites = view.sites.map((s) => ({ ...s, status: 'new' as const, hours: [], ms: 0 }))
    return { now, view: { ...view, lastRun: null, sites } }
  },
}
