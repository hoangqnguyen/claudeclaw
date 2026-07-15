import { join } from "node:path";
import { bindDesktopReadPolicy } from "../../src/integrations/desktop-read";
import { wrapUntrusted } from "../../src/prompt-safety";

const SCRIPT_DIR = import.meta.dir;
const POWERSHELL = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const MAX_OUTPUT_CHARS = 1_000_000;

export const READER_TOOLS = [
  {
    name: "outlook_read",
    description: "Read recent messages from the project's configured Outlook stores, optionally narrowed to a subset.",
    inputSchema: {
      type: "object",
      properties: {
        storeIds: { type: "array", minItems: 1, maxItems: 20, items: { type: "string", minLength: 1, maxLength: 4096 } },
        sinceEpoch: { type: "integer", minimum: 0, default: 0 },
        maxItems: { type: "integer", minimum: 1, maximum: 200, default: 50 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "zalo_previews",
    description: "Read previews for the project's configured Zalo contacts, optionally narrowed to a subset.",
    inputSchema: {
      type: "object",
      properties: {
        contacts: { type: "array", minItems: 1, maxItems: 20, items: { type: "string", minLength: 1, maxLength: 200 } },
        maxItems: { type: "integer", minimum: 1, maximum: 200, default: 50 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "zalo_messages",
    description: "Open one configured Zalo conversation and read its recent locally rendered messages.",
    inputSchema: { type: "object", properties: {
      contact: { type: "string", minLength: 1, maxLength: 200 },
      maxItems: { type: "integer", minimum: 1, maximum: 100, default: 50 },
    }, required: ["contact"], additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "whatsapp_previews",
    description: "Read previews for the project's configured WhatsApp chats, optionally narrowed to a subset.",
    inputSchema: {
      type: "object",
      properties: {
        chats: { type: "array", minItems: 1, maxItems: 20, items: { type: "string", minLength: 1, maxLength: 200 } },
        maxItems: { type: "integer", minimum: 1, maximum: 200, default: 50 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "whatsapp_messages",
    description: "Open one configured WhatsApp conversation and read its recent locally rendered messages.",
    inputSchema: { type: "object", properties: {
      chat: { type: "string", minLength: 1, maxLength: 200 },
      maxItems: { type: "integer", minimum: 1, maximum: 100, default: 50 },
    }, required: ["chat"], additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "legacy_history_search",
    description: "Search the project's read-only archived Claude memory and transcript history.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 2, maxLength: 160 },
        maxItems: { type: "integer", minimum: 1, maximum: 50, default: 20 },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
] as const;

type JsonObject = Record<string, unknown>;
type JsonRpcId = string | number | null;

function objectArgs(raw: unknown): JsonObject {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("arguments must be an object");
  return raw as JsonObject;
}

function allowOnly(args: JsonObject, names: string[]): void {
  const allowed = new Set(names);
  if (Object.keys(args).some((name) => !allowed.has(name))) throw new Error("arguments contain an unsupported field");
}

function parseJsonOutput(stdout: string): unknown {
  if (stdout.length > MAX_OUTPUT_CHARS) throw new Error("read adapter returned too much data");
  const trimmed = stdout.trim();
  if (!trimmed) throw new Error("read adapter returned no data");
  try {
    return JSON.parse(trimmed);
  } catch {
    throw new Error("read adapter returned invalid JSON");
  }
}

async function runJsonCommand(command: string[], retries = 0): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    const child = Bun.spawn(command, { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; child.kill(); }, 30_000);
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    clearTimeout(timeout);
    if (!timedOut && exitCode === 0) return parseJsonOutput(stdout);
    if (attempt < retries) { await Bun.sleep(150); continue; }
    if (timedOut) throw new Error("read adapter timed out");
    const detail = stderr.replace(/[\r\n]+/g, " ").trim().slice(0, 300);
    throw new Error(detail ? `read adapter failed: ${detail}` : `read adapter failed with exit code ${exitCode}`);
  }
}

function validateThreadMessages(raw: unknown, source: "zalo" | "whatsapp", name: string, maxItems: number): JsonObject {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("thread reader returned invalid data");
  const record = raw as JsonObject;
  const nameField = source === "zalo" ? "contact" : "chat";
  if (record.source !== source || record.pack !== `${source}-thread-v1` || record.scope !== "rendered-recent"
    || record[nameField] !== name || !Array.isArray(record.messages) || record.messages.length > maxItems) {
    throw new Error("thread reader returned data outside the requested bounds");
  }
  const messages = record.messages.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("thread reader returned an invalid message");
    const message = entry as JsonObject;
    if (!["in", "out", "unknown"].includes(message.direction as string)
      || typeof message.text !== "string" || message.text.length > 4_000
      || typeof message.timestamp !== "string" || message.timestamp.length > 500) {
      throw new Error("thread reader returned a message outside the requested bounds");
    }
    return { direction: message.direction, text: message.text, timestamp: message.timestamp };
  });
  return { source, pack: record.pack, scope: record.scope, [nameField]: name, messages };
}

function validateOutlookMessages(raw: unknown, storeIds: string[], maxItems: number): unknown[] {
  if (!Array.isArray(raw) || raw.length > maxItems) throw new Error("Outlook returned an invalid message list");
  const allowed = new Set(storeIds);
  const messages = raw.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("Outlook returned an invalid message");
    const record = entry as JsonObject;
    if (
      typeof record.storeId !== "string" || !allowed.has(record.storeId)
      || typeof record.displayName !== "string" || record.displayName.length > 500
      || typeof record.sender !== "string" || record.sender.length > 500
      || typeof record.subject !== "string" || record.subject.length > 1000
      || typeof record.receivedEpoch !== "number" || !Number.isInteger(record.receivedEpoch) || record.receivedEpoch < 0
      || typeof record.preview !== "string" || record.preview.length > 500
    ) {
      throw new Error("Outlook returned a message outside the requested bounds");
    }
    return {
      storeId: record.storeId,
      displayName: record.displayName,
      sender: record.sender,
      subject: record.subject,
      receivedEpoch: record.receivedEpoch,
      preview: record.preview,
    };
  });
  return messages.sort((a, b) => (b as { receivedEpoch: number }).receivedEpoch - (a as { receivedEpoch: number }).receivedEpoch);
}

async function loadProjectSettings(): Promise<JsonObject> {
  const settingsPath = join(process.cwd(), ".claude", "claudeclaw", "settings.json");
  let settings: unknown;
  try {
    settings = JSON.parse(await Bun.file(settingsPath).text());
  } catch {
    throw new Error("project desktop-reader settings could not be loaded");
  }
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new Error("project settings are invalid");
  }
  return settings as JsonObject;
}

async function loadDesktopReaderPolicy(): Promise<unknown> {
  return (await loadProjectSettings()).desktopReaders;
}

async function loadLegacyHistoryRoot(): Promise<string> {
  const root = (await loadProjectSettings()).legacyHistoryRoot;
  if (typeof root !== "string" || !root.trim()) throw new Error("legacyHistoryRoot is not configured");
  return root.trim();
}

async function callTool(name: unknown, rawArguments: unknown): Promise<unknown> {
  if (typeof name !== "string") throw new Error("tool name must be a string");
  const args = objectArgs(rawArguments);
  if (name === "outlook_read") {
    allowOnly(args, ["storeIds", "sinceEpoch", "maxItems"]);
    const request = bindDesktopReadPolicy(await loadDesktopReaderPolicy(), {
      source: "outlook",
      storeIds: args.storeIds as string[] | undefined,
      sinceEpoch: args.sinceEpoch as number | undefined,
      maxItems: args.maxItems as number | undefined,
    });
    if (process.platform !== "win32") throw new Error("Outlook reads require Windows");
    const encodedStoreIds = Buffer.from(JSON.stringify(request.storeIds), "utf8").toString("base64");
    const encodedConfiguredStoreIds = Buffer.from(JSON.stringify(request.operatorAllowlist), "utf8").toString("base64");
    const raw = await runJsonCommand([
      POWERSHELL, "-NoLogo", "-NoProfile", "-NonInteractive", "-File", join(SCRIPT_DIR, "outlook-read.ps1"),
      "-SinceEpoch", String(request.sinceEpoch), "-StoreIdsBase64", encodedStoreIds,
      "-ConfiguredStoreIdsBase64", encodedConfiguredStoreIds, "-MaxItems", String(request.maxItems),
    ]);
    return validateOutlookMessages(raw, request.storeIds, request.maxItems);
  }
  if (name === "zalo_previews") {
    allowOnly(args, ["contacts", "maxItems"]);
    const request = bindDesktopReadPolicy(await loadDesktopReaderPolicy(), {
      source: "zalo",
      contacts: args.contacts as string[] | undefined,
      maxItems: args.maxItems as number | undefined,
    });
    const command = [process.execPath, "run", join(SCRIPT_DIR, "zalo-read.ts"), "--max-items", String(request.maxItems), "--port", String(request.port)];
    for (const contact of request.contacts) command.push("--contact", contact);
    return runJsonCommand(command, 1);
  }
  if (name === "zalo_messages") {
    allowOnly(args, ["contact", "maxItems"]);
    const contact = args.contact, maxItems = args.maxItems ?? 50;
    if (typeof contact !== "string" || !contact.trim() || contact.length > 200 || /[\r\n\0]/.test(contact)) throw new Error("contact must be a configured conversation name");
    if (!Number.isInteger(maxItems) || (maxItems as number) < 1 || (maxItems as number) > 100) throw new Error("maxItems must be between 1 and 100");
    const request = bindDesktopReadPolicy(await loadDesktopReaderPolicy(), { source: "zalo", contacts: [contact.trim()], maxItems: maxItems as number });
    const raw = await runJsonCommand([process.execPath, "run", join(SCRIPT_DIR, "thread-read.ts"), "--source", "zalo",
      "--name", request.contacts[0], "--max-items", String(request.maxItems), "--port", String(request.port)]);
    return validateThreadMessages(raw, "zalo", request.contacts[0], request.maxItems);
  }
  if (name === "whatsapp_previews") {
    allowOnly(args, ["chats", "maxItems"]);
    const request = bindDesktopReadPolicy(await loadDesktopReaderPolicy(), {
      source: "whatsapp",
      chats: args.chats as string[] | undefined,
      maxItems: args.maxItems as number | undefined,
    });
    const command = [process.execPath, "run", join(SCRIPT_DIR, "whatsapp-read.ts"), "--max-items", String(request.maxItems), "--port", String(request.port)];
    for (const chat of request.chats) command.push("--chat", chat);
    return runJsonCommand(command, 1);
  }
  if (name === "whatsapp_messages") {
    allowOnly(args, ["chat", "maxItems"]);
    const chat = args.chat, maxItems = args.maxItems ?? 50;
    if (typeof chat !== "string" || !chat.trim() || chat.length > 200 || /[\r\n\0]/.test(chat)) throw new Error("chat must be a configured conversation name");
    if (!Number.isInteger(maxItems) || (maxItems as number) < 1 || (maxItems as number) > 100) throw new Error("maxItems must be between 1 and 100");
    const request = bindDesktopReadPolicy(await loadDesktopReaderPolicy(), { source: "whatsapp", chats: [chat.trim()], maxItems: maxItems as number });
    const raw = await runJsonCommand([process.execPath, "run", join(SCRIPT_DIR, "thread-read.ts"), "--source", "whatsapp",
      "--name", request.chats[0], "--max-items", String(request.maxItems), "--port", String(request.port)]);
    return validateThreadMessages(raw, "whatsapp", request.chats[0], request.maxItems);
  }
  if (name === "legacy_history_search") {
    allowOnly(args, ["query", "maxItems"]);
    const query = args.query;
    const maxItems = args.maxItems ?? 20;
    if (typeof query !== "string" || query.trim().length < 2 || query.length > 160 || /[\r\n\0]/.test(query)) {
      throw new Error("query must be 2 to 160 printable characters");
    }
    if (!Number.isInteger(maxItems) || (maxItems as number) < 1 || (maxItems as number) > 50) {
      throw new Error("maxItems must be between 1 and 50");
    }
    return runJsonCommand([
      process.execPath, "run", join(SCRIPT_DIR, "legacy-history-search.ts"),
      "--root", await loadLegacyHistoryRoot(), "--query", query.trim(), "--max-items", String(maxItems),
    ]);
  }
  throw new Error("unknown reader tool");
}

function emit(response: unknown): void {
  process.stdout.write(`${JSON.stringify(response)}\n`);
}

async function handleLine(line: string): Promise<void> {
  let request: JsonObject;
  try {
    const parsed = JSON.parse(line) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    request = parsed as JsonObject;
  } catch {
    emit({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }
  const hasId = Object.hasOwn(request, "id");
  const id = hasId && (typeof request.id === "string" || typeof request.id === "number" || request.id === null)
    ? request.id as JsonRpcId
    : null;
  if (request.jsonrpc !== "2.0" || typeof request.method !== "string" || (hasId && id === null && request.id !== null)) {
    if (hasId) emit({ jsonrpc: "2.0", id, error: { code: -32600, message: "Invalid Request" } });
    return;
  }
  if (!hasId) return;
  if (request.method === "initialize") {
    let params: JsonObject;
    try {
      params = objectArgs(request.params);
    } catch {
      emit({ jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid params" } });
      return;
    }
    const protocolVersion = typeof params.protocolVersion === "string" ? params.protocolVersion : "2024-11-05";
    emit({
      jsonrpc: "2.0",
      id,
      result: { protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "claudeclaw-readers", version: "1.0.0" } },
    });
    return;
  }
  if (request.method === "ping") {
    emit({ jsonrpc: "2.0", id, result: {} });
    return;
  }
  if (request.method === "tools/list") {
    emit({ jsonrpc: "2.0", id, result: { tools: READER_TOOLS } });
    return;
  }
  if (request.method === "tools/call") {
    try {
      const params = objectArgs(request.params);
      const data = await callTool(params.name, params.arguments);
      emit({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: wrapUntrusted("reader-data", JSON.stringify(data), MAX_OUTPUT_CHARS) }] },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "reader tool failed";
      emit({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: message }], isError: true } });
    }
    return;
  }
  emit({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
}

export async function runReaderMcpServer(): Promise<void> {
  const decoder = new TextDecoder();
  let buffered = "";
  for await (const chunk of Bun.stdin.stream()) {
    buffered += decoder.decode(chunk, { stream: true });
    if (buffered.length > MAX_OUTPUT_CHARS) {
      emit({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Message too large" } });
      return;
    }
    let newline: number;
    while ((newline = buffered.indexOf("\n")) >= 0) {
      const line = buffered.slice(0, newline).trim();
      buffered = buffered.slice(newline + 1);
      if (line) await handleLine(line);
    }
  }
  const finalLine = `${buffered}${decoder.decode()}`.trim();
  if (finalLine) await handleLine(finalLine);
}

if (import.meta.main) await runReaderMcpServer();
