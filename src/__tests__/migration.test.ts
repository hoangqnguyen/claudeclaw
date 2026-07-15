import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runtimeDirIsFresh } from "../commands/migrate";
import { migrateClaudeSettings } from "../migration";
import { ensureRuntimeOwner, resolveRuntimeDir } from "../runtime-paths";

const temporaryDirectories: string[] = [];
const ENTRYPOINT = join(import.meta.dir, "..", "index.ts");

async function runCommand(project: string, localAppData: string, command: string, args: string[] = []) {
  const child = Bun.spawn(["bun", "run", ENTRYPOINT, command, ...args], {
    cwd: project,
    env: { ...process.env, LOCALAPPDATA: localAppData, CLAUDECLAW_STATE_DIR: "" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, exitCode };
}

function runMigration(project: string, localAppData: string, args: string[] = []) {
  return runCommand(project, localAppData, "migrate", args);
}

async function makeMigrationProject(withAgents = true) {
  const root = await mkdtemp(join(tmpdir(), "codexclaw-command-migrate-"));
  temporaryDirectories.push(root);
  const project = join(root, "project");
  const localAppData = join(root, "local");
  const configDir = join(project, ".claude", "claudeclaw");
  await mkdir(configDir, { recursive: true });
  const settings = {
    model: "opus",
    api: "provider-secret",
    fallback: { model: "glm", api: "fallback-secret" },
    telegram: { token: "test-secret", receiveEnabled: true },
    discord: { token: "discord-secret", receiveEnabled: true },
    slack: { botToken: "slack-secret", appToken: "slack-app-secret", receiveEnabled: true },
    heartbeat: { enabled: true, forwardToTelegram: true, profile: "project-read" },
  };
  const serialized = JSON.stringify(settings, null, 2) + "\n";
  const settingsFile = join(configDir, "settings.json");
  await writeFile(settingsFile, serialized);
  if (withAgents) await writeFile(join(project, "AGENTS.md"), "# Reviewed project instructions\n");
  return { project, localAppData, settings, serialized, settingsFile };
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("Claude settings migration", () => {
  it("moves provider credentials out of active settings while preserving channel credentials", () => {
    const raw = {
      model: "opus",
      api: "primary-provider-secret",
      fallback: { model: "glm", api: "fallback-provider-secret" },
      agentic: { enabled: true, defaultMode: "implementation", modes: [{ name: "implementation", model: "sonnet", keywords: [] }] },
      telegram: { token: "secret", allowedUserIds: [1] },
      discord: { token: "discord-secret" },
      slack: { botToken: "slack-secret", appToken: "slack-app-secret" },
      heartbeat: { enabled: true, profile: "project-read" },
    };
    const result = migrateClaudeSettings(raw);
    expect(result.settings.telegram.token).toBe("secret");
    expect(result.settings.api).toBe("");
    expect(result.settings.fallback.api).toBe("");
    expect(result.settings.model).toBe("");
    expect(result.settings.fallback.model).toBe("");
    expect(result.settings.agentic.defaultMode).toBe("standard");
    expect(result.settings.agentic.modes).toHaveLength(4);
    expect(result.settings.telegram.receiveEnabled).toBe(false);
    expect(result.settings.discord.receiveEnabled).toBe(false);
    expect(result.settings.slack.receiveEnabled).toBe(false);
    expect(result.settings.heartbeat.enabled).toBe(false);
    expect(result.settings.heartbeat.forwardToTelegram).toBe(false);
    expect(result.settings.heartbeat.profile).toBe("project-read");
    expect(result.settings.security.allowedJobProfiles).toEqual([]);
    expect(raw.api).toBe("primary-provider-secret");
    expect(raw.fallback.api).toBe("fallback-provider-secret");
  });

  it("preserves valid Codex models while adding the migration gate", () => {
    const raw = { model: "gpt-5.6-sol", fallback: { model: "" }, agentic: { modes: [] } };
    const result = migrateClaudeSettings(raw);
    expect(result.settings.model).toBe(raw.model);
    expect(result.settings.fallback).toEqual(raw.fallback);
    expect(result.settings.agentic).toEqual(raw.agentic);
    expect(result.settings.telegram.receiveEnabled).toBe(false);
    expect(result.settings.discord.receiveEnabled).toBe(false);
    expect(result.settings.slack.receiveEnabled).toBe(false);
    expect(result.settings.security.migrationPending).toBe(true);
    expect(result.changes).toContain(
      "gate every channel and automation run until Codex shadow validation is explicitly cleared",
    );
  });

  it("converts the legacy planningModel/implementationModel format", () => {
    const result = migrateClaudeSettings({
      model: "",
      fallback: { model: "" },
      agentic: { enabled: true, planningModel: "opus", implementationModel: "sonnet" },
    });
    expect(result.settings.agentic.planningModel).toBeUndefined();
    expect(result.settings.agentic.implementationModel).toBeUndefined();
    expect(result.settings.agentic.defaultMode).toBe("standard");
    expect(result.settings.agentic.modes).toHaveLength(4);
  });

  it("accepts only missing or empty runtime directories as fresh", async () => {
    const root = await mkdtemp(join(tmpdir(), "codexclaw-migrate-"));
    temporaryDirectories.push(root);
    const missing = join(root, "missing");
    const empty = join(root, "empty");
    const occupied = join(root, "occupied");
    await mkdir(empty);
    await mkdir(occupied);
    await writeFile(join(occupied, "session.json"), "{}\n");

    expect(await runtimeDirIsFresh(missing)).toBe(true);
    expect(await runtimeDirIsFresh(empty)).toBe(true);
    expect(await runtimeDirIsFresh(occupied)).toBe(false);
  });

  it("rejects a non-directory runtime target as stale", async () => {
    const root = await mkdtemp(join(tmpdir(), "codexclaw-migrate-"));
    temporaryDirectories.push(root);
    const file = join(root, "runtime-state");
    await writeFile(file, "occupied\n");

    expect(await runtimeDirIsFresh(file)).toBe(false);
  });

  it("accepts only a matching ownership manifest in an otherwise fresh runtime", async () => {
    const root = await mkdtemp(join(tmpdir(), "codexclaw-migrate-"));
    temporaryDirectories.push(root);
    const project = join(root, "project");
    const runtime = join(root, "runtime");
    await mkdir(project);
    await ensureRuntimeOwner(runtime, project);

    expect(await runtimeDirIsFresh(runtime, project)).toBe(true);
    expect(await runtimeDirIsFresh(runtime, join(root, "other-project"))).toBe(false);
    await writeFile(join(runtime, "session.json"), "{}\n");
    expect(await runtimeDirIsFresh(runtime, project)).toBe(false);
  });

  it("keeps the command dry-run completely read-only", async () => {
    const target = await makeMigrationProject();
    const result = await runMigration(target.project, target.localAppData);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Migration mode: dry-run");
    expect(result.stdout).toContain("No files changed");
    expect(await readFile(target.settingsFile, "utf8")).toBe(target.serialized);
    expect(await readdir(target.localAppData).catch(() => [])).toEqual([]);
  });

  it("applies into fresh owned local state and retains a rollback backup", async () => {
    const target = await makeMigrationProject();
    const result = await runMigration(target.project, target.localAppData, ["--apply"]);

    expect(result.exitCode).toBe(0);
    const projectsRoot = join(target.localAppData, "ClaudeClaw", "projects");
    const runtimeNames = await readdir(projectsRoot);
    expect(runtimeNames).toHaveLength(1);
    const runtime = join(projectsRoot, runtimeNames[0]!);
    const migrated = JSON.parse(await readFile(target.settingsFile, "utf8"));
    const backup = JSON.parse(await readFile(join(runtime, "migration", "settings.pre-codex.backup.json"), "utf8"));
    expect(migrated.model).toBe("");
    expect(migrated.api).toBe("");
    expect(migrated.fallback.api).toBe("");
    expect(migrated.telegram.receiveEnabled).toBe(false);
    expect(migrated.discord.receiveEnabled).toBe(false);
    expect(migrated.slack.receiveEnabled).toBe(false);
    expect(migrated.heartbeat.profile).toBe("project-read");
    expect(migrated.security.migrationPending).toBe(true);
    expect(backup).toEqual(target.settings);
    expect(backup.api).toBe("provider-secret");
    expect(backup.fallback.api).toBe("fallback-secret");
    expect(JSON.parse(await readFile(join(runtime, "runtime-owner.json"), "utf8")).projectRoot).toBeTruthy();
  });

  it("refuses apply until a reviewed AGENTS.md exists", async () => {
    const target = await makeMigrationProject(false);
    const result = await runMigration(target.project, target.localAppData, ["--apply"]);

    expect(result.exitCode).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toContain("review AGENTS.md");
    expect(await readFile(target.settingsFile, "utf8")).toBe(target.serialized);
    expect(await readdir(target.localAppData).catch(() => [])).toEqual([]);
  });

  it("refuses a migration-pending start without AGENTS.md", async () => {
    const target = await makeMigrationProject(false);
    const pending = {
      ...target.settings,
      security: {
        migrationPending: true,
        allowedJobProfiles: ["project-shadow"],
        suppressedJobProfile: "project-shadow",
      },
    };
    await writeFile(target.settingsFile, JSON.stringify(pending, null, 2) + "\n");

    const result = await runCommand(target.project, target.localAppData, "start", ["--web"]);
    expect(result.exitCode).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toContain("reviewed AGENTS.md must exist before start");
  });

  it("refuses apply while the target daemon PID is live", async () => {
    const target = await makeMigrationProject();
    const runtime = resolveRuntimeDir(target.project, undefined, target.localAppData);
    await ensureRuntimeOwner(runtime, target.project);
    await writeFile(join(runtime, "daemon.pid"), `${process.pid}\n`);

    const result = await runMigration(target.project, target.localAppData, ["--apply"]);
    expect(result.exitCode).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toContain("while daemon PID");
    expect(await readFile(target.settingsFile, "utf8")).toBe(target.serialized);
  });

  it("fails unknown CLI commands instead of starting the daemon", async () => {
    const target = await makeMigrationProject();
    const result = await runCommand(target.project, target.localAppData, "definitely-not-a-command");

    expect(result.exitCode).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toContain("Unknown command: definitely-not-a-command");
    expect(await readdir(target.localAppData).catch(() => [])).toEqual([]);
  });

  it("honors Telegram send-only mode in the standalone receiver command", async () => {
    const target = await makeMigrationProject();
    target.settings.telegram.receiveEnabled = false;
    await writeFile(target.settingsFile, JSON.stringify(target.settings, null, 2) + "\n");

    const result = await runCommand(target.project, target.localAppData, "telegram");
    expect(result.exitCode).not.toBe(0);
  });
});
