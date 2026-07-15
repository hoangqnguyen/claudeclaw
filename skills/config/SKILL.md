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
5. Remind the user that settings hot-reload within about 30 seconds. A Telegram receiver needs a unique bot token; set telegram.receiveEnabled to false for deliberate send-only instances.

Do not invent credentials or weaken security.level without an explicit request.
