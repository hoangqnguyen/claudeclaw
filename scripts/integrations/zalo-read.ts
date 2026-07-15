import {
  buildZaloPreviewExpression,
  validateCdpVersionInfo,
  validateCdpWebSocketUrl,
  validateDesktopReadRequest,
  validateZaloPreviewResult,
  validateZaloTargetUrl,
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

const request = validateDesktopReadRequest({
  source: "zalo",
  contacts: values("--contact"),
  maxItems: Number(value("--max-items") ?? 50),
});
const port = Number(value("--port") ?? 9222);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("port must be between 1 and 65535");

const version = await fetch(`http://127.0.0.1:${port}/json/version`).then((response) => {
  if (!response.ok) throw new Error(`Zalo CDP is unavailable on port ${port}`);
  return response.json() as Promise<unknown>;
});
validateCdpVersionInfo(version);

const targetsRaw = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => {
  if (!response.ok) throw new Error(`Zalo CDP is unavailable on port ${port}`);
  return response.json() as Promise<unknown>;
});
if (!Array.isArray(targetsRaw)) throw new Error("Zalo CDP returned an invalid target list");
let webSocketUrl: string | undefined;
for (const raw of targetsRaw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
  const target = raw as Record<string, unknown>;
  if (target.type !== "page" || typeof target.url !== "string" || typeof target.webSocketDebuggerUrl !== "string") continue;
  try {
    validateZaloTargetUrl(target.url);
    webSocketUrl = validateCdpWebSocketUrl(target.webSocketDebuggerUrl, port);
    break;
  } catch {
    continue;
  }
}
if (!webSocketUrl) throw new Error("No approved Zalo CDP target found; start Zalo debugging manually");
const expression = buildZaloPreviewExpression(request.contacts, request.maxItems);

const result = await new Promise<unknown>((resolve, reject) => {
  const socket = new WebSocket(webSocketUrl);
  const timer = setTimeout(() => { socket.close(); reject(new Error("Zalo CDP timed out")); }, 10_000);
  socket.addEventListener("open", () => socket.send(JSON.stringify({
    id: 1,
    method: "Runtime.evaluate",
    params: { expression, returnByValue: true, awaitPromise: false },
  })));
  socket.addEventListener("message", (event) => {
    let message: Record<string, any>;
    try {
      message = JSON.parse(String(event.data));
    } catch {
      clearTimeout(timer);
      socket.close();
      reject(new Error("Zalo CDP returned an invalid response"));
      return;
    }
    if (message.id !== 1) return;
    clearTimeout(timer);
    socket.close();
    if (message.error || message.result?.exceptionDetails) {
      reject(new Error("Zalo CDP evaluation failed"));
      return;
    }
    resolve(message.result?.result?.value ?? {});
  });
  socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("Zalo CDP connection failed")); });
});

if (result && typeof result === "object" && !Array.isArray(result) && typeof (result as Record<string, unknown>).error === "string") {
  throw new Error("Zalo DOM did not match the supported read-only selector pack");
}
const validated = validateZaloPreviewResult(result, request.contacts, request.maxItems);
console.log(JSON.stringify({ source: "zalo", ...validated }));
