import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireRuntimeOperationLock } from "../runtime-operation";
import { ensureRuntimeOwner } from "../runtime-paths";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("runtime operation lock", () => {
  it("serializes startup and migration without overwriting the owner", async () => {
    const root = await mkdtemp(join(tmpdir(), "codexclaw-runtime-operation-"));
    temporaryDirectories.push(root);
    const project = join(root, "project");
    const runtime = join(root, "runtime");
    await ensureRuntimeOwner(runtime, project);

    const first = await acquireRuntimeOperationLock("start", runtime, project);
    await expect(acquireRuntimeOperationLock("migrate", runtime, project)).rejects.toThrow("already in progress");
    await first.release();

    const second = await acquireRuntimeOperationLock("migrate", runtime, project);
    await second.release();
  });
});
