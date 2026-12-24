import { runChecks } from './check.ts'
import { PAGE_HEADERS } from './headers.ts'
import { isNoticesWorkflow, parseNotices } from './notices.ts'
import { feed, historyPage, home, incidentPage, notFound, servicePage, unavailable } from './page.ts'
import { SERVICES } from './services.ts'
import { fitServices, publicData, STALE_AFTER, type View } from './view.ts'

export { StatusKeeper } from './keeper.ts'

const SLUGS: ReadonlySet<string> = new Set(SERVICES.map((s) => s.slug))
const HOST = 'status.chubbyclub.com'
const KEEPER_TIMEOUT_MS = 4_000

export default {
  async scheduled(_controller, env): Promise<void> {
    const run = await runChecks(SERVICES)
    const { recorded, down } = await keeper(env).record(run)
    const failed = run.results.filter((r) => !r.ok).map((r) => `${r.slug} ${r.reason}`)
    console.log({ message: 'checked', recorded, blind: run.blind, failed, down })
  },

  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url)
    if (url.protocol === 'http:' && url.hostname === HOST) {
      url.protocol = 'https:'
      return Response.redirect(url.href, 301)
    }
    const page = (body: string, status = 200) => htmlPage(request, body, status)
    if (url.pathname === '/api/notices') return receiveNotices(request, env)
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } })
    }
    const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : '/'

    // Addresses from the Upptime page this replaced.
    const old = /^\/history\/([a-z0-9-]+)$/.exec(path)?.[1]
    if (old) return SLUGS.has(old) ? Response.redirect(`${url.origin}/services/${old}`, 301) : page(notFound(), 404)

    const now = Date.now()
    const view = await loadView(env, ctx)
    if (path === '/api/health') return health(view, now, env)
    if (path === '/api/status.json') {
      const headers = { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=30' }
      return view
        ? Response.json(publicData(view, now), { headers })
        : Response.json({ status: 'unknown' }, { status: 503, headers: { ...headers, 'cache-control': 'no-store' } })
    }
    if (!view) return page(unavailable(), 503)
    if (path === '/') return page(home(view, now))
    if (path === '/history') return page(historyPage(view, now))
    if (path === '/feed.xml') {
      const headers = { 'content-type': 'application/atom+xml; charset=utf-8', 'cache-control': 'public, max-age=60' }
      return new Response(feed(view), { headers })
    }
    const service = SERVICES.find((s) => path === `/services/${s.slug}`)
    if (service) return page(servicePage(service, view, now))
    const incident = view.incidents.find((i) => path === `/incidents/${i.id}`)
    if (incident) return page(incidentPage(incident, view, now))
    return page(notFound(), 404)
  },
} satisfies ExportedHandler<Env>

const keeper = (env: Env) => env.KEEPER.getByName('main')

/**
 * The stored results. Each location keeps a copy for a few seconds, and the last good one for a day in
 * case the storage stops answering: the page then says how old it is.
 */
async function loadView(env: Env, ctx: ExecutionContext): Promise<View | null> {
  const cache = caches.default
  // By version, so a deploy never reads a copy with another shape.
  const copies = `https://status.chubbyclub.com/__view/${env.VERSION.id}`
  const [fresh, last] = [`${copies}/fresh`, `${copies}/last`]
  const hit = await cache.match(fresh)
  if (hit) return fitServices(await hit.json<View>())
  try {
    const text = await within(keeper(env).view(Date.now()), KEEPER_TIMEOUT_MS)
    const copy = (seconds: number) => new Response(text, { headers: { 'cache-control': `public, max-age=${seconds}` } })
    ctx.waitUntil(Promise.all([cache.put(fresh, copy(env.FRESH_SECONDS)), cache.put(last, copy(86_400))]))
    return fitServices(JSON.parse(text) as View)
  } catch (error) {
    console.error({ message: 'storage did not answer', error: String(error) })
    const copy = await cache.match(last)
    return copy ? fitServices(await copy.json<View>()) : null
  }
}

function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

/** 200 while checks are running, 503 when they have stopped: for whatever watches this service. */
function health(view: View | null, now: number, env: Env): Response {
  const age = view?.lastRun ? now - view.lastRun : null
  const ok = age !== null && age <= STALE_AFTER
  return Response.json(
    { ok, service: 'status', secondsSinceCheck: age === null ? null : Math.round(age / 1000), version: env.VERSION.id },
    { status: ok ? 200 : 503, headers: { 'cache-control': 'no-store' } }
  )
}

async function receiveNotices(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'PUT') return new Response('Method not allowed', { status: 405, headers: { allow: 'PUT' } })
  const token = /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '')?.[1]
  if (!token || token.length > 8_000 || !(await isNoticesWorkflow(token, Date.now()))) {
    return new Response('Not allowed', { status: 401 })
  }
  const text = await request.text()
  if (text.length > 500_000) return new Response('Too large', { status: 413 })
  let input: unknown
  try {
    input = JSON.parse(text)
  } catch {
    return new Response('Not JSON', { status: 400 })
  }
  const notices = parseNotices(input, SLUGS)
  if (typeof notices === 'string') return new Response(notices, { status: 400 })
  await keeper(env).setNotices(notices)
  return Response.json({ ok: true, notices: notices.length })
}

function htmlPage(request: Request, body: string, status: number): Response {
  const headers = new Headers(PAGE_HEADERS)
  headers.set('vary', 'accept-encoding')
  // Cloudflare leaves a `no-transform` page uncompressed, so ask the runtime to do it.
  // Cloudflare rewrites `accept-encoding`; what the visitor really sent is in `cf`.
  const accepts = request.cf?.clientAcceptEncoding ?? request.headers.get('accept-encoding') ?? ''
  if (/\bgzip\b/.test(String(accepts))) headers.set('content-encoding', 'gzip')
  return new Response(body, { status, headers })
}
