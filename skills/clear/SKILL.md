---
name: clear
description: Back up and reset the current project's ClaudeClaw session. Use when the user asks to clear, reset, or start a fresh ClaudeClaw session.
---

# Clear ClaudeClaw Session

This resets conversation state. Ask for confirmation unless the user explicitly requested the reset in the current message.

After confirmation, resolve the plugin root as two directories above this SKILL.md and run bun run <plugin-root>/src/index.ts --clear from the target project.

Report the backup path and whether a fresh session will be created on the next message or scheduled run.
