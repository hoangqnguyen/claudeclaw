---
name: migrate
description: Safely assess or apply a ClaudeClaw-to-Codex settings migration. Use when the user asks to migrate, cut over, or assess an existing ClaudeClaw project.
---

# Migrate ClaudeClaw to Codex

Treat the current directory as the target project and resolve the plugin root as two directories above this SKILL.md.

1. Run `bun run <plugin-root>/src/index.ts migrate` first. This is a read-only dry-run; show its changes and review gates without exposing credentials.
2. Do not use `--apply` while any legacy or Codex daemon is running.
3. Before apply, require a reviewed AGENTS.md, Codex-native skills/integrations, explicit job profiles, and a fresh machine-local runtime directory.
4. Run `bun run <plugin-root>/src/index.ts migrate --apply` only after the user explicitly approves the cutover. It backs up settings and never imports Claude sessions.
5. Apply leaves `security.migrationPending=true`; pending start requires the reviewed AGENTS.md. First validation must also use `CLAUDECLAW_SUPPRESS_DELIVERY=1` with a dedicated allowlisted `security.suppressedJobProfile`.
6. Validate representative prompts manually through the local dashboard. Automatic jobs, heartbeat, rotation, and project-setting/job mutations remain paused while the gate is latched.
7. Clear the persistent gate only after the user reviews shadow output. Stop first, set `security.migrationPending=false`, clear the environment flag, then restart with one channel enabled; hot reload cannot clear the in-process latch.

Never stop a live daemon, restart Zalo, alter Outlook data, or enable message delivery implicitly.
