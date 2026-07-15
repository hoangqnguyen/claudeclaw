---
name: config
description: Inspect or update ClaudeClaw settings for heartbeat, Codex models, security, web, Telegram, Discord, or Slack. Use when the user asks to configure or change ClaudeClaw.
---

# Configure ClaudeClaw

Use .claude/claudeclaw/settings.json in the user's current project.

1. If the file is missing, tell the user to run the start skill once to initialize it.
2. For inspection, summarize models, heartbeat, security, web, and channel enabled states. Mask all tokens and API keys.
3. For updates, change only fields the user requested and preserve unknown fields.
4. Validate numeric IDs and ports. Store Telegram IDs as numbers and Discord IDs as strings.
5. Remind the user that most settings hot-reload within about 30 seconds. Each receiving project needs a unique Telegram/Discord bot token or Slack app token; set that channel's `receiveEnabled` to false for deliberate send-only instances.
6. Scheduled jobs and heartbeat require explicit allowlisted Codex profiles. Suppression mode also requires a dedicated `security.suppressedJobProfile`; its read-only tool boundary is enforced by the daemon.
7. Never clear `security.migrationPending` implicitly. Clearing it after reviewed shadow validation requires stopping and restarting the daemon; hot reload cannot enable delivery in that process.

Do not invent credentials or weaken security.level without an explicit request.
