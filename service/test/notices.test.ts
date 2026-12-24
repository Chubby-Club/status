import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AUDIENCE, isNoticesWorkflow, parseNotices, pausedSites, type Notice } from '../src/notices.ts'

const SLUGS = new Set(['plus', 'join'])
const good = {
  id: 7,
  kind: 'maintenance',
  title: ' Moving PLUS ',
  text: 'Checkout is off.',
  from: 1_000,
  to: 2_000,
  sites: ['plus', 'plus'],
  updates: [{ at: 1_500, text: 'Half way.' }],
}

test('reads a list of notices', () => {
  const [notice] = parseNotices([good], SLUGS) as Notice[]
  assert.equal(notice!.title, 'Moving PLUS')
  assert.deepEqual(notice!.sites, ['plus'])
})

test('refuses anything malformed, naming the notice', () => {
  const bad: [unknown, RegExp][] = [
    [{}, /list/],
    [[null], /object/],
    [[{ ...good, id: 'x' }], /number/],
    [[{ ...good, kind: 'party' }], /#7: unknown kind/],
    [[{ ...good, title: '  ' }], /title/],
    [[{ ...good, to: 500 }], /times/],
    [[{ ...good, sites: ['google'] }], /unknown service/],
    [[{ ...good, updates: [null] }], /updates/],
    [Array.from({ length: 31 }, () => good), /more than/],
  ]
  for (const [input, error] of bad) assert.match(String(parseNotices(input, SLUGS)), error)
})

test('pauses only the services under planned work now', () => {
  const [work] = parseNotices([good], SLUGS) as Notice[]
  const message = { ...work!, kind: 'notice' as const, sites: ['join'] }
  assert.deepEqual([...pausedSites([work!, message], 1_500)], ['plus'])
  assert.deepEqual([...pausedSites([work!], 2_000)], [])
  assert.deepEqual([...pausedSites([work!], 999)], [])
})

// ---- Who may send them ----

const NOW = Date.parse('2026-12-24T20:00:00Z')
const CLAIMS = {
  iss: 'https://token.actions.githubusercontent.com',
  aud: AUDIENCE,
  repository_id: '1437055659',
  job_workflow_ref: 'Chubby-Club/status/.github/workflows/notices.yml@refs/heads/master',
  nbf: NOW / 1000 - 10,
  exp: NOW / 1000 + 300,
}
const RSA = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
const newKey = () =>
  crypto.subtle.generateKey({ ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, [
    'sign',
    'verify',
  ])
const github = await newKey()
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

async function token(claims: object, key = github.privateKey, header: object = { alg: 'RS256', kid: 'k1' }) {
  const body = `${encode(header)}.${encode(claims)}`
  const signature = await crypto.subtle.sign(RSA, key, new TextEncoder().encode(body))
  return `${body}.${Buffer.from(signature).toString('base64url')}`
}

const publicKey = { ...(await crypto.subtle.exportKey('jwk', github.publicKey)), kid: 'k1' }
const jwks = (async () => Response.json({ keys: [publicKey] })) as unknown as typeof fetch

test('accepts our notices workflow on the default branch', async () => {
  assert.equal(await isNoticesWorkflow(await token(CLAIMS), NOW, jwks), true)
})

test('refuses every other identity', async () => {
  const other = await newKey()
  const cases: Record<string, string> = {
    'another repository': await token({ ...CLAIMS, repository_id: '1' }),
    'another workflow': await token({ ...CLAIMS, job_workflow_ref: CLAIMS.job_workflow_ref.replace('notices', 'x') }),
    'a pull request branch': await token({
      ...CLAIMS,
      job_workflow_ref: CLAIMS.job_workflow_ref.replace('refs/heads/master', 'refs/pull/3/merge'),
    }),
    'another audience': await token({ ...CLAIMS, aud: 'https://example.com' }),
    'another issuer': await token({ ...CLAIMS, iss: 'https://example.com' }),
    'an expired token': await token({ ...CLAIMS, exp: NOW / 1000 - 1 }),
    'a token with no end': await token({ ...CLAIMS, exp: undefined }),
    'another key': await token(CLAIMS, other.privateKey),
    'an unknown key': await token(CLAIMS, github.privateKey, { alg: 'RS256', kid: 'k2' }),
    'no signature': `${encode({ alg: 'none', kid: 'k1' })}.${encode(CLAIMS)}.`,
    'not a token': 'hello',
  }
  for (const [name, value] of Object.entries(cases)) {
    assert.equal(await isNoticesWorkflow(value, NOW, jwks), false, name)
  }
})

test('refuses when GitHub’s keys cannot be read', async () => {
  const down = (async () => new Response('no', { status: 500 })) as unknown as typeof fetch
  assert.equal(await isNoticesWorkflow(await token(CLAIMS), NOW, down), false)
})
