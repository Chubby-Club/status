export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR

/** Days and clock times on the page are Pacific, like the restaurants' own reports. */
const ZONE = 'America/Los_Angeles'

const keyFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})
const clockFormat = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, hour: 'numeric', minute: '2-digit' })
const dayFormat = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' })
const longDayFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'long',
  day: 'numeric',
  year: 'numeric',
})

/** The Pacific calendar day of a moment, as YYYY-MM-DD. */
export function dayKey(at: number): string {
  return keyFormat.format(at)
}

export function shiftDay(key: string, days: number): string {
  return new Date(Date.parse(`${key}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10)
}

/** The `count` days that end with `last`, oldest first. */
export function daysEnding(last: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => shiftDay(last, i - count + 1))
}

/** "3:12 PM" */
export function clock(at: number): string {
  // Newer ICU puts a narrow no-break space before AM and PM.
  return clockFormat.format(at).replace(/\s/g, ' ')
}

/** "Dec 24" */
export function shortDay(key: string): string {
  return dayFormat.format(Date.parse(`${key}T00:00:00Z`))
}

/** "December 24, 2026" */
export function longDay(key: string): string {
  return longDayFormat.format(Date.parse(`${key}T00:00:00Z`))
}

/** "Dec 24, 3:12 PM PT" */
export function moment(at: number): string {
  return `${shortDay(dayKey(at))}, ${clock(at)} PT`
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** "1 minute", "2 hours 5 minutes", "3 days 2 hours": never "0 minutes". */
export function duration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MINUTE))
  if (minutes < 60) return plural(minutes, 'minute')
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return [plural(hours, 'hour'), minutes % 60 ? plural(minutes % 60, 'minute') : ''].join(' ').trim()
  const days = Math.floor(hours / 24)
  return [plural(days, 'day'), hours % 24 ? plural(hours % 24, 'hour') : ''].join(' ').trim()
}
