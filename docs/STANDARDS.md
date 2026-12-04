# Coding Standards — Portable Baseline

> The portable subset of the hub's coding standards and audit suite, genericized
> for any satellite. The authoritative, hub-specific standards are served live
> from the hub integration docs. Adopt these as your starting posture; tighten
> per your own repo.

## Audit-suite standards (adopt as ratchets)

- **File size.** Keep files under ~500 lines (soft cap). Fail the build above a
  hard cap (the hub uses 900) unless explicitly allowlisted; allowlists only ever
  shrink. Split, don't allowlist, new files.
- **Strict TypeScript.** New files must be strict-clean from day one. Keep a
  ratcheting baseline that only ever decreases; new entries are not permitted.
- **Bundle size.** A new heavy dependency requires a recorded baseline + a
  justification; fail the build on meaningful growth (the hub uses +5%).
- **One overlay primitive.** New modal / drawer / sheet surfaces compose a single
  sanctioned component; hand-rolled `position: fixed; z-index: >=1000` overlays
  are forbidden for new code.
- **Config-file imports must be declared.** Any import added to a root-level
  config/bootstrap file must resolve to a package in `package.json` — those files
  run outside the bundler.

## Error reporting

- Route all caught errors through a structured logger that forwards to your error
  tracker — never a bare `console.error`.
- In a `catch (err)`, pass `err` straight through to the logger; never wrap it as
  `new Error(String(err))` (that collapses non-Error throws to `[object Object]`).

## Data display & responsiveness

- Every table ships with a paired mobile card; never hardcode table font sizes —
  consume design tokens.
- Touch targets ≥ 44×44. Time-ordered lists render newest-first by sorting DESC
  at the query, never `.reverse()` client-side.

## Quality lifecycle (medium+ features)

Design doc → invariant-tagged tests → PR-template-compliant description →
post-merge audit → learning loop. Keep each phase's check lightweight; CI is the
enforcement point.

## After every change

Run your local pre-flight (lint + build + test) before opening a PR. Fix all
warnings before presenting work as done. Update the matching loading skeleton in
the same commit whenever you change a page's layout.

## Fix classification

Use a supported `[class:NAME]` tag on fix commits. The installed
`docs/stubs/governance/bug-taxonomy.md` describes the shared registry; retain
project-specific taxonomy examples and guidance alongside it.
