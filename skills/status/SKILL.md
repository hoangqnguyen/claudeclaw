---
name: status
description: Show the current project's ClaudeClaw daemon, heartbeat, job, and channel status. Use when the user asks whether ClaudeClaw is running or requests its status.
---

# ClaudeClaw Status

Resolve the plugin root as two directories above this SKILL.md, then run bun run <plugin-root>/src/index.ts status from the user's current project.

Report the CLI result concisely. The command resolves the owned machine-local state directory and reports heartbeat/jobs from there. Never guess a legacy project-state path or expose tokens from settings.json.
