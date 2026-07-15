# Safe ClaudeClaw-to-Codex migration

This sequence keeps the Claude deployment recoverable and prevents a shadow Codex run from receiving or sending messages.

## 1. Inventory without writes

From the target project, run the plugin's migration command without flags:

```powershell
bun run "<plugin-root>\src\index.ts" migrate
```

Review `CLAUDE.md` into a concise `AGENTS.md`, port only required skills, register each MCP integration in Codex, and rotate any credential that was committed or stored in plaintext. Do not import Claude session files. Apply and every migration-pending start require this reviewed `AGENTS.md` to already exist.

## 2. Define least-privilege Codex profiles

Codex profiles are separate files such as `~/.codex/project-shadow.config.toml`. Keep the shadow profile limited to reviewed model/reasoning defaults. ClaudeClaw supplies higher-precedence CLI controls for every suppressed run: read-only sandbox, no approvals, shell/web/apps/browser/computer-use/plugins/hooks disabled, and the complete MCP table replaced by its fixed read-only readers server.

Add the reviewed names to project settings:

```json
{
  "heartbeat": { "profile": "project-read" },
  "security": {
    "allowedJobProfiles": ["project-read", "project-shadow"],
    "suppressedJobProfile": "project-shadow"
  }
}
```

Every enabled job also needs `profile: project-read` in its frontmatter. Missing or non-allowlisted profiles are blocked.

## 3. Apply only while stopped

Stop the legacy daemon normally, confirm its PID is gone, then run:

```powershell
bun run "<plugin-root>\src\index.ts" migrate --apply
```

Apply refuses a missing `AGENTS.md`, a live daemon, a non-default/shared runtime path, existing runtime contents, or an existing backup. It stores runtime state and the rollback backup in the owned machine-local state directory. Legacy provider credentials remain only in that rollback backup, not active settings. Telegram, Discord, and Slack receiving plus heartbeat remain disabled, the existing `heartbeat.profile` is preserved, and `security.migrationPending` remains true after conversion.

## 4. Shadow validation with delivery suppressed

```powershell
$env:CLAUDECLAW_SUPPRESS_DELIVERY = "1"
bun run "<plugin-root>\src\index.ts" prepare
bun run "<plugin-root>\src\index.ts" start --web
```

Suppression forces `security.suppressedJobProfile`, disables every delivery path and plugin service, and replaces the Codex tool surface with the bundled structured readers. The restriction is code-enforced; it does not rely on the profile being well configured. While `security.migrationPending` is latched, automatic jobs, heartbeat, session rotation, and project-setting/job mutations stay paused; use the local dashboard chat to validate representative prompts manually. Do not enable delivery merely because a run exits successfully; verify content and source coverage.

Discover Outlook StoreIDs manually with `<plugin-root>\scripts\integrations\outlook-stores.ps1`, then place only operator-approved IDs in the `settings.desktopReaders` allowlists. The Zalo reader never restarts or controls Zalo and fails closed unless an already-running loopback CDP target is a verified Zalo page and its result matches the versioned conversation-row schema.

## 5. Cut over one channel at a time

Stop the shadow daemon. Only after reviewing its outputs, set `security.migrationPending` to `false`, clear `CLAUDECLAW_SUPPRESS_DELIVERY`, and restart; the in-process safety latch intentionally cannot be cleared by hot reload. Start with one receiving channel enabled. Prefer a unique Telegram bot token per receiving project; a shared token may be send-only, but only the polling-lease owner can receive. Validate one manual message, then one scheduled job, before enabling heartbeat or additional channels.

## Rollback

Stop Codex, restore the settings backup path printed by `migrate --apply`, and start the previous Claude daemon. Runtime sessions remain local and separate, so rollback never requires deleting or converting Codex sessions.
