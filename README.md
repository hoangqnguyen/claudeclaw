<p align="center">
  <img src="images/claudeclaw-banner.svg" alt="ClaudeClaw Banner" />
</p>
<p align="center">
  <img src="images/claudeclaw-wordmark.png" alt="ClaudeClaw Wordmark" />
</p>

<p align="center">
  <img src="https://awesome.re/badge.svg" alt="Awesome" />
  <a href="https://github.com/moazbuilds/ClaudeClaw/stargazers">
    <img src="https://img.shields.io/github/stars/moazbuilds/ClaudeClaw?style=flat-square&color=f59e0b" alt="GitHub Stars" />
  </a>
  <a href="https://github.com/moazbuilds/ClaudeClaw">
    <img src="https://img.shields.io/static/v1?label=downloads&message=~15k%20every%2014%20days&color=2da44e&style=flat-square" alt="Downloads ~15k every 14 days" />
  </a>
  <a href="https://github.com/moazbuilds/ClaudeClaw/commits/master">
    <img src="https://img.shields.io/github/last-commit/moazbuilds/ClaudeClaw?style=flat-square&color=0ea5e9" alt="Last Commit" />
  </a>
  <a href="https://github.com/moazbuilds/ClaudeClaw/graphs/contributors">
    <img src="https://img.shields.io/github/contributors/moazbuilds/ClaudeClaw?style=flat-square&color=a855f7" alt="Contributors" />
  </a>
  <a href="https://x.com/moazbuilds">
    <img src="https://img.shields.io/badge/X-%40moazbuilds-000000?style=flat-square&logo=x" alt="X @moazbuilds" />
  </a>
</p>

<p align="center"><b>A lightweight, open-source personal automation daemon powered by Codex.</b></p>

This branch adapts ClaudeClaw to the Codex CLI. It runs Codex tasks on a schedule, responds on Telegram, Discord, and Slack, transcribes voice commands, and keeps resumable per-channel sessions.

The port stays intentionally narrow: `codex exec --json` replaces the Claude subprocess protocol, prompts are sent over stdin, Codex rollouts back the session viewer, `AGENTS.md` provides durable instructions, and Codex's native sandbox modes enforce access.

> Note: Please don't use ClaudeClaw for hacking any bank system or doing any illegal activities. Thank you.

## Why ClaudeClaw?

| Category | ClaudeClaw | OpenClaw |
| --- | --- | --- |
| Runtime | Codex CLI | Separate agent stack |
| API Overhead | Uses your existing Codex login or a per-run API key | Separate service setup |
| Setup & Installation | ~5 minutes | Nightmare |
| Deployment | Install Codex CLI and Bun on any device or VPS and run | Nightmare |
| Isolation Model | Folder-based and isolated as needed | Global by default (security nightmare) |
| Reliability | Simple reliable system for agents | Bugs nightmare |
| Feature Scope | Lightweight features you actually use | 600k+ LOC nightmare |
| Security | Codex read-only/workspace-write/full-access sandboxes | Nightmare |
| Cost Efficiency | Efficient usage | Nightmare |
| Memory | Resumable Codex tasks + `AGENTS.md` | Nightmare |

## Getting Started in 5 Minutes

