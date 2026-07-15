import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { getAgentsDir } from "../../config";
import { findSessionJsonlPath } from "../../sessionFiles";
import { RUNTIME_DIR } from "../../runtime-paths";

export interface SessionInfo {
  id: string;
  agent: string;
  channel: "web" | "discord" | "agent" | "unknown";
  lastUsedAt: string;
  createdAt: string;
  turnCount: number;
  firstMessage: string;
  lastMessage: string;
}

export interface ChatMessage {
  role: "user" | "assistant";
  text: string;
  timestamp: string;
  uuid?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DISCORD_SNOWFLAKE_RE = /^\d{17,19}$/;

function extractUserText(line: string): string {
  if (!line.trim()) return "";
  try {
    const entry = JSON.parse(line);
    let raw = "";
    if (entry.type === "event_msg" && entry.payload?.type === "user_message") {
      raw = typeof entry.payload.message === "string" ? entry.payload.message : "";
    } else if (entry.type === "user") {
      const msg = entry.message;
      if (typeof msg?.content === "string") {
        raw = msg.content;
      } else if (Array.isArray(msg?.content)) {
        raw = msg.content
          .filter((c: any) => c.type === "text")
          .map((c: any) => c.text as string)
          .join("\n");
      }
    } else {
      return "";
    }
    // Strip ClaudeClaw-injected prefix blocks, keep the user's actual text in full.
    raw = raw
      .replace(/^\[[\d-]+ [\d:]+ UTC[^\]]*\]\n/m, "")
      .replace(/^\[(?:WhatsApp|Slack|Discord)[^\]]*\]\n/m, "")
      .replace(/^## Slack Directives[\s\S]*?(?=\n[A-Z\[]|\n$)/m, "")
      .trim();
    return raw;
  } catch {
    return "";
  }
}

// Single file read to get both the first and last user message (for sidebar preview).
async function peekMessages(sessionId: string): Promise<{ first: string; last: string }> {
  if (!UUID_RE.test(sessionId)) return { first: "", last: "" };
  const filePath = findSessionJsonlPath(sessionId);
  if (!filePath) return { first: "", last: "" };
  let first = "";
  let last = "";
  try {
    const content = await readFile(filePath, "utf-8");
    for (const line of content.split("\n")) {
      const text = extractUserText(line);
      if (text) {
        if (!first) first = text.substring(0, 100);
        last = text.substring(0, 100);
      }
    }
  } catch {}
  return { first, last };
}

type TrackedSession = Omit<SessionInfo, "firstMessage" | "lastMessage">;

async function readTrackedSessions(runtimeDir = RUNTIME_DIR): Promise<TrackedSession[]> {
  const sessionFile = join(runtimeDir, "session.json");
  const sessionsFile = join(runtimeDir, "sessions.json");

  const sessions: TrackedSession[] = [];
  const knownIds = new Set<string>();

  // Global web session
  try {
    if (existsSync(sessionFile)) {
      const data = JSON.parse(await readFile(sessionFile, "utf-8"));
      if (UUID_RE.test(data.sessionId)) {
        sessions.push({
          id: data.sessionId,
          agent: "global",
          channel: "web",
          lastUsedAt: data.lastUsedAt || data.createdAt,
          createdAt: data.createdAt,
          turnCount: data.turnCount ?? 0,
        });
        knownIds.add(data.sessionId);
      }
    }
  } catch {}

  // Per-agent sessions — agents/<name>/session.json
  try {
    const agentsDir = join(runtimeDir, "agents");
    const entries = await readdir(agentsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const agentSessionFile = join(agentsDir, entry.name, "session.json");
      if (!existsSync(agentSessionFile)) continue;
      try {
        const data = JSON.parse(await readFile(agentSessionFile, "utf-8"));
        if (!UUID_RE.test(data.sessionId) || knownIds.has(data.sessionId)) continue;
        sessions.push({
          id: data.sessionId,
          agent: entry.name,
          channel: "agent",
          lastUsedAt: data.lastUsedAt || data.createdAt,
          createdAt: data.createdAt,
          turnCount: data.turnCount ?? 0,
        });
        knownIds.add(data.sessionId);
      } catch {}
    }
  } catch {}

  // Thread sessions (Discord snowflakes; skip unrecognised thread ID formats)
  try {
    if (existsSync(sessionsFile)) {
      const data = JSON.parse(await readFile(sessionsFile, "utf-8"));
      for (const [threadId, thread] of Object.entries(data.threads ?? {})) {
        const t = thread as any;
        if (!UUID_RE.test(t.sessionId) || knownIds.has(t.sessionId)) continue;
        if (!DISCORD_SNOWFLAKE_RE.test(threadId)) continue;
        sessions.push({
          id: t.sessionId,
          agent: "global",
          channel: "discord",
          lastUsedAt: t.lastUsedAt || t.createdAt,
          createdAt: t.createdAt,
          turnCount: t.turnCount ?? 0,
        });
        knownIds.add(t.sessionId);
      }
    }
  } catch {}

  return sessions;
}

