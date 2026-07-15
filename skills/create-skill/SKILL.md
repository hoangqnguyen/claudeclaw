---
name: create-skill
description: Create new skills for Codex. Use when users ask to create a skill, add a skill, make a new command, build a skill, create a plugin skill, or define a new automation.
---

# Create Skill

Create new skills for Codex. Use the user's request to determine what they want.

## Skill File Format

A skill is a `SKILL.md` file inside a `skills/<skill-name>/` directory. It uses YAML frontmatter:

```markdown
---
name: my-skill
description: Short description of when to trigger this skill. Include clear scope so Codex knows when to activate it.
---

# Skill Title

Instructions for what Codex should do when this skill is triggered.
```

### Key rules for SKILL.md:
- **name**: lowercase, kebab-case (e.g. `my-skill`)
- **description**: must clearly state when Codex should and should not use it
- The body contains the full instructions Codex will follow when the skill is invoked

## Scope

Skills can be created at two levels:

### Project Level (default)
- Location: `<project-root>/skills/<skill-name>/SKILL.md`
- Only available within this project
- No special permissions needed
- Use this when the skill is project-specific

### Global Level
- Location: `~/.agents/skills/<skill-name>/SKILL.md`
- Available across all projects
- Requires write access to `~/.agents/`
- Use this when the skill should work everywhere

## Steps

1. Ask the user conversationally what the skill should do, what scope (project or global), and what name they want. Suggest ideas based on context.

2. Based on their answers, generate the `SKILL.md` content:
   - Write a clear, descriptive `name` in kebab-case
   - Write a concise `description` with clear activation scope
   - Write detailed body instructions for what Codex should do

3. Create the skill:
   - **Project level**: Write to `skills/<skill-name>/SKILL.md` relative to project root
   - **Global level**: Write to `~/.agents/skills/<skill-name>/SKILL.md`

4. Confirm creation and show the user:
   - The skill name and path
   - How to invoke it: mention `$<skill-name>` or ask naturally (Codex can auto-trigger based on the description)
   - Remind them the skill is available immediately — no restart needed
