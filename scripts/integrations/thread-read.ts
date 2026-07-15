import {
  validateCdpVersionInfo,
  validateCdpWebSocketUrl,
  validateZaloTargetUrl,
} from "../../src/integrations/desktop-read";

type Source = "zalo" | "whatsapp";
type Direction = "in" | "out" | "unknown";

interface BrowserMessage {
  direction: Direction;
  text: string;
  timestamp: string;
}

interface BrowserResult {
  targetUrl: string;
  activeName: string;
  messages: BrowserMessage[];
}

function value(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function validateWhatsAppTargetUrl(raw: string): string {
  const url = new URL(raw);
  if (
    url.protocol !== "https:"
    || url.hostname.toLowerCase() !== "web.whatsapp.com"
    || (url.port !== "" && url.port !== "443")
    || url.username !== ""
    || url.password !== ""
  ) {
    throw new Error("CDP target is not WhatsApp Web");
  }
  return url.toString();
}

function normalize(value: unknown): string {
  return String(value || "").replace(/\s+/g, " ").trim().toLocaleLowerCase();
}

const locateWhatsApp = async (chat: string) => {
  const normalizeName = (input: unknown) => String(input || "").replace(/\s+/g, " ").trim().toLocaleLowerCase();
  const pane = document.querySelector("#pane-side");
  if (!pane) return null;
  const originalScrollTop = pane.scrollTop;
  const maxScroll = Math.max(0, pane.scrollHeight - pane.clientHeight);
  const step = Math.max(180, Math.floor(pane.clientHeight * 0.75));
  const positions: number[] = [];
  for (let position = 0; position < maxScroll && positions.length < 40; position += step) positions.push(position);
  if (!positions.includes(maxScroll)) positions.push(maxScroll);
  for (const position of positions) {
    pane.scrollTop = position;
    await new Promise((resolve) => setTimeout(resolve, 60));
    for (const row of pane.querySelectorAll('#pane-side [role="row"]')) {
      const nameNode = row.querySelector('[data-testid="cell-frame-title"] span[title]');
      if (normalizeName(nameNode?.getAttribute("title")) !== normalizeName(chat)) continue;
      const target = row.querySelector('[data-testid="cell-frame-container"]') || row;
      const rect = target.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, originalScrollTop };
    }
  }
  pane.scrollTop = originalScrollTop;
  return null;
};

const readWhatsApp = (chat: string, maxItems: number): BrowserResult => {
  const activeName = String(document.querySelector('[data-testid="conversation-info-header-chat-title"]')?.textContent || "").trim();
  const rows = Array.from(document.querySelectorAll('#main [data-testid="msg-container"]')).slice(-maxItems);
  const messages = rows.map((row): BrowserMessage => {
    const wrapper = row.closest(".message-in,.message-out");
    let direction: Direction = wrapper?.classList.contains("message-out")
      ? "out"
      : wrapper?.classList.contains("message-in") ? "in" : "unknown";
    if (direction === "unknown") {
      const mainRect = document.querySelector("#main")?.getBoundingClientRect();
      const bubbleRect = (row.querySelector(".selectable-text") || row).getBoundingClientRect();
      if (mainRect && bubbleRect.width > 0) {
        direction = bubbleRect.left + bubbleRect.width / 2 >= mainRect.left + mainRect.width / 2 ? "out" : "in";
      }
    }
    const parts = Array.from(row.querySelectorAll(".selectable-text"))
      .map((node) => String((node as HTMLElement).innerText || "").replace(/\s+/g, " ").trim())
      .filter(Boolean);
    const uniqueParts = parts.filter((part, index) => parts.indexOf(part) === index);
    let text = uniqueParts.join("\n").slice(0, 4000);
    if (!text) {
      const media = row.querySelector("img[alt],video,audio");
      text = String(media?.getAttribute("alt") || (media ? "[media]" : "")).slice(0, 4000);
    }
    const timestamp = String(row.querySelector("[data-pre-plain-text]")?.getAttribute("data-pre-plain-text") || "").slice(0, 500);
    return { direction, text, timestamp };
  }).filter((message) => message.text || message.timestamp);
  return { targetUrl: String(location.href), activeName, messages };
};

const locateZalo = async (contact: string) => {
  const normalizeName = (input: unknown) => String(input || "").replace(/\s+/g, " ").trim().toLocaleLowerCase();
  const candidates = Array.from(document.querySelectorAll("*"))
    .filter((element) => element.scrollHeight > element.clientHeight + 20 && element.clientHeight > 150 && element.querySelector(".conv-item"))
    .sort((a, b) => a.clientHeight - b.clientHeight);
  const pane = candidates[0];
  if (!pane) return null;
  const originalScrollTop = pane.scrollTop;
  const maxScroll = Math.max(0, pane.scrollHeight - pane.clientHeight);
  const step = Math.max(180, Math.floor(pane.clientHeight * 0.75));
  const positions: number[] = [];
  for (let position = 0; position < maxScroll && positions.length < 40; position += step) positions.push(position);
  if (!positions.includes(maxScroll)) positions.push(maxScroll);
  for (const position of positions) {
    pane.scrollTop = position;
    await new Promise((resolve) => setTimeout(resolve, 60));
    for (const row of pane.querySelectorAll(".conv-item")) {
      const name = String(row.querySelector(".conv-item-title__name")?.textContent || "").trim();
      if (normalizeName(name) !== normalizeName(contact)) continue;
      const rect = row.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, originalScrollTop };
    }
  }
  pane.scrollTop = originalScrollTop;
  return null;
};

