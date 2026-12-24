/**
 * What a run of checks means. Pure: the same state and run always give the same result, so every rule
 * here is tested without a network or a clock (test/engine.test.ts).
 *
 * The rules:
 * - One bad check is not an outage. A service is down after two bad runs in a row (each run has
 *   already tried twice), and the outage is dated from the first of them.
 * - It is back after two good runs in a row, dated from the first good one.
 * - Services that go down within ten minutes of each other share one incident.
 * - Runs are only "in a row" when no more than three minutes lie between them.
 * - A service taken off the list leaves its outage at its last check.
 * - When our own connection is the problem (`run.blind`), the run says nothing about any service.
 */
import { dayKey, HOUR, MINUTE } from './time.ts'

export type Reason = 'timeout' | 'network' | `http-${number}`

export interface Result {
  slug: string
  ok: boolean
  ms: number
  reason?: Reason
}

export interface Run {
  at: number
  results: Result[]
  /** Our own connection failed too, so the results prove nothing. */
  blind?: boolean
}

export type Status = 'up' | 'slow' | 'down'

export interface SiteState {
  status: Status
  /** When the status began. */
  since: number
  /** The last check. */
  at: number
  ms: number
  ok: boolean
  /** Bad runs in a row, and when the first was. */
  bad: number
  badSince: number
  /** While down: good runs in a row, and when the first was. */
  good: number
  goodSince: number
  /** Slow (or, while slow, fast) runs in a row. */
  pace: number
  /** Response times by hour, newest last: [hour, total ms, checks]. */
  hours: [number, number, number][]
}

/** One day of one service: checks that count, checks during an outage, total ms, timed checks. */
export type DayTally = [checks: number, down: number, ms: number, timed: number]

export interface Affected {
  slug: string
  from: number
  to: number | null
  reason: Reason
}

export interface Incident {
  id: number
  from: number
  to: number | null
  sites: Affected[]
}

export interface State {
  firstRun: number | null
  lastRun: number | null
  day: string | null
  tally: Record<string, DayTally>
  sites: Record<string, SiteState>
  open: Incident[]
  nextId: number
}

export interface Step {
  state: State
  /** Finished days to store. */
  days: { day: string; tally: Record<string, DayTally> }[]
  /** Incidents that are new or changed. */
  incidents: Incident[]
}

export const RUNS_TO_CONFIRM = 2
export const RUNS_TO_CALL_SLOW = 3
export const SLOW_MS = 5_000
const SAME_INCIDENT = 10 * MINUTE
const LONGEST_GAP = 3 * MINUTE
const HOURS_KEPT = 24

export function emptyState(): State {
  return { firstRun: null, lastRun: null, day: null, tally: {}, sites: {}, open: [], nextId: 1 }
}

export function applyRun(previous: State, run: Run, paused: ReadonlySet<string> = new Set()): Step {
  // A late or repeated run never rewrites what a newer one said.
  if (run.blind || (previous.lastRun !== null && run.at <= previous.lastRun)) {
    return { state: previous, days: [], incidents: [] }
  }

  const state = structuredClone(previous)
  const days: Step['days'] = []
  const changed = new Set<Incident>()
  const today = dayKey(run.at)
  if (state.day !== null && state.day !== today) {
    days.push({ day: state.day, tally: state.tally })
    state.tally = {}
  }
  state.day = today
  state.firstRun ??= run.at
  // Nobody watched in between, so what came before the gap confirms nothing.
  if (state.lastRun !== null && run.at - state.lastRun > LONGEST_GAP) {
    for (const site of Object.values(state.sites)) site.bad = site.good = site.pace = 0
  }
  state.lastRun = run.at

  for (const result of run.results) {
    const site = (state.sites[result.slug] ??= newSite(run.at))
    const tally = (state.tally[result.slug] ??= [0, 0, 0, 0])
    site.at = run.at
    site.ms = result.ms
    site.ok = result.ok

    if (result.ok) {
      tally[0] += 1
      tally[2] += result.ms
      tally[3] += 1
      addHour(site, run.at, result.ms)
      onGood(state, site, result, run.at, changed)
    } else if (paused.has(result.slug) && site.status !== 'down') {
      // Planned work: the notice explains it, so it is neither an outage nor lost uptime.
      site.bad = 0
      site.pace = 0
    } else {
      tally[0] += 1
      onBad(state, site, tally, result, run.at, changed)
    }
  }

  const checked = new Set(run.results.map((r) => r.slug))
  for (const [slug, site] of Object.entries(state.sites)) {
    if (checked.has(slug)) continue
    end(state, slug, site.at, changed)
    delete state.sites[slug]
  }

  const incidents = [...changed]
  for (const incident of incidents) {
    if (incident.sites.every((s) => s.to !== null)) incident.to = Math.max(...incident.sites.map((s) => s.to ?? 0))
  }
  state.open = state.open.filter((incident) => incident.to === null)
  return { state, days, incidents }
}

