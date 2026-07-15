import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimPidFile, inspectPidAt, parsePid, probePid, readPidAt } from "../pid";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("daemon PID safety", () => {
  it("accepts only strict positive integer PID contents", () => {
    expect(parsePid("42\n")).toBe(42);
    for (const value of ["", "0", "-1", "+1", "1.0", "1e3", "abc", "9007199254740992"]) {
      expect(() => parsePid(value)).toThrow("Invalid PID file contents");
    }
  });

  it("treats only ESRCH as a dead process", () => {
    const missing = Object.assign(new Error("missing"), { code: "ESRCH" });
    const denied = Object.assign(new Error("denied"), { code: "EPERM" });

    expect(probePid(42, () => { throw missing; })).toBe(false);
    expect(() => probePid(42, () => { throw denied; })).toThrow(denied);
  });

  it("claims a PID file exclusively without overwriting a live owner", async () => {
    const root = await mkdtemp(join(tmpdir(), "codexclaw-pid-"));
    temporaryDirectories.push(root);
    const path = join(root, "daemon.pid");

    const fingerprint = (pid: number) => `start-${pid}`;
    await claimPidFile(path, 111, () => {}, fingerprint);
    await expect(claimPidFile(path, 222, () => {}, fingerprint)).rejects.toThrow("running process 111");
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ version: 1, pid: 111, fingerprint: "start-111" });
  });

  it("retries once after a confirmed-stale PID", async () => {
    const root = await mkdtemp(join(tmpdir(), "codexclaw-pid-"));
    temporaryDirectories.push(root);
    const path = join(root, "daemon.pid");
    const missing = Object.assign(new Error("missing"), { code: "ESRCH" });
    await writeFile(path, "111\n");

    await claimPidFile(path, 222, () => { throw missing; }, () => "start-222");
    expect(await readPidAt(path)).toBe(222);
  });

  it("preserves malformed PID files instead of guessing they are stale", async () => {
    const root = await mkdtemp(join(tmpdir(), "codexclaw-pid-"));
    temporaryDirectories.push(root);
    const path = join(root, "daemon.pid");
    await writeFile(path, "not-a-pid\n");

    await expect(claimPidFile(path, 222, () => {}, () => "start-222")).rejects.toThrow("Invalid PID file contents");
    expect(await readFile(path, "utf8")).toBe("not-a-pid\n");
  });

  it("detects PID reuse by comparing the process creation fingerprint", async () => {
    const root = await mkdtemp(join(tmpdir(), "codexclaw-pid-"));
    temporaryDirectories.push(root);
    const path = join(root, "daemon.pid");
    await writeFile(path, JSON.stringify({ version: 1, pid: 111, fingerprint: "old-start" }));

    expect((await inspectPidAt(path, () => {}, () => "new-start")).status).toBe("reused");
  });

  it("marks live numeric PID files as legacy and unverifiable", async () => {
    const root = await mkdtemp(join(tmpdir(), "codexclaw-pid-"));
    temporaryDirectories.push(root);
    const path = join(root, "daemon.pid");
    await writeFile(path, "111\n");

    expect((await inspectPidAt(path, () => {}, () => "unused")).status).toBe("legacy-live");
  });
});
