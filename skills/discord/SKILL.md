---
name: discord
description: Inspect or configure ClaudeClaw Discord integration. Use when the user asks about the Discord bot, gateway, allowlist, channels, guilds, or Discord connection status.
---

# ClaudeClaw Discord

Inspect project settings at .claude/claudeclaw/settings.json. Use the status workflow and resolved runtime logs for live state; do not read legacy project-local state files. Report whether Discord is configured and connected without exposing its token. Treat Discord snowflake IDs as strings.

When updating settings, change only requested fields among receiveEnabled, allowedUserIds, listenChannels, listenGuilds, allowedGuilds, imageOutputRoots, and streaming. Remind the user to enable Message Content Intent when relevant. Settings hot-reload within about 30 seconds.
