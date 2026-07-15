---
name: jobs
description: List, create, edit, or remove ClaudeClaw scheduled jobs. Use when the user asks about cron jobs, schedules, recurring tasks, or ClaudeClaw automation.
---

# Manage ClaudeClaw Jobs

Jobs live in .claude/claudeclaw/jobs/<name>.md unless jobsDir overrides that path in settings. Each file needs YAML frontmatter with a five-field schedule value, an explicit `profile`, and a prompt body. The profile must also be listed in `security.allowedJobProfiles`; unprofiled jobs are blocked.

List jobs with their schedules when no action is specified. For writes, use a safe filename, validate the cron expression, preserve optional frontmatter such as notify, retry, and timeoutSeconds, and explain that the daemon hot-reloads jobs within about 30 seconds. Confirm before deleting unless deletion was explicit in the user's current message.
