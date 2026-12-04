# Security invariants

A break is P1; an exception needs a marker and a reason.

1. Member writes read the session fail-closed. Check: `audit-session-fail-closed`.
2. Authz from fresh scope, never frozen token claims.
3. Workflows with secrets never run non-main code (`pull_request_target`, `workflow_run` `head_sha`, tags). Check: `audit-workflow-security`.
4. CI never shares an app or host with production secrets.
5. Fleet write credentials only as main-only environment secrets or App tokens.
6. Agent workers sandboxed, never in bypass mode.
7. Public unauthenticated writes have a global cap and retention.
8. Bearer codes are random, ≥128 bits.
9. Local tools bind 127.0.0.1.
10. Public repos: outsiders can't apply labels automation trusts.
11. No `*.vercel.app` origins outside testing.
12. RLS on every migrated table. Check: `audit-migration-rls`.
