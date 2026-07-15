---
name: status
description: Show the current project's ClaudeClaw daemon, heartbeat, job, and channel status. Use when the user asks whether ClaudeClaw is running or requests its status.
---

# ClaudeClaw Status

Resolve the plugin root as two directories above this SKILL.md, then run bun run <plugin-root>/src/index.ts status from the user's current project.

Report the result concisely. If the daemon is running, also read .claude/claudeclaw/state.json and report its web port and enabled channels. Never expose tokens from settings.json.
