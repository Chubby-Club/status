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

The satellite template loads the browser SDK lazily (CLUB-7951, after profile's
CLUB-4938 and Login's CLUB-4864). Any module a client component imports
statically ends up in first-load JS, and the browser SDK is about 83 KB gzip, so
no client module imports `@sentry/nextjs` at runtime (`import type` is fine).

- Browser init (`Sentry.init`) is `lib/sentry-client.ts`. Only
  `lib/sentry-lazy.ts` loads it, through a dynamic import, on idle, the first
  interaction or the first error.
- The loader itself is shared: `lib/sentry-lazy.ts` is a thin shim over
  `@chubby-club/shell/sentry-lazy` (CLUB-11530; the shell README's "Sentry loads
  after the page") that passes `load: () => import('./sentry-client')`. Keep the
  shim: it is the one module that imports the client init. A repository may
  instead call the subpath's `installLazySentry` straight from
  `instrumentation-client.ts`; the guard then treats that module as the loader.
- `instrumentation-client.ts` holds no `Sentry.init`: it calls
  `installLazySentry()` and forwards `onRouterTransitionStart` to the loader's
  `routerTransitionStart`.
- Client code reports through `captureException` / `captureMessage` from
  `@/lib/sentry-lazy`. A report made before the SDK has loaded waits in the
  loader's queue; without `NEXT_PUBLIC_SENTRY_DSN` both do nothing.

```typescript
// ✅ GOOD — reports through the lazy loader; the SDK stays out of first-load JS
'use client'
import { captureException, captureMessage } from '@/lib/sentry-lazy'

const handleSubmit = async () => {
  try { ... } catch (err) {
    captureException(err, { tags: { area: 'profile-save' } })
  }
}

// Report from a handler or effect, never at module top level: that runs on
// import and during server rendering
const handleCheckoutResult = (state: string) => {
  if (state !== 'paid') {
    captureMessage('Checkout reached an unexpected state', { level: 'warning' })
  }
}

// ❌ BAD — puts the whole SDK back in first-load JS and fails
// scripts/audit-sentry-lazy-client.mjs
import * as Sentry from '@sentry/nextjs'

// ❌ BAD — the server logger imports the SDK, so a client import of it
// fails the guard one module deep
import { logger } from '@/lib/logger'
```

A repository may wrap the loader in a browser logger (profile's
`lib/browser-logger.ts` adds structured console output); that wrapper must
report through `@/lib/sentry-lazy`, never import the SDK itself.

React error boundaries (`app/error.tsx`, `app/global-error.tsx`) report in a
`useEffect` so render failures reach Sentry, as the template's do:

```typescript
'use client'
import { useEffect } from 'react'
import { captureException } from '@/lib/sentry-lazy'

export default function ErrorBoundary({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    // Structured console JSON still reaches the Vercel log drain without a DSN.
    console.error(JSON.stringify({ level: 'error', message: 'route render failed', digest: error.digest }))
    captureException(error)
  }, [error])
  // ...
}
```

Server code is unchanged: API routes, server components and server actions use
`logger.error` from `@/lib/logger`.

**Older eager satellites.** A repository without `lib/sentry-lazy.ts` that
still calls `Sentry.init` in `instrumentation-client.ts` may call
`Sentry.captureException` from client code until it adopts the template's
loader. Use one pattern per repo: once `lib/sentry-lazy.ts` exists, every client
report goes through it.

## SDK files (required in the golden-path seed)

| File | Role |
|---|---|
| `instrumentation.ts` | Loads server/edge configs; exports `onRequestError` |
| `instrumentation-client.ts` | Browser entry: calls `installLazySentry()` and forwards `onRouterTransitionStart` to the loader; imports nothing from `@sentry/nextjs` |
| `lib/sentry-lazy.ts` | The loader: a thin shim over `@chubby-club/shell/sentry-lazy` (or an older copied loader) that queues early errors and reports, dynamically imports `lib/sentry-client.ts` on idle, first interaction or first error, and exports `captureException` / `captureMessage` for client code |
| `lib/sentry-client.ts` | The browser `Sentry.init`, reached only through the loader's dynamic import |
| `sentry.server.config.ts` | Node runtime init |
| `sentry.edge.config.ts` | Edge runtime init |
| `lib/logger.ts` | Structured console + Sentry forward on `error` (server only) |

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
follow that module's imports. The loader is `lib/sentry-lazy` when it exists.
Without it, any module that imports `installLazySentry` from
`@chubby-club/shell/sentry-lazy` is the loader (tests aside), and the module it
dynamically imports that imports the SDK is the client init, so dropping the
shim never turns the guard off. A repository with neither is skipped, so eager satellites are unaffected.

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
- [ ] Client event handlers wrap async calls and report failures with `captureException` / `captureMessage` from `@/lib/sentry-lazy`
- [ ] Error boundaries report in a `useEffect` with `captureException` from `@/lib/sentry-lazy`
- [ ] No client module imports `@sentry/nextjs` or `@/lib/logger` at runtime (`node scripts/audit-sentry-lazy-client.mjs` passes)
- [ ] DSN env vars documented when enabling monitoring (`NEXT_PUBLIC_SENTRY_DSN` / `SENTRY_DSN`)
- [ ] New external API domains added to CSP `connect-src` if needed

## Related

- Hub Sentry → Linear pipeline and daily autofix are **hub-only** — satellites
  triage via the shared Sentry org/project you configure for the spoke.
- Never log secrets, cookies, OIDC codes/tokens, or raw privacy payloads into
  Sentry extras.
