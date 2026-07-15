import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listSessions, readSessionMessages } from "../ui/services/sessions";

const TRACKED_ID = "11111111-1111-4111-8111-111111111111";
const ORPHAN_ID = "22222222-2222-4222-8222-222222222222";

let root = "";
let runtimeDir = "";
let previousCodexHome: string | undefined;

function writeRollout(codexHome: string, id: string, message: string): void {
  const sessionsDir = join(codexHome, "sessions", "2026", "07", "15");
  mkdirSync(sessionsDir, { recursive: true });
  writeFileSync(
    join(sessionsDir, `rollout-2026-07-15T00-00-00-${id}.jsonl`),
    `${JSON.stringify({
      type: "event_msg",
      timestamp: "2026-07-15T00:00:00.000Z",
      payload: { type: "user_message", message },
    })}\n`,
    "utf8",
  );
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "claudeclaw-ui-sessions-"));
  runtimeDir = join(root, "runtime");
  const codexHome = join(root, "codex-home");
  mkdirSync(runtimeDir, { recursive: true });
  previousCodexHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = codexHome;

  writeRollout(codexHome, TRACKED_ID, "tracked message");
  writeRollout(codexHome, ORPHAN_ID, "private orphan message");
  writeFileSync(join(runtimeDir, "session.json"), JSON.stringify({
    sessionId: TRACKED_ID,
    createdAt: "2026-07-15T00:00:00.000Z",
    lastUsedAt: "2026-07-15T00:00:00.000Z",
    turnCount: 1,
  }));
});

afterEach(() => {
  if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = previousCodexHome;
  rmSync(root, { recursive: true, force: true });
});

describe("web session isolation", () => {
  it("lists only sessions tracked by this runtime", async () => {
    const sessions = await listSessions(runtimeDir);
    expect(sessions.map((session) => session.id)).toEqual([TRACKED_ID]);
    expect(sessions[0]?.firstMessage).toBe("tracked message");
  });

  it("refuses message reads for untracked Codex rollouts", async () => {
    const tracked = await readSessionMessages(TRACKED_ID, 10, 0, runtimeDir);
    expect(tracked.total).toBe(1);
    expect(tracked.messages[0]?.text).toBe("tracked message");

    const orphan = await readSessionMessages(ORPHAN_ID, 10, 0, runtimeDir);
    expect(orphan).toEqual({ messages: [], total: 0 });
  });
});
