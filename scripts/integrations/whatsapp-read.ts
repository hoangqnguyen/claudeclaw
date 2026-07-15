import {
  validateCdpVersionInfo,
  validateCdpWebSocketUrl,
} from "../../src/integrations/desktop-read";

function values(flag: string): string[] {
  const result: string[] = [];
  for (let i = 0; i < process.argv.length; i++) if (process.argv[i] === flag && process.argv[i + 1]) result.push(process.argv[++i]!);
  return result;
}

function value(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function cleanChats(chats: string[]): string[] {
  const cleaned = chats.map((chat) => chat.trim()).filter(Boolean);
  if (cleaned.length === 0 || cleaned.length > 20 || cleaned.some((chat) => chat.length > 200 || /[\r\n\0]/.test(chat))) {
    throw new Error("WhatsApp chats must be a bounded allowlist");
  }
  return [...new Set(cleaned)];
}

function validateTarget(raw: string): string {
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

const chats = cleanChats(values("--chat"));
const maxItems = Number(value("--max-items") ?? 50);
const port = Number(value("--port") ?? 9223);
if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 200) throw new Error("max-items must be between 1 and 200");
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("port must be between 1 and 65535");

const version = await fetch("http://127.0.0.1:" + port + "/json/version").then((response) => {
  if (!response.ok) throw new Error("WhatsApp CDP is unavailable on port " + port);
  return response.json() as Promise<unknown>;
});
validateCdpVersionInfo(version);

const targets = await fetch("http://127.0.0.1:" + port + "/json/list").then((response) => {
  if (!response.ok) throw new Error("WhatsApp CDP is unavailable on port " + port);
  return response.json() as Promise<unknown>;
});
if (!Array.isArray(targets)) throw new Error("WhatsApp CDP returned an invalid target list");

let webSocketUrl: string | undefined;
for (const raw of targets) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
  const target = raw as Record<string, unknown>;
  if (target.type !== "page" || typeof target.url !== "string" || typeof target.webSocketDebuggerUrl !== "string") continue;
  try {
    validateTarget(target.url);
    webSocketUrl = validateCdpWebSocketUrl(target.webSocketDebuggerUrl, port);
    break;
  } catch {
    continue;
  }
}
if (!webSocketUrl) throw new Error("No approved WhatsApp Web CDP target found; start the dedicated profile first");

const expression = "(() => {"
  + "const allowed=" + JSON.stringify(chats) + ";"
  + "const normalize=v=>String(v||'').replace(/\\\\s+/g,' ').trim().toLocaleLowerCase();"
  + "const wanted=new Map(allowed.map(v=>[normalize(v),v]));"
  + "const pack={id:'chat-list-v1',row:'[role=\"listitem\"]',name:'span[title]',preview:'[data-testid=\"last-msg-container\"] span',timestamp:'[data-testid=\"msg-meta\"] span'};"
  + "const rows=Array.from(document.querySelectorAll(pack.row));"
  + "const matches=new Map();"
  + "for(const row of rows){const key=normalize(row.querySelector(pack.name)?.textContent);if(!wanted.has(key))continue;const list=matches.get(key)||[];list.push(row);matches.set(key,list);}"
  + "for(const [key,list] of matches){if(list.length!==1)return {error:'duplicate chat row',chat:wanted.get(key),targetUrl:String(location.href)};}"
  + "const previews=[];"
  + "for(const [key,chat] of wanted){const row=matches.get(key)?.[0];if(!row)continue;const preview=String(row.querySelector(pack.preview)?.textContent||'').replace(/\\\\s+/g,' ').trim().slice(0,500);const timestamp=String(row.querySelector(pack.timestamp)?.textContent||'').replace(/\\\\s+/g,' ').trim().slice(0,80);previews.push({chat,preview,timestamp});if(previews.length>=" + maxItems + ")break;}"
  + "return {pack:pack.id,previews,targetUrl:String(location.href)};"
  + "})()";

const result = await new Promise<unknown>((resolve, reject) => {
  const socket = new WebSocket(webSocketUrl);
  const timer = setTimeout(() => { socket.close(); reject(new Error("WhatsApp CDP timed out")); }, 10_000);
  socket.addEventListener("open", () => socket.send(JSON.stringify({
    id: 1,
    method: "Runtime.evaluate",
    params: { expression, returnByValue: true, awaitPromise: false },
  })));
  socket.addEventListener("message", (event) => {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(String(event.data)) as Record<string, unknown>;
    } catch {
      clearTimeout(timer);
      socket.close();
      reject(new Error("WhatsApp CDP returned an invalid response"));
      return;
    }
    if (message.id !== 1) return;
    clearTimeout(timer);
    socket.close();
    const runtime = message.result as { result?: { value?: unknown }; exceptionDetails?: unknown } | undefined;
    if (message.error || runtime?.exceptionDetails) {
      reject(new Error("WhatsApp CDP evaluation failed"));
      return;
    }
    resolve(runtime?.result?.value ?? {});
  });
  socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("WhatsApp CDP connection failed")); });
});

if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("WhatsApp returned an invalid result");
const record = result as Record<string, unknown>;
if (typeof record.targetUrl !== "string") throw new Error("WhatsApp did not report the evaluated target URL");
validateTarget(record.targetUrl);
if (record.pack !== "chat-list-v1" || !Array.isArray(record.previews) || record.previews.length > maxItems) {
  throw new Error("WhatsApp returned an unsupported preview result");
}
const allowed = new Set(chats);
const seen = new Set<string>();
const previews = record.previews.map((entry) => {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("WhatsApp returned an invalid preview");
  const preview = entry as Record<string, unknown>;
  if (typeof preview.chat !== "string" || !allowed.has(preview.chat) || seen.has(preview.chat)) throw new Error("WhatsApp returned a chat outside the allowlist");
  if (typeof preview.preview !== "string" || preview.preview.length > 500 || typeof preview.timestamp !== "string" || preview.timestamp.length > 80) {
    throw new Error("WhatsApp returned an invalid preview body");
  }
  seen.add(preview.chat);
  return { chat: preview.chat, preview: preview.preview, timestamp: preview.timestamp };
});
console.log(JSON.stringify({ source: "whatsapp", pack: "chat-list-v1", previews }));
