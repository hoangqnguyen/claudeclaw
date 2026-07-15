import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, open, readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const PROJECT_CLAUDECLAW_DIR = join(process.cwd(), ".claude", "claudeclaw");
export const RUNTIME_OWNER_FILE = "runtime-owner.json";

export interface RuntimeOwner {
  version: 1;
  projectRoot: string;
}

function localStateRoot(): string {
  const configured = process.env.LOCALAPPDATA?.trim() || process.env.XDG_STATE_HOME?.trim();
  if (configured) return resolve(configured);
  return process.platform === "win32"
    ? join(homedir(), "AppData", "Local")
    : join(homedir(), ".local", "state");
}

/** Resolve existing ancestors so path comparisons also account for junctions and symlinks. */
function canonicalPath(value: string): string {
  let existing = resolve(value);
  const missing: string[] = [];

  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) break;
    missing.unshift(basename(existing));
    existing = parent;
  }

  try {
    existing = realpathSync.native(existing);
  } catch {
    // The resolved root should exist, but retain the lexical path if it cannot be inspected.
  }

  const canonical = resolve(existing, ...missing);
  return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

function isWithin(parent: string, candidate: string): boolean {
  const path = relative(canonicalPath(parent), canonicalPath(candidate));
  return path !== "" && !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
}

function projectStateName(cwd: string): string {
  const projectPath = canonicalPath(cwd);
  const slug = basename(projectPath)
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 48) || "project";
  const hash = createHash("sha256").update(projectPath).digest("hex").slice(0, 16);
  return `${slug}-${hash}`;
}

export function getLocalProjectsRoot(localRoot = localStateRoot()): string {
  return join(resolve(localRoot), "ClaudeClaw", "projects");
}

export function resolveDefaultRuntimeDir(
  cwd = process.cwd(),
  localRoot = localStateRoot(),
): string {
  return join(getLocalProjectsRoot(localRoot), projectStateName(cwd));
}

export function runtimeIsDefaultForProject(
  runtimeDir: string,
  projectRoot: string,
  localRoot = localStateRoot(),
): boolean {
  return canonicalPath(runtimeDir) === canonicalPath(resolveDefaultRuntimeDir(projectRoot, localRoot));
}

export function resolveRuntimeDir(
  cwd = process.cwd(),
  override = process.env.CLAUDECLAW_STATE_DIR,
  localRoot = localStateRoot(),
): string {
  const expected = resolveDefaultRuntimeDir(cwd, localRoot);
  const value = override?.trim();
  if (!value) return expected;

  const candidate = isAbsolute(value) ? resolve(value) : resolve(cwd, value);
  if (canonicalPath(candidate) !== canonicalPath(expected)) {
    throw new Error(
      `Custom CLAUDECLAW_STATE_DIR overrides are disabled for safe multi-instance discovery. `
      + `Unset CLAUDECLAW_STATE_DIR; this project's runtime state is ${expected}.`,
    );
  }
  return expected;
}

export const RUNTIME_DIR = resolveRuntimeDir();
export const SETTINGS_FILE = join(PROJECT_CLAUDECLAW_DIR, "settings.json");
export const DEFAULT_JOBS_DIR = join(PROJECT_CLAUDECLAW_DIR, "jobs");
export const LOGS_DIR = join(RUNTIME_DIR, "logs");
export const INBOX_DIR = join(RUNTIME_DIR, "inbox");

export function runtimeIsOutsideProject(projectRoot: string, runtimeDir: string): boolean {
  return canonicalPath(projectRoot) !== canonicalPath(runtimeDir) && !isWithin(projectRoot, runtimeDir);
}

/** True only when runtime state is contained by the machine-local state root. */
export function runtimeIsLocal(runtimeDir: string, localRoot = localStateRoot()): boolean {
  return isWithin(localRoot, runtimeDir);
}

async function readRuntimeOwner(runtimeDir: string): Promise<RuntimeOwner> {
  const path = join(runtimeDir, RUNTIME_OWNER_FILE);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if ((error as { code?: string })?.code === "ENOENT") {
      throw new Error(`Runtime owner manifest not found: ${path}`);
    }
    throw new Error(`Invalid runtime owner manifest: ${path}`, { cause: error });
  }

  if (
    !raw
    || typeof raw !== "object"
    || (raw as { version?: unknown }).version !== 1
    || typeof (raw as { projectRoot?: unknown }).projectRoot !== "string"
    || !(raw as { projectRoot: string }).projectRoot.trim()
  ) {
    throw new Error(`Invalid runtime owner manifest: ${path}`);
  }
  return raw as RuntimeOwner;
}

/** Validate an existing runtime owner without creating or modifying state. */
export async function assertRuntimeOwner(
  runtimeDir = RUNTIME_DIR,
  projectRoot = process.cwd(),
): Promise<RuntimeOwner> {
  const owner = await readRuntimeOwner(runtimeDir);
  const expected = canonicalPath(projectRoot);
  if (canonicalPath(owner.projectRoot) !== expected) {
    throw new Error(
      `Runtime state belongs to a different project (${owner.projectRoot}); expected ${expected}.`,
    );
  }
  return owner;
}

/** Validate that a discovered manifest lives at its owner's derived default runtime path. */
export async function assertDefaultRuntimeOwner(
  runtimeDir: string,
  localRoot = localStateRoot(),
): Promise<RuntimeOwner> {
  const owner = await readRuntimeOwner(runtimeDir);
  if (!runtimeIsDefaultForProject(runtimeDir, owner.projectRoot, localRoot)) {
    throw new Error(
      `Runtime owner manifest is not at its derived project path: ${runtimeDir}`,
    );
  }
  return assertRuntimeOwner(runtimeDir, owner.projectRoot);
}

/** Claim an empty runtime directory, or validate its existing ownership manifest. */
export async function ensureRuntimeOwner(
  runtimeDir = RUNTIME_DIR,
  projectRoot = process.cwd(),
): Promise<RuntimeOwner> {
  const ownerPath = join(runtimeDir, RUNTIME_OWNER_FILE);
  if (existsSync(ownerPath)) return assertRuntimeOwner(runtimeDir, projectRoot);

  await mkdir(runtimeDir, { recursive: true });
  const entries = await readdir(runtimeDir);
  if (entries.length > 0) {
    throw new Error(`Refusing to claim non-empty runtime state without an owner manifest: ${runtimeDir}`);
  }

  const owner: RuntimeOwner = { version: 1, projectRoot: canonicalPath(projectRoot) };
  try {
    const handle = await open(ownerPath, "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify(owner, null, 2) + "\n", "utf8");
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as { code?: string })?.code === "EEXIST") {
      return assertRuntimeOwner(runtimeDir, projectRoot);
    }
    throw error;
  }

  return owner;
}
