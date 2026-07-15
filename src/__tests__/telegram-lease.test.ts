import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { acquireTelegramPollingLease, telegramLeasePath } from "../telegram-lease";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function tempLockDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "claudeclaw-telegram-lease-"));
  tempDirs.push(dir);
  return dir;
}

describe("Telegram polling lease", () => {
  it("allows only one receiver for the same bot token", async () => {
    const lockDir = await tempLockDir();
    const first = await acquireTelegramPollingLease("123:first", lockDir);
    const second = await acquireTelegramPollingLease("123:first", lockDir);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    if (second.ok === false) expect(second.owner?.pid).toBe(process.pid);
    if (first.ok) await first.release();
  });

  it("isolates different bot tokens without storing either token in the path", async () => {
    const lockDir = await tempLockDir();
    const first = await acquireTelegramPollingLease("123:first", lockDir);
    const second = await acquireTelegramPollingLease("456:second", lockDir);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(telegramLeasePath("123:first", lockDir)).not.toContain("123:first");
    if (first.ok) await first.release();
    if (second.ok) await second.release();
  });

  it("can be reacquired immediately after release", async () => {
    const lockDir = await tempLockDir();
    const first = await acquireTelegramPollingLease("123:first", lockDir);
    expect(first.ok).toBe(true);
    if (first.ok) await first.release();

    const next = await acquireTelegramPollingLease("123:first", lockDir);
    expect(next.ok).toBe(true);
    if (next.ok) await next.release();
  });

  it("recovers a lease left by a dead process", async () => {
    const lockDir = await tempLockDir();
    const path = telegramLeasePath("123:first", lockDir);
    await writeFile(path, JSON.stringify({
      pid: 2_147_483_647,
      projectPath: "stale-project",
      startedAt: new Date(0).toISOString(),
      nonce: "stale",
    }));

    const lease = await acquireTelegramPollingLease("123:first", lockDir);
    expect(lease.ok).toBe(true);
    if (lease.ok) await lease.release();
  });
});