export async function listSessions(runtimeDir = RUNTIME_DIR): Promise<SessionInfo[]> {
  const sessions = await Promise.all((await readTrackedSessions(runtimeDir)).map(async (session) => {
    const { first, last } = await peekMessages(session.id);
    return { ...session, firstMessage: first, lastMessage: last };
  }));
  sessions.sort((a, b) => new Date(b.lastUsedAt).getTime() - new Date(a.lastUsedAt).getTime());
  return sessions;
}

export interface MessagesResult {
  messages: ChatMessage[];
  total: number;
}

export async function readSessionMessages(
  sessionId: string,
  limit = 10,
  offset = 0,
  runtimeDir = RUNTIME_DIR,
): Promise<MessagesResult> {
  // Validate UUID shape before constructing file path (prevent path traversal).
  if (!UUID_RE.test(sessionId)) return { messages: [], total: 0 };

  const tracked = await readTrackedSessions(runtimeDir);
  if (!tracked.some((session) => session.id.toLowerCase() === sessionId.toLowerCase())) {
    return { messages: [], total: 0 };
  }

  const filePath = findSessionJsonlPath(sessionId);
  if (!filePath) return { messages: [], total: 0 };

  const content = await readFile(filePath, "utf-8");
  const all: ChatMessage[] = [];

  for (const line of content.split("\n")) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (entry.type === "event_msg" && entry.payload?.type === "user_message") {
        const text = extractUserText(line);
        if (text) all.push({ role: "user", text, timestamp: entry.timestamp ?? "" });
      } else if (entry.type === "event_msg" && entry.payload?.type === "agent_message") {
        if (typeof entry.payload.message === "string" && entry.payload.message.trim()) {
          all.push({ role: "assistant", text: entry.payload.message, timestamp: entry.timestamp ?? "" });
        }
      } else if (entry.type === "user") {
        const text = extractUserText(line);
        if (text) {
          all.push({ role: "user", text, timestamp: entry.timestamp ?? "", uuid: entry.uuid });
        }
      } else if (entry.type === "assistant") {
        const parts = (entry.message?.content ?? [])
          .filter((c: any) => c.type === "text" && c.text)
          .map((c: any) => c.text as string);
        if (parts.length > 0) {
          all.push({
            role: "assistant",
            text: parts.join("\n"),
            timestamp: entry.timestamp ?? "",
            uuid: entry.uuid,
          });
        }
      }
    } catch {}
  }

  const total = all.length;
  const messages = offset === -1 ? all.slice(-limit) : all.slice(offset, offset + limit);
  return { messages, total };
}

export async function listAgents(): Promise<Array<{ id: string; name: string }>> {
  const agentsDir = getAgentsDir();
  const agents: Array<{ id: string; name: string }> = [{ id: "mike", name: "mike" }];
  const seen = new Set<string>(["mike"]);

  try {
    const entries = await readdir(agentsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || seen.has(entry.name)) continue;
      seen.add(entry.name);
      agents.push({ id: entry.name, name: entry.name });
    }
  } catch {}

  return agents;
}
