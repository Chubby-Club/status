# No Hallucination — Verify Before You Suggest (portable)

> Generic version of the hub's rule; the hub serves the authoritative copy (its
> integration manifest's `docs_url`).

Before suggesting a CLI flag, subcommand or environment variable; a library
function or signature; an API endpoint, request or response field; a config key;
a package name or version; or an MCP tool argument — verify it from a primary
source in the same turn. Memory and analogy to similar tools are not sources.

| Source | First check |
|---|---|
| CLI | `<cmd> <subcommand> --help` — flags vary per subcommand; never transfer one |
| Library | the `.d.ts` or source in `node_modules` or your own `lib/` |
| External API | the official docs for that exact resource |
| MCP tool | its tool descriptor, before calling it |
| Package version | `npm view <pkg> version` or the installed `package.json` |

Can't verify? Say so and suggest the verification command instead of a guess.
Wrong is worse than "I don't know".

Self-check every code-producing turn: anything unverified in your output —
verify it now or rewrite it.