const readZalo = (contact: string, maxItems: number): BrowserResult => {
  const selected = Array.from(document.querySelectorAll(".conv-item"))
    .find((row) => row.classList.contains("selected") || String(row.className).includes("active"));
  const activeName = String(selected?.querySelector(".conv-item-title__name")?.textContent || "").trim();
  const rows = Array.from(document.querySelectorAll(".chat-message")).slice(-maxItems);
  const messages = rows.map((row): BrowserMessage => {
    const wrapper = row.closest(".message-wrapper");
    const direction: Direction = wrapper?.classList.contains("message-wrapper--me") ? "out" : "in";
    const textNode = row.querySelector(".text-message__container") || row.querySelector(".message-content-render");
    const text = String((textNode as HTMLElement | null)?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 4000);
    const timestamp = String(row.querySelector(".card-send-time__sendTime")?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 500);
    return { direction, text, timestamp };
  }).filter((message) => message.text || message.timestamp);
  return { targetUrl: String(location.href), activeName, messages };
};

class CdpClient {
  private socket: WebSocket;
  private nextId = 0;
  private pending = new Map<number, {
    resolve: (value: Record<string, any>) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();

  constructor(url: string) {
    this.socket = new WebSocket(url);
    this.socket.addEventListener("message", (event) => {
      let message: Record<string, any>;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      const request = this.pending.get(message.id);
      if (!request) return;
      this.pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.error) request.reject(new Error("CDP command failed"));
      else request.resolve(message.result || {});
    });
  }

  async open(): Promise<void> {
    if (this.socket.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP connection timed out")), 5_000);
      this.socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
      this.socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("CDP connection failed")); }, { once: true });
    });
  }

  async send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, any>> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("CDP " + method + " timed out"));
      }, 8_000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression: string, awaitPromise = false): Promise<unknown> {
    const result = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise });
    if (result.exceptionDetails) throw new Error("CDP evaluation failed");
    return result.result?.value;
  }

  close(): void {
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error("CDP connection closed"));
    }
    this.pending.clear();
    this.socket.close();
  }
}

async function readThread(source: Source, name: string, maxItems: number, port: number): Promise<BrowserResult> {
  const version = await fetch("http://127.0.0.1:" + port + "/json/version").then((response) => {
    if (!response.ok) throw new Error(source + " CDP is unavailable on port " + port);
    return response.json() as Promise<unknown>;
  });
  validateCdpVersionInfo(version);

  const targets = await fetch("http://127.0.0.1:" + port + "/json/list").then((response) => {
    if (!response.ok) throw new Error(source + " CDP is unavailable on port " + port);
    return response.json() as Promise<unknown>;
  });
  if (!Array.isArray(targets)) throw new Error("CDP returned an invalid target list");

  let webSocketUrl = "";
  for (const raw of targets) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const target = raw as Record<string, unknown>;
    if (target.type !== "page" || typeof target.url !== "string" || typeof target.webSocketDebuggerUrl !== "string") continue;
    try {
      if (source === "zalo") validateZaloTargetUrl(target.url);
      else validateWhatsAppTargetUrl(target.url);
      webSocketUrl = validateCdpWebSocketUrl(target.webSocketDebuggerUrl, port);
      break;
    } catch {
      continue;
    }
  }
  if (!webSocketUrl) throw new Error("No approved " + source + " CDP target found");

  const client = new CdpClient(webSocketUrl);
  try {
    await client.open();
    const locate = source === "zalo" ? locateZalo : locateWhatsApp;
    const point = await client.evaluate("(" + locate.toString() + ")(" + JSON.stringify(name) + ")", true) as { x?: unknown; y?: unknown } | null;
    if (!point || typeof point.x !== "number" || typeof point.y !== "number") {
      throw new Error("Configured " + source + " conversation is not present in the loaded list");
    }
    await client.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y });
    await client.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1 });
    await client.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1 });
    await Bun.sleep(650);
    const reader = source === "zalo" ? readZalo : readWhatsApp;
    const result = await client.evaluate("(" + reader.toString() + ")(" + JSON.stringify(name) + "," + maxItems + ")") as BrowserResult;
    if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Thread reader returned an invalid result");
    if (source === "zalo") validateZaloTargetUrl(result.targetUrl);
    else validateWhatsAppTargetUrl(result.targetUrl);
    if (normalize(result.activeName) !== normalize(name)) throw new Error("Thread reader did not open the requested allowlisted conversation");
    return result;
  } finally {
    client.close();
  }
}

const source = value("--source") as Source | undefined;
const name = value("--name")?.trim();
const maxItems = Number(value("--max-items") ?? 50);
const port = Number(value("--port"));
if (source !== "zalo" && source !== "whatsapp") throw new Error("source must be zalo or whatsapp");
if (!name || name.length > 200 || /[\r\n\0]/.test(name)) throw new Error("name must be a bounded configured conversation");
if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 100) throw new Error("max-items must be between 1 and 100");
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("port must be between 1 and 65535");

let result: BrowserResult | undefined;
let lastError: unknown;
for (let attempt = 0; attempt < 2; attempt++) {
  try {
    result = await readThread(source, name, maxItems, port);
    break;
  } catch (error) {
    lastError = error;
    if (attempt === 0) await Bun.sleep(150);
  }
}
if (!result) throw lastError;
console.log(JSON.stringify({
  source,
  pack: source + "-thread-v1",
  scope: "rendered-recent",
  ...(source === "zalo" ? { contact: name } : { chat: name }),
  messages: result.messages.slice(-maxItems),
}));
