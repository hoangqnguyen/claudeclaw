export interface DesktopReadRequest {
  source: "outlook" | "zalo" | "whatsapp";
  sinceEpoch?: number;
  storeIds?: string[];
  contacts?: string[];
  chats?: string[];
  maxItems?: number;
}

export interface PolicyBoundDesktopReadRequest extends Required<DesktopReadRequest> {
  /** Set only for CDP-backed readers; the caller cannot override this operator-owned endpoint. */
  port: number | null;
  /** The complete operator-owned list, retained even when the model narrows its request. */
  operatorAllowlist: string[];
}

function cleanList(values: string[] | undefined, label: string, maxLength: number): string[] {
  if (values !== undefined && !Array.isArray(values)) throw new Error(`${label} must be an array`);
  if ((values as unknown[] | undefined)?.some((value) => typeof value !== "string")) throw new Error(`${label} must contain only strings`);
  const cleaned = (values ?? []).map((value) => value.trim()).filter(Boolean);
  if (cleaned.length > 20) throw new Error(`${label} is limited to 20 entries`);
  if (cleaned.some((value) => /[\r\n\0]/.test(value))) throw new Error(`${label} contains control characters`);
  if (cleaned.some((value) => value.length > maxLength)) throw new Error(`${label} contains an overlong entry`);
  return [...new Set(cleaned)];
}

/** Validate the complete allowlisted request surface exposed to desktop adapters. */
export function validateDesktopReadRequest(request: DesktopReadRequest): Required<DesktopReadRequest> {
  if (request.source !== "outlook" && request.source !== "zalo" && request.source !== "whatsapp") throw new Error("Unsupported desktop source");
  const sinceEpoch = request.sinceEpoch ?? 0;
  if (!Number.isFinite(sinceEpoch) || sinceEpoch < 0) throw new Error("sinceEpoch must be a non-negative number");
  const maxItems = request.maxItems ?? 50;
  if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 200) throw new Error("maxItems must be between 1 and 200");
  const storeIds = cleanList(request.storeIds, "storeIds", 4096);
  const contacts = cleanList(request.contacts, "contacts", 200);
  const chats = cleanList(request.chats, "chats", 200);
  if (request.source === "outlook" && storeIds.length === 0) throw new Error("Outlook reads require an explicit store ID allowlist");
  if (request.source === "zalo" && contacts.length === 0) throw new Error("Zalo reads require an explicit contact allowlist");
  if (request.source === "whatsapp" && chats.length === 0) throw new Error("WhatsApp reads require an explicit chat allowlist");
  return { source: request.source, sinceEpoch, storeIds, contacts, chats, maxItems };
}

function policyObject(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("desktopReaders policy is missing or invalid");
  }
  return raw as Record<string, unknown>;
}

function narrowConfiguredList(
  configuredRaw: unknown,
  requested: string[] | undefined,
  label: string,
  maxLength: number,
): { configured: string[]; selected: string[] } {
  const configured = cleanList(configuredRaw as string[] | undefined, `desktopReaders.${label}`, maxLength);
  if (configured.length === 0) throw new Error(`desktopReaders.${label} must contain an operator-owned allowlist`);
  if (requested === undefined) return { configured, selected: configured };
  const narrowed = cleanList(requested, label, maxLength);
  if (narrowed.length === 0) throw new Error(`${label} must contain at least one configured value`);
  const allowed = new Set(configured);
  if (narrowed.some((value) => !allowed.has(value))) {
    throw new Error(`${label} contains a value outside desktopReaders.${label}`);
  }
  return { configured, selected: narrowed };
}

