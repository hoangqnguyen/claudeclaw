import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { mkdir, open, readFile, stat, unlink, utimes } from "node:fs/promises";

const HEARTBEAT_MS = 15_000;
const STALE_AFTER_MS = 90_000;

export type ReceiveChannel = "telegram" | "discord" | "slack";

export interface ReceiveLeaseOwner {
  pid: number;
  projectPath: string;
  startedAt: string;
  nonce: string;
}

export type ReceiveLeaseResult =
  | { ok: true; release: () => Promise<void> }
  | { ok: false; owner: ReceiveLeaseOwner | null };

export function isActiveReceiveGeneration(
  running: boolean,
  currentGeneration: number,
  capturedGeneration: number,
): boolean {
  return running && currentGeneration === capturedGeneration;
}

function defaultLockDir(channel: ReceiveChannel): string {
  return join(homedir(), ".claudeclaw", "locks", channel);
}

export function receiveLeasePath(
  channel: ReceiveChannel,
  credential: string,
  lockDir = defaultLockDir(channel),
): string {
  // The channel has its own directory. Hash only the credential so Telegram
  // remains compatible with leases created by earlier releases.
  const tokenHash = createHash("sha256").update(credential).digest("hex").slice(0, 32);
  return join(lockDir, `${tokenHash}.lock`);
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    if (code === "EPERM" || code === "EACCES") return true;
    throw error;
  }
}

function parseOwner(raw: string): ReceiveLeaseOwner | null {
  try {
    const owner = JSON.parse(raw) as Partial<ReceiveLeaseOwner>;
    if (
      !Number.isSafeInteger(owner.pid)
      || Number(owner.pid) <= 0
      || typeof owner.projectPath !== "string"
      || !owner.projectPath
      || typeof owner.startedAt !== "string"
      || !owner.startedAt
      || typeof owner.nonce !== "string"
      || !owner.nonce
    ) return null;
    return owner as ReceiveLeaseOwner;
  } catch {
    return null;
  }
}

async function readRaw(path: string): Promise<string | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await readFile(path, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return null;
      if (code === "EPERM" || code === "EACCES") {
        if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, 5 * (attempt + 1)));
        continue;
      }
      throw error;
    }
  }
  return null;
}

async function readOwner(path: string): Promise<ReceiveLeaseOwner | null> {
  const raw = await readRaw(path);
  return raw === null ? null : parseOwner(raw);
}

async function ownsLease(path: string, nonce: string): Promise<boolean> {
  return (await readOwner(path))?.nonce === nonce;
}

async function removeIfUnchanged(path: string, expectedRaw: string): Promise<boolean> {
  for (let attempt = 0; attempt < 5; attempt++) {
    if (await readRaw(path) !== expectedRaw) return false;
    try {
      await unlink(path);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return false;
      if (code === "EPERM" || code === "EACCES") {
        if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, 5 * (attempt + 1)));
        continue;
      }
      throw error;
    }
  }
  return false;
}

async function releaseIfOwned(path: string, nonce: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    if (!await ownsLease(path, nonce)) return;
    try {
      await unlink(path);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return;
      if (code === "EPERM" || code === "EACCES") {
        if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, 5 * (attempt + 1)));
        continue;
      }
      throw error;
    }
  }
}

function recoveryClaimPath(path: string, staleRaw: string): string {
  const generation = createHash("sha256").update(staleRaw).digest("hex").slice(0, 24);
  return `${path}.recover-${generation}`;
}

/**
 * Atomically serialize recovery of one exact stale lease generation.
 *
 * The marker intentionally remains after recovery. A late contender that read
 * the old lease must never be allowed to reopen the unlink race. The next real
 * lease has a fresh nonce and therefore a different recovery generation.
 */
async function claimRecoveryGeneration(path: string, staleRaw: string): Promise<boolean> {
  const claimPath = recoveryClaimPath(path, staleRaw);
  try {
    const handle = await open(claimPath, "wx", 0o600);
    try {
      await handle.writeFile(`${process.pid}\n`, "utf8");
    } finally {
      await handle.close();
    }
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST" || code === "EPERM" || code === "EACCES") return false;
    throw error;
  }
}

/** Acquire the machine-user-wide receive lease for one channel credential. */
export async function acquireReceiveLease(
  channel: ReceiveChannel,
  credential: string,
  lockDir = defaultLockDir(channel),
): Promise<ReceiveLeaseResult> {
  if (!credential.trim()) throw new Error(`Cannot acquire ${channel} receive lease without a credential.`);
  await mkdir(lockDir, { recursive: true });
  const path = receiveLeasePath(channel, credential, lockDir);

  for (let attempt = 0; attempt < 8; attempt++) {
    const owner: ReceiveLeaseOwner = {
      pid: process.pid,
      projectPath: process.cwd(),
      startedAt: new Date().toISOString(),
      nonce: randomUUID(),
    };

    try {
      const handle = await open(path, "wx", 0o600);
      try {
        await handle.writeFile(JSON.stringify(owner) + "\n", "utf8");
      } finally {
        await handle.close();
      }

      const heartbeat = setInterval(() => {
        ownsLease(path, owner.nonce)
          .then((owned) => owned && utimes(path, new Date(), new Date()))
          .catch(() => {});
      }, HEARTBEAT_MS);
      heartbeat.unref();

      return {
        ok: true,
        release: async () => {
          clearInterval(heartbeat);
          await releaseIfOwned(path, owner.nonce);
        },
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EPERM" || code === "EACCES") {
        await new Promise((resolve) => setTimeout(resolve, 3 * (attempt + 1)));
        continue;
      }
      if (code !== "EEXIST") throw error;
    }

    const raw = await readRaw(path);
    if (raw === null) continue;
    const existingOwner = parseOwner(raw);

    // A confirmed-live process owns the lease regardless of heartbeat age.
    if (existingOwner && isProcessAlive(existingOwner.pid)) {
      return { ok: false, owner: existingOwner };
    }

    let reclaimable = existingOwner !== null;
    if (!existingOwner) {
      try {
        const info = await stat(path);
        reclaimable = Date.now() - info.mtimeMs > STALE_AFTER_MS;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") continue;
        if (code === "EPERM" || code === "EACCES") return { ok: false, owner: existingOwner };
        throw error;
      }
    }

    if (!reclaimable) return { ok: false, owner: null };

    // Exactly one process may remove this exact stale generation. Others retry
    // the normal exclusive create and observe either the stale file or winner.
    if (!await claimRecoveryGeneration(path, raw)) continue;
    await removeIfUnchanged(path, raw);
  }

  return { ok: false, owner: await readOwner(path) };
}
