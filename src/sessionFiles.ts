import { existsSync, readdirSync, statSync, type Dirent } from "node:fs";
import { basename, join } from "node:path";
import { homedir } from "node:os";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_IN_NAME_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export function getCodexHome(): string {
  return process.env.CODEX_HOME?.trim() || join(homedir(), ".codex");
}

export function getCodexSessionsDir(): string {
  return join(getCodexHome(), "sessions");
}

export interface CodexSessionFile {
  id: string;
  path: string;
  mtimeMs: number;
}

let scanCache: { home: string; at: number; files: CodexSessionFile[] } | null = null;

function scanJsonlFiles(root: string): CodexSessionFile[] {
  if (!existsSync(root)) return [];
  const stack = [root];
  const files: CodexSessionFile[] = [];

  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(path);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      const id = basename(entry.name, ".jsonl").match(UUID_IN_NAME_RE)?.[0];
      if (!id) continue;
      try {
        files.push({ id, path, mtimeMs: statSync(path).mtimeMs });
      } catch {}
    }
  }
  return files;
}

export function listCodexSessionFiles(): CodexSessionFile[] {
  const home = getCodexHome();
  if (scanCache?.home === home && Date.now() - scanCache.at < 1000) return scanCache.files;
  const files = [join(home, "sessions"), join(home, "archived_sessions")]
    .flatMap(scanJsonlFiles)
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  scanCache = { home, at: Date.now(), files };
  return files;
}

/** Resolve a Codex rollout JSONL by the thread/session UUID embedded in its filename. */
export function findSessionJsonlPath(sessionId: string): string | null {
  if (!UUID_RE.test(sessionId)) return null;
  return listCodexSessionFiles().find((file) => file.id.toLowerCase() === sessionId.toLowerCase())?.path ?? null;
}
