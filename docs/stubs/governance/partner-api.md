# External API — Zero Regression (stub)

> **This is a stub.** The hub enforces a zero-regression change policy on its
> partner-facing API surface. The specific paths and checks are hub-specific and
> are NOT copied here. Read the authoritative version live from the hub
> integration docs (the `docs_url` field of the hub's integration manifest).

## The transferable principle

If your repo exposes a versioned external API that other parties consume:

- **v1 is additive-only** for the wire contract — no removed fields, no tightened
  validation, no changed status codes on an existing version. Breaking changes
  ship as a new major version.
- **New capabilities → new scope or endpoint**, never mutate the semantics of an
  already-issued scope.
- **Deprecations carry `Deprecation` + `Sunset` headers** with an absolute
  removal date.
- **Tests ship with the behavior change**, and the API spec (OpenAPI) is updated
  in the same change as the handler.

## Templated baseline — fill in YOUR surface

```md
- Versioned API paths: <fill in, e.g. /api/v1/*>
- Spec file (single source of truth): <fill in, e.g. openapi/v1.yaml>
- Additive-only invariant test: <fill in>
```