Prerequisites: [Codex CLI](https://developers.openai.com/codex/cli/) authenticated with `codex login`, plus [Bun](https://bun.sh/).

Install this checkout as a local Codex marketplace and plugin:

```powershell
cd <path-to-claudeclaw-codex>
bun install
codex plugin marketplace add .
codex plugin add claudeclaw-codex@claudeclaw-codex
```

Open a new Codex task in the project you want ClaudeClaw to manage. Type `/skills`, choose `claudeclaw-codex:start`, and send it. You can also invoke it directly:

```text
$claudeclaw-codex:start
```

Codex plugins expose workflows through `/skills`; arbitrary plugin commands such as `/claudeclaw:start` are not a supported Codex command type. The available namespaced skills are `start`, `stop`, `status`, `clear`, `migrate`, `config`, `jobs`, `logs`, `telegram`, `discord`, and `help`.

Configuration is stored in `.claude/claudeclaw/settings.json` for compatibility with existing deployments. Set channel tokens and allowlists there, then restart the daemon. The web dashboard binds to localhost by default and prints its bearer-token URL on startup.

### Running multiple instances

Run each instance from its own project directory. Settings and jobs stay under that project's `.claude/claudeclaw/`; PID, sessions, logs, inbox, state, Whisper cache, and web token default to a hashed per-project directory under the machine's local application-data folder. An ownership manifest prevents two projects from accidentally sharing runtime state. Web dashboards automatically try the next available port when their preferred port is occupied.

Telegram permits only one `getUpdates` receiver per bot token. ClaudeClaw enforces that rule across local projects with a global polling lease: the first instance receives messages, while later instances sharing that token remain send-only and print the owning PID/project. Discord bot tokens and Slack app tokens use the same one-receiver lease. Give every receiving instance a separate channel credential, or set that channel's `receiveEnabled` to `false` on intentionally send-only instances. Credentials are hashed and never stored in lease filenames.

The local hashed path is automatic and mandatory; custom runtime overrides are rejected so ownership checks and `status --all` remain complete. Run `migrate` without flags for a credential-safe Claude-to-Codex report; it changes nothing unless `--apply` is supplied, refuses live daemons, and never resumes Claude sessions.

Every scheduled job needs an explicit Codex `profile:` listed in `security.allowedJobProfiles`; heartbeat similarly needs `heartbeat.profile`. `migrate --apply` sets the persistent `security.migrationPending` gate. While that gate or `CLAUDECLAW_SUPPRESS_DELIVERY=1` is active, every Codex path uses `security.suppressedJobProfile`, channels and plugin services stay off, and CLI overrides enforce a read-only/no-shell/no-browser/no-app boundary with only the bundled readers MCP. Clearing the setting requires a restart. Codex profiles live at `~/.codex/<name>.config.toml`.

The bundled desktop adapters are deliberately read-only and allowlist-bound:

Configure their operator-owned policy in the target project's `.claude/claudeclaw/settings.json`:

```json
{
  "desktopReaders": {
    "outlookStoreIds": ["<stable StoreID>"],
    "zaloContacts": ["Work contact"],
    "zaloPort": 9222
  }
}
```

MCP calls may omit those lists or narrow them, but cannot add stores, contacts, or change the Zalo port. Outlook store discovery is intentionally manual and is not exposed as an MCP tool:

```powershell
powershell -File "<plugin-root>\scripts\integrations\outlook-stores.ps1"
$storeIds = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('["<StoreID from the first command>"]'))
powershell -File "<plugin-root>\scripts\integrations\outlook-read.ps1" -SinceEpoch 0 -StoreIdsBase64 $storeIds -MaxItems 50
bun run "<plugin-root>\scripts\integrations\zalo-read.ts" --contact "Work contact" --max-items 20
```

Outlook fails closed if any configured store ID is unavailable and returns the newest requested messages across all configured stores. Zalo accepts only a verified Zalo target and fixed, row-contained conversation previews from an already-running loopback CDP endpoint; it never launches, kills, clicks, types, or falls back to whole-page text.

### Codex plugin metadata

`.codex-plugin/plugin.json` exposes the bundled skills when this checkout is packaged as a Codex plugin. The daemon itself remains a small Bun CLI and does not require plugin installation.

## Upgrading

### v1.0.26 — Allowlist behavior change (Telegram & Discord)

Prior to this release, an empty `allowedUserIds` list meant **allow everyone**. That was a potential security vulnerability; any Telegram or Discord user could drive the daemon.

**New behavior:** an empty list means **block everyone**. The daemon will refuse to start if a bot token is configured without at least one allowed user ID.

**Migration:** add your user ID(s) to `settings.json` before upgrading:

```json
"telegram": { "allowedUserIds": [123456789] },
"discord":  { "allowedUserIds": ["987654321012345678"] }
```

Run `claudeclaw config` for guided setup if you're unsure of your user ID.

### v1.1.0 — Web UI bearer token gate

All `/api/*` routes (except `/api/health`) now require an `Authorization: Bearer <token>` header. The token is auto-generated on first start and written to the owned runtime-state directory as `web.token`. The daemon also prints the full URL with the token embedded when the web UI starts.

**Migration:** update any scripts that call `/api/state` or other API routes to pass the token:

```
Authorization: Bearer <contents of <runtime-dir>/web.token>
```

Existing `/api/inject` users who configured `settings.apiToken` are unaffected; that fallback still works.

### v1.1.0 — Discord text-attachment truncation limit reduced

Text attachments sent to the Discord bot are now truncated at **2,048 bytes** (previously 51,200). Payloads over that limit have `…[truncated]` appended silently; there is no config knob to restore the old limit.

**Migration:** if you rely on passing large text files through Discord attachments, switch to gists or another file-sharing mechanism and paste the URL instead.

---

## What Would Be Built Next?

> **Mega Post:** Help shape the next ClaudeClaw features.
> Vote, suggest ideas, and discuss priorities in **[this post](https://github.com/moazbuilds/claudeclaw/issues/14)**.

<p align="center">
  <a href="https://github.com/moazbuilds/claudeclaw/issues/14">
    <img src="https://img.shields.io/badge/Roadmap-Mega%20Post-blue?style=for-the-badge&logo=github" alt="Roadmap Mega Post" />
  </a>
</p>

## Features

Automatic routing selects `gpt-5.6-luna`/low for small tasks, `gpt-5.6-terra`/medium for normal work, and `gpt-5.6-sol`/high or xhigh for complex and high-risk work. Set `agentic.enabled` to `false` to keep one fixed model; explicit job model overrides still win.

### Automation
- **Heartbeat:** Periodic check-ins with configurable intervals, quiet hours, and editable prompts.
- **Cron Jobs:** Timezone-aware schedules for repeating or one-time tasks with reliable execution.

### Communication
- **Telegram:** Text, image, and voice support.
- **Discord:** DMs, server mentions/replies, slash commands, voice messages, and image attachments.
- **Slack:** Socket Mode bot — DMs, channel mentions, threads, voice messages, and file attachments. Configure `SLACK_BOT_TOKEN` and `SLACK_APP_TOKEN` in your environment or `settings.json`.
- **Time Awareness:** Message time prefixes help the agent understand delays and daily patterns.

### Multi-Session Threads (Discord)
- **Independent Thread Sessions:** Each Discord thread gets its own Codex session, fully isolated from the main channel.
- **Parallel Processing:** Thread conversations run concurrently — messages in different threads don't block each other.
- **Auto-Create:** First message in a new thread automatically bootstraps a fresh session. No setup needed.
- **Session Cleanup:** Thread sessions are automatically cleaned up when threads are deleted or archived.
- **Backward Compatible:** DMs and main channel messages continue using the global session.

See [docs/MULTI_SESSION.md](docs/MULTI_SESSION.md) for technical details.

### Reliability and Control
- **Fallback Model:** Optionally continue with a separately configured Codex model or API key if the primary run is rate-limited.
- **Web Dashboard:** Manage jobs, monitor runs, and inspect logs in real time.
- **Security Levels:** Four access levels from read-only to full system access.
- **Model Selection:** Switch models based on your workload.

## FAQ

<details open>
  <summary><strong>Can ClaudeClaw for Codex do &lt;something&gt;?</strong></summary>
  <p>
    If Codex CLI can do it, this daemon can usually run it. ClaudeClaw adds cron jobs,
    heartbeats, and Telegram/Discord/Slack bridges on top. You can also give your ClaudeClaw new
    skills and teach it custom workflows.
  </p>
</details>

## Screenshots

### Cool UI to Manage and Check Your ClaudeClaw
![Cool UI to manage and check your ClaudeClaw](images/dashboard.png)

## Contributors

Thanks for helping make ClaudeClaw better.

<a href="https://github.com/moazbuilds/claudeclaw/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=moazbuilds/claudeclaw" />
</a>
