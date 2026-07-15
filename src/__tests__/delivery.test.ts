import { describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  deliverySuppressionSecurityArgs,
  isDeliverySuppressed,
  requireAutomationProfile,
  resolveSuppressedDeliveryProfile,
} from "../delivery";

describe("delivery suppression", () => {
  it("accepts explicit true values", () => {
    for (const value of ["1", "true", "TRUE", "yes"]) expect(isDeliverySuppressed(value)).toBe(true);
  });

  it("is disabled by default", () => {
    expect(isDeliverySuppressed(undefined)).toBe(false);
    expect(isDeliverySuppressed("0")).toBe(false);
  });

  it("requires a dedicated profile while suppression is enabled", () => {
    expect(() => resolveSuppressedDeliveryProfile("", true)).toThrow();
    expect(resolveSuppressedDeliveryProfile("safe-read", true)).toBe("safe-read");
    expect(resolveSuppressedDeliveryProfile(undefined, false)).toBeUndefined();
  });

  it("fails closed for missing or disallowed automation profiles", () => {
    expect(() => requireAutomationProfile(undefined, ["safe-read"])).toThrow("explicit");
    expect(() => requireAutomationProfile("other", ["safe-read"])).toThrow("not in");
    expect(requireAutomationProfile("job-read", ["safe-read"], "safe-read")).toBe("safe-read");
  });

  it("latches suppression for the lifetime of the process", () => {
    const moduleUrl = new URL("../delivery.ts", import.meta.url).href;
    const script = `
      import { isDeliverySuppressed, latchDeliverySuppression } from ${JSON.stringify(moduleUrl)};
      const before = isDeliverySuppressed("0");
      latchDeliverySuppression(true);
      const afterFalseInput = isDeliverySuppressed("0");
      const afterFalseLatch = latchDeliverySuppression(false);
      process.stdout.write(JSON.stringify([before, afterFalseInput, afterFalseLatch]));
    `;
    const child = spawnSync(process.execPath, ["-e", script], { encoding: "utf8" });
    expect(child.status).toBe(0);
    expect(child.stderr).toBe("");
    expect(JSON.parse(child.stdout)).toEqual([false, true, true]);
  });

  it("latches migration safety until process restart", () => {
    const moduleUrl = new URL("../delivery.ts", import.meta.url).href;
    const script = `
      import { isMigrationSafetyPending, latchMigrationPending } from ${JSON.stringify(moduleUrl)};
      const before = isMigrationSafetyPending({ migrationPending: false });
      latchMigrationPending(true);
      const afterSettingCleared = isMigrationSafetyPending({ migrationPending: false });
      const afterFalseLatch = latchMigrationPending(false);
      process.stdout.write(JSON.stringify([before, afterSettingCleared, afterFalseLatch]));
    `;
    const child = spawnSync(process.execPath, ["-e", script], { encoding: "utf8" });
    expect(child.status).toBe(0);
    expect(child.stderr).toBe("");
    expect(JSON.parse(child.stdout)).toEqual([false, true, true]);
  });

  it("hard-disables external surfaces and replaces user MCP configuration", () => {
    const args = deliverySuppressionSecurityArgs();
    for (const override of [
      'approval_policy="never"',
      'web_search="disabled"',
      "features.shell_tool=false",
      "features.unified_exec=false",
      "features.apps=false",
      "features.in_app_browser=false",
      "features.browser_use_external=false",
      "features.computer_use=false",
      "features.code_mode=false",
      "features.code_mode_host=false",
      "features.goals=false",
      "features.hooks=false",
      "features.image_generation=false",
      "features.memories=false",
      "features.network_proxy=false",
      "features.plugins=false",
      "features.plugin_sharing=false",
      "features.remote_plugin=false",
      "features.enable_mcp_apps=false",
      "features.skill_mcp_dependency_install=false",
      "features.workspace_dependencies=false",
      "hooks={}",
      "notify=[]",
    ]) {
      expect(args).toContain(override);
    }
    expect(args).toContain("read-only");
    const mcpOverride = args.find((arg) => arg.startsWith("mcp_servers="));
    expect(mcpOverride).toContain("claudeclaw_readers");
    expect(mcpOverride).toContain("readers-mcp.ts");
    expect(deliverySuppressionSecurityArgs(false)).toContain("mcp_servers={}");
  });

  it("blocks channel API primitives after suppression is latched", () => {
    const deliveryUrl = new URL("../delivery.ts", import.meta.url).href;
    const telegramUrl = new URL("../commands/telegram.ts", import.meta.url).href;
    const discordUrl = new URL("../commands/discord.ts", import.meta.url).href;
    const slackUrl = new URL("../commands/slack.ts", import.meta.url).href;
    const script = `
      import { latchDeliverySuppression } from ${JSON.stringify(deliveryUrl)};
      import { sendMessage as sendTelegram } from ${JSON.stringify(telegramUrl)};
      import { sendMessage as sendDiscord } from ${JSON.stringify(discordUrl)};
      import { sendMessage as sendSlack } from ${JSON.stringify(slackUrl)};
      latchDeliverySuppression(true);
      const results = await Promise.allSettled([
        sendTelegram("token", 1, "test"),
        sendDiscord("token", "channel", "test"),
        sendSlack("token", "channel", "test"),
      ]);
      process.stdout.write(JSON.stringify(results.map((result) =>
        result.status === "rejected" ? String(result.reason?.message ?? result.reason) : "fulfilled"
      )));
    `;
    const child = spawnSync(process.execPath, ["-e", script], { encoding: "utf8" });
    expect(child.status).toBe(0);
    expect(child.stderr).toBe("");
    const results = JSON.parse(child.stdout) as string[];
    expect(results).toHaveLength(3);
    for (const result of results) expect(result).toContain("Delivery is suppressed");
  });
});
