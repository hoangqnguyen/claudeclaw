import { describe, test, expect } from "bun:test";
import { appendRunMetadata, extractErrorDetail } from "../messaging";

describe("extractErrorDetail", () => {
  test("prefers stderr over stdout", () => {
    expect(extractErrorDetail({ stdout: "some output", stderr: "auth error" })).toBe("auth error");
  });

  test("parses JSON stdout error when stderr is empty", () => {
    const stdout = JSON.stringify({ is_error: true, result: "Rate limit exceeded" });
    expect(extractErrorDetail({ stdout, stderr: "" })).toBe("Rate limit exceeded");
  });

  test("falls back to raw stdout when not JSON and no stderr", () => {
    expect(extractErrorDetail({ stdout: "plain error text", stderr: "" })).toBe("plain error text");
  });
});

describe("appendRunMetadata", () => {
  test("appends deterministic runner metadata", () => {
    expect(appendRunMetadata("hello\n", "gpt-5.5", "medium")).toBe("hello\n\n[gpt-5.5 / medium]");
  });

  test("sanitizes values and handles an empty response", () => {
    expect(appendRunMetadata("", "gpt[bad]\nname", undefined)).toBe("(empty response)\n\n[gpt bad name / default]");
  });
});
