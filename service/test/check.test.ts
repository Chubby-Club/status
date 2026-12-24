import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runChecks, type Tools } from '../src/check.ts'
import { SERVICES } from '../src/services.ts'

type Answer = number | 'timeout' | 'network'

function tools(answer: (url: string, attempt: number) => Answer) {
  const calls: string[] = []
  let open = 0
  let most = 0
  let clock = 1_000
  const fetcher = async (input: unknown) => {
    const url = String(input)
    calls.push(url)
    most = Math.max(most, ++open)
    await new Promise((resolve) => setImmediate(resolve))
    open--
    clock += 5
    const result = answer(url, calls.filter((c) => c === url).length)
    if (result === 'timeout') throw new DOMException('late', 'TimeoutError')
    if (result === 'network') throw new TypeError('refused')
    return new Response(result === 204 ? null : 'body', { status: result })
  }
  const fake: Tools = { fetch: fetcher as typeof fetch, now: () => clock, wait: async () => {} }
  return { fake, calls, most: () => most }
}

const isReference = (url: string) => !url.includes('chubbyclub.com')

test('checks every service once when all is well, five at a time', async () => {
  const { fake, calls, most } = tools(() => 200)
  const run = await runChecks(SERVICES, fake)
  assert.equal(calls.length, SERVICES.length)
  assert.equal(most(), 5)
  assert.equal(run.blind, false)
  assert.deepEqual(
    run.results.map((r) => r.slug),
    SERVICES.map((s) => s.slug)
  )
  assert.ok(run.results.every((r) => r.ok && r.ms > 0))
})

test('tries again before it calls a service bad', async () => {
  const { fake } = tools((url, attempt) => (url.includes('plus.') && attempt === 1 ? 503 : 200))
  assert.ok((await runChecks(SERVICES, fake)).results.every((r) => r.ok))
})

test('says why a service is bad', async () => {
  const { fake } = tools((url) => {
    if (url.includes('plus.')) return 503
    if (url.includes('join.')) return 'timeout'
    if (url.includes('verify.')) return 'network'
    return 200
  })
  const { results, blind } = await runChecks(SERVICES, fake)
  const reasons = Object.fromEntries(results.filter((r) => !r.ok).map((r) => [r.slug, r.reason]))
  assert.deepEqual(reasons, { plus: 'http-503', join: 'timeout', verification: 'network' })
  assert.equal(blind, false)
})

test('when everything fails, it asks two other networks whether the problem is ours', async () => {
  const ours = await runChecks(SERVICES, tools(() => 'network').fake)
  assert.equal(ours.blind, true)
  const theirs = await runChecks(SERVICES, tools((url) => (isReference(url) ? 204 : 503)).fake)
  assert.equal(theirs.blind, false)
})
