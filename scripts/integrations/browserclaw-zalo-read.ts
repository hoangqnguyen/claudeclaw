const MCP_URL = "http://127.0.0.1:9010/mcp";

function value(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function mcpPayload(text: string): Record<string, any> {
  const dataLine = text.split(/\r?\n/).find((line) => line.startsWith("data:"));
  const parsed = JSON.parse(dataLine ? dataLine.slice(5).trim() : text) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("BrowserClaw returned invalid MCP data");
  return parsed as Record<string, any>;
}

function resultText(payload: Record<string, any>): string {
  if (payload.error) throw new Error("BrowserClaw MCP request failed");
  const result = payload.result;
  const text = result?.content?.find((item: unknown) => (
    item && typeof item === "object" && !Array.isArray(item) && (item as Record<string, unknown>).type === "text"
  ))?.text;
  if (result?.isError || typeof text !== "string") throw new Error("BrowserClaw tool call failed");
  return text;
}

function pageResult(text: string): unknown {
  const match = text.match(/Untrusted page content follows\.[^\n]*\n([\s\S]*?)\n\[END_UNTRUSTED_PAGE_CONTENT/);
  if (!match) throw new Error("BrowserClaw returned invalid page data");
  return JSON.parse(match[1]);
}

class BrowserClawClient {
  private sessionId = "";
  private nextId = 0;

  async open(): Promise<void> {
    const response = await fetch(MCP_URL, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: ++this.nextId, method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claudeclaw-zalo", version: "1" } },
      }),
    });
    if (!response.ok) throw new Error("BrowserClaw is unavailable");
    this.sessionId = response.headers.get("mcp-session-id") || "";
    if (!this.sessionId) throw new Error("BrowserClaw did not create a session");
    mcpPayload(await response.text());
  }

  async call(name: string, args: Record<string, unknown>): Promise<string> {
    const response = await fetch(MCP_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json", accept: "application/json, text/event-stream",
        "mcp-session-id": this.sessionId,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++this.nextId, method: "tools/call", params: { name, arguments: args } }),
    });
    if (!response.ok) throw new Error("BrowserClaw tool request failed");
    return resultText(mcpPayload(await response.text()));
  }
}

function evaluationCode(contact: string, maxItems: number): string {
  return `
const target = ${JSON.stringify(contact)};
const maxItems = ${maxItems};
const normalize = (input) => String(input || "").replace(/\\s+/g, " ").trim().toLocaleLowerCase();
const controls = [...document.querySelectorAll("button,[role=button]")];
const continueControl = controls.find((node) => /tiếp tục|sử dụng zalo/i.test(normalize(node.textContent)));
if (continueControl) {
  continueControl.click();
  await new Promise((resolve) => setTimeout(resolve, 600));
}
const panes = [...document.querySelectorAll("*")]
  .filter((element) => element.scrollHeight > element.clientHeight + 20 && element.clientHeight > 150 && element.querySelector(".conv-item"))
  .sort((a, b) => a.clientHeight - b.clientHeight);
const pane = panes[0];
if (!pane) {
  if (/không sử dụng zalo quá lâu/i.test(document.body?.innerText || "")) {
    location.reload();
    return { retry: true };
  }
  return { error: "Zalo conversation list is unavailable" };
}
const maxScroll = Math.max(0, pane.scrollHeight - pane.clientHeight);
const step = Math.max(180, Math.floor(pane.clientHeight * 0.75));
let matched = false;
for (let position = 0, attempt = 0; attempt < 40 && position <= maxScroll; attempt++, position = Math.min(maxScroll, position + step)) {
  pane.scrollTop = position;
  await new Promise((resolve) => setTimeout(resolve, 60));
  const row = [...pane.querySelectorAll(".conv-item")]
    .find((item) => normalize(item.querySelector(".conv-item-title__name")?.textContent) === normalize(target));
  if (row) {
    row.click();
    matched = true;
    break;
  }
  if (position === maxScroll) break;
}
if (!matched) return { error: "Configured Zalo contact is not present in the loaded list" };
await new Promise((resolve) => setTimeout(resolve, 800));
const messages = [...document.querySelectorAll(".chat-message")].slice(-maxItems).map((row) => {
  const wrapper = row.closest(".message-wrapper");
  const textNode = row.querySelector(".text-message__container") || row.querySelector(".message-content-render");
  return {
    direction: wrapper?.classList.contains("message-wrapper--me") ? "out" : "in",
    text: String(textNode?.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 4000),
    timestamp: String(row.querySelector(".card-send-time__sendTime")?.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 500),
  };
}).filter((message) => message.text || message.timestamp);
return { contact: target, messages };
`;
}

const contact = value("--name")?.trim();
const maxItems = Number(value("--max-items") ?? 50);
if (!contact || contact.length > 200 || /[\r\n\0]/.test(contact)) throw new Error("name must be a bounded configured contact");
if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 100) throw new Error("max-items must be between 1 and 100");

const client = new BrowserClawClient();
await client.open();
let page = 0;
try {
  const opened = await client.call("tabs", { action: "new", url: "https://chat.zalo.me/", background: true, hidden: true });
  const pageMatch = opened.match(/opened page\s+(\d+)/i);
  if (!pageMatch) throw new Error("BrowserClaw did not open an owned Zalo page");
  page = Number(pageMatch[1]);
  await Bun.sleep(1_500);
  let raw = pageResult(await client.call("evaluate", { page, code: evaluationCode(contact, maxItems), timeout: 10_000 }));
  if (raw && typeof raw === "object" && !Array.isArray(raw) && (raw as Record<string, unknown>).retry === true) {
    await Bun.sleep(1_500);
    raw = pageResult(await client.call("evaluate", { page, code: evaluationCode(contact, maxItems), timeout: 10_000 }));
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("BrowserClaw returned invalid Zalo data");
  const record = raw as Record<string, unknown>;
  if (typeof record.error === "string") throw new Error(record.error.slice(0, 300));
  console.log(JSON.stringify({
    source: "zalo", pack: "zalo-thread-v1", scope: "rendered-recent", contact,
    messages: record.messages,
  }));
} finally {
  if (page) {
    try { await client.call("tabs", { action: "close", page }); } catch { /* best effort */ }
  }
}