function newSite(at: number): SiteState {
  return {
    status: 'up',
    since: at,
    at,
    ms: 0,
    ok: true,
    bad: 0,
    badSince: 0,
    good: 0,
    goodSince: 0,
    pace: 0,
    hours: [],
  }
}

function addHour(site: SiteState, at: number, ms: number) {
  const hour = Math.floor(at / HOUR) * HOUR
  const last = site.hours.at(-1)
  if (last && last[0] === hour) {
    last[1] += ms
    last[2] += 1
  } else {
    site.hours.push([hour, ms, 1])
  }
  site.hours = site.hours.filter(([h]) => h > hour - HOURS_KEPT * HOUR)
}

function onGood(state: State, site: SiteState, result: Result, at: number, changed: Set<Incident>) {
  site.bad = 0
  if (site.status === 'down') {
    if (site.good === 0) site.goodSince = at
    site.good += 1
    if (site.good < RUNS_TO_CONFIRM) return
    site.status = 'up'
    site.since = site.goodSince
    site.good = 0
    site.pace = 0
    end(state, result.slug, site.goodSince, changed)
    return
  }
  const slow = result.ms > SLOW_MS
  const changing = slow !== (site.status === 'slow')
  site.pace = changing ? site.pace + 1 : 0
  if (site.pace >= RUNS_TO_CALL_SLOW) {
    site.status = slow ? 'slow' : 'up'
    site.since = at
    site.pace = 0
  }
}

/** Ends the outage of one service, wherever it is open. */
function end(state: State, slug: string, at: number, changed: Set<Incident>) {
  for (const incident of state.open) {
    const affected = incident.sites.find((s) => s.slug === slug && s.to === null)
    if (!affected) continue
    affected.to = at
    changed.add(incident)
  }
}

function onBad(state: State, site: SiteState, tally: DayTally, result: Result, at: number, changed: Set<Incident>) {
  site.good = 0
  site.pace = 0
  if (site.status === 'down') {
    tally[1] += 1
    return
  }
  if (site.bad === 0) site.badSince = at
  site.bad += 1
  if (site.bad < RUNS_TO_CONFIRM) return

  site.status = 'down'
  site.since = site.badSince
  // The earlier bad runs were part of the outage too (never more than today's own checks).
  tally[1] += Math.min(site.bad, tally[0])
  const affected: Affected = {
    slug: result.slug,
    from: site.badSince,
    to: null,
    reason: result.reason ?? 'network',
  }
  site.bad = 0
  let incident = state.open.find((open) => Math.abs(site.badSince - open.from) <= SAME_INCIDENT)
  if (!incident) {
    incident = { id: state.nextId++, from: site.badSince, to: null, sites: [] }
    state.open.push(incident)
  }
  incident.sites.push(affected)
  incident.from = Math.min(incident.from, affected.from)
  changed.add(incident)
}
