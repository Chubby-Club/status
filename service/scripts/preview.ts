/**
 * Serves the page in every state it can be in, without Cloudflare: `npm run preview`, then open
 * http://localhost:4321/?scene=down (the scenes are in test/fixtures.ts). The scene stays until another
 * is asked for, in a cookie, so links work.
 */
import { readFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { extname } from 'node:path'
import { PAGE_HEADERS } from '../src/headers.ts'
import { feed, historyPage, home, incidentPage, notFound, servicePage, unavailable } from '../src/page.ts'
import { SERVICES } from '../src/services.ts'
import { SCENES } from '../test/fixtures.ts'

export const TYPES: Record<string, string> = {
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain',
}

export function render(path: string, name: string): [status: number, body: string] {
  if (name === 'unavailable') return [503, unavailable()]
  const { view, now } = (SCENES[name] ?? SCENES['up']!)(Date.now())
  const service = SERVICES.find((s) => path === `/services/${s.slug}`)
  const incident = view.incidents.find((i) => path === `/incidents/${i.id}`)
  if (path === '/') return [200, home(view, now)]
  if (path === '/history') return [200, historyPage(view, now)]
  if (path === '/feed.xml') return [200, feed(view)]
  if (service) return [200, servicePage(service, view, now)]
  if (incident) return [200, incidentPage(incident, view, now)]
  return [404, notFound()]
}

export function preview(port: number): Promise<Server> {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const type = TYPES[extname(url.pathname)]
    if (type && !url.pathname.includes('..')) {
      const file = await readFile(new URL(`../public${url.pathname}`, import.meta.url)).catch(() => null)
      response.writeHead(file ? 200 : 404, { 'content-type': type }).end(file ?? '')
      return
    }
    const name = url.searchParams.get('scene') ?? /scene=([a-z-]+)/.exec(request.headers.cookie ?? '')?.[1] ?? 'up'
    const [status, body] = render(url.pathname, name)
    const headers = { ...PAGE_HEADERS, 'set-cookie': `scene=${name}; Path=/` }
    response.writeHead(status, headers).end(body)
  })
  return new Promise((resolve) => server.listen(port, () => resolve(server)))
}

if (import.meta.main) {
  await preview(4321)
  console.log(`http://localhost:4321/?scene=${Object.keys(SCENES).join('|')}|unavailable`)
}
