import { describe, expect, it } from "bun:test";
import { buildCodexArgs, buildCodexPrompt, parseCodexEvent } from "../codex-cli";

describe("Codex CLI adapter", () => {
  it("reads new-session prompts from stdin instead of argv", () => {
    const args = buildCodexArgs({ model: "gpt-5.4", securityArgs: ["--sandbox", "workspace-write"] });
    expect(args).toEqual([
      "codex", "exec", "--color", "never", "--skip-git-repo-check",
      "--sandbox", "workspace-write", "--json", "--model", "gpt-5.4", "-",
    ]);
  });

  it("uses the native resume subcommand", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(buildCodexArgs({ sessionId: id })).toEqual([
      "codex", "exec", "--color", "never", "--skip-git-repo-check",
      "resume", "--json", id, "-",
    ]);
  });

  it("sets reasoning effort as a global Codex override", () => {
    expect(buildCodexArgs({ model: "gpt-5.6-sol", reasoningEffort: "high" })).toEqual([
      "codex", "-c", 'model_reasoning_effort="high"', "exec",
      "--color", "never", "--skip-git-repo-check", "--json", "--model", "gpt-5.6-sol", "-",
    ]);
  });

  it("sets an allowlisted job profile before the exec subcommand", () => {
    expect(buildCodexArgs({ profile: "neuvis-read" }).slice(0, 4)).toEqual(["codex", "-p", "neuvis-read", "exec"]);
  });

  it("keeps runtime context in stdin", () => {
    const prompt = buildCodexPrompt("hello", ["policy"]);
    expect(prompt).toContain("<codexclaw-context>\npolicy\n</codexclaw-context>");
    expect(prompt.endsWith("hello")).toBe(true);
  });

  it("parses thread and final-message events", () => {
    expect(parseCodexEvent('{"type":"thread.started","thread_id":"abc"}')?.sessionId).toBe("abc");
    expect(parseCodexEvent('{"type":"item.completed","item":{"type":"agent_message","text":"done"}}')?.text).toBe("done");
  });
});
