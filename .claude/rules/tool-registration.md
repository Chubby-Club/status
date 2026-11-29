---
paths:
  - ".cursor/mcp.json"
  - ".cursor/agents/*.md"
  - ".cursor/skills/**/SKILL.md"
  - ".cursor/rules/*.mdc"
---

# Tool Registration — Required Steps

This rule fires when you're editing tool infrastructure files. **Do not finish
the change until ALL registration steps are complete.**

On satellites, the orchestration file is
`.cursor/rules/project-orchestration.mdc`
(not hub `project.mdc`). Model pins for new subagents must match the
Model Registry there.

## What you just changed → What you must also update

### Added/modified an MCP server (`.cursor/mcp.json`)
1. Add a trigger row to the tool decision table in
   `.cursor/rules/project-orchestration.mdc` (or your repo's AI workflow doc)
2. Add a row to `docs/ai-workflow.md` / `docs/STANDARDS.md` when that doc exists
3. Add **Related Tools** entries in any existing `.mdc` rules that would benefit

### Added/modified a subagent (`.cursor/agents/*.md`)
1. Add a row to the **Task subagent pins** table in
   `.cursor/rules/project-orchestration.mdc` with the **exact** Cursor slug
2. Verify the subagent's `description` field contains concrete trigger terms
3. **Do not** invent Opus / Sonnet pins — only registry slugs

### Added/modified a skill (`.cursor/skills/**/SKILL.md`)
1. Document the skill in your repo's AI workflow / standards doc when present
2. Verify the skill's `description` field is specific enough for automatic activation
3. Ensure the skill directory is whitelisted in `.gitignore` under `.cursor/*` if needed

### Added/modified a rule (`.cursor/rules/*.mdc`)
1. Document the rule in your repo's AI workflow / standards doc when present
2. If the rule relates to existing tools, add cross-references in both directions
3. Verify `alwaysApply` vs `globs` is set correctly — over-broad rules waste context

## Validation

Before finishing, confirm:
- [ ] New subagents use a Model Registry slug from `project-orchestration.mdc`
- [ ] The new tool appears in the decision / pin table with a **concrete** trigger
- [ ] Any related rules have cross-references added
- [ ] The trigger is specific (not "use proactively" — state the exact condition)
