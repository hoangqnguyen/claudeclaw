---
name: start
description: Configure and start the ClaudeClaw for Codex daemon and web dashboard. Use when the user asks to start, launch, initialize, run, or set up ClaudeClaw.
---

# Start ClaudeClaw

Treat the directory where Codex was launched as the target project. Do not start from the user's home directory.

1. Resolve the plugin root as two directories above this SKILL.md; resolve src/index.ts from there. Never assume the target project is the plugin root.
2. Verify bun --version and codex login status. If either fails, explain the prerequisite and stop.
3. Check .claude/claudeclaw/daemon.pid. If its PID is alive, report that ClaudeClaw is already running and use the status workflow.
4. Create .claude/claudeclaw/logs/ in the target project.
5. Start bun run <plugin-root>/src/index.ts start --web as a detached process in the target project:
   - On Windows, use PowerShell Start-Process with -WindowStyle Hidden, redirect stdout to daemon.log, and stderr to daemon.stderr.log.
   - On macOS/Linux, use an equivalent detached process and the same two log files.
6. Wait briefly, then read both logs. If startup failed, report the exact error. Otherwise report the PID and dashboard URL printed by the daemon.
7. Point out .claude/claudeclaw/settings.json when channel or heartbeat configuration is still empty. Never print stored bot tokens or API keys.

When several local instances share one Telegram token, explain that only the polling-lease owner receives messages; the others remain send-only.
