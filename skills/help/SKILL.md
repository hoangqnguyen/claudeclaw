---
name: help
description: Explain the installed ClaudeClaw for Codex controls and usage. Use when the user asks for ClaudeClaw help, available commands, or how to operate the daemon.
---

# ClaudeClaw Help

Show the supported plugin skills and a one-line purpose for each:

- start, stop, status, clear, migrate
- config, jobs, logs
- telegram, discord

Explain that Codex exposes plugin workflows through /skills; users can select claudeclaw-codex:<skill>. They can also mention one directly, for example $claudeclaw-codex:start.

Do not claim that Codex supports arbitrary plugin slash commands such as /claudeclaw:start; custom /prompts:* commands are deprecated and local-only.
