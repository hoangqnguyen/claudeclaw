import { describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bindDesktopReadPolicy,
  buildZaloPreviewExpression,
  validateCdpVersionInfo,
  validateCdpWebSocketUrl,
  validateDesktopReadRequest,
  validateZaloPreviewResult,
  validateZaloTargetUrl,
} from "../integrations/desktop-read";

describe("desktop read adapter policy", () => {
  it("requires explicit desktop chat allowlists", () => {
    expect(() => validateDesktopReadRequest({ source: "zalo" })).toThrow();
    expect(() => validateDesktopReadRequest({ source: "whatsapp" })).toThrow();
  });

  it("requires an explicit Outlook store allowlist", () => {
    expect(() => validateDesktopReadRequest({ source: "outlook" })).toThrow();
  });

  it("normalizes and deduplicates allowlists", () => {
    const request = validateDesktopReadRequest({ source: "zalo", contacts: [" Work ", "Work"], maxItems: 10 });
    expect(request.contacts).toEqual(["Work"]);
  });

  it("rejects control characters and excessive output", () => {
    expect(() => validateDesktopReadRequest({ source: "outlook", storeIds: ["bad\nstore"] })).toThrow();
    expect(() => validateDesktopReadRequest({ source: "outlook", storeIds: ["store-id"], maxItems: 201 })).toThrow();
    expect(() => validateDesktopReadRequest({ source: "outlook", storeIds: [42] as unknown as string[] })).toThrow();
  });

  it("uses operator policy by default and only permits exact subsets", () => {
    const policy = {
      outlookStoreIds: ["store-a", "store-b"],
      zaloContacts: ["Work", "Family"],
      zaloPort: 9333,
      whatsappChats: ["Project"],
      whatsappPort: 9223,
    };
    expect(bindDesktopReadPolicy(policy, { source: "outlook" }).storeIds).toEqual(["store-a", "store-b"]);
    expect(bindDesktopReadPolicy(policy, { source: "outlook", storeIds: ["store-b"] })).toMatchObject({
      storeIds: ["store-b"],
      operatorAllowlist: ["store-a", "store-b"],
    });
    expect(bindDesktopReadPolicy(policy, { source: "zalo", contacts: ["Work"] })).toMatchObject({
      contacts: ["Work"],
      port: 9333,
    });
    expect(bindDesktopReadPolicy(policy, { source: "whatsapp" })).toMatchObject({
      chats: ["Project"],
      port: 9223,
    });
    expect(() => bindDesktopReadPolicy(policy, { source: "outlook", storeIds: ["store-c"] })).toThrow("outside");
    expect(() => bindDesktopReadPolicy(policy, { source: "zalo", contacts: ["work"] })).toThrow("outside");
  });

  it("fails closed when reader policy is missing or incomplete", () => {
    expect(() => bindDesktopReadPolicy(undefined, { source: "outlook" })).toThrow("policy");
    expect(() => bindDesktopReadPolicy({}, { source: "outlook" })).toThrow("outlookStoreIds");
    expect(() => bindDesktopReadPolicy({ zaloContacts: ["Work"] }, { source: "zalo" })).toThrow("zaloPort");
  });

  it("rejects remote CDP websocket targets", () => {
    expect(validateCdpWebSocketUrl("ws://127.0.0.1:9222/devtools/page/abc", 9222)).toContain("127.0.0.1");
    expect(() => validateCdpWebSocketUrl("ws://example.com:9222/devtools/page/abc", 9222)).toThrow();
    expect(() => validateCdpWebSocketUrl("ws://127.0.0.1:9223/devtools/page/abc", 9222)).toThrow();
  });

  it("accepts only approved Zalo target origins and Chromium CDP versions", () => {
    expect(validateZaloTargetUrl("https://chat.zalo.me/")).toContain("chat.zalo.me");
    expect(validateZaloTargetUrl("file:///C:/Users/test/Zalo/resources/app.asar/index.html")).toContain("file:");
    expect(() => validateZaloTargetUrl("https://chat.zalo.me.example.com/")).toThrow();
    expect(() => validateZaloTargetUrl("file:///C:/Users/test/other-app/index.html")).toThrow();
    expect(validateCdpVersionInfo({ Browser: "Electron/31.0", "Protocol-Version": "1.3" }).browser).toBe("Electron/31.0");
    expect(() => validateCdpVersionInfo({ Browser: "Firefox/140", "Protocol-Version": "1.3" })).toThrow();
  });

  it("revalidates Zalo results against the exact contact and output bounds", () => {
    const result = validateZaloPreviewResult({
      targetUrl: "https://chat.zalo.me/",
      pack: "conversation-list-v1",
      previews: [{ contact: "Work", preview: "hello", timestamp: "09:30" }],
    }, ["Work"], 2);
    expect(result.previews[0]?.contact).toBe("Work");
    expect(() => validateZaloPreviewResult({
      targetUrl: "https://chat.zalo.me/",
      pack: "conversation-list-v1",
      previews: [{ contact: "Unknown", preview: "hello", timestamp: "09:30" }],
    }, ["Work"], 2)).toThrow();
    expect(() => validateZaloPreviewResult({ targetUrl: "https://chat.zalo.me/", pack: "caller-pack", previews: [] }, ["Work"], 2)).toThrow();
    expect(() => validateZaloPreviewResult({ targetUrl: "https://example.com/", pack: "conversation-list-v1", previews: [] }, ["Work"], 2)).toThrow();
  });

  it("uses fixed row-contained selectors without whole-page text", () => {
    const contact = "A '; throw new Error('x') //";
    const expression = buildZaloPreviewExpression([contact], 2);
    expect(expression).toContain(".conv-item-title__name");
    expect(expression).toContain(".z-conv-message__preview-message");
    expect(expression).toContain("scrollContainer.scrollTop = originalScrollTop");
    expect(expression).toContain("setTimeout(resolve, 60)");
    expect(expression).not.toContain("document.body");
    expect(expression).toContain(JSON.stringify(contact));
  });

  it("uses current WhatsApp row selectors and restores the virtualized list", async () => {
    const script = await Bun.file(join(import.meta.dir, "..", "..", "scripts", "integrations", "whatsapp-read.ts")).text();
    expect(script).toContain('#pane-side [role="row"]');
    expect(script).toContain('data-testid="cell-frame-secondary"');
    expect(script).toContain("container.scrollTop = originalScrollTop");
    expect(script).toContain("awaitPromise: true");
    expect(script).not.toContain("document.body");
  });

  it("keeps deep chat reads fixed, bounded, and read-only", async () => {
    const script = await Bun.file(join(import.meta.dir, "..", "..", "scripts", "integrations", "thread-read.ts")).text();
    expect(script).toContain(".chat-message");
    expect(script).toContain('[data-testid="msg-container"]');
    expect(script).toContain('"Input.dispatchMouseEvent"');
    expect(script).toContain('scope: "rendered-recent"');
    expect(script).toContain("maxItems > 100");
    expect(script).not.toContain("document.body");
  });

  it("uses a fixed BrowserClaw adapter for virtualized Zalo threads", async () => {
    const script = await Bun.file(join(import.meta.dir, "..", "..", "scripts", "integrations", "browserclaw-zalo-read.ts")).text();
    expect(script).toContain('const MCP_URL = "http://127.0.0.1:9010/mcp"');
    expect(script).toContain(".conv-item-title__name");
    expect(script).toContain(".chat-message");
    expect(script).toContain("không sử dụng zalo quá lâu");
    expect(script).toContain('action: "close"');
    expect(script).not.toContain("--selector");
  });

  it("exposes only policy-bound reads and keeps discovery operator-only", async () => {
    const server = join(import.meta.dir, "..", "..", "scripts", "integrations", "readers-mcp.ts");
    const project = await mkdtemp(join(tmpdir(), "claudeclaw-readers-"));
    try {
      const configDir = join(project, ".claude", "claudeclaw");
      await mkdir(configDir, { recursive: true });
      await Bun.write(join(configDir, "settings.json"), JSON.stringify({
        desktopReaders: { outlookStoreIds: ["store-a"], zaloContacts: ["Work"], zaloPort: 9222 },
      }));
      const child = Bun.spawn([process.execPath, "run", server], { cwd: project, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
      const payload = [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "outlook_read", arguments: { storeIds: ["store-b"] } } },
        { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "zalo_previews", arguments: { contacts: ["Work"], port: 9223 } } },
        { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "outlook_list_stores", arguments: {} } },
      ].map((message) => JSON.stringify(message)).join("\n") + "\n";
      child.stdin.write(payload);
      child.stdin.end();
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      expect(exitCode, stderr).toBe(0);
      const responses = stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line));
      expect(responses).toHaveLength(5);
      expect(responses[0].result.protocolVersion).toBe("2025-06-18");
      expect(responses[1].result.tools.map((tool: { name: string }) => tool.name)).toEqual([
        "outlook_read", "zalo_previews", "zalo_messages", "whatsapp_previews", "whatsapp_messages", "legacy_history_search",
      ]);
      expect(responses[1].result.tools.every((tool: { annotations: { readOnlyHint: boolean } }) => tool.annotations.readOnlyHint)).toBe(true);
      expect(responses.slice(2).every((response) => response.result.isError)).toBe(true);
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it("keeps Outlook fail-closed and globally orders results", async () => {
    const script = await Bun.file(join(import.meta.dir, "..", "..", "scripts", "integrations", "outlook-read.ps1")).text();
    expect(script).toContain("configured Outlook StoreIDs were not found");
    expect(script).toContain("foreach ($entry in $decodedStoreIds)");
    expect(script).toContain("foreach ($entry in $decodedConfiguredStoreIds)");
    expect(script).toContain("$ConfiguredStoreIds | Where-Object");
    expect(script).toContain("Sort-Object receivedEpoch -Descending | Select-Object -First $MaxItems");
  });
});
