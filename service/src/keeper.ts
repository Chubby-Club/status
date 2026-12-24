import { DurableObject } from 'cloudflare:workers'
import { applyRun, emptyState, type DayTally, type Incident, type Run, type State } from './engine.ts'
import { pausedSites, type Notice } from './notices.ts'
import { dayKey, daysEnding, shiftDay } from './time.ts'
import upptime from './upptime-history.json'
import { buildView, type StoredDay } from './view.ts'

const DAYS_SHOWN = 90
const INCIDENTS_SHOWN = 100

/**
 * The one place the results are kept: a single Durable Object with its own SQLite database, so two
 * runs can never write over each other. Everything that changes each minute is one row.
 */
export class StatusKeeper extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    const { sql } = ctx.storage
    sql.exec(`
      CREATE TABLE IF NOT EXISTS docs (name TEXT PRIMARY KEY, data TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS days (day TEXT PRIMARY KEY, data TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS incidents (id INTEGER PRIMARY KEY, data TEXT NOT NULL);
    `)
    if (this.read<true>('imported') === null) this.importUpptime()
  }

  record(run: Run): { recorded: boolean; down: string[] } {
    return this.ctx.storage.transactionSync(() => {
      const before = this.read<State>('state') ?? emptyState()
      const step = applyRun(before, run, pausedSites(this.notices(), run.at))
      if (step.state === before) return { recorded: false, down: [] }
      this.write('state', step.state)
      const { sql } = this.ctx.storage
      for (const { day, tally } of step.days) {
        sql.exec('INSERT OR REPLACE INTO days (day, data) VALUES (?, ?)', day, JSON.stringify(tally))
      }
      for (const incident of step.incidents) {
        sql.exec('INSERT OR REPLACE INTO incidents (id, data) VALUES (?, ?)', incident.id, JSON.stringify(incident))
      }
      const down = Object.entries(step.state.sites).flatMap(([slug, site]) => (site.status === 'down' ? [slug] : []))
      return { recorded: true, down }
    })
  }

  /** The View as JSON text, ready to cache. */
  view(now: number): string {
    const state = this.read<State>('state') ?? emptyState()
    const days = daysEnding(dayKey(now), DAYS_SHOWN)
    const { sql } = this.ctx.storage
    const stored = new Map<string, StoredDay>()
    for (const row of sql.exec<{ day: string; data: string }>('SELECT day, data FROM days WHERE day >= ?', days[0]!)) {
      stored.set(row.day, JSON.parse(row.data) as StoredDay)
    }
    const incidents = sql
      .exec<{ data: string }>('SELECT data FROM incidents ORDER BY id DESC LIMIT ?', INCIDENTS_SHOWN)
      .toArray()
      .map((row) => JSON.parse(row.data) as Incident)
    const view = buildView({ now, state, days, stored, incidents, notices: this.notices(), recordsFrom: upptime.from })
    return JSON.stringify(view)
  }

  /** Replaces every notice with the given list. */
  setNotices(notices: Notice[]): void {
    this.write('notices', notices)
  }

  private notices(): Notice[] {
    return this.read<Notice[]>('notices') ?? []
  }

  /**
   * The days Upptime watched before this service, stored once. It opened no incident in that time.
   * A day has a response time only where Upptime managed to save one.
   */
  private importUpptime(): void {
    this.ctx.storage.transactionSync(() => {
      const times = Object.entries(upptime.ms)
      const count = times[0]?.[1].length ?? 0
      for (let i = 0; i < count; i++) {
        // No checks are claimed for these days (0), only that no outage was recorded.
        const tally = Object.fromEntries(times.map(([slug, ms]) => [slug, [0, 0, ms[i], ms[i] ? 1 : 0] as DayTally]))
        this.ctx.storage.sql.exec(
          'INSERT OR IGNORE INTO days (day, data) VALUES (?, ?)',
          shiftDay(upptime.from, i),
          JSON.stringify(tally)
        )
      }
      this.write('imported', true)
    })
  }

  private read<T>(name: string): T | null {
    const row = this.ctx.storage.sql.exec<{ data: string }>('SELECT data FROM docs WHERE name = ?', name).toArray()[0]
    return row ? (JSON.parse(row.data) as T) : null
  }

  private write(name: string, value: unknown): void {
    this.ctx.storage.sql.exec('INSERT OR REPLACE INTO docs (name, data) VALUES (?, ?)', name, JSON.stringify(value))
  }
}
