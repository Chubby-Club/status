import type { Affected, Incident, Reason } from './engine.ts'
import { html, type Html } from './html.ts'
import { isActive, type Notice } from './notices.ts'
import { GROUPS, SERVICES, type Service } from './services.ts'
import { clock, dayKey, duration, longDay, MINUTE, moment, shortDay } from './time.ts'
import { summarize, type DayView, type Overall, type SiteView, type Summary, type View } from './view.ts'

const RECENT = 3
const bySlug = (slug: string) => SERVICES.find((s) => s.slug === slug)

// ---- Shared pieces ----

const ICONS: Record<'ok' | 'bad' | 'warn' | 'work' | 'unknown', Html> = {
  ok: html`<path d="m9.5 16.5 4.5 4.5 9-9.5" />`,
  bad: html`<path d="m11 11 10 10M21 11 11 21" />`,
  warn: html`<path d="M16 9v8.5M16 22.4v.1" />`,
  work: html`<path d="M16 9.5V16l4.5 3" />`,
  unknown: html`<path d="M10.5 16h.1M16 16h.1M21.4 16h.1" />`,
}

const ICON_FOR: Record<Overall | 'new', keyof typeof ICONS> = {
  up: 'ok',
  down: 'bad',
  slow: 'warn',
  notice: 'warn',
  maintenance: 'work',
  unknown: 'unknown',
  starting: 'unknown',
  new: 'unknown',
}

const icon = (state: Overall | 'new') =>
  html`<svg class="icon i-${ICON_FOR[state]}" viewBox="0 0 32 32" aria-hidden="true">
    <circle cx="16" cy="16" r="16" />
    ${ICONS[ICON_FOR[state]]}
  </svg>`

const STATUS_WORDS: Record<SiteView['status'] | 'unknown', string> = {
  up: 'Working',
  slow: 'Slow',
  down: 'Down',
  maintenance: 'Planned work',
  new: 'First check running',
  unknown: 'Not confirmed',
}

/** "20 seconds ago", kept current by app.js. */
function ago(at: number, now: number): Html {
  const seconds = Math.max(0, Math.round((now - at) / 1000))
  const text = seconds < 60 ? `${seconds} second${seconds === 1 ? '' : 's'}` : duration(now - at)
  return html`<time data-ago datetime="${new Date(at).toISOString()}">${text} ago</time>`
}

const time = (at: number) => html`<time datetime="${new Date(at).toISOString()}">${moment(at)}</time>`

