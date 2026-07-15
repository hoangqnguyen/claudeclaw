import type { ReasoningEffort } from "./config";

export interface CodexInvocationOptions {
  sessionId?: string;
  model?: string;
  securityArgs?: string[];
  reasoningEffort?: ReasoningEffort;
  profile?: string;
}

export interface ParsedCodexEvent {
  sessionId?: string;
  text?: string;
  toolLine?: string;
  error?: string;
  activity: boolean;
}

/** Build a Codex exec invocation that reads the full prompt from stdin. */
export function buildCodexArgs(options: CodexInvocationOptions = {}): string[] {
  const args = [
    "codex",
    ...(options.profile?.trim() ? ["-p", options.profile.trim()] : []),
    ...(options.reasoningEffort ? ["-c", `model_reasoning_effort=\"${options.reasoningEffort}\"`] : []),
    "exec",
    "--color", "never",
    "--skip-git-repo-check",
    ...(options.securityArgs ?? []),
  ];

  if (options.sessionId) args.push("resume");
  args.push("--json");
  if (options.model?.trim()) args.push("--model", options.model.trim());
  if (options.sessionId) args.push(options.sessionId);
  args.push("-");
  return args;
}

/** Keep large runtime context off argv and clearly separate it from the task. */
export function buildCodexPrompt(prompt: string, context: string[] = []): string {
  const runtimeContext = context.map((part) => part.trim()).filter(Boolean);
  if (runtimeContext.length === 0) return prompt;

  return [
    "Use the following CodexClaw runtime context while handling the task.",
    "<codexclaw-context>",
    runtimeContext.join("\n\n"),
    "</codexclaw-context>",
    "",
    prompt,
  ].join("\n");
}

function short(value: unknown, max = 80): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function toolStart(item: Record<string, unknown>): string | undefined {
  switch (item.type) {
    case "command_execution":
      return `● Bash(${short(item.command, 100)})`;
    case "mcp_tool_call":
      return `● ${short(item.server)}.${short(item.tool)}(...)`;
    case "web_search":
      return `● WebSearch(${short(item.query)})`;
    case "file_change":
      return "● File change";
    default:
      return undefined;
  }
}

function toolDone(item: Record<string, unknown>): string | undefined {
  if (!["command_execution", "mcp_tool_call", "web_search", "file_change"].includes(String(item.type))) {
    return undefined;
  }
  const status = short(item.status || (item.error ? "error" : "done"));
  const exitCode = typeof item.exit_code === "number" ? ` (exit ${item.exit_code})` : "";
  return `  ↳ ${status || "done"}${exitCode}`;
}

function errorText(event: Record<string, unknown>): string | undefined {
  const error = event.error;
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const message = (error as Record<string, unknown>).message;
    if (typeof message === "string") return message;
  }
  return typeof event.message === "string" ? event.message : undefined;
}

/** Translate one `codex exec --json` event into the daemon's small event model. */
export function parseCodexEvent(line: string): ParsedCodexEvent | null {
  let event: Record<string, unknown>;
  try {
    event = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }

  if (event.type === "thread.started") {
    return {
      sessionId: typeof event.thread_id === "string" ? event.thread_id : undefined,
      activity: true,
    };
  }

  if (event.type === "error" || event.type === "turn.failed") {
    return { error: errorText(event), activity: true };
  }

  if (event.type !== "item.started" && event.type !== "item.completed") {
    return { activity: event.type === "turn.started" || event.type === "turn.completed" };
  }

  const item = event.item;
  if (!item || typeof item !== "object") return { activity: true };
  const record = item as Record<string, unknown>;

  if (event.type === "item.completed" && record.type === "agent_message") {
    return {
      text: typeof record.text === "string" ? record.text : undefined,
      activity: true,
    };
  }

  return {
    toolLine: event.type === "item.started" ? toolStart(record) : toolDone(record),
    activity: true,
  };
}
