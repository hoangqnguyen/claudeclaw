import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { acquireTelegramPollingLease, telegramLeasePath } from "../telegram-lease";
import { isActiveReceiveGeneration } from "../receive-lease";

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
  it("invalidates delayed receive continuations after stop or token rotation", async () => {
    let running = true;
    let currentGeneration = 4;
    let continueRequest!: () => void;
    const delayed = new Promise<void>((resolve) => { continueRequest = resolve; })
      .then(() => isActiveReceiveGeneration(running, currentGeneration, 4));

    running = false;
    currentGeneration++;
    continueRequest();
    expect(await delayed).toBe(false);
    expect(isActiveReceiveGeneration(true, currentGeneration, 4)).toBe(false);
    expect(isActiveReceiveGeneration(true, currentGeneration, 5)).toBe(true);
  });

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

  it("never reclaims a confirmed-live lease solely because its mtime is stale", async () => {
    const lockDir = await tempLockDir();
    const token = "123:first";
    const path = telegramLeasePath(token, lockDir);
    await writeFile(path, JSON.stringify({
      pid: process.pid,
      projectPath: "live-project",
      startedAt: new Date(0).toISOString(),
      nonce: "live",
    }));
    await utimes(path, new Date(0), new Date(0));

    const lease = await acquireTelegramPollingLease(token, lockDir);
    expect(lease.ok).toBe(false);
    if (lease.ok === false) expect(lease.owner?.nonce).toBe("live");
  });

  it("serializes concurrent recovery of one stale lease generation", async () => {
    const lockDir = await tempLockDir();
    const token = "123:contended";
    await writeFile(telegramLeasePath(token, lockDir), JSON.stringify({
      pid: 2_147_483_647,
      projectPath: "stale-project",
      startedAt: new Date(0).toISOString(),
      nonce: "stale-generation",
    }));

    const settled = await Promise.allSettled(
      Array.from({ length: 10 }, () => acquireTelegramPollingLease(token, lockDir)),
    );
    expect(settled
      .filter((result): result is PromiseRejectedResult => result.status === "rejected")
      .map((result) => String(result.reason))).toEqual([]);
    const results = settled
      .filter((result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof acquireTelegramPollingLease>>> => result.status === "fulfilled")
      .map((result) => result.value);
    expect(results.filter((result) => result.ok).length).toBe(1);

    const winner = results.find((result) => result.ok);
    if (winner?.ok) await winner.release();
  });
});
