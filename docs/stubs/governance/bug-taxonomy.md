# Governance bug classes

Use a supported `[class:NAME]` tag on each `fix:` commit. Choose the class that describes the defect, based on its actual patch and regression evidence. The installed `scripts/lib/fix-class-taxonomy.mjs` registry defines the tags accepted by the commit hook and history audit.

| Tag | Name | One-liner |
|---|---|---|
| `nullhandling` | NULL / undefined edge cases | A code path that assumed a value was set, but the value was NULL / undefined / empty. |
| `sentinel` | Sentinel value drift | A producer used a sentinel value (`-1`, `null`, `''`) that the consumer interpreted as a real value. |
| `parity` | Cross-layer parity | Two layers (JS / SQL / two services) computed the same conceptual value differently. |
| `accuracy` | Log / observability accuracy | The runtime worked correctly, but the log row / metric / audit trail recorded the wrong value. |
| `replay` | Replay / idempotency hole | A retry path skipped or doubled a side effect. |
| `race` | Race / concurrency | Two paths interleaved in a way the implementation didn't anticipate. |
| `external` | External API surprise | Behavior of an upstream API differed from documented or expected. |
| `env` | Configuration / env / boot timing | A value read from process env / config arrived later than (or differently from) the code expected. |
| `ui` | UI / layout / styling | A visual or interaction bug confined to client-side render. |
| `perf` | Performance regression | Code worked but exceeded latency / memory / cost bounds. |
| `security` | Security boundary | Auth / scope / RBAC / CSRF / secret handling broke an isolation guarantee. |
| `cosmetic` | Cosmetic-only | Typo, comment, formatting; no behavioral change. |
| `config_drift` | Config / template drift | Hub workflow or template-seed diverged from governance manifest; fixed in bump/sync automation. |
| `calculation` | Incorrect business calculation | An incorrect formula, sign, conversion or rounding rule produces the wrong runtime result. |
| `verification` | Defective automated verification | A test or audit checks the wrong condition, producing a false result or an unreported coverage gap. |
| `interface` | Internal interface mismatch | A caller's name, signature or shape does not match an internal module contract. |
| `data_selection` | Wrong business input selected | Code chooses a present but inappropriate field, record or configured value. |

Project taxonomy documents may add examples and prevention guidance. Adding a new accepted tag requires updating the shared registry and its documentation through a reviewed policy PR; changing prose alone does not change validation. Preserve project-specific taxonomy notes when upgrading.
