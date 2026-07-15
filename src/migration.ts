import type { AgenticMode } from "./config";

const LEGACY_MODELS = new Set(["opus", "sonnet", "haiku", "glm"]);

export const CODEX_COMPLEXITY_MODES: AgenticMode[] = [
  { name: "simple", model: "gpt-5.6-luna", reasoningEffort: "low", keywords: [] },
  { name: "standard", model: "gpt-5.6-terra", reasoningEffort: "medium", keywords: [] },
  { name: "complex", model: "gpt-5.6-sol", reasoningEffort: "high", keywords: [] },
  { name: "critical", model: "gpt-5.6-sol", reasoningEffort: "xhigh", keywords: [] },
];

function legacyModel(value: unknown): boolean {
  return typeof value === "string" && LEGACY_MODELS.has(value.trim().toLowerCase());
}

function disabledReceiver(value: unknown): Record<string, any> {
  return {
    ...(value && typeof value === "object" && !Array.isArray(value) ? value : {}),
    receiveEnabled: false,
  };
}

export interface SettingsMigration {
  settings: Record<string, any>;
  changes: string[];
}

/** Convert known Claude-era settings; the untouched source remains in the rollback backup. */
export function migrateClaudeSettings(raw: Record<string, any>): SettingsMigration {
  const settings = structuredClone(raw);
  const changes: string[] = [];
  const legacyAgenticFormat = legacyModel(settings.agentic?.planningModel)
    || legacyModel(settings.agentic?.implementationModel);

  if (legacyModel(settings.model)) {
    settings.model = "";
    changes.push("replace the Claude-only top-level model with automatic routing");
  }

  if (typeof settings.api === "string" && settings.api.trim()) {
    settings.api = "";
    changes.push("remove the legacy primary provider credential from active settings");
  }

  if (legacyModel(settings.fallback?.model)) {
    settings.fallback = { ...(settings.fallback ?? {}), model: "", api: "" };
    changes.push("disable the unsupported Claude/provider fallback model");
  } else if (typeof settings.fallback?.api === "string" && settings.fallback.api.trim()) {
    settings.fallback = { ...settings.fallback, api: "" };
    changes.push("remove the legacy fallback provider credential from active settings");
  }

  const modes = Array.isArray(settings.agentic?.modes) ? settings.agentic.modes : [];
  if (legacyAgenticFormat || modes.some((mode: any) => legacyModel(mode?.model))) {
    settings.agentic = {
      ...(settings.agentic ?? {}),
      enabled: true,
      defaultMode: "standard",
      modes: structuredClone(CODEX_COMPLEXITY_MODES),
    };
    delete settings.agentic.planningModel;
    delete settings.agentic.implementationModel;
    changes.push("replace Claude planning/implementation modes with Codex complexity routing");
  }

  settings.telegram = disabledReceiver(settings.telegram);
  settings.discord = disabledReceiver(settings.discord);
  settings.slack = disabledReceiver(settings.slack);
  if (settings.heartbeat) {
    settings.heartbeat.enabled = false;
    settings.heartbeat.forwardToTelegram = false;
  }
  settings.security = {
    ...(settings.security ?? {}),
    allowedJobProfiles: Array.isArray(settings.security?.allowedJobProfiles)
      ? settings.security.allowedJobProfiles
      : [],
    suppressedJobProfile: typeof settings.security?.suppressedJobProfile === "string"
      ? settings.security.suppressedJobProfile
      : "",
    migrationPending: true,
  };
  changes.push("gate every channel and automation run until Codex shadow validation is explicitly cleared");

  return { settings, changes };
}
