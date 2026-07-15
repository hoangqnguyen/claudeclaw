---
name: stop
description: Stop the ClaudeClaw for Codex daemon in the current project. Use when the user asks to stop, shut down, terminate, or restart ClaudeClaw.
---

# Stop ClaudeClaw

Resolve the plugin root as two directories above this SKILL.md, then run bun run <plugin-root>/src/index.ts --stop from the user's current project directory.

Report the command output. If no PID file exists, say the project daemon was already stopped. For a restart request, finish this workflow before invoking the start skill.
