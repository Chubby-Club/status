/**
 * Notices that staff write: planned work and messages about a problem. They are GitHub issues with the
 * `maintenance` or `notice` label; .github/workflows/notices.yml sends the whole list here whenever one
 * changes. There is no shared secret: the workflow proves who it is with GitHub's own signed identity.
 */
export interface NoticeUpdate {
  at: number
  text: string
}

export interface Notice {
  id: number
  kind: 'maintenance' | 'notice'
  title: string
  text: string
  /** Maintenance: the planned window. Notice: when it was posted and closed. */
  from: number
  to: number | null
  /** Slugs of the services it is about. */
  sites: string[]
  updates: NoticeUpdate[]
}

export const MAX_NOTICES = 30
export const MAX_UPDATES = 50
export const MAX_TITLE = 200
export const MAX_TEXT = 5_000

/** The notices in `input`, or an error that says what is wrong with it. */
export function parseNotices(input: unknown, slugs: ReadonlySet<string>): Notice[] | string {
  if (!Array.isArray(input)) return 'expected a list'
  if (input.length > MAX_NOTICES) return `more than ${MAX_NOTICES} notices`
  const notices: Notice[] = []
  for (const item of input as Record<string, unknown>[]) {
    if (typeof item !== 'object' || item === null) return 'a notice is not an object'
    const { id, kind, title, text, from, to, sites, updates } = item
    if (!Number.isInteger(id)) return 'a notice has no number'
    if (kind !== 'maintenance' && kind !== 'notice') return `#${id}: unknown kind`
    if (!isText(title, MAX_TITLE) || !title.trim()) return `#${id}: bad title`
    if (!isText(text, MAX_TEXT)) return `#${id}: bad text`
    if (!isTime(from) || !(to === null || (isTime(to) && to >= from))) return `#${id}: bad times`
    if (!Array.isArray(sites) || !sites.every((s) => typeof s === 'string' && slugs.has(s))) {
      return `#${id}: unknown service`
    }
    if (!Array.isArray(updates) || updates.length > MAX_UPDATES) return `#${id}: bad updates`
    if (!updates.every((u) => u && isTime(u.at) && isText(u.text, MAX_TEXT))) return `#${id}: bad updates`
    notices.push({
      id: id as number,
      kind,
      title: title.trim(),
      text: text.trim(),
      from,
      to,
      sites: [...new Set(sites as string[])],
      updates: updates.map((u) => ({ at: u.at, text: u.text.trim() })),
    })
  }
  return notices
}

const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max
const isTime = (value: unknown): value is number => Number.isFinite(value) && (value as number) > 0

export function isActive(notice: Notice, now: number): boolean {
  return notice.from <= now && (notice.to === null || notice.to > now)
}

/** Services under planned work right now. Their failures are not outages. */
export function pausedSites(notices: readonly Notice[], now: number): Set<string> {
  return new Set(notices.filter((n) => n.kind === 'maintenance' && isActive(n, now)).flatMap((n) => n.sites))
}

const ISSUER = 'https://token.actions.githubusercontent.com'
export const AUDIENCE = 'https://status.chubbyclub.com'
/** Chubby-Club/status by number, which no other repository can ever have. */
const REPOSITORY_ID = '1437055659'
const WORKFLOW = 'Chubby-Club/status/.github/workflows/notices.yml@refs/heads/master'

/** Whether `token` was issued by GitHub, just now, to our notices workflow on the default branch. */
export async function isNoticesWorkflow(token: string, now: number, fetcher: typeof fetch = fetch): Promise<boolean> {
  try {
    const [head, body, signature, extra] = token.split('.')
    if (!head || !body || !signature || extra !== undefined) return false
    const { alg, kid } = decode(head)
    if (alg !== 'RS256' || typeof kid !== 'string') return false

    const response = await fetcher(`${ISSUER}/.well-known/jwks`, { signal: AbortSignal.timeout(5_000) })
    if (!response.ok) return false
    const { keys } = (await response.json()) as { keys: (JsonWebKey & { kid: string })[] }
    const jwk = keys.find((key) => key.kid === kid)
    if (!jwk) return false
    const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
    const key = await crypto.subtle.importKey('jwk', jwk, algorithm, false, ['verify'])
    const signed = new TextEncoder().encode(`${head}.${body}`)
    if (!(await crypto.subtle.verify(algorithm, key, bytes(signature), signed))) return false

    const claims = decode(body)
    const seconds = now / 1000
    return (
      claims.iss === ISSUER &&
      claims.aud === AUDIENCE &&
      claims.repository_id === REPOSITORY_ID &&
      claims.job_workflow_ref === WORKFLOW &&
      typeof claims.exp === 'number' &&
      claims.exp > seconds &&
      typeof claims.nbf === 'number' &&
      claims.nbf <= seconds + 60
    )
  } catch {
    return false
  }
}

function bytes(base64url: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64url.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
}

function decode(part: string): Record<string, unknown> {
  return JSON.parse(new TextDecoder().decode(bytes(part))) as Record<string, unknown>
}
