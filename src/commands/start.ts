import { extractErrorDetail } from "../messaging";
import { join } from "path";
import { existsSync } from "fs";
import { run, runUserMessage, streamUserMessage, bootstrap, ensureProjectAgentsMd, loadHeartbeatPromptTemplate, isRateLimited, getRateLimitResetAt, wasRateLimitNotified, markRateLimitNotified } from "../runner";
import { writeState, type StateData } from "../statusline";
import { cronMatches, nextCronMatch } from "../cron";
import { clearJobSchedule, loadJobs, snapshotJobFrontmatter } from "../jobs";
import { writePidFile, cleanupPidFile, checkExistingDaemon, getPidPath, inspectPidAt, isPidOwnerLive, readLivePidAt, signalPidOwner } from "../pid";
import { initConfig, loadSettings, reloadSettings, resolvePrompt, type HeartbeatConfig, type Settings } from "../config";
import { getDayAndMinuteAtOffset, buildClockPromptPrefix } from "../timezone";
import { startWebUi, type WebServerHandle } from "../web";
import { getOrCreateWebToken } from "../ui/auth";
import type { Job } from "../jobs";
import { isWizardTrigger, hasActiveWizard, handleWizardInput } from "./plugin-wizard";
import { PluginManager, setPluginManager } from "../plugins";
import { PROJECT_CLAUDECLAW_DIR, RUNTIME_DIR, ensureRuntimeOwner } from "../runtime-paths";
import { acquireRuntimeOperationLock } from "../runtime-operation";
import { isDeliverySuppressed, latchDeliverySuppression, latchMigrationPending, requireAutomationProfile, resolveSuppressedDeliveryProfile } from "../delivery";

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

