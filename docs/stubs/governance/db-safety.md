# Database Safety — Snapshot Before Destructive Mutations (stub)

> **This is a stub.** The hub classifies its tables into recovery tiers and gates
> destructive mutations on the highest tier with a mandatory pre-mutation
> snapshot. The tier list is hub-specific and is NOT copied here. Read the
> authoritative version live from the hub integration docs (the `docs_url` field of the hub's integration manifest).

## The transferable principle

- Classify your tables by recovery path: authoritative/irreplaceable data
  (snapshot before any destructive change) vs. derived/replayable data (re-sync
  or replay instead of snapshot).
- Before any `DELETE` / `TRUNCATE` / `DROP` / `ALTER … DROP COLUMN` against an
  authoritative table, take a scoped snapshot and keep the revert command handy.
- Prefer **additive** migrations. A destructive change is a two-step rollout:
  ship code that tolerates both schemas, then a follow-up that removes the old
  structure.
- Never hand-edit a migration that has already run against production.

## Data API grants on new tables and views

From 2026-10-30 Supabase no longer grants `anon`, `authenticated` or
`service_role` access to new tables in `public` by default
([changelog 45329](https://supabase.com/changelog/45329-breaking-change-tables-not-exposed-to-data-and-graphql-api-automatically)).
Postgres default privileges on tables also cover views and materialized views, so
these lose access the same way. Existing objects keep their grants.

- Every migration that creates a table, view or materialized view in `public`
  grants it explicitly in the same file, next to its RLS policies.
- A table that only `SECURITY DEFINER` functions reach takes the
  `-- data-api: none <table> <reason>` marker instead.
- Satellites from template v125 on run `scripts/check-migration-grants.mjs`
  through `npm test`. The rule, both markers and the adoption baseline are in
  `docs/MIGRATION_GRANTS.md`
  ([template copy](https://github.com/Chubby-Club/chubby-satellite-template/blob/main/docs/MIGRATION_GRANTS.md)).

## Templated baseline — fill in YOUR tiers

```md
- Tier-1 (snapshot required): <fill in tables>
- Tier-2 (replayable from an event log): <fill in>
- Tier-3 (re-syncable from upstream): <fill in>
```
