import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { mkdir, open, readFile, stat, unlink, utimes } from "node:fs/promises";

const HEARTBEAT_MS = 15_000;
const STALE_AFTER_MS = 90_000;

export interface TelegramLeaseOwner {
  pid: number;
  projectPath: string;
  startedAt: string;
  nonce: string;
}

export type TelegramLeaseResult =
  | { ok: true; release: () => Promise<void> }
  | { ok: false; owner: TelegramLeaseOwner | null };

function defaultLockDir(): string {
  return join(homedir(), ".claudeclaw", "locks", "telegram");
}

export function telegramLeasePath(token: string, lockDir = defaultLockDir()): string {
  const tokenHash = createHash("sha256").update(token).digest("hex").slice(0, 32);
  return join(lockDir, `${tokenHash}.lock`);
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function parseOwner(raw: string): TelegramLeaseOwner | null {
  try {
    const owner = JSON.parse(raw) as Partial<TelegramLeaseOwner>;
    if (!Number.isInteger(owner.pid) || !owner.projectPath || !owner.startedAt || !owner.nonce) return null;
    return owner as TelegramLeaseOwner;
  } catch {
    return null;
  }
}

async function readOwner(path: string): Promise<TelegramLeaseOwner | null> {
  try {
    return parseOwner(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

async function ownsLease(path: string, nonce: string): Promise<boolean> {
  return (await readOwner(path))?.nonce === nonce;
}

/**
 * Acquire the machine-user-wide receive lease for a Telegram bot token.
 * Sending does not require this lease; only getUpdates long polling does.
 */
export async function acquireTelegramPollingLease(
  token: string,
  lockDir = defaultLockDir(),
): Promise<TelegramLeaseResult> {
  await mkdir(lockDir, { recursive: true });
  const path = telegramLeasePath(token, lockDir);

  for (let attempt = 0; attempt < 2; attempt++) {
    const owner: TelegramLeaseOwner = {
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
          if (!await ownsLease(path, owner.nonce)) return;
          try { await unlink(path); } catch {}
        },
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }

    const existingOwner = await readOwner(path);
    let stale = existingOwner ? !isProcessAlive(existingOwner.pid) : false;
    try {
      const info = await stat(path);
      stale ||= Date.now() - info.mtimeMs > STALE_AFTER_MS;
    } catch {
      stale = true;
    }

    if (!stale) return { ok: false, owner: existingOwner };
    try { await unlink(path); } catch {}
  }

  return { ok: false, owner: await readOwner(path) };
}