/** Bind a model request to policy loaded from the target project's settings file. */
export function bindDesktopReadPolicy(policyRaw: unknown, request: DesktopReadRequest): PolicyBoundDesktopReadRequest {
  const policy = policyObject(policyRaw);
  if (request.source === "outlook") {
    const storeIds = narrowConfiguredList(policy.outlookStoreIds, request.storeIds, "outlookStoreIds", 4096);
    const validated = validateDesktopReadRequest({ ...request, storeIds: storeIds.selected });
    return { ...validated, port: null, operatorAllowlist: storeIds.configured };
  }
  if (request.source === "zalo") {
    const contacts = narrowConfiguredList(policy.zaloContacts, request.contacts, "zaloContacts", 200);
    const port = policy.zaloPort;
    if (!Number.isInteger(port) || (port as number) < 1 || (port as number) > 65535) {
      throw new Error("desktopReaders.zaloPort must be configured between 1 and 65535");
    }
    const validated = validateDesktopReadRequest({ ...request, contacts: contacts.selected });
    return { ...validated, port: port as number, operatorAllowlist: contacts.configured };
  }
  if (request.source === "whatsapp") {
    const chats = narrowConfiguredList(policy.whatsappChats, request.chats, "whatsappChats", 200);
    const port = policy.whatsappPort;
    if (!Number.isInteger(port) || (port as number) < 1 || (port as number) > 65535) {
      throw new Error("desktopReaders.whatsappPort must be configured between 1 and 65535");
    }
    const validated = validateDesktopReadRequest({ ...request, chats: chats.selected });
    return { ...validated, port: port as number, operatorAllowlist: chats.configured };
  }
  throw new Error("Unsupported desktop source");
}

export function validateCdpWebSocketUrl(raw: string, port: number): string {
  const url = new URL(raw);
  if (url.protocol !== "ws:" || url.hostname !== "127.0.0.1" || Number(url.port) !== port || !url.pathname.startsWith("/devtools/")) {
    throw new Error("CDP target returned a non-loopback websocket URL");
  }
  return url.toString();
}

/** Only attach to the expected Zalo web app or a local Zalo desktop bundle. */
export function validateZaloTargetUrl(raw: string): string {
  const url = new URL(raw);
  const noCredentials = url.username === "" && url.password === "";
  if (
    url.protocol === "https:"
    && url.hostname.toLocaleLowerCase() === "chat.zalo.me"
    && (url.port === "" || url.port === "443")
    && noCredentials
  ) {
    return url.toString();
  }
  if (url.protocol === "file:" && (url.hostname === "" || url.hostname === "localhost") && noCredentials) {
    let path: string;
    try {
      path = decodeURIComponent(url.pathname).toLocaleLowerCase();
    } catch {
      throw new Error("Zalo CDP target returned a malformed file URL");
    }
    if (path.includes("zalo")) return url.toString();
  }
  throw new Error("CDP target is not an approved Zalo origin");
}

export function validateCdpVersionInfo(raw: unknown): { browser: string; protocolVersion: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("CDP version response is invalid");
  const record = raw as Record<string, unknown>;
  const browser = record.Browser;
  const protocolVersion = record["Protocol-Version"];
  if (typeof browser !== "string" || !/^(?:Chrome|Chromium|Electron)\//i.test(browser)) {
    throw new Error("CDP endpoint is not a supported Chromium runtime");
  }
  if (typeof protocolVersion !== "string" || !/^1\.\d+$/.test(protocolVersion)) {
    throw new Error("CDP endpoint returned an unsupported protocol version");
  }
  return { browser, protocolVersion };
}

/** Fixed, versioned DOM profiles. There is deliberately no caller-provided selector or JavaScript. */
export const ZALO_SELECTOR_PACKS = [
  {
    id: "conversation-list-v2",
    row: ".conv-item",
    name: ".conv-item-title__name",
    preview: ".z-conv-message__preview-message",
    timestamp: ".preview-time",
  },
  {
    id: "conversation-list-v1",
    row: ".conv-item",
    name: ".conv-item-title__name",
    preview: ".conv-message",
    timestamp: ".conv-item-title__more",
  },
] as const;

export interface ZaloPreview {
  contact: string;
  preview: string;
  timestamp: string;
}

export interface ZaloPreviewResult {
  pack: (typeof ZALO_SELECTOR_PACKS)[number]["id"];
  previews: ZaloPreview[];
}

