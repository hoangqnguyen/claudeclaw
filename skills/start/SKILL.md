---
name: start
description: Configure and start the ClaudeClaw for Codex daemon and web dashboard. Use when the user asks to start, launch, initialize, run, or set up ClaudeClaw.
---

# Start ClaudeClaw

Treat the directory where Codex was launched as the target project. Do not start from the user's home directory.

1. Resolve the plugin root as two directories above this SKILL.md; resolve src/index.ts from there. Never assume the target project is the plugin root.
2. Verify bun --version and codex login status. If either fails, explain the prerequisite and stop.
3. Run bun run <plugin-root>/src/index.ts prepare. This claims the default machine-local runtime and prints its log directory before output redirection.
4. Run bun run <plugin-root>/src/index.ts status. If it reports a live daemon, use the status workflow instead of starting another one.
5. If `security.migrationPending` is true, require a reviewed AGENTS.md before start. Explain that jobs, heartbeat, rotation, and project-setting/job changes stay paused; validation uses representative manual prompts in the local dashboard.
6. Start bun run <plugin-root>/src/index.ts start --web as a detached process in the target project:
   - On Windows, use PowerShell Start-Process with -WindowStyle Hidden, redirect stdout and stderr into the resolved runtime logs directory.
   - On macOS/Linux, use an equivalent detached process and the same two log files.
7. Wait briefly, then read both logs. If startup failed, report the exact error. Otherwise report the PID and dashboard URL printed by the daemon.
8. Point out .claude/claudeclaw/settings.json when channel or heartbeat configuration is still empty. Never print stored bot tokens or API keys. Clearing `migrationPending` takes effect only after stopping and restarting the daemon.

When several local instances share one Telegram token, explain that only the polling-lease owner receives messages; the others remain send-only. Never point runtime logs, PIDs, or sessions at a synced project directory.
