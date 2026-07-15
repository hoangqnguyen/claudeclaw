import { randomUUID } from "node:crypto";
import { open, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { RUNTIME_DIR, assertRuntimeOwner } from "./runtime-paths";

export const RUNTIME_OPERATION_LOCK_FILE = "runtime-operation.lock";

export interface RuntimeOperationLock {
  path: string;
  release(): Promise<void>;
}

/**
 * Exclusively serialize short runtime transitions such as migration and daemon
 * startup. A leftover lock fails closed and must be inspected before removal.
 */
export async function acquireRuntimeOperationLock(
  operation: "migrate" | "start",
  runtimeDir = RUNTIME_DIR,
  projectRoot = process.cwd(),
): Promise<RuntimeOperationLock> {
  await assertRuntimeOwner(runtimeDir, projectRoot);
  const path = join(runtimeDir, RUNTIME_OPERATION_LOCK_FILE);
  const nonce = randomUUID();
  let handle;
  try {
    handle = await open(path, "wx", 0o600);
  } catch (error) {
    if ((error as { code?: string })?.code !== "EEXIST") throw error;
    let owner = "unknown owner";
    try {
      const raw = JSON.parse(await readFile(path, "utf8")) as { pid?: unknown; operation?: unknown };
      owner = `PID ${String(raw.pid ?? "unknown")} (${String(raw.operation ?? "unknown")})`;
    } catch {}
    throw new Error(
      `Runtime operation already in progress at ${path}: ${owner}. `
      + "If a startup crashed, verify its PID is gone before removing this lock.",
    );
  }

  try {
    await handle.writeFile(JSON.stringify({ version: 1, pid: process.pid, operation, nonce }) + "\n", "utf8");
  } catch (error) {
    await handle.close();
    await unlink(path).catch(() => {});
    throw error;
  }

  let released = false;
  return {
    path,
    async release(): Promise<void> {
      if (released) return;
      released = true;
      await handle.close();
      try {
        const raw = JSON.parse(await readFile(path, "utf8")) as { nonce?: unknown };
        if (raw.nonce !== nonce) {
          throw new Error(`Runtime operation lock ownership changed unexpectedly: ${path}`);
        }
        await unlink(path);
      } catch (error) {
        if ((error as { code?: string })?.code === "ENOENT") return;
        throw error;
      }
    },
  };
}

export async function withRuntimeOperationLock<T>(
  operation: "migrate" | "start",
  callback: () => Promise<T>,
  runtimeDir = RUNTIME_DIR,
  projectRoot = process.cwd(),
): Promise<T> {
  const lock = await acquireRuntimeOperationLock(operation, runtimeDir, projectRoot);
  try {
    return await callback();
  } finally {
    await lock.release();
  }
}
