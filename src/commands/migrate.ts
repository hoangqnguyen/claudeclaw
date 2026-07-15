import { existsSync } from "node:fs";
import { lstat, mkdir, open, readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { migrateClaudeSettings } from "../migration";
import { readLivePidAt } from "../pid";
import { RUNTIME_OPERATION_LOCK_FILE, withRuntimeOperationLock } from "../runtime-operation";
import {
  PROJECT_CLAUDECLAW_DIR,
  RUNTIME_OWNER_FILE,
  RUNTIME_DIR,
  SETTINGS_FILE,
  assertRuntimeOwner,
  ensureRuntimeOwner,
  runtimeIsLocal,
  runtimeIsOutsideProject,
} from "../runtime-paths";

function migrationInventory(): string[] {
  const root = process.cwd();
  const items: string[] = [];
  if (!existsSync(join(root, "AGENTS.md"))) {
    items.push(existsSync(join(root, "CLAUDE.md"))
      ? "CLAUDE.md needs a reviewed AGENTS.md"
      : "a reviewed AGENTS.md is required before apply");
  }
  if (existsSync(join(root, ".claude", "skills"))) items.push(".claude/skills needs review for .agents/skills");
  if (existsSync(join(root, ".mcp.json"))) items.push(".mcp.json integrations need Codex registration");
  for (const name of ["session.json", "sessions.json", "session_fallback.json"]) {
    if (existsSync(join(PROJECT_CLAUDECLAW_DIR, name))) items.push(`${name} must be archived, not resumed`);
  }
  return items;
}

/** A migration target is fresh when it does not exist or is an empty directory. */
export async function runtimeDirIsFresh(
  path: string,
  projectRoot = process.cwd(),
  ignoredEntries: string[] = [],
): Promise<boolean> {
  try {
    const stat = await lstat(path);
    if (!stat.isDirectory()) return false;
    const ignored = new Set(ignoredEntries);
    const entries = (await readdir(path)).filter((entry) => !ignored.has(entry));
    if (entries.length === 0) return true;
    if (entries.length !== 1 || entries[0] !== RUNTIME_OWNER_FILE) return false;
    try {
      await assertRuntimeOwner(path, projectRoot);
      return true;
    } catch {
      return false;
    }
  } catch (error) {
    if ((error as { code?: string })?.code === "ENOENT") return true;
    throw error;
  }
}

export async function migrate(args: string[]): Promise<void> {
  const apply = args.includes("--apply");
  if (!existsSync(SETTINGS_FILE)) throw new Error(`Settings not found: ${SETTINGS_FILE}`);

  const dryRunResult = apply
    ? null
    : migrateClaudeSettings(await Bun.file(SETTINGS_FILE).json() as Record<string, any>);
  const inventory = migrationInventory();

  console.log(`Migration mode: ${apply ? "apply" : "dry-run"}`);
  console.log(`Project config: ${SETTINGS_FILE}`);
  console.log(`Runtime state: ${RUNTIME_DIR}`);
  for (const change of dryRunResult?.changes ?? []) console.log(`  CHANGE: ${change}`);
  for (const item of inventory) console.log(`  REVIEW: ${item}`);
  if (!apply) {
    console.log("No files changed. Re-run with --apply after reviewing the report.");
    return;
  }

  if (!runtimeIsOutsideProject(process.cwd(), RUNTIME_DIR)) {
    throw new Error("Refusing migration apply: CLAUDECLAW_STATE_DIR must be outside the project directory.");
  }
  if (!runtimeIsLocal(RUNTIME_DIR)) {
    throw new Error("Refusing migration apply: runtime state must be under the machine-local application data directory.");
  }
  if (!existsSync(join(process.cwd(), "AGENTS.md"))) {
    throw new Error("Refusing migration apply: create and review AGENTS.md before applying the Codex migration.");
  }
  await ensureRuntimeOwner(RUNTIME_DIR, process.cwd());
  let backup = "";
  await withRuntimeOperationLock("migrate", async () => {
    // Apply only the authoritative settings read under the transition lock.
    const raw = await Bun.file(SETTINGS_FILE).json() as Record<string, any>;
    const result = migrateClaudeSettings(raw);
    const pidFiles = new Set([
      join(RUNTIME_DIR, "daemon.pid"),
      join(PROJECT_CLAUDECLAW_DIR, "daemon.pid"),
    ]);
    for (const pidFile of pidFiles) {
      const pid = await readLivePidAt(pidFile);
      if (pid) throw new Error(`Refusing migration apply while daemon PID ${pid} is running (${pidFile}).`);
    }
    if (!(await runtimeDirIsFresh(RUNTIME_DIR, process.cwd(), [RUNTIME_OPERATION_LOCK_FILE]))) {
      throw new Error(`Refusing migration apply: runtime state directory must be new or empty (${RUNTIME_DIR}).`);
    }

    for (const change of result.changes) console.log(`  CHANGE: ${change}`);
    backup = join(RUNTIME_DIR, "migration", "settings.pre-codex.backup.json");
    if (existsSync(backup)) throw new Error(`Refusing to overwrite migration backup: ${backup}`);
    await mkdir(join(RUNTIME_DIR, "migration"), { recursive: true });
    const backupHandle = await open(backup, "wx", 0o600);
    try {
      await backupHandle.writeFile(JSON.stringify(raw, null, 2) + "\n", "utf8");
    } finally {
      await backupHandle.close();
    }
    const temporary = SETTINGS_FILE + ".migrating";
    const settingsHandle = await open(temporary, "wx", 0o600);
    try {
      await settingsHandle.writeFile(JSON.stringify(result.settings, null, 2) + "\n", "utf8");
    } finally {
      await settingsHandle.close();
    }
    await rename(temporary, SETTINGS_FILE);
  });
  console.log(`Applied settings migration. Backup: ${backup}`);
  console.log("Sessions, AGENTS.md, skills, MCP, jobs, channel tokens, and live processes were not changed; legacy provider credentials remain only in the backup.");
}
