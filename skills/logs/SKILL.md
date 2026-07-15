---
name: logs
description: Read and summarize ClaudeClaw daemon and run logs. Use when the user asks for logs, recent runs, failures, errors, or debugging information.
---

# Read ClaudeClaw Logs

Resolve `LOGS_DIR` by importing <plugin-root>/src/runtime-paths.ts from the current project, then read that directory. Show daemon stdout/stderr first, then relevant run logs sorted newest-first. Respect any job name or count in the user's request; default to five recent files.

Redact bot tokens, API keys, bearer tokens, authorization headers, and sensitive message content that is not necessary to explain the issue. If no logs exist, say so and suggest the start skill.
