import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "path";
import {
  assertDefaultRuntimeOwner,
  assertRuntimeOwner,
  ensureRuntimeOwner,
  getLocalProjectsRoot,
  resolveDefaultRuntimeDir,
  resolveRuntimeDir,
  runtimeIsDefaultForProject,
  runtimeIsLocal,
  runtimeIsOutsideProject,
} from "../runtime-paths";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("runtime state directory", () => {
  it("defaults to hashed machine-local state per project", () => {
    const localRoot = "C:\\Users\\me\\AppData\\Local";
    const first = resolveRuntimeDir("C:\\work\\app", "", localRoot);
    const same = resolveRuntimeDir("C:\\work\\app", undefined, localRoot);
    const other = resolveRuntimeDir("C:\\other\\app", "", localRoot);

    expect(first).toBe(same);
    expect(first.startsWith(join(resolve(localRoot), "ClaudeClaw", "projects"))).toBe(true);
    expect(basename(first)).toMatch(/^app-[0-9a-f]{16}$/);
    expect(other).not.toBe(first);
  });

  it("exports the enumerable local projects root", () => {
    const localRoot = "C:\\Users\\me\\AppData\\Local";
    expect(getLocalProjectsRoot(localRoot)).toBe(join(resolve(localRoot), "ClaudeClaw", "projects"));
  });

  it("derives the same runtime path from a canonicalized owner path", () => {
    const localRoot = "C:\\Users\\me\\AppData\\Local";
    expect(resolveDefaultRuntimeDir("C:\\Work\\MyApp", localRoot))
      .toBe(resolveDefaultRuntimeDir("c:\\work\\myapp", localRoot));
  });

  it("rejects custom state directory overrides", () => {
    expect(() => resolveRuntimeDir("C:\\work\\app", "C:\\state\\neuvis"))
      .toThrow("Custom CLAUDECLAW_STATE_DIR overrides are disabled");
  });

  it("accepts an explicit override only when it is the derived default", () => {
    const localRoot = "C:\\Users\\me\\AppData\\Local";
    const expected = resolveDefaultRuntimeDir("C:\\work\\app", localRoot);
    expect(resolveRuntimeDir("C:\\work\\app", expected, localRoot)).toBe(expected);
  });

  it("distinguishes local external state from project-contained state", () => {
    expect(runtimeIsOutsideProject("H:\\project", "H:\\project\\.runtime")).toBe(false);
    expect(runtimeIsOutsideProject("H:\\project", "C:\\state\\project")).toBe(true);
  });

  it("uses canonical case-insensitive comparisons on Windows", () => {
    expect(runtimeIsOutsideProject("C:\\Work\\App", "c:\\work\\app\\.runtime")).toBe(false);
  });

  it("requires runtime state beneath the machine-local root", () => {
    const localRoot = "C:\\Users\\me\\AppData\\Local";
    expect(runtimeIsLocal("C:\\Users\\me\\AppData\\Local\\ClaudeClaw\\projects\\app-123", localRoot)).toBe(true);
    expect(runtimeIsLocal("H:\\shared\\app-state", localRoot)).toBe(false);
    expect(runtimeIsLocal(localRoot, localRoot)).toBe(false);
  });

  it("atomically owns an empty runtime directory and validates the same project", async () => {
    const root = await mkdtemp(join(tmpdir(), "codexclaw-owner-"));
    temporaryDirectories.push(root);
    const project = join(root, "project");
    const runtime = join(root, "runtime");
    await mkdir(project);

    const owner = await ensureRuntimeOwner(runtime, project);
    expect(owner.version).toBe(1);
    expect(owner.projectRoot.toLowerCase()).toBe(resolve(project).toLowerCase());
    expect(await assertRuntimeOwner(runtime, project)).toEqual(owner);
    await expect(assertRuntimeOwner(runtime, join(root, "different-project"))).rejects.toThrow("different project");
  });

  it("refuses to claim unowned runtime contents", async () => {
    const root = await mkdtemp(join(tmpdir(), "codexclaw-owner-"));
    temporaryDirectories.push(root);
    const project = join(root, "project");
    const runtime = join(root, "runtime");
    await mkdir(project);
    await mkdir(runtime);
    await writeFile(join(runtime, "session.json"), "{}\n");

    await expect(ensureRuntimeOwner(runtime, project)).rejects.toThrow("non-empty runtime state");
  });

  it("accepts discovered ownership only at the derived default path", async () => {
    const root = await mkdtemp(join(tmpdir(), "codexclaw-owner-"));
    temporaryDirectories.push(root);
    const project = join(root, "project");
    const localRoot = join(root, "local");
    const runtime = resolveDefaultRuntimeDir(project, localRoot);
    const impostor = join(getLocalProjectsRoot(localRoot), "impostor");
    await mkdir(project);
    await ensureRuntimeOwner(runtime, project);
    await ensureRuntimeOwner(impostor, project);

    expect(runtimeIsDefaultForProject(runtime, project, localRoot)).toBe(true);
    expect((await assertDefaultRuntimeOwner(runtime, localRoot)).projectRoot.toLowerCase())
      .toBe(resolve(project).toLowerCase());
    await expect(assertDefaultRuntimeOwner(impostor, localRoot)).rejects.toThrow("derived project path");
  });
});