function parseClockMinutes(value: string): number | null {
  const match = value.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function isHeartbeatExcludedNow(config: HeartbeatConfig, timezoneOffsetMinutes: number): boolean {
  return isHeartbeatExcludedAt(config, timezoneOffsetMinutes, new Date());
}

function isHeartbeatExcludedAt(config: HeartbeatConfig, timezoneOffsetMinutes: number, at: Date): boolean {
  if (!Array.isArray(config.excludeWindows) || config.excludeWindows.length === 0) return false;
  const local = getDayAndMinuteAtOffset(at, timezoneOffsetMinutes);

  for (const window of config.excludeWindows) {
    const start = parseClockMinutes(window.start);
    const end = parseClockMinutes(window.end);
    if (start == null || end == null) continue;
    const days = Array.isArray(window.days) && window.days.length > 0 ? window.days : ALL_DAYS;
    const sameDay = start < end;

    if (sameDay) {
      if (days.includes(local.day) && local.minute >= start && local.minute < end) return true;
      continue;
    }

    if (start === end) {
      if (days.includes(local.day)) return true;
      continue;
    }

    if (local.minute >= start && days.includes(local.day)) return true;
    const previousDay = (local.day + 6) % 7;
    if (local.minute < end && days.includes(previousDay)) return true;
  }

  return false;
}

function nextAllowedHeartbeatAt(
  config: HeartbeatConfig,
  timezoneOffsetMinutes: number,
  intervalMs: number,
  fromMs: number
): number {
  const interval = Math.max(60_000, Math.round(intervalMs));
  let candidate = fromMs + interval;
  let guard = 0;

  while (isHeartbeatExcludedAt(config, timezoneOffsetMinutes, new Date(candidate)) && guard < 20_000) {
    candidate += interval;
    guard++;
  }

  return candidate;
}

// --- Main ---

export async function start(args: string[] = []) {
  let hasPromptFlag = false;
  let hasTriggerFlag = false;
  let telegramFlag = false;
  let discordFlag = false;
  let slackFlag = false;
  let debugFlag = false;
  let webFlag = false;
  let replaceExistingFlag = false;
  let webPortFlag: number | null = null;
  const payloadParts: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--prompt") {
      hasPromptFlag = true;
    } else if (arg === "--trigger") {
      hasTriggerFlag = true;
    } else if (arg === "--telegram") {
      telegramFlag = true;
    } else if (arg === "--discord") {
      discordFlag = true;
    } else if (arg === "--slack") {
      slackFlag = true;
    } else if (arg === "--debug") {
      debugFlag = true;
    } else if (arg === "--web") {
      webFlag = true;
    } else if (arg === "--replace-existing") {
      replaceExistingFlag = true;
    } else if (arg === "--web-port") {
      const raw = args[i + 1];
      if (!raw) {
        console.error("`--web-port` requires a numeric value.");
        process.exit(1);
      }
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 65535) {
        console.error("`--web-port` must be a valid TCP port (1-65535).");
        process.exit(1);
      }
      webPortFlag = parsed;
      i++;
    } else {
      payloadParts.push(arg);
    }
  }
  const payload = payloadParts.join(" ").trim();
  if (hasPromptFlag && !payload) {
    console.error("Usage: claudeclaw start --prompt <prompt> [--trigger] [--telegram] [--discord] [--slack] [--debug] [--web] [--web-port <port>] [--replace-existing]");
    process.exit(1);
  }
  if (!hasPromptFlag && payload) {
    console.error("Prompt text requires `--prompt`.");
    process.exit(1);
  }
  if (telegramFlag && !hasTriggerFlag) {
    console.error("`--telegram` with `start` requires `--trigger`.");
    process.exit(1);
  }
  if (discordFlag && !hasTriggerFlag) {
    console.error("`--discord` with `start` requires `--trigger`.");
    process.exit(1);
  }
  if (slackFlag && !hasTriggerFlag) {
    console.error("`--slack` with `start` requires `--trigger`.");
    process.exit(1);
  }
  if (hasPromptFlag && !hasTriggerFlag && (webFlag || webPortFlag !== null)) {
    console.error("`--web` is daemon-only. Remove `--prompt`, or add `--trigger`.");
    process.exit(1);
  }

  const suppressionRequested = isDeliverySuppressed();
  await ensureRuntimeOwner(RUNTIME_DIR, process.cwd());
  const startupLock = await acquireRuntimeOperationLock("start");
  let startupLockReleased = false;
  const releaseStartupLock = async () => {
    if (startupLockReleased) return;
    startupLockReleased = true;
    await startupLock.release();
  };

  let settings!: Settings;
  let jobs!: Job[];
  let webEnabled = false;
  let webPort = 0;
  let deliverySuppressed = false;
  let migrationSafetyPending = false;
  let suppressedDeliveryProfile: string | undefined;

  try {
    const legacyPidFile = join(PROJECT_CLAUDECLAW_DIR, "daemon.pid");
    let legacyPid: number | null;
    try {
      legacyPid = await readLivePidAt(legacyPidFile);
    } catch (error) {
      console.error(`Aborted: cannot safely inspect legacy daemon PID file ${legacyPidFile}.`);
      throw error;
    }
    if (legacyPid !== null) {
      if (!suppressionRequested) {
        throw new Error(`Legacy project daemon PID ${legacyPid} is still running. Stop it before starting Codex channels.`);
      }
      console.warn(`Legacy project daemon PID ${legacyPid} is still running; suppression mode will keep Codex channels disabled.`);
    }

    const existingPid = await checkExistingDaemon();
    if (existingPid) {
      if (hasPromptFlag && !hasTriggerFlag) {
        throw new Error(
          `Daemon PID ${existingPid} is already running. Use \`claudeclaw send <message>\` while it is running.`,
        );
      }
      if (!replaceExistingFlag) {
        throw new Error(`Daemon already running in this directory (PID ${existingPid}). Use --stop first.`);
      }

      console.log(`Replacing existing daemon (PID ${existingPid})...`);
      const ownerInspection = await inspectPidAt(getPidPath());
      if (ownerInspection.status !== "verified-live" || ownerInspection.owner.pid !== existingPid) {
        throw new Error("Daemon PID ownership changed before replacement; refusing to signal it.");
      }
      signalPidOwner(ownerInspection.owner, "SIGTERM");

      const deadline = Date.now() + 4000;
      while (Date.now() < deadline && isPidOwnerLive(ownerInspection.owner)) await Bun.sleep(100);
      if (isPidOwnerLive(ownerInspection.owner)) {
        throw new Error(`Existing daemon PID ${existingPid} did not stop within 4 seconds.`);
      }
      await cleanupPidFile(existingPid);
    }

    await initConfig();
    settings = await loadSettings();
    migrationSafetyPending = latchMigrationPending(settings.security.migrationPending);
    deliverySuppressed = latchDeliverySuppression(suppressionRequested || migrationSafetyPending);
    if (migrationSafetyPending && !existsSync(join(process.cwd(), "AGENTS.md"))) {
      throw new Error("Migration validation is pending; a reviewed AGENTS.md must exist before start.");
    }
    suppressedDeliveryProfile = resolveSuppressedDeliveryProfile(settings.security.suppressedJobProfile, deliverySuppressed);
    if (suppressedDeliveryProfile) {
      requireAutomationProfile(undefined, settings.security.allowedJobProfiles, suppressedDeliveryProfile);
    }
    await ensureProjectAgentsMd();

    // One-shot mode: explicit prompt without trigger. Keep the transition lock
    // until the Codex call finishes so migration cannot run concurrently.
    if (hasPromptFlag && !hasTriggerFlag) {
      const result = await runUserMessage("prompt", payload);
      console.log(result.stdout);
      if (result.exitCode !== 0) process.exitCode = result.exitCode;
      return;
    }

    jobs = await loadJobs();
    webEnabled = webFlag || webPortFlag !== null || settings.web.enabled;
    webPort = webPortFlag ?? settings.web.port;
    await writePidFile();
  } finally {
    await releaseStartupLock();
  }
  let web: WebServerHandle | null = null;
  let discordStopGateway: (() => Promise<void>) | null = null;
  let slackStopFn: (() => Promise<void>) | null = null;

  // Plugin system — initialize before gateway start
  const pluginManager = new PluginManager(process.cwd());
  if (!deliverySuppressed && Object.keys(settings.plugins).length > 0) {
    await pluginManager.loadAll(settings.plugins);
    setPluginManager(pluginManager);
  }

  async function shutdown() {
    await pluginManager.stopServices();
    setPluginManager(null);
    if (telegramToken) {
      const { stopPolling } = await import("./telegram");
      await stopPolling();
    }
    if (discordStopGateway) await discordStopGateway();
    if (slackStopFn) await slackStopFn();
    if (web) web.stop();
    await cleanupPidFile();
    process.exit(0);
  }
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  console.log("ClaudeClaw daemon started");
  console.log(`  PID: ${process.pid}`);
  console.log(`  Security: ${settings.security.level}`);
  if (settings.security.allowedTools.length > 0)
    console.log(`    + allowed: ${settings.security.allowedTools.join(", ")}`);
  if (settings.security.disallowedTools.length > 0)
    console.log(`    - blocked: ${settings.security.disallowedTools.join(", ")}`);
  console.log(`  Heartbeat: ${migrationSafetyPending ? "paused (migration pending)" : settings.heartbeat.enabled ? `every ${settings.heartbeat.interval}m` : "disabled"}`);
  console.log(`  Web UI: ${webEnabled ? `http://${settings.web.host}:${webPort}` : "disabled"}`);
  if (debugFlag) console.log("  Debug: enabled");
  console.log(`  Jobs loaded: ${jobs.length}`);
  jobs.forEach((j) => console.log(`    - ${j.name} [${j.schedule}]`));

  // --- Mutable state ---
  let currentSettings: Settings = settings;
  let currentJobs: Job[] = jobs;
  let nextHeartbeatAt = 0;
  let heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  const daemonStartedAt = Date.now();

  // --- Telegram ---
  let telegramSend: ((chatId: number, text: string) => Promise<void>) | null = null;
  let telegramToken = "";
  let telegramReceiveEnabled = true;

  async function initTelegram(token: string, receiveEnabled = true) {
    if (token && token !== telegramToken) {
      const { startPolling, stopPolling, sendMessage } = await import("./telegram");
      if (telegramToken) await stopPolling();
      const receiving = receiveEnabled ? await startPolling(debugFlag) : false;
      telegramSend = (chatId, text) => sendMessage(token, chatId, text);
      telegramToken = token;
      telegramReceiveEnabled = receiveEnabled;
      console.log(`[${ts()}] Telegram: enabled${receiving ? "" : " (send-only)"}`);
    } else if (token && token === telegramToken && receiveEnabled !== telegramReceiveEnabled) {
      const { startPolling, stopPolling } = await import("./telegram");
      if (receiveEnabled) {
        const receiving = await startPolling(debugFlag);
        console.log(`[${ts()}] Telegram: ${receiving ? "receive enabled" : "send-only (polling lease unavailable)"}`);
      } else {
        await stopPolling();
        console.log(`[${ts()}] Telegram: receive disabled (send-only)`);
      }
      telegramReceiveEnabled = receiveEnabled;
    } else if (!token && telegramToken) {
      const { stopPolling } = await import("./telegram");
      await stopPolling();
      telegramSend = null;
      telegramToken = "";
      console.log(`[${ts()}] Telegram: disabled`);
    }
  }

  if (!deliverySuppressed) {
    await initTelegram(currentSettings.telegram.token, currentSettings.telegram.receiveEnabled);
    if (!telegramToken) console.log("  Telegram: not configured");
  }

  // --- Discord ---
  let discordSendToUser: ((userId: string, text: string) => Promise<void>) | null = null;
  let discordToken = "";
  let discordReceiveEnabled = true;

  async function initDiscord(token: string, receiveEnabled = true) {
    if (token && token !== discordToken) {
      const { startGateway, sendMessageToUser, stopGateway } = await import("./discord");
      if (discordToken) await stopGateway();
      const receiving = receiveEnabled ? await startGateway(debugFlag) : false;
      discordStopGateway = stopGateway;
      discordSendToUser = (userId, text) => sendMessageToUser(token, userId, text);
      discordToken = token;
      discordReceiveEnabled = receiveEnabled;
      console.log(`[${ts()}] Discord: enabled${receiving ? "" : " (send-only)"}`);
    } else if (token && token === discordToken && receiveEnabled !== discordReceiveEnabled) {
      const { startGateway, stopGateway } = await import("./discord");
      if (receiveEnabled) {
        const receiving = await startGateway(debugFlag);
        console.log(`[${ts()}] Discord: ${receiving ? "receive enabled" : "send-only (receive lease unavailable)"}`);
      } else {
        await stopGateway();
        console.log(`[${ts()}] Discord: receive disabled (send-only)`);
      }
      discordReceiveEnabled = receiveEnabled;
    } else if (!token && discordToken) {
      if (discordStopGateway) await discordStopGateway();
      discordStopGateway = null;
      discordSendToUser = null;
      discordToken = "";
      console.log(`[${ts()}] Discord: disabled`);
    }
  }

  if (!deliverySuppressed) {
    await initDiscord(currentSettings.discord.token, currentSettings.discord.receiveEnabled);
    if (!discordToken) console.log("  Discord: not configured");
  }

  // --- Slack ---
  let slackSendToUser: ((userId: string, text: string) => Promise<void>) | null = null;
  let slackBotToken = "";
  let slackAppToken = "";
  let slackReceiveEnabled = true;

  async function initSlack(botToken: string, appToken: string, receiveEnabled = true) {
    const changed = botToken !== slackBotToken || appToken !== slackAppToken || receiveEnabled !== slackReceiveEnabled;
    if (botToken && changed) {
      const { startSlack, sendMessageToUser: slackSend, stopSlack } = await import("./slack");
      if (slackBotToken || slackAppToken) await stopSlack();
      const receiving = receiveEnabled && appToken ? await startSlack(debugFlag) : false;
      slackStopFn = stopSlack;
      slackSendToUser = (userId, text) => slackSend(botToken, userId, text);
      slackBotToken = botToken;
      slackAppToken = appToken;
      slackReceiveEnabled = receiveEnabled;
      console.log(`[${ts()}] Slack: enabled${receiving ? "" : " (send-only)"}`);
    } else if (!botToken && (slackBotToken || slackAppToken)) {
      if (slackStopFn) await slackStopFn();
      slackStopFn = null;
      slackSendToUser = null;
      slackBotToken = "";
      slackAppToken = "";
      slackReceiveEnabled = receiveEnabled;
      console.log(`[${ts()}] Slack: disabled`);
    }
  }

  if (!deliverySuppressed) {
    await initSlack(currentSettings.slack.botToken, currentSettings.slack.appToken, currentSettings.slack.receiveEnabled);
    if (!slackBotToken) console.log("  Slack: not configured");
  } else {
    console.warn(`[${ts()}] Delivery suppression${settings.security.migrationPending ? " (migration pending)" : ""} enabled with profile ${suppressedDeliveryProfile}; channels and plugins are disabled.`);
  }

  // Wire channel senders into plugin runtime so plugins can send messages
  if (pluginManager.hasPlugins) {
    pluginManager.setChannelSenders({
      telegram: {
        sendMessageTelegram: telegramSend
          ? (chatId: number, text: string) => telegramSend!(chatId, text)
          : () => Promise.resolve(),
      },
      discord: {
        sendMessageDiscord: discordSendToUser
          ? (userId: string, text: string) => discordSendToUser!(userId, text)
          : () => Promise.resolve(),
      },
      slack: {
        sendMessageSlack: (userId: string, text: string) =>
          slackSendToUser ? slackSendToUser(userId, text) : Promise.resolve(),
      },
    });
    await pluginManager.startServices();
    await pluginManager.emit("gateway_start", {}, { workspaceDir: process.cwd() });
  }

  function isAddrInUse(err: unknown): boolean {
    if (!err || typeof err !== "object") return false;
    const code = "code" in err ? String((err as { code?: unknown }).code) : "";
    const message = "message" in err ? String((err as { message?: unknown }).message) : "";
    return code === "EADDRINUSE" || message.includes("EADDRINUSE");
  }

  function startWebWithFallback(host: string, preferredPort: number, token: string): WebServerHandle {
    const maxAttempts = 10;
    let lastError: unknown;
    for (let i = 0; i < maxAttempts; i++) {
      const candidatePort = preferredPort + i;
      try {
        return startWebUi({
          host,
          port: candidatePort,
          token,
          getSnapshot: () => ({
            pid: process.pid,
            startedAt: daemonStartedAt,
            heartbeatNextAt: nextHeartbeatAt,
            settings: currentSettings,
            jobs: currentJobs,
          }),
          onHeartbeatEnabledChanged: (enabled) => {
            if (currentSettings.heartbeat.enabled === enabled) return;
            currentSettings.heartbeat.enabled = enabled;
            scheduleHeartbeat();
            updateState();
            console.log(`[${ts()}] Heartbeat ${enabled ? "enabled" : "disabled"} from Web UI`);
          },
          onHeartbeatSettingsChanged: (patch) => {
            let changed = false;
            if (typeof patch.enabled === "boolean" && currentSettings.heartbeat.enabled !== patch.enabled) {
              currentSettings.heartbeat.enabled = patch.enabled;
              changed = true;
            }
            if (typeof patch.interval === "number" && Number.isFinite(patch.interval)) {
              const interval = Math.max(1, Math.min(1440, Math.round(patch.interval)));
              if (currentSettings.heartbeat.interval !== interval) {
                currentSettings.heartbeat.interval = interval;
                changed = true;
              }
            }
          if (typeof patch.prompt === "string" && currentSettings.heartbeat.prompt !== patch.prompt) {
            currentSettings.heartbeat.prompt = patch.prompt;
            changed = true;
          }
          if (Array.isArray(patch.excludeWindows)) {
            const prev = JSON.stringify(currentSettings.heartbeat.excludeWindows);
            const next = JSON.stringify(patch.excludeWindows);
            if (prev !== next) {
              currentSettings.heartbeat.excludeWindows = patch.excludeWindows;
              changed = true;
            }
          }
          if (!changed) return;
          scheduleHeartbeat();
          updateState();
            console.log(`[${ts()}] Heartbeat settings updated from Web UI`);
          },
          onJobsChanged: async () => {
            currentJobs = await loadJobs();
            scheduleHeartbeat();
            updateState();
            console.log(`[${ts()}] Jobs reloaded from Web UI`);
          },
          onChat: async (message, onChunk, onUnblock, onAgentEvent) => {
            const wizardCtx = { iface: "web" as const, scopeId: "default" };
            if (isWizardTrigger(message) || hasActiveWizard(wizardCtx)) {
              if (migrationSafetyPending) {
                onChunk("Plugin changes are disabled while migration validation is pending.");
                return;
              }
              onChunk(await handleWizardInput(wizardCtx, message));
              return;
            }
            await streamUserMessage("chat", message, onChunk, onUnblock, onAgentEvent);
          },
        });
      } catch (err) {
        lastError = err;
        if (!isAddrInUse(err) || i === maxAttempts - 1) throw err;
      }
    }

    throw lastError;
  }

  // Allowlists are now fail-closed: an empty list blocks all users rather than allowing all.
  // Deployments that previously relied on an empty allowedUserIds meaning "allow everyone"
  // must add explicit IDs to continue working.
  if (currentSettings.telegram.token && currentSettings.telegram.allowedUserIds.length === 0) {
    console.error("Refusing to start: telegram.token is set but telegram.allowedUserIds is empty.");
    console.error("The allowlist is now fail-closed; an empty list blocks all users.");
    console.error("Add your Telegram user ID(s) to telegram.allowedUserIds in .claude/claudeclaw/settings.json.");
    console.error("Run `claudeclaw config` for guided setup, or see the README for migration steps.");
    process.exit(1);
  }

  if (currentSettings.discord.token && currentSettings.discord.allowedUserIds.length === 0) {
    console.error("Refusing to start: discord.token is set but discord.allowedUserIds is empty.");
    console.error("The allowlist is now fail-closed; an empty list blocks all users.");
    console.error("Add your Discord user ID(s) to discord.allowedUserIds in .claude/claudeclaw/settings.json.");
    console.error("Run `claudeclaw config` for guided setup, or see the README for migration steps.");
    process.exit(1);
  }

  if (webEnabled) {
    currentSettings.web.enabled = true;
    const webToken = await getOrCreateWebToken();
    web = startWebWithFallback(currentSettings.web.host, webPort, webToken);
    currentSettings.web.port = web.port;
    console.log(`[${ts()}] Web UI: http://${web.host}:${web.port}/?token=${webToken}`);
  }

  // --- Helpers ---
  function ts() { return new Date().toLocaleTimeString(); }
  function forwardToTelegram(label: string, result: { exitCode: number; stdout: string; stderr: string }) {
    if (deliverySuppressed) return;
    if (!telegramSend || currentSettings.telegram.allowedUserIds.length === 0) return;
    const text = result.exitCode === 0
      ? `${label ? `[${label}]\n` : ""}${result.stdout || "(empty)"}`
      : `${label ? `[${label}] ` : ""}error (exit ${result.exitCode}): ${extractErrorDetail(result) || "Unknown"}`;
    for (const userId of currentSettings.telegram.allowedUserIds) {
      telegramSend(userId, text).catch((err) =>
        console.error(`[Telegram] Failed to forward to ${userId}: ${err}`)
      );
    }
  }

  function forwardToDiscord(label: string, result: { exitCode: number; stdout: string; stderr: string }) {
    if (deliverySuppressed) return;
    if (!discordSendToUser || currentSettings.discord.allowedUserIds.length === 0) return;
    const text = result.exitCode === 0
      ? `${label ? `[${label}]\n` : ""}${result.stdout || "(empty)"}`
      : `${label ? `[${label}] ` : ""}error (exit ${result.exitCode}): ${extractErrorDetail(result) || "Unknown"}`;
    for (const userId of currentSettings.discord.allowedUserIds) {
      discordSendToUser(userId, text).catch((err) =>
        console.error(`[Discord] Failed to forward to ${userId}: ${err}`)
      );
    }
  }

  function forwardToSlack(label: string, result: { exitCode: number; stdout: string; stderr: string }) {
    if (deliverySuppressed) return;
    if (!slackSendToUser || currentSettings.slack.allowedUserIds.length === 0) return;
    const text = result.exitCode === 0
      ? `${label ? `[${label}]\n` : ""}${result.stdout || "(empty)"}`
      : `${label ? `[${label}] ` : ""}error (exit ${result.exitCode}): ${extractErrorDetail(result) || "Unknown"}`;
    for (const userId of currentSettings.slack.allowedUserIds) {
      slackSendToUser(userId, text).catch((err) =>
        console.error(`[Slack] Failed to forward to ${userId}: ${err}`)
      );
    }
  }

  // --- Heartbeat scheduling ---
  function scheduleHeartbeat() {
    if (heartbeatTimer) clearTimeout(heartbeatTimer);
    heartbeatTimer = null;

    if (migrationSafetyPending || !currentSettings.heartbeat.enabled) {
      nextHeartbeatAt = 0;
      return;
    }

    let heartbeatProfile: string;
    try {
      heartbeatProfile = requireAutomationProfile(
        currentSettings.heartbeat.profile,
        currentSettings.security.allowedJobProfiles,
        suppressedDeliveryProfile,
      );
    } catch (error) {
      nextHeartbeatAt = 0;
      console.error(`[${ts()}] Heartbeat blocked: ${error instanceof Error ? error.message : error}`);
      return;
    }

    const ms = currentSettings.heartbeat.interval * 60_000;
    nextHeartbeatAt = nextAllowedHeartbeatAt(
      currentSettings.heartbeat,
      currentSettings.timezoneOffsetMinutes,
      ms,
      Date.now()
    );

    function tick() {
      if (isRateLimited()) {
        const resetAt = new Date(getRateLimitResetAt());
        console.log(`[${ts()}] Heartbeat skipped (rate limited until ${resetAt.toISOString()})`);
        if (!wasRateLimitNotified()) {
          markRateLimitNotified();
          const msg = `Usage limit hit. Pausing until ${resetAt.toUTCString()}. Heartbeats and jobs suspended.`;
          forwardToTelegram("", { exitCode: 1, stdout: msg, stderr: "" });
          forwardToDiscord("", { exitCode: 1, stdout: msg, stderr: "" });
        }
        return;
      }
      if (isHeartbeatExcludedNow(currentSettings.heartbeat, currentSettings.timezoneOffsetMinutes)) {
        console.log(`[${ts()}] Heartbeat skipped (excluded window)`);
        nextHeartbeatAt = nextAllowedHeartbeatAt(
          currentSettings.heartbeat,
          currentSettings.timezoneOffsetMinutes,
          ms,
          Date.now()
        );
        return;
      }
      Promise.all([
        resolvePrompt(currentSettings.heartbeat.prompt),
        loadHeartbeatPromptTemplate(),
      ])
        .then(([prompt, template]) => {
          const userPromptSection = prompt.trim()
            ? `User custom heartbeat prompt:\n${prompt.trim()}`
            : "";
          const mergedPrompt = [template.trim(), userPromptSection]
            .filter((part) => part.length > 0)
            .join("\n\n");
          if (!mergedPrompt) return null;
          const clock = buildClockPromptPrefix(new Date(), currentSettings.timezoneOffsetMinutes);
          return run("heartbeat", `${clock}\n${mergedPrompt}`, undefined, undefined, undefined, undefined, "heartbeat", undefined, undefined, heartbeatProfile);
        })
        .then((r) => {
          if (!r) return;
          const normalized = r.stdout.trim();
          const shouldSuppress = normalized.startsWith("HEARTBEAT_OK") || normalized.endsWith("HEARTBEAT_OK");
          const shouldForward = currentSettings.heartbeat.forwardToTelegram || !shouldSuppress;
          if (shouldForward) {
            forwardToTelegram("", r);
            forwardToDiscord("", r);
          }
        });
      nextHeartbeatAt = nextAllowedHeartbeatAt(
        currentSettings.heartbeat,
        currentSettings.timezoneOffsetMinutes,
        ms,
        Date.now()
      );
    }

    heartbeatTimer = setTimeout(function runAndReschedule() {
      tick();
      heartbeatTimer = setTimeout(runAndReschedule, ms);
    }, ms);
  }

  // Startup init:
  // - trigger mode: run exactly one trigger prompt (no separate bootstrap)
  // - normal mode: bootstrap to initialize session context
  if (hasTriggerFlag) {
    const triggerPrompt = hasPromptFlag ? payload : "Wake up, my friend!";
    const triggerResult = await run("trigger", triggerPrompt);
    console.log(triggerResult.stdout);
    if (telegramFlag) forwardToTelegram("", triggerResult);
    if (discordFlag) forwardToDiscord("", triggerResult);
    if (slackFlag) forwardToSlack("", triggerResult);
    if (triggerResult.exitCode !== 0) {
      console.error(`[${ts()}] Startup trigger failed (exit ${triggerResult.exitCode}). Daemon will continue running.`);
    }
  } else if (!migrationSafetyPending) {
    // Bootstrap the session first so system prompt is initial context
    // and session.json is created immediately.
    await bootstrap();
  } else {
    console.log(`[${ts()}] Automatic bootstrap paused while migration validation is pending; use a manual local web prompt.`);
  }

  if (!migrationSafetyPending && currentSettings.heartbeat.enabled) scheduleHeartbeat();

  // --- Hot-reload loop (every 30s) ---
  setInterval(async () => {
    try {
      const newSettings = await reloadSettings();
      const newJobs = await loadJobs();
      const migrationWasPending = migrationSafetyPending;
      migrationSafetyPending = latchMigrationPending(newSettings.security.migrationPending);

      // Detect heartbeat config changes
      const hbChanged =
        migrationWasPending !== migrationSafetyPending ||
        newSettings.heartbeat.enabled !== currentSettings.heartbeat.enabled ||
        newSettings.heartbeat.interval !== currentSettings.heartbeat.interval ||
        newSettings.heartbeat.prompt !== currentSettings.heartbeat.prompt ||
        newSettings.heartbeat.profile !== currentSettings.heartbeat.profile ||
        newSettings.security.allowedJobProfiles.join("\0") !== currentSettings.security.allowedJobProfiles.join("\0") ||
        newSettings.timezoneOffsetMinutes !== currentSettings.timezoneOffsetMinutes ||
        newSettings.timezone !== currentSettings.timezone ||
        JSON.stringify(newSettings.heartbeat.excludeWindows) !== JSON.stringify(currentSettings.heartbeat.excludeWindows);

      // Detect security config changes
      const secChanged =
        newSettings.security.level !== currentSettings.security.level ||
        newSettings.security.allowedTools.join(",") !== currentSettings.security.allowedTools.join(",") ||
        newSettings.security.disallowedTools.join(",") !== currentSettings.security.disallowedTools.join(",");

      if (secChanged) {
        console.log(`[${ts()}] Security level changed → ${newSettings.security.level}`);
      }

      if (hbChanged) {
        console.log(`[${ts()}] Config change detected — heartbeat: ${newSettings.heartbeat.enabled ? `every ${newSettings.heartbeat.interval}m` : "disabled"}`);
        currentSettings = newSettings;
        scheduleHeartbeat();
      } else {
        currentSettings = newSettings;
      }
      if (web) {
        currentSettings.web.enabled = true;
        currentSettings.web.port = web.port;
      }

      // Detect job changes
      const jobNames = newJobs.map((j) => `${j.name}:${j.schedule}:${j.prompt}`).sort().join("|");
      const oldJobNames = currentJobs.map((j) => `${j.name}:${j.schedule}:${j.prompt}`).sort().join("|");
      if (jobNames !== oldJobNames) {
        console.log(`[${ts()}] Jobs reloaded: ${newJobs.length} job(s)`);
        newJobs.forEach((j) => console.log(`    - ${j.name} [${j.schedule}]`));
      }
      currentJobs = newJobs;

      const suppressionWasActive = deliverySuppressed;
      deliverySuppressed = latchDeliverySuppression(migrationSafetyPending);
      if (!suppressionWasActive && deliverySuppressed) {
        await initTelegram("", false);
        await initDiscord("", false);
        await initSlack("", "", false);
        await pluginManager.stopServices();
        setPluginManager(null);
        console.warn(`[${ts()}] Delivery suppression enabled; channels and plugins are disabled until restart.`);
      }

      // Telegram changes
      if (!deliverySuppressed) await initTelegram(newSettings.telegram.token, newSettings.telegram.receiveEnabled);

      // Discord changes
      if (!deliverySuppressed) await initDiscord(newSettings.discord.token, newSettings.discord.receiveEnabled);

      // Slack changes
      if (!deliverySuppressed) await initSlack(newSettings.slack.botToken, newSettings.slack.appToken, newSettings.slack.receiveEnabled);
    } catch (err) {
      console.error(`[${ts()}] Hot-reload error:`, err);
    }
  }, 30_000);

  // --- Cron tick (every 60s) ---
  function updateState() {
    const now = new Date();
    const state: StateData = {
      heartbeat: !migrationSafetyPending && currentSettings.heartbeat.enabled
        ? { nextAt: nextHeartbeatAt }
        : undefined,
      jobs: currentJobs.map((job) => {
        const last = jobLastResult.get(job.name);
        const retryState = jobRetryState.get(job.name);
        return {
          name: job.name,
          nextAt: migrationSafetyPending
            ? 0
            : nextCronMatch(job.schedule, now, currentSettings.timezoneOffsetMinutes).getTime(),
          ...(last ? { lastResult: last.result, lastRanAt: last.ranAt } : {}),
          ...(retryState ? { failCount: retryState.failCount, retryAt: retryState.retryAt } : {}),
        };
      }),
      security: currentSettings.security.level,
      telegram: !!currentSettings.telegram.token,
      discord: !!currentSettings.discord.token,
      startedAt: daemonStartedAt,
      web: {
        enabled: !!web,
        host: currentSettings.web.host,
        port: currentSettings.web.port,
      },
    };
    writeState(state);
  }

  // In-memory retry state: resets on daemon restart (no stale debt across restarts).
  const jobRetryState = new Map<string, { failCount: number; retryAt: number }>();

  // Track each job's most recent outcome so state.json can expose lastResult/lastRanAt
  // for crash-recovery + status displays. Resets on daemon restart (in-memory only).
  const jobLastResult = new Map<string, { result: "ok" | "error" | "skipped"; ranAt: number }>();

  updateState();

  function runJob(job: (typeof currentJobs)[0]) {
    if (migrationSafetyPending) {
      console.warn(`[${ts()}] Job ${job.name} paused: migration validation is pending until restart.`);
      jobLastResult.set(job.name, { result: "skipped", ranAt: Date.now() });
      return;
    }
    let jobProfile: string;
    try {
      jobProfile = requireAutomationProfile(
        job.profile,
        currentSettings.security.allowedJobProfiles,
        suppressedDeliveryProfile,
      );
    } catch (error) {
      console.error(`[${ts()}] Job ${job.name} blocked: ${error instanceof Error ? error.message : error}`);
      jobLastResult.set(job.name, { result: "error", ranAt: Date.now() });
      return;
    }
    const timeoutMs = job.timeoutSeconds ? job.timeoutSeconds * 1000 : undefined;
    snapshotJobFrontmatter(job.name)
      .then((restoreFrontmatter) =>
        resolvePrompt(job.prompt)
          .then((prompt) => {
            const clock = buildClockPromptPrefix(new Date(), currentSettings.timezoneOffsetMinutes);
            return run(
              job.name,
              `${clock}\n${prompt}`,
              job.agent ? `agent:${job.agent}` : job.name,
              job.model,
              timeoutMs,
              job.agent,
              "job",
              undefined,
              undefined,
              jobProfile,
            );
          })
          .then(async (r) => {
            const restored = await restoreFrontmatter();
            if (restored) console.log(`[${ts()}] Restored frontmatter for job: ${job.name}`);
            jobLastResult.set(job.name, {
              result: r.exitCode === 0 ? "ok" : "error",
              ranAt: Date.now(),
            });
            if (r.exitCode === 0) {
              jobRetryState.delete(job.name);
            } else if (job.retry && job.retry > 0) {
              // Preserve existing state so failCount accumulates correctly across retries.
              const state = jobRetryState.get(job.name) ?? { failCount: 0, retryAt: 0 };
              state.failCount += 1;
              if (state.failCount <= job.retry) {
                const delayMs = (job.retryDelay ?? 300) * 1000;
                state.retryAt = Date.now() + delayMs;
                jobRetryState.set(job.name, state);
                console.log(`[${ts()}] Job ${job.name} failed (attempt ${state.failCount}/${job.retry}), retrying in ${job.retryDelay ?? 300}s`);
              } else {
                jobRetryState.delete(job.name);
                console.log(`[${ts()}] Job ${job.name} exhausted ${job.retry} retries`);
              }
            }
            if (job.notify === false) return;
            if (job.notify === "error" && r.exitCode === 0) return;
            forwardToTelegram(job.name, r);
            forwardToDiscord(job.name, r);
          })
          .finally(async () => {
            if (job.recurring) return;
            // Only clear one-shot schedule when no retry is pending.
            if (jobRetryState.has(job.name)) return;
            try {
              await clearJobSchedule(job.name);
              console.log(`[${ts()}] Cleared schedule for one-time job: ${job.name}`);
            } catch (err) {
              console.error(`[${ts()}] Failed to clear schedule for ${job.name}:`, err);
            }
          })
      );
  }

  setInterval(() => {
    const now = new Date();
    if (migrationSafetyPending) {
      updateState();
      return;
    }
    if (!isRateLimited()) {
      for (const job of currentJobs) {
        // Fire pending retries before checking the cron schedule.
        const retryState = jobRetryState.get(job.name);
        if (retryState && retryState.retryAt <= Date.now()) {
          // Push retryAt to sentinel so subsequent cron ticks don't re-fire while in flight.
          // runJob's .then() handler overwrites this with the real next-retry time (or deletes it).
          retryState.retryAt = Number.MAX_SAFE_INTEGER;
          console.log(`[${ts()}] Retrying job: ${job.name} (attempt ${retryState.failCount + 1}/${job.retry})`);
          runJob(job);
          continue;
        }
        if (cronMatches(job.schedule, now, currentSettings.timezoneOffsetMinutes)) {
          runJob(job);
        }
      }
    } else {
      const skippedAt = Date.now();
      for (const job of currentJobs) {
        const retryState = jobRetryState.get(job.name);
        const retryDue = !!retryState && retryState.retryAt <= skippedAt;
        const scheduleDue = cronMatches(job.schedule, now, currentSettings.timezoneOffsetMinutes);
        if (retryDue || scheduleDue) {
          jobLastResult.set(job.name, { result: "skipped", ranAt: skippedAt });
        }
      }
    }
    updateState();
  }, 60_000);
}
