import { describe, it, expect } from "bun:test";
import { buildArgs, type PluginAction } from "../commands/plugin-cli";

describe("buildArgs", () => {
  it("marketplace-add", () => {
    const action: PluginAction = { kind: "marketplace-add", source: "https://github.com/example/plugins" };
    expect(buildArgs(action)).toEqual(["codex", "plugin", "marketplace", "add", "https://github.com/example/plugins"]);
  });

  it("marketplace-list", () => {
    expect(buildArgs({ kind: "marketplace-list" })).toEqual(["codex", "plugin", "marketplace", "list"]);
  });

  it("marketplace-update with name", () => {
    expect(buildArgs({ kind: "marketplace-update", name: "my-marketplace" })).toEqual([
      "codex", "plugin", "marketplace", "upgrade", "my-marketplace",
    ]);
  });

  it("marketplace-update without name (update all)", () => {
    expect(buildArgs({ kind: "marketplace-update" })).toEqual(["codex", "plugin", "marketplace", "upgrade"]);
  });

  it("marketplace-remove", () => {
    expect(buildArgs({ kind: "marketplace-remove", name: "old-marketplace" })).toEqual([
      "codex", "plugin", "marketplace", "remove", "old-marketplace",
    ]);
  });

  it("install", () => {
    expect(buildArgs({ kind: "install", plugin: "my-plugin@my-marketplace" })).toEqual([
      "codex", "plugin", "add", "my-plugin@my-marketplace",
    ]);
  });

  it("list", () => {
    expect(buildArgs({ kind: "list" })).toEqual(["codex", "plugin", "list"]);
  });

  it("uninstall", () => {
    expect(buildArgs({ kind: "uninstall", plugin: "my-plugin" })).toEqual(["codex", "plugin", "remove", "my-plugin"]);
  });
});