/** The services in a sentence: "PLUS", "PLUS and Join", "PLUS, Join and Legal". */
function list(names: string[]): string {
  if (names.length < 2) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

const names = (sites: readonly Affected[]) => [...new Set(sites.map((s) => bySlug(s.slug)?.name ?? s.slug))]

/** Staff text as paragraphs. It is always escaped, never read as HTML or Markdown. */
const paragraphs = (text: string) =>
  text
    .split(/\n\s*\n/)
    .filter((p) => p.trim())
    .map((p) => html`<p>${p.trim()}</p>`)

// ---- The 90-day strip ----

const BAR = 4
const TALL = 24

/** One drawing per strip, not ninety elements. A day with an outage is also shorter, so colour is not the only sign. */
function strip(days: DayView[]): Html {
  const bars = { none: '', up: '', minor: '', major: '' }
  days.forEach((day, i) => {
    const kind = !day ? 'none' : day.down === 0 ? 'up' : day.down < 30 ? 'minor' : 'major'
    const top = { none: 0, up: 0, minor: 6, major: 11 }[kind]
    bars[kind] += `M${i * BAR} ${top}h3V${TALL}h-3z`
  })
  return html`<svg viewBox="0 0 ${days.length * BAR - 1} ${TALL}" preserveAspectRatio="none" aria-hidden="true">
    ${Object.entries(bars).map(([kind, d]) => d && html`<path class="${kind}" d="${d}" />`)}
  </svg>`
}

function stripLabel(days: DayView[]): string {
  const watched = days.filter((d) => d !== null)
  const bad = watched.filter((d) => d.down > 0).length
  if (!watched.length) return 'No history yet'
  return `Last ${watched.length} days: ${bad ? `an outage on ${bad} of them` : 'no outages'}`
}

/** What app.js shows for a day under the pointer: minutes down, -1 for a day nobody watched. */
const stripData = (days: DayView[]) => days.map((d) => (d ? d.down : -1)).join(',')

const KEY = html`<p class="key" aria-hidden="true">
  <span class="wide">90 days ago</span><span class="narrow">30 days ago</span><i></i>Today
</p>`

const percent = (value: number | null) => (value === null ? '—' : `${value === 100 ? '100' : value.toFixed(2)}%`)

// ---- Page frame ----

interface Frame {
  title: string
  description?: string
  state: Overall | 'plain'
  /** When the newest check in the page ran, so app.js knows when the page is old. */
  at?: number | null
  main: Html
  here?: 'home' | 'history'
}

const DESCRIPTION = 'Whether Chubby Club’s sites and services are working right now, checked every minute.'

export function frame({ title, description = DESCRIPTION, state, at, main, here }: Frame): string {
  const full = `${title} · Chubby Club Status`
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${full}</title>
<meta name="description" content="${description}">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#110f0d">
<meta property="og:title" content="Chubby Club Status">
<meta property="og:description" content="${DESCRIPTION}">
<meta property="og:type" content="website">
<meta property="og:image" content="https://status.chubbyclub.com/brand/card.jpg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/brand/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/brand/apple-touch-icon.png">
<link rel="alternate" type="application/atom+xml" title="Chubby Club outages" href="/feed.xml">
<link rel="preload" href="/brand/poppins-600.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/status.css">
<script src="/status.js" defer></script>
<script src="/consent/visitor-reports.js" defer></script>
</head>
<body class="s-${state}">
<a class="skip" href="#main">Skip to the status</a>
<div id="page">
<header class="bar wrap">
  <a class="brand" href="/"><img src="/brand/lockup.svg" width="229" height="32" alt="Chubby Club Status"></a>
  <nav aria-label="Pages">
    <a href="/"${here === 'home' ? html` aria-current="page"` : ''}>Now</a>
    <a href="/history"${here === 'history' ? html` aria-current="page"` : ''}>History</a>
  </nav>
</header>
<main id="main" class="wrap" tabindex="-1"${at ? html` data-at="${at}"` : ''}>
${main}
</main>
<div class="sr" role="status" id="live"></div>
<footer class="wrap">
  <p>Checked every minute from outside our own hosting. Times are Pacific.</p>
  <ul data-footer>
    <li><a href="https://chubbyclub.com">chubbyclub.com</a></li>
    <li><a href="/feed.xml">Outage feed</a></li>
    <li><a href="https://legal.chubbyclub.com/privacy">Privacy</a></li>
    <li><a href="https://legal.chubbyclub.com/terms">Terms</a></li>
  </ul>
</footer>
</div>
</body>
</html>`.text
}

// ---- Home ----

function answerText(summary: Summary, view: View, now: number): Html {
  const checked = view.lastRun === null ? null : ago(view.lastRun, now)
  switch (summary.overall) {
    case 'up':
      return html`Checked ${checked}. We check all ${SERVICES.length} services every minute.`
    case 'starting':
      return html`The first check is running. This page updates by itself.`
    case 'unknown':
      return html`Our last check was ${checked}, so what’s below may be out of date. This page updates by itself.`
    case 'down': {
      const from = Math.min(...summary.sites.map((s) => view.sites.find((v) => v.slug === s.slug)!.since))
      return html`Since ${time(from)}. We’re checking every minute, and this page updates by itself.`
    }
    case 'slow':
      return html`Pages load, but they take longer than usual. Checked ${checked}.`
    case 'maintenance':
      return html`We planned this. Everything else is being checked as usual. Checked ${checked}.`
    case 'notice':
      return html`Posted ${time(summary.notice!.from)}. Checked ${checked}.`
  }
}

export function home(view: View, now: number): string {
  const summary = summarize(view, now)
  const unsure = summary.overall === 'unknown'
  const active = view.notices.filter((n) => isActive(n, now))
  const planned = view.notices.filter((n) => n.kind === 'maintenance' && n.from > now)
  const main = html`
<section class="hero" aria-labelledby="answer">
  <p class="eyebrow">Live status</p>
  <h1 id="answer"${summary.title.length > 32 ? html` class="long"` : ''}>${summary.title}${icon(summary.overall)}</h1>
  <p class="lede">${answerText(summary, view, now)}</p>
</section>
${summary.overall === 'down' && affectedNow(view, now)}
${active.map((n) => noticeCard(n, now, n.title === summary.title))}
${planned.map((n) => noticeCard(n, now))}
${GROUPS.map(
  (group, i) => html`
<section class="group" aria-labelledby="g-${group.id}">
  <div class="head"><h2 id="g-${group.id}">${group.title}</h2>${i === 0 && KEY}</div>
  <ul class="rows">
    ${SERVICES.filter((s) => s.group === group.id).map((s) => row(s, view, unsure))}
  </ul>
</section>`
)}
<section class="group" aria-labelledby="recent">
  <div class="head"><h2 id="recent">Recent outages</h2>${view.incidents.length > RECENT && html`<a class="more" href="/history">See all</a>`}</div>
  ${incidentList(view.incidents.filter((i) => i.to !== null).slice(0, RECENT), view)}
</section>`
  return frame({ title: summary.title, state: summary.overall, at: view.lastRun, main, here: 'home' })
}

function row(service: Service, view: View, unsure: boolean): Html {
  const site = view.sites.find((s) => s.slug === service.slug)!
  const status = unsure ? 'unknown' : site.status
  return html`<li class="row is-${status}">
      <a href="/services/${service.slug}"><span class="name">${service.name}</span><span class="about">${service.about}</span></a>
      <span class="state">${icon(status)}<span>${STATUS_WORDS[status]}</span></span>
      <span class="strip" role="img" aria-label="${stripLabel(site.days)}" data-from="${view.days[0]}" data-days="${stripData(site.days)}">${strip(site.days)}</span>
      <span class="pct"><span class="sr">Uptime </span>${percent(site.uptime)}</span>
    </li>`
}

/** The outages under way, each with its services. */
function affectedNow(view: View, now: number): Html {
  return html`${view.incidents
    .filter((i) => i.to === null)
    .map(
      (incident) => html`<section class="card bad" aria-label="Outage under way">
  <ul>${incident.sites
    .filter((s) => s.to === null)
    .map(
      (s) =>
        html`<li><strong>${bySlug(s.slug)?.name ?? s.slug}</strong> ${WHY(s.reason)}. Down for ${duration(now - s.from)}.</li>`
    )}</ul>
  <p><a href="/incidents/${incident.id}">Follow this outage</a></p>
</section>`
    )}`
}

/** `titled`: the page's own headline is already this notice's title. */
function noticeCard(notice: Notice, now: number, titled = false): Html {
  const active = isActive(notice, now)
  const about = notice.sites.map((slug) => bySlug(slug)?.name ?? slug)
  const window =
    notice.kind === 'maintenance' && notice.to !== null
      ? html`${time(notice.from)} to ${dayKey(notice.from) === dayKey(notice.to) ? html`<time datetime="${new Date(notice.to).toISOString()}">${clock(notice.to)} PT</time>` : time(notice.to)}`
      : null
  return html`<section class="card ${notice.kind === 'notice' ? 'warn' : 'work'}" aria-label="${notice.kind === 'notice' ? 'Notice' : 'Planned work'}: ${notice.title}">
  <p class="eyebrow">${notice.kind === 'notice' ? 'From our team' : active ? 'Planned work, under way' : 'Planned work, coming up'}</p>
  ${!titled && html`<h2>${notice.title}</h2>`}
  ${window && html`<p class="when">${window}</p>`}
  ${about.length > 0 && html`<p>Affects ${list(about)}.</p>`}
  ${paragraphs(notice.text)}
  ${
    notice.updates.length > 0 &&
    html`<ol class="updates">${notice.updates.toReversed().map((u) => html`<li><p class="when">${time(u.at)}</p>${paragraphs(u.text)}</li>`)}</ol>`
  }
</section>`
}

// ---- Outages ----

function WHY(reason: Reason): string {
  if (reason === 'timeout') return 'isn’t answering'
  if (reason === 'network') return 'can’t be reached'
  return `is answering with an error (${reason.slice(5)})`
}

function whyPast(reason: Reason): string {
  if (reason === 'timeout') return 'stopped answering'
  if (reason === 'network') return 'could not be reached'
  return `started answering with an error (${reason.slice(5)})`
}

function incidentTitle(incident: Incident): string {
  const who = names(incident.sites)
  const verb = incident.to === null ? (who.length === 1 ? 'is' : 'are') : who.length === 1 ? 'was' : 'were'
  if (who.length === SERVICES.length) return `Every service ${incident.to === null ? 'is' : 'was'} down`
  return who.length > 3 ? `${who.length} services ${verb} down` : `${list(who)} ${verb} down`
}

function incidentList(incidents: Incident[], view: View): Html {
  if (!incidents.length) {
    return html`<p class="none">No outages recorded since ${longDay(view.recordsFrom)}.</p>`
  }
  return html`<ul class="incidents">${incidents.map(
    (i) => html`<li><a href="/incidents/${i.id}">${incidentTitle(i)}</a>
      <p>${time(i.from)}${i.to === null ? html`<span class="live">Under way</span>` : html`, for ${duration(i.to - i.from)}`}</p></li>`
  )}</ul>`
}

export function historyPage(view: View, now: number): string {
  const months = new Map<string, Incident[]>()
  for (const incident of view.incidents) {
    const month = dayKey(incident.from).slice(0, 7)
    months.set(month, [...(months.get(month) ?? []), incident])
  }
  const past = view.notices.filter((n) => n.to !== null && n.to <= now).sort((a, b) => b.from - a.from)
  const main = html`
<section class="intro"><p class="eyebrow">History</p><h1>Past outages</h1>
<p class="lede">An outage is recorded when a service fails two checks in a row, a minute apart.</p></section>
${
  months.size
    ? [...months].map(
        ([month, incidents]) =>
          html`<section class="group"><div class="head"><h2>${longDay(`${month}-01`).replace(' 1,', '')}</h2></div>${incidentList(incidents, view)}</section>`
      )
    : html`<section class="group">${incidentList([], view)}</section>`
}
${past.length > 0 && html`<section class="group"><div class="head"><h2>Past notices</h2></div>${past.map((n) => noticeCard(n, now))}</section>`}`
  return frame({ title: 'Past outages', state: 'plain', at: view.lastRun, main, here: 'history' })
}

export function incidentPage(incident: Incident, view: View, now: number): string {
  const events = incident.sites
    .flatMap((s) => {
      const name = bySlug(s.slug)?.name ?? s.slug
      return [
        { at: s.from, bad: true, text: `${name} ${whyPast(s.reason)}.` },
        ...(s.to === null ? [] : [{ at: s.to, bad: false, text: `${name} is working again.` }]),
      ]
    })
    .sort((a, b) => b.at - a.at)
  const title = incidentTitle(incident)
  const state = incident.to === null ? 'down' : 'up'
  const main = html`
<section class="intro"><p class="eyebrow">Outage</p><h1${title.length > 32 ? html` class="long"` : ''}>${title}${icon(state)}</h1>
<p class="lede">${
    incident.to === null
      ? html`It started ${time(incident.from)}, ${duration(now - incident.from)} ago. This page updates by itself.`
      : html`It lasted ${duration(incident.to - incident.from)} and ended ${time(incident.to)}.`
  }</p></section>
<section class="group"><div class="head"><h2>What happened</h2></div>
<ol class="timeline">${events.map((e) => html`<li class="${e.bad ? 'bad' : 'ok'}"><p class="when">${time(e.at)}</p><p>${e.text}</p></li>`)}</ol></section>
<p class="back"><a href="/history">All past outages</a></p>`
  return frame({ title, state: 'plain', at: view.lastRun, main })
}

// ---- One service ----

export function servicePage(service: Service, view: View, now: number): string {
  const site = view.sites.find((s) => s.slug === service.slug)!
  const status = summarize(view, now).overall === 'unknown' ? 'unknown' : site.status
  const title = {
    up: `${service.name} is working`,
    slow: `${service.name} is slow`,
    down: `${service.name} is down`,
    maintenance: `${service.name}: planned work`,
    new: `${service.name}: first check running`,
    unknown: `${service.name}: we can’t confirm`,
  }[status]
  const own = view.incidents.filter((i) => i.sites.some((s) => s.slug === service.slug))
  const badDays = view.days
    .flatMap((day, i) => (site.days[i]?.down ? [{ day, down: site.days[i].down }] : []))
    .reverse()
  const watched = site.days.filter((d) => d !== null).length
  const average = site.hours.length ? Math.round(site.hours.reduce((a, [, ms]) => a + ms, 0) / site.hours.length) : null
  const main = html`
<section class="intro"><p class="eyebrow">${service.about}</p>
<h1${title.length > 32 ? html` class="long"` : ''}>${title}${icon(status)}</h1>
<p class="lede">${view.lastRun === null ? 'The first check is running.' : html`Checked ${ago(view.lastRun, now)}.`}</p></section>
<dl class="facts">
  <div><dt>Uptime, last ${watched} days</dt><dd>${percent(site.uptime)}</dd></div>
  <div><dt>Average response, last 24 hours</dt><dd>${average === null ? '—' : `${average} ms`}</dd></div>
  <div><dt>Last outage</dt><dd>${own[0] ? shortDay(dayKey(own[0].from)) : 'None recorded'}</dd></div>
</dl>
<section class="group"><div class="head"><h2>Day by day</h2>${KEY}</div>
  <span class="strip big" role="img" aria-label="${stripLabel(site.days)}" data-from="${view.days[0]}" data-days="${stripData(site.days)}">${strip(site.days)}</span>
  <p class="legend"><span class="k-up">No outage</span><span class="k-minor">Under 30 minutes down</span><span class="k-major">30 minutes or more</span><span class="k-none">Not watched yet</span></p>
  ${badDays.length > 0 && html`<ul class="bad-days">${badDays.map((d) => html`<li>${longDay(d.day)}: down for ${duration(d.down * MINUTE)}</li>`)}</ul>`}
</section>
<section class="group"><div class="head"><h2>Response time, last 24 hours</h2></div>${chart(site.hours)}</section>
<section class="group"><div class="head"><h2>Outages</h2></div>${incidentList(own, view)}</section>
<p class="back"><a href="/">All services</a></p>`
  return frame({ title, state: 'plain', at: view.lastRun, main })
}

const W = 720
const H = 160

/** A round number at or above the highest hour, so the axis reads easily. */
export function ceiling(ms: number): number {
  const step = [100, 200, 500, 1000, 2000, 5000, 10_000].find((s) => ms <= s * 4) ?? 10_000
  return Math.max(step, Math.ceil(ms / step) * step)
}

function chart(hours: SiteView['hours']): Html {
  if (hours.length < 2) {
    return html`<p class="none">The chart appears after two hours of checks.</p>`
  }
  const top = ceiling(Math.max(...hours.map(([, ms]) => ms)))
  const first = hours[0]![0]
  const span = hours.at(-1)![0] - first
  const points = hours.map(([hour, ms]) => [((hour - first) / span) * W, H - (ms / top) * H] as const)
  const line = points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('')
  const low = Math.min(...hours.map(([, ms]) => ms))
  const high = Math.max(...hours.map(([, ms]) => ms))
  return html`<figure class="chart" data-hours="${hours.map((h) => h.join(':')).join(',')}">
  <div class="plot"><span class="y" aria-hidden="true">${top} ms</span>
  <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Hourly averages between ${low} and ${high} ms">
    <path class="area" d="${line}L${W} ${H}L0 ${H}z" /><path class="line" d="${line}" />
  </svg></div>
  <figcaption aria-hidden="true"><span>${clock(first)}</span><span>${clock(hours.at(-1)![0])}</span></figcaption>
</figure>`
}

// ---- When there is nothing to show ----

export function notFound(): string {
  return frame({
    title: 'Page not found',
    state: 'plain',
    main: html`<section class="intro"><p class="eyebrow">404</p><h1>That page isn’t here</h1>
<p class="lede">The live status is one step away.</p><p><a class="button" href="/">See the status</a></p></section>`,
  })
}

/** Our own storage is not answering. The page says so rather than guess. */
export function unavailable(): string {
  return frame({
    title: 'We can’t confirm right now',
    state: 'unknown',
    main: html`<section class="hero"><p class="eyebrow">Live status</p><h1>We can’t confirm right now${icon('unknown')}</h1>
<p class="lede">The status service itself is having trouble. Your Chubby Club sites may be fine. This page tries again every minute.</p>
<p><a class="button" href="https://chubbyclub.com">Go to chubbyclub.com</a></p></section>`,
  })
}

// ---- Feed ----

export function feed(view: View): string {
  const site = 'https://status.chubbyclub.com'
  const updated = view.incidents[0] ? (view.incidents[0].to ?? view.incidents[0].from) : Date.parse(view.recordsFrom)
  return html`<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
<title>Chubby Club outages</title>
<id>${site}/</id>
<link href="${site}/feed.xml" rel="self"/>
<link href="${site}/"/>
<updated>${new Date(updated).toISOString()}</updated>
<author><name>Chubby Club</name></author>
${view.incidents.slice(0, 30).map(
  (i) => html`<entry>
<title>${incidentTitle(i)}</title>
<id>${site}/incidents/${i.id}</id>
<link href="${site}/incidents/${i.id}"/>
<published>${new Date(i.from).toISOString()}</published>
<updated>${new Date(i.to ?? i.from).toISOString()}</updated>
<summary>${i.to === null ? `Started ${moment(i.from)}. Under way.` : `Started ${moment(i.from)} and lasted ${duration(i.to - i.from)}.`}</summary>
</entry>
`
)}</feed>`.text
}
