# Danger Zones — Refuse and Escalate (stub)

> **This is a stub.** The hub maintains a full catalog of files an AI agent must
> not autonomously modify (auth, signing keys, webhook signature verification,
> applied migrations, event-emission chokepoints, …). It is hub-specific and is
> NOT copied here. Read the authoritative version live from the hub integration
> docs (the `docs_url` field of the hub's integration manifest).

## The transferable principle

When a proposed change touches a file or pattern your repo has classified as a
danger zone:

1. **Pause the edit** — do not silently make the change.
2. **Name the zone** and state the blast radius.
3. **Ask for explicit human approval**, and wait for a clear yes.
4. **If approved, name the approver in the commit** so the change is traceable.

Do not work around the rule by editing a sibling file that ultimately invokes the
danger-zone code — that's the same change, one layer of indirection deep.

## Templated baseline — fill in YOUR danger zones

```md
| # | Zone | Files / pattern | Blast radius |
|---|------|-----------------|--------------|
| 1 | Auth / session | <fill in> | <fill in> |
| 2 | Crypto / signing keys | <fill in> | <fill in> |
| 3 | Webhook signature verification | <fill in> | <fill in> |
| 4 | Applied migrations | <fill in> | <fill in> |
```
