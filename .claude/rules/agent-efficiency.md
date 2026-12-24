# Agent efficiency

> Core for Cursor, Codex and Claude Code; cost limits are in `AGENTS.md`. Details:
> `docs/stubs/governance/agent-efficiency-playbook.md` (hub: `governance/stubs/`).

1. **Batch independent work.** Run independent reads and checks together;
   keep dependent steps in order.
2. **Wait with the active client's tools.** Keep process handles and use its
   supported waits or watch commands, not tight polling; tool names differ by
   client.
3. **Read narrowly.** Knowledge graph or targeted reads over broad scans.
4. **Don't repeat work.** No suite re-run without a code change or a failure to
   investigate; no re-review of unchanged code.
5. **Communicate briefly.** Short updates; end with what's done, open and blocked.

Post progress, check results and root causes on the change's own tracking issue
without asking. Posting to any other service requires user authorization.
