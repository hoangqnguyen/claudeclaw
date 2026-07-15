import { join } from "node:path";

let processDeliverySuppressed = false;
let processMigrationPending = false;

export function isDeliverySuppressed(value = process.env.CLAUDECLAW_SUPPRESS_DELIVERY): boolean {
  return processDeliverySuppressed || /^(1|true|yes)$/i.test(value?.trim() ?? "");
}

/** Once enabled, delivery remains disabled until this process exits. */
export function latchDeliverySuppression(suppressed = isDeliverySuppressed()): boolean {
  if (suppressed) processDeliverySuppressed = true;
  return processDeliverySuppressed;
}

/** Once observed, migration safety remains active until this process exits. */
export function latchMigrationPending(pending: boolean): boolean {
  if (pending) processMigrationPending = true;
  return processMigrationPending;
}

export function isMigrationSafetyPending(security?: { migrationPending?: boolean }): boolean {
  return processMigrationPending || security?.migrationPending === true;
}

export function isDeliverySuppressedForSecurity(
  security: { migrationPending?: boolean },
  environmentSuppressed = isDeliverySuppressed(),
): boolean {
  return processDeliverySuppressed || environmentSuppressed || security.migrationPending === true;
}

/** Hard overrides for shadow runs: no shell, apps, web, network, or user-configured MCP servers. */
export function deliverySuppressionSecurityArgs(includeReaders = true): string[] {
  const server = join(import.meta.dir, "..", "scripts", "integrations", "readers-mcp.ts").replaceAll("\\", "/");
  const mcp = includeReaders
    ? `mcp_servers={ claudeclaw_readers = { command = "bun", args = ["run", "${server}"] } }`
    : "mcp_servers={}";
  return [
    "--sandbox", "read-only",
    "-c", 'approval_policy="never"',
    "-c", 'web_search="disabled"',
    "-c", "features.shell_tool=false",
    "-c", "features.unified_exec=false",
    "-c", "features.apps=false",
    "-c", "features.in_app_browser=false",
    "-c", "features.browser_use=false",
    "-c", "features.browser_use_full_cdp_access=false",
    "-c", "features.browser_use_external=false",
    "-c", "features.computer_use=false",
    "-c", "features.code_mode=false",
    "-c", "features.code_mode_host=false",
    "-c", "features.goals=false",
    "-c", "features.hooks=false",
    "-c", "features.image_generation=false",
    "-c", "features.memories=false",
    "-c", "features.network_proxy=false",
    "-c", "features.plugins=false",
    "-c", "features.plugin_sharing=false",
    "-c", "features.remote_plugin=false",
    "-c", "features.enable_mcp_apps=false",
    "-c", "features.skill_mcp_dependency_install=false",
    "-c", "features.workspace_dependencies=false",
    "-c", "hooks={}",
    "-c", "notify=[]",
    "-c", mcp,
  ];
}

const PROFILE_NAME = /^[a-zA-Z0-9_-]+$/;

export function resolveSuppressedDeliveryProfile(
  configuredProfile: string | undefined,
  suppressed = isDeliverySuppressed(),
): string | undefined {
  if (!suppressed) return undefined;
  const profile = configuredProfile?.trim() ?? "";
  if (!PROFILE_NAME.test(profile)) {
    throw new Error("Delivery suppression requires security.suppressedJobProfile");
  }
  return profile;
}

export function requireAutomationProfile(
  requestedProfile: string | undefined,
  allowedProfiles: string[],
  suppressedProfile?: string,
): string {
  const profile = suppressedProfile ?? requestedProfile?.trim();
  if (!profile) throw new Error("an explicit Codex profile is required");
  if (!allowedProfiles.includes(profile)) {
    throw new Error(`profile ${profile} is not in security.allowedJobProfiles`);
  }
  return profile;
}
