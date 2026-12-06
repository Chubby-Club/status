---
paths:
  - "app/**/*.{tsx,jsx,ts,js}"
  - "lib/**/*.ts"
  - "components/**/*.{tsx,jsx}"
---

# Sentry Integration Standards (satellites)

> Portable override of the hub's `sentry-integration` rule. Hub-only machinery
> (manual `/monitoring` tunnel, Sentry↔Linear daily autofix, in-app admin
> notifications) lives on the hub — do not copy it here.
>
> Machine-readable parity marker for `audit-satellite-sentry-parity` (CLUB-1957):
> AUTO_FORWARDS_TO_SENTRY=true

## API routes / server code

Every API route that catches errors must report them via `logger.error()`
(which auto-forwards to Sentry when `SENTRY_DSN` or `NEXT_PUBLIC_SENTRY_DSN`
is set):

```typescript
// ✅ GOOD — logger.error sends to Sentry when a DSN is configured
import { logger } from '@/lib/logger'

try { ... } catch (err) {
  logger.error('Description of what failed', {
    route: 'RouteName',
    error: err instanceof Error ? err : String(err),
  })
  return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
}

// ❌ BAD — swallowed error, Sentry never sees it
try { ... } catch (err) {
  console.error(err)
  return NextResponse.json({ error: 'Error' }, { status: 500 })
}
```

Never use bare `console.error` in API routes — always use `logger.error`.
Without a DSN the logger still emits structured JSON to the console (Vercel
log drain); with a DSN it also calls `Sentry.captureException` /
`captureMessage`.

## Client components

Client code reports caught errors through the repo's browser reporter, not
through a direct `@sentry/nextjs` import. Any module a client component imports
statically ends up in first-load JS, and the browser SDK is about 83 KB gzip.

**Recommended: load the browser SDK lazily** (Login CLUB-4864, profile
CLUB-4938):

```typescript
// ✅ GOOD — lib/browser-logger.ts reports through the lazy loader; the SDK
// loads on idle, the first interaction or the first report, and reports made
// before then wait in a queue
'use client'
import { logger } from '@/lib/browser-logger'

const handleSubmit = async () => {
  try { ... } catch (err) {
    logger.error('Profile save failed', { error: err instanceof Error ? err : String(err) })
  }
}

// ❌ BAD in a lazy-loading satellite — puts the whole SDK back in first-load JS
import * as Sentry from '@sentry/nextjs'
```

A satellite that loads the SDK eagerly (`Sentry.init` in
`instrumentation-client.ts`) may still call `Sentry.captureException` directly
from client code. Use one pattern per repo: once the SDK is lazy, no client
module imports `@sentry/nextjs` at runtime (`import type` is fine).

React error boundaries (`app/error.tsx`, `app/global-error.tsx`) must report in
a `useEffect` so render failures reach Sentry: through the browser reporter
(`logger.error` from `@/lib/browser-logger`, or the lazy loader's
`captureException`) or, in an eager satellite, `Sentry.captureException`.

Server code is unchanged: API routes, server components and server actions use
`logger.error` from `@/lib/logger`.

## SDK files (required in the golden-path seed)

| File | Role |
|---|---|
| `instrumentation.ts` | Loads server/edge configs; exports `onRequestError` |
| `instrumentation-client.ts` | Browser entry: either the eager `Sentry.init`, or (recommended) installs the lazy loader and forwards `onRouterTransitionStart` to it |
| `sentry.server.config.ts` | Node runtime init |
| `sentry.edge.config.ts` | Edge runtime init |
| `lib/logger.ts` | Structured console + Sentry forward on `error` (server) |

A lazy satellite adds:

| File | Role |
|---|---|
| `lib/sentry-lazy.ts` | Installed from `instrumentation-client.ts`; queues early errors and reports, then dynamically imports the client init on idle, first interaction or first error |
| `lib/sentry-client.ts` | The browser `Sentry.init`, reached only through that dynamic import |
| `lib/browser-logger.ts` | Logger for client components and error boundaries; reports through `lib/sentry-lazy.ts` |

Without `NEXT_PUBLIC_SENTRY_DSN` the lazy loader installs nothing, so the SDK
chunk is never requested.

**Reference implementations.** Copy the queue, flush and no-DSN behaviour from
one of these instead of re-deriving it:

- Profile (CLUB-4938): [profile#352](https://github.com/Chubby-Club/profile/pull/352)
  added the loader, the client init and the browser logger;
  [profile#354](https://github.com/Chubby-Club/profile/pull/354) made the
  loader install nothing without a DSN and dropped page-load spans after a
  route change. The files are
  [`lib/sentry-lazy.ts`](https://github.com/Chubby-Club/profile/blob/main/lib/sentry-lazy.ts),
  [`lib/sentry-client.ts`](https://github.com/Chubby-Club/profile/blob/main/lib/sentry-client.ts)
  and
  [`lib/browser-logger.ts`](https://github.com/Chubby-Club/profile/blob/main/lib/browser-logger.ts),
  with tests in `__tests__/sentry-lazy.test.ts`.
- Login (CLUB-4864): `apps/login/lib/sentry-lazy.ts` and
  `apps/login/lib/sentry-client.ts` in the hub repository, installed from
  `apps/login/instrumentation-client.ts`.

**Guard.** A lazy satellite runs `node scripts/audit-sentry-lazy-client.mjs`
(shipped with this pack; `scripts/satellite-preflight.mjs` runs it). It follows
static imports from every `'use client'` module and `instrumentation-client.ts`
and fails on a runtime import of the SDK, including one local module deep (a
client component importing `@/lib/logger`), and on any load of
`lib/sentry-client.ts` other than the loader's dynamic import. Type-only
imports and server code pass. A `'use server'` module that client code imports
is a server boundary: the client gets server-action stubs, so the guard does not
follow that module's imports. A repository without `lib/sentry-lazy` is
skipped, so eager satellites are unaffected.

Do **not** add `tunnelRoute` to `withSentryConfig` under Next.js 16 Turbopack.
A manual tunnel route is optional and hub-specific — only add it if ad blockers
are dropping events for your satellite.

## CSP

`proxy.ts` `connect-src` must allow Sentry US ingest hosts (wildcards cover one
subdomain level only):

- `https://*.ingest.sentry.io`
- `https://*.ingest.us.sentry.io`

## Checklist for new features

- [ ] API routes use `logger.error()` for caught errors (not `console.error`)
- [ ] Client event handlers wrap async calls and report failures through the browser reporter (`@/lib/browser-logger`), or `Sentry.captureException` in an eager satellite
- [ ] Error boundaries report in a `useEffect` the same way
- [ ] No client module imports `@sentry/nextjs` at runtime once the SDK is lazy (`node scripts/audit-sentry-lazy-client.mjs` passes)
- [ ] DSN env vars documented when enabling monitoring (`NEXT_PUBLIC_SENTRY_DSN` / `SENTRY_DSN`)
- [ ] New external API domains added to CSP `connect-src` if needed

## Related

- Hub Sentry → Linear pipeline and daily autofix are **hub-only** — satellites
  triage via the shared Sentry org/project you configure for the spoke.
- Never log secrets, cookies, OIDC codes/tokens, or raw privacy payloads into
  Sentry extras.
