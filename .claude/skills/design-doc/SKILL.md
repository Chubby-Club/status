---
name: design-doc
description: Write a decision-complete design document before non-trivial work.
---

# Design doc

Before a non-trivial change, write the design document first: a migration, a new external API, five or more files, 200 or more runtime lines, or a new architectural pattern.

- Use the repository's template when it has one, such as `docs/design/TEMPLATE.md`.
- State the summary, numbered invariants (`INV-N`) and edge cases: nulls, idempotency and retries, races, permissions and external API failures.
- Compare at least two alternatives and say why each rejected one doesn't fit.
- Specify rollback, observability and binary acceptance criteria.
- Resolve decisions now instead of deferring them to implementation, and list anything that needs a human decision.
