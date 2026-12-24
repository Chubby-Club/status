/** Turns what is stored into what the page and the public data say. Pure, like the engine. */
import type { DayTally, Incident, SiteState, State } from './engine.ts'
import { isActive, pausedSites, type Notice } from './notices.ts'
import { GROUPS, SERVICES, type Service } from './services.ts'
import { MINUTE } from './time.ts'

/** Checks run every minute. After this long without one, the page stops vouching for anything. */
export const STALE_AFTER = 5 * MINUTE

export type StoredDay = Record<string, DayTally>
/** Minutes in an outage and the average response time; null when nothing was watched that day. */
export type DayView = { down: number; ms: number | null } | null

export interface SiteView {
  slug: string
  status: SiteState['status'] | 'maintenance' | 'new'
  since: number
  ms: number
  hours: [hour: number, ms: number][]
  /** Percent over the days shown, or null before the first check. */
  uptime: number | null
  days: DayView[]
}

export interface View {
  lastRun: number | null
  days: string[]
  sites: SiteView[]
  incidents: Incident[]
  notices: Notice[]
  recordsFrom: string
}

export interface ViewInput {
  now: number
  state: State
  days: string[]
  stored: ReadonlyMap<string, StoredDay>
  incidents: Incident[]
  notices: Notice[]
  recordsFrom: string
}

export function buildView({ now, state, days, stored, incidents, notices, recordsFrom }: ViewInput): View {
  const paused = pausedSites(notices, now)
  const sites = SERVICES.map((service): SiteView => {
    const site = state.sites[service.slug]
    const tallies = days.map((day) => (day === state.day ? state.tally : stored.get(day))?.[service.slug])
    return {
      slug: service.slug,
      status: !site
        ? 'new'
        : paused.has(service.slug) && !site.ok && site.status !== 'down'
          ? 'maintenance'
          : site.status,
      since: site?.since ?? now,
      ms: site?.ms ?? 0,
      hours: (site?.hours ?? []).map(([hour, total, n]) => [hour, Math.round(total / n)]),
      uptime: uptime(tallies),
      days: tallies.map((tally) =>
        tally ? { down: tally[1], ms: tally[3] ? Math.round(tally[2] / tally[3]) : null } : null
      ),
    }
  })
  return { lastRun: state.lastRun, days, sites, incidents, notices, recordsFrom }
}

/** The view with exactly the services this version knows: during a deploy it can come from another one. */
export function fitServices(view: View): View {
  const blank = { status: 'new', since: view.lastRun ?? 0, ms: 0, uptime: null } as const
  const sites = SERVICES.map(
    ({ slug }): SiteView =>
      view.sites.find((s) => s.slug === slug) ?? { ...blank, slug, hours: [], days: view.days.map(() => null) }
  )
  return { ...view, sites }
}

/** The average of the days, so a day with fewer checks counts the same. Never rounds an outage up to 100. */
export function uptime(tallies: (DayTally | undefined)[]): number | null {
  const shares = tallies.flatMap((t) => (t ? [t[0] ? 1 - t[1] / t[0] : 1] : []))
  if (shares.length === 0) return null
  const percent = (shares.reduce((a, b) => a + b, 0) / shares.length) * 100
  return percent === 100 ? 100 : Math.min(99.99, Math.floor(percent * 100) / 100)
}

export type Overall = 'up' | 'slow' | 'down' | 'maintenance' | 'notice' | 'unknown' | 'starting'

export interface Summary {
  overall: Overall
  title: string
  /** The services the title is about. */
  sites: Service[]
  notice: Notice | null
}

/** The one-line answer at the top. `now` is when the page is shown, not when the view was built. */
export function summarize(view: View, now: number): Summary {
  const having = (status: SiteView['status']) =>
    view.sites.filter((s) => s.status === status).map((s) => SERVICES.find((service) => service.slug === s.slug)!)
  const answer = (overall: Overall, title: string, sites: Service[] = [], notice: Notice | null = null) => ({
    overall,
    title,
    sites,
    notice,
  })

  if (view.lastRun === null) return answer('starting', 'Starting up')
  if (now - view.lastRun > STALE_AFTER) return answer('unknown', 'We can’t confirm right now')

  const down = having('down')
  if (down.length === SERVICES.length) return answer('down', 'Chubby Club is down', down)
  if (down.length) return answer('down', named(down, 'down'), down)

  const active = view.notices.filter((n) => isActive(n, now))
  const notice = active.find((n) => n.kind === 'notice')
  if (notice) return answer('notice', notice.title, services(notice.sites), notice)
  const work = active.find((n) => n.kind === 'maintenance')
  if (work) return answer('maintenance', 'Planned work is under way', services(work.sites), work)

  const slow = having('slow')
  if (slow.length) return answer('slow', named(slow, 'slow'), slow)
  return answer('up', 'Everything is working')
}

const services = (slugs: string[]) => SERVICES.filter((s) => slugs.includes(s.slug))

function named(sites: Service[], state: string): string {
  if (sites.length === 1) return `${sites[0]!.name} is ${state}`
  if (sites.length === 2) return `${sites[0]!.name} and ${sites[1]!.name} are ${state}`
  return `${sites.length} services are ${state}`
}

/** The public data at /api/status.json. */
export function publicData(view: View, now: number) {
  const { overall, title } = summarize(view, now)
  const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString())
  return {
    status: overall,
    summary: title,
    checkedAt: iso(view.lastRun),
    services: GROUPS.flatMap((group) =>
      SERVICES.filter((s) => s.group === group.id).map((service) => {
        const site = view.sites.find((s) => s.slug === service.slug)!
        return {
          id: service.slug,
          name: service.name,
          status: overall === 'unknown' ? 'unknown' : site.status,
          since: iso(site.since),
          responseMs: site.ms,
          uptimePercent: site.uptime,
        }
      })
    ),
    incidents: view.incidents.slice(0, 20).map((incident) => ({
      id: incident.id,
      startedAt: iso(incident.from),
      endedAt: iso(incident.to),
      services: [...new Set(incident.sites.map((s) => s.slug))],
    })),
  }
}
