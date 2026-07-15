import { join } from "node:path";
import { homedir } from "node:os";
import { readdir, readFile } from "node:fs/promises";

const SPAWN_TIMEOUT_MS = 30_000;

export type PluginAction =
  | { kind: "marketplace-add"; source: string }
  | { kind: "marketplace-list" }
  | { kind: "marketplace-update"; name?: string }
  | { kind: "marketplace-remove"; name: string }
  | { kind: "install"; plugin: string }
  | { kind: "list" }
  | { kind: "uninstall"; plugin: string };

export interface CliResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export interface PluginManifest {
  name: string;
  version: string;
  description?: string;
  tools?: string[];
  permissions?: string[];
}

function buildArgs(action: PluginAction): string[] {
  switch (action.kind) {
    case "marketplace-add":
      return ["codex", "plugin", "marketplace", "add", action.source];
    case "marketplace-list":
      return ["codex", "plugin", "marketplace", "list"];
    case "marketplace-update":
      return action.name
        ? ["codex", "plugin", "marketplace", "upgrade", action.name]
        : ["codex", "plugin", "marketplace", "upgrade"];
    case "marketplace-remove":
      return ["codex", "plugin", "marketplace", "remove", action.name];
    case "install":
      return ["codex", "plugin", "add", action.plugin];
    case "list":
      return ["codex", "plugin", "list"];
    case "uninstall":
      return ["codex", "plugin", "remove", action.plugin];
  }
}

export async function runPluginCli(action: PluginAction, cwd?: string): Promise<CliResult> {
  const args = buildArgs(action);
  const proc = Bun.spawn(args, { stdout: "pipe", stderr: "pipe", ...(cwd ? { cwd } : {}) });

  let killed = false;
  const timer = setTimeout(() => {
    killed = true;
    proc.kill();
  }, SPAWN_TIMEOUT_MS);

  try {
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    const exitCode = await proc.exited;
    return {
      ok: !killed && exitCode === 0,
      stdout: stdout.trim(),
      stderr: killed ? "Command timed out after 30s" : stderr.trim(),
    };
  } finally {
    clearTimeout(timer);
  }
}

// Reads plugin.json from the first matching installed marketplace directory.
// Returns null if not found — wizard will skip the manifest confirmation step.
export async function readPluginManifest(pluginRef: string): Promise<PluginManifest | null> {
  const [pluginName, marketplace] = pluginRef.includes("@")
    ? (pluginRef.split("@", 2) as [string, string])
    : [pluginRef, undefined];

  const pluginsRoot = join(homedir(), ".codex", "plugins", "cache");
  let marketplaces: string[];
  try {
    marketplaces = marketplace ? [marketplace] : await readdir(pluginsRoot);
  } catch {
    return null;
  }

  for (const mp of marketplaces) {
    const pluginRoot = join(pluginsRoot, mp, pluginName);
    try {
      const versions = await readdir(pluginRoot);
      const latest = versions.sort().at(-1);
      if (!latest) continue;
      const raw = await readFile(join(pluginRoot, latest, ".codex-plugin", "plugin.json"), "utf8");
      const json = JSON.parse(raw) as Partial<PluginManifest>;
      return {
        name: json.name ?? pluginName,
        version: json.version ?? "unknown",
        description: json.description,
        tools: json.tools,
        permissions: json.permissions,
      };
    } catch {
      // try next marketplace
    }
  }

  return null;
}

// Exported for testability — returns the argv array for a given action.
export { buildArgs };
