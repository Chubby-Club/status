/** The whole Worker in Cloudflare's own local runtime, with the services it checks played by this test. */
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createTestHarness } from 'wrangler'
import { SERVICES } from '../src/services.ts'
import type { publicData } from '../src/view.ts'

const configPath = new URL('../wrangler.jsonc', import.meta.url)
const server = createTestHarness({ workers: [{ configPath, vars: { FRESH_SECONDS: 1 } }] })
const worker = server.getWorker()
const realFetch = globalThis.fetch
let broken = new Set<string>()

before(async () => {
  await server.listen()
  // The Worker's own requests go out through this process.
  globalThis.fetch = async (input, init) => {
    const url = new Request(input, init).url
    if (!url.includes('chubbyclub.com')) return new Response(null, { status: 204 })
    const service = SERVICES.find((s) => s.url === url)
    if (!service) throw new Error(`unexpected request to ${url}`)
    return new Response('ok', { status: broken.has(service.slug) ? 503 : 200 })
  }
})
after(async () => {
  globalThis.fetch = realFetch
  await server.close()
})

const get = (path: string, init?: object) => worker.fetch(`https://status.chubbyclub.com${path}`, init)
const status = async () => (await (await get('/api/status.json')).json()) as ReturnType<typeof publicData>

test('before the first check it says so, and its health check fails', async () => {
  const page = await get('/')
  assert.equal(page.status, 200)
  assert.match(await page.text(), /Starting up/)
  assert.equal((await get('/api/health')).status, 503)
})

test('serves every page, and sends old addresses to their new ones', async () => {
  assert.equal((await get('/history')).status, 200)
  assert.equal((await get('/services/plus')).status, 200)
  assert.equal((await get('/services/plus/')).status, 200)
  assert.equal((await get('/feed.xml')).headers.get('content-type'), 'application/atom+xml; charset=utf-8')
  // Files come from Cloudflare's asset store, in front of the Worker.
  assert.equal((await server.fetch('https://status.chubbyclub.com/status.css')).status, 200)
  const old = await get('/history/plus', { redirect: 'manual' })
  assert.equal(old.status, 301)
  assert.match(old.headers.get('location')!, /\/services\/plus$/)
  for (const path of ['/nope', '/history/nope', '/incidents/99', '/services/nope']) {
    assert.equal((await get(path)).status, 404, path)
  }
})

test('sends the security headers, and takes no other methods', async () => {
  const { headers } = await get('/')
  assert.match(headers.get('content-security-policy')!, /default-src 'none'/)
  assert.equal(headers.get('x-robots-tag'), 'noindex, nofollow')
  assert.equal((await get('/', { method: 'POST' })).status, 405)
})

test('notices need our own workflow’s token', async () => {
  assert.equal((await get('/api/notices')).status, 405)
  assert.equal((await get('/api/notices', { method: 'PUT', body: '[]' })).status, 401)
  const headers = { authorization: 'Bearer a.b.c' }
  assert.equal((await get('/api/notices', { method: 'PUT', body: '[]', headers })).status, 401)
})

test('a scheduled run checks everything, and an outage reaches the page and ends', async () => {
  // Two runs in a row need different times: the engine ignores a repeated one.
  const run = async () => assert.equal((await worker.scheduled({ cron: '* * * * *' })).outcome, 'ok')
  // The page reuses what it read for a moment (FRESH_SECONDS), so each step waits that out.
  const settle = () => new Promise((resolve) => setTimeout(resolve, 2_100))

  await run()
  await settle()
  assert.equal((await status()).status, 'up')
  assert.equal((await get('/api/health')).status, 200)

  broken = new Set(['plus'])
  await run()
  await run()
  await settle()
  const during = await status()
  assert.equal(during.summary, 'PLUS is down')
  assert.deepEqual(during.incidents[0]!.services, ['plus'])
  assert.match(await (await get('/')).text(), /PLUS is down/)
  assert.equal((await get('/incidents/1')).status, 200)

  broken = new Set()
  await run()
  await run()
  await settle()
  const afterwards = await status()
  assert.equal(afterwards.status, 'up')
  assert.notEqual(afterwards.incidents[0]!.endedAt, null)
  // The history brought over from Upptime is there.
  assert.ok(afterwards.services.every((s) => s.uptimePercent !== null))
})

test('plain http goes to https, and nothing may alter the page on the way', async () => {
  const http = await worker.fetch('http://status.chubbyclub.com/history?a=1', { redirect: 'manual' })
  assert.deepEqual([http.status, http.headers.get('location')], [301, 'https://status.chubbyclub.com/history?a=1'])
  const page = await get('/', { headers: { 'accept-encoding': 'gzip' } })
  assert.match(page.headers.get('cache-control') ?? '', /no-transform/)
  assert.match(await page.text(), /<h1/)
})
