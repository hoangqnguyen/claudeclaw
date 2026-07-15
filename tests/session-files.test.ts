import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  findSessionJsonlPath,
  getCodexHome,
  getCodexSessionsDir,
  listCodexSessionFiles,
} from "../src/sessionFiles.ts";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

let fakeHome = "";
let previousCodexHome: string | undefined;

beforeEach(() => {
  fakeHome = join(tmpdir(), `claudeclaw-session-files-${Date.now()}`);
  previousCodexHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = fakeHome;
  mkdirSync(join(fakeHome, "sessions", "2026", "07", "14"), { recursive: true });
});

afterEach(() => {
  if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = previousCodexHome;
  rmSync(fakeHome, { recursive: true, force: true });
});

describe("sessionFiles", () => {
  it("resolves CODEX_HOME session storage", () => {
    assert.equal(getCodexHome(), fakeHome);
    assert.equal(getCodexSessionsDir(), join(fakeHome, "sessions"));
  });

  it("finds a rollout by the UUID embedded in its filename", () => {
    const expected = join(
      fakeHome,
      "sessions",
      "2026",
      "07",
      "14",
      `rollout-2026-07-14T12-00-00-${SESSION_ID}.jsonl`,
    );
    writeFileSync(expected, '{"type":"session_meta"}\n', "utf8");
    assert.equal(findSessionJsonlPath(SESSION_ID), expected);
    assert.equal(listCodexSessionFiles()[0]?.id, SESSION_ID);
  });

  it("finds archived rollouts", () => {
    const archived = join(fakeHome, "archived_sessions");
    mkdirSync(archived, { recursive: true });
    const expected = join(archived, `rollout-${SESSION_ID}.jsonl`);
    writeFileSync(expected, '{"type":"session_meta"}\n', "utf8");
    assert.equal(findSessionJsonlPath(SESSION_ID), expected);
  });

  it("rejects non-uuid session ids", () => {
    assert.equal(findSessionJsonlPath("../escape"), null);
  });
});

describe("telegram command imports", () => {
  it("imports existsSync for voice directive filtering", () => {
    const src = readFileSync(new URL("../src/commands/telegram.ts", import.meta.url), "utf8");
    assert.match(src, /import \{ existsSync \} from "node:fs";/);
    assert.match(src, /existsSync\(p\)/);
  });
});
