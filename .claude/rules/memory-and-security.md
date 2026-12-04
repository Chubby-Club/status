---
paths:
  - "app/**/*.{ts,tsx,js,jsx}"
  - "components/**/*.{ts,tsx,jsx}"
  - "hooks/**/*.{ts,tsx}"
  - "lib/**/*.{ts,tsx}"
  - "next.config.ts"
  - "proxy.{js,ts}"
  - "instrumentation.ts"
  - "instrumentation-client.ts"
  - "sentry.{server,edge}.config.ts"
---

# Memory-leak prevention + security standards (satellites)

> Portable override of the hub's `memory-and-security` rule. Satellites are
> single-app repos, so the globs above are repo-root-relative (`app/**`, not
> `apps/*/app/**`). Hub-only machinery (hub CSP host list, `/api/v1` CORS
> helper internals, hub session-cookie module paths) stays on the hub — the
> principles below are the portable contract.

## 1. Memory-leak prevention — client React

**Rule of thumb**: every `useEffect` that *acquires* something must *release* it in the cleanup. Acquisition includes timers, listeners, observers, subscriptions, and promises that resolve later.

| Pattern | Required cleanup |
|---|---|
| `setInterval` / `setTimeout` | `clearInterval(id)` / `clearTimeout(id)` — store the id in a ref |
| `addEventListener` (window/document/element) | `removeEventListener` with the same handler reference |
| `IntersectionObserver` / `ResizeObserver` / `MutationObserver` | `obs.disconnect()` |
| `WebSocket` / `EventSource` / `BroadcastChannel` | `.close()` |
| `requestAnimationFrame` / `requestIdleCallback` | `cancelAnimationFrame` / `cancelIdleCallback` |
| `fetch()` that may outlive the component | `AbortController`; `controller.abort()` in cleanup |
| `useSyncExternalStore` subscriber | `subscribe` must return an unsubscribe |

Debounce timer refs must be cleared both at the start of every effect run AND in the cleanup.

## 2. Memory-leak prevention — server

Serverless instances live minutes to hours between cold starts; module-level state survives across requests.

1. **Every module-level `Map` / `Set` / `Array` must be bounded** — cap + evict, prune expired entries, or move to Redis/Upstash for real shared state.
2. **Never store long-running Promises in module-level arrays** — background work belongs in a queue/scheduler, not in-process state.
3. **Every external `fetch` gets a timeout** via `AbortSignal.timeout(ms)` or an explicit `AbortController`.
4. **`setInterval` at module level is forbidden** — use platform cron/scheduled functions.
5. **Streaming responses close in a `finally` block** — including the error path.

## 3. Security headers (next.config.ts)

Ship these on every response: `Strict-Transport-Security` (use the verified domain policy below), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, a deny-by-default `Permissions-Policy`, and a `default-src 'self'` CSP with narrow per-directive allow-lists.

**HSTS deployment:** before enabling `includeSubDomains`, inventory and verify HTTPS on every descendant hostname, including internal hosts. Ramp a new policy's `max-age` in stages and check for breakage before increasing it. Do not add `preload` by default: it requires an explicit operator opt-in after verifying all preload requirements and explaining that removal can take months. Preserve an existing approved domain policy; changing this guidance does not authorize header changes or a preload submission. See the [HSTS deployment and opt-in requirements](https://hstspreload.org/).

- New third-party host → add it to the specific CSP directive; never widen with `*`.
- New browser capability → narrowest `Permissions-Policy` scope (`(self)`, not `*`); never delete existing denials.

## 4. Cookie hygiene

Session cookies are `httpOnly: true`, `secure: true` in production, `sameSite: 'lax'`, `path: '/'`, bounded `maxAge`. Forbidden: `sameSite: 'none'`, missing `httpOnly`, or a `Domain=` attribute (leaks to subdomains).

## 5. CORS

Cookie-authenticated internal routes MUST NOT carry `Access-Control-Allow-Origin` — that lets a malicious page in another tab read authenticated responses. CORS headers belong only on explicitly public, token-authenticated APIs.

## 6. Bundle hygiene

- Never set `productionBrowserSourceMaps: true` (sourcemaps go to Sentry, not the browser).
- Add new heavy barrel imports to `experimental.optimizePackageImports` — only real `dependencies` with a genuine barrel.
- Do not add top-level Sentry integrations without measuring bundle impact; Session Replay stays lazy-loaded / error-sampled.
