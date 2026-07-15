---
name: telegram
description: Inspect or configure ClaudeClaw Telegram integration and polling ownership. Use when the user asks about the Telegram bot, token, allowed users, send-only mode, or polling conflicts.
---

# ClaudeClaw Telegram

Inspect .claude/claudeclaw/settings.json, state.json, and the daemon logs in the current project.

- Report whether a token is configured without revealing it.
- Report allowed user IDs, receiveEnabled, and whether the daemon is running.
- Explain any polling-lease conflict using the owning PID/project from the log.
- For configuration changes, store the bot token without echoing it and store allowed IDs as numbers.
- Recommend a unique bot token for every receiving instance. Shared-token instances may send, but only one may receive.

Use the clear skill for session resets rather than deleting session files directly.
