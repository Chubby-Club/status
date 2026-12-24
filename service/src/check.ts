import type { Reason, Result, Run } from './engine.ts'
import type { Service } from './services.ts'

const TIMEOUT_MS = 10_000
const RETRY_AFTER_MS = 2_000
/** Workers allow six open connections at once; one is left for everything else. */
const AT_ONCE = 5
/** Two big, unrelated networks. If neither answers, the problem is on our side. */
const REFERENCES = ['https://www.gstatic.com/generate_204', 'https://www.apple.com/library/test/success.html']
const AGENT = 'ChubbyClubStatus/1.0 (+https://status.chubbyclub.com)'

export interface Tools {
  fetch: typeof fetch
  now: () => number
  wait: (ms: number) => Promise<unknown>
}

const live: Tools = {
  fetch: (input, init) => fetch(input, init),
  now: () => Date.now(),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}

/** Checks every service once, trying again before it calls one bad. */
export async function runChecks(services: readonly Service[], tools: Tools = live): Promise<Run> {
  const at = tools.now()
  const results: Result[] = new Array(services.length)
  let next = 0
  const worker = async () => {
    while (next < services.length) {
      const index = next++
      results[index] = await checkService(services[index]!, tools)
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, worker))

  // One failure is that service's own. When half fail at once, make sure it isn't us.
  const failed = results.filter((r) => !r.ok).length
  const blind = failed * 2 >= services.length && !(await online(tools))
  return { at, results, blind }
}

async function checkService(service: Service, tools: Tools): Promise<Result> {
  const first = await attempt(service.url, tools)
  if (first.ok) return { slug: service.slug, ...first }
  await tools.wait(RETRY_AFTER_MS)
  return { slug: service.slug, ...(await attempt(service.url, tools)) }
}

async function attempt(url: string, tools: Tools): Promise<{ ok: boolean; ms: number; reason?: Reason }> {
  const started = tools.now()
  try {
    const response = await tools.fetch(url, {
      headers: { 'user-agent': AGENT, 'cache-control': 'no-cache' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const ms = tools.now() - started
    await response.body?.cancel()
    return response.ok ? { ok: true, ms } : { ok: false, ms, reason: `http-${response.status}` }
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError'
    return { ok: false, ms: tools.now() - started, reason: timedOut ? 'timeout' : 'network' }
  }
}

async function online(tools: Tools): Promise<boolean> {
  const answers = await Promise.all(REFERENCES.map((url) => attempt(url, tools)))
  return answers.some((answer) => answer.ok)
}
