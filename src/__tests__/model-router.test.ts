import { describe, expect, it } from "bun:test";
import { selectModel } from "../model-router";
import type { AgenticMode } from "../config";

const modes: AgenticMode[] = [
  { name: "simple", model: "luna", reasoningEffort: "low", keywords: [] },
  { name: "standard", model: "terra", reasoningEffort: "medium", keywords: [] },
  { name: "complex", model: "sol", reasoningEffort: "high", keywords: [] },
  { name: "critical", model: "sol", reasoningEffort: "xhigh", keywords: [] },
];

describe("complexity routing", () => {
  it("uses a light model for small tasks", () => {
    expect(selectModel("Fix this typo", modes, "standard")).toMatchObject({ model: "luna", reasoningEffort: "low" });
  });

  it("uses stronger reasoning for risky multi-system work", () => {
    const prompt = "Architect an end-to-end distributed migration across the codebase with production security, authentication, permissions, performance trade-offs, and no data loss.";
    expect(selectModel(prompt, modes, "standard")).toMatchObject({ model: "sol", reasoningEffort: "xhigh" });
  });
});