/** Revalidate browser-returned data on the host before exposing it to a caller. */
export function validateZaloPreviewResult(raw: unknown, allowedContacts: string[], maxItems: number): ZaloPreviewResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Zalo returned an invalid result");
  if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 200) throw new Error("maxItems must be between 1 and 200");
  const record = raw as Record<string, unknown>;
  if (typeof record.targetUrl !== "string") throw new Error("Zalo did not report the evaluated target URL");
  validateZaloTargetUrl(record.targetUrl);
  const pack = record.pack;
  if (typeof pack !== "string" || !ZALO_SELECTOR_PACKS.some((candidate) => candidate.id === pack)) {
    throw new Error("Zalo returned an unsupported selector pack");
  }
  if (!Array.isArray(record.previews) || record.previews.length > maxItems) {
    throw new Error("Zalo returned too many previews or an invalid preview list");
  }
  const allowed = new Set(allowedContacts);
  const seen = new Set<string>();
  const previews = record.previews.map((entry): ZaloPreview => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("Zalo returned an invalid preview");
    const preview = entry as Record<string, unknown>;
    if (typeof preview.contact !== "string" || !allowed.has(preview.contact) || seen.has(preview.contact)) {
      throw new Error("Zalo returned a contact outside the allowlist or a duplicate contact");
    }
    if (typeof preview.preview !== "string" || preview.preview.length > 500) throw new Error("Zalo returned an invalid preview body");
    if (typeof preview.timestamp !== "string" || preview.timestamp.length > 80) throw new Error("Zalo returned an invalid timestamp");
    seen.add(preview.contact);
    return { contact: preview.contact, preview: preview.preview, timestamp: preview.timestamp };
  });
  return { pack: pack as ZaloPreviewResult["pack"], previews };
}

export function buildZaloPreviewExpression(contacts: string[], maxItems: number): string {
  const allowed = JSON.stringify(contacts);
  const packs = JSON.stringify(ZALO_SELECTOR_PACKS);
  return `(async () => {
    const allowed = ${allowed};
    const packs = ${packs};
    const normalize = value => String(value || "").replace(/\\s+/g, " ").trim().toLocaleLowerCase();
    const wanted = new Map(allowed.map(value => [normalize(value), value]));
    const found = new Map();
    let selectedPack = "";
    const scan = () => {
      for (const pack of packs) {
        const rows = Array.from(document.querySelectorAll(pack.row));
        if (rows.length === 0 || !rows.some(row => row.querySelector(pack.preview))) continue;
        selectedPack ||= pack.id;
        const matches = new Map();
        for (const row of rows) {
          const nameNode = row.querySelector(pack.name);
          const key = normalize(nameNode && nameNode.textContent);
          if (!wanted.has(key)) continue;
          const list = matches.get(key) || [];
          list.push(row);
          matches.set(key, list);
        }
        for (const [key, rowsForContact] of matches) {
          if (rowsForContact.length !== 1) return { error: "duplicate conversation row", contact: wanted.get(key), pack: pack.id, targetUrl: String(location.href) };
          if (found.has(key)) continue;
          const row = rowsForContact[0];
          const preview = String(row.querySelector(pack.preview)?.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 500);
          const timestamp = String(row.querySelector(pack.timestamp)?.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 80);
          found.set(key, { contact: wanted.get(key), preview, timestamp });
        }
        return null;
      }
      return null;
    };
    const scrollCandidates = Array.from(document.querySelectorAll("*"))
      .filter(element => element.scrollHeight > element.clientHeight + 20 && element.clientHeight > 150 && element.querySelector(packs[0].row))
      .sort((a, b) => a.clientHeight - b.clientHeight);
    const scrollContainer = scrollCandidates[0] || null;
    const originalScrollTop = scrollContainer ? scrollContainer.scrollTop : 0;
    const maxScroll = scrollContainer ? Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight) : 0;
    const step = scrollContainer ? Math.max(180, Math.floor(scrollContainer.clientHeight * 0.75)) : 1;
    const positions = [];
    for (let position = 0; position < maxScroll && positions.length < 40; position += step) positions.push(position);
    if (!positions.includes(maxScroll)) positions.push(maxScroll);
    try {
      for (const position of positions) {
        if (scrollContainer) {
          scrollContainer.scrollTop = position;
          await new Promise(resolve => setTimeout(resolve, 60));
        }
        const error = scan();
        if (error) return error;
        if (found.size >= Math.min(wanted.size, ${maxItems})) break;
      }
    } finally {
      if (scrollContainer) {
        scrollContainer.scrollTop = originalScrollTop;
        await new Promise(resolve => setTimeout(resolve, 60));
      }
    }
    if (!selectedPack) return { error: "unsupported Zalo DOM", targetUrl: String(location.href) };
    const previews = Array.from(wanted.keys()).map(key => found.get(key)).filter(Boolean).slice(0, ${maxItems});
    return { pack: selectedPack, previews, targetUrl: String(location.href) };
  })()`;
}
