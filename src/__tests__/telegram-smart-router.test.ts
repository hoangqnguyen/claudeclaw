import { describe, expect, it } from "bun:test";
import {
  buildSmartQueuePrompt,
  deterministicSmartQueueDecision,
  parseSmartQueueDecision,
  TelegramBranchSequencer,
  type PendingTelegramWork,
} from "../telegram-smart-router";

const pending: PendingTelegramWork[] = [
  { messageId: 101, text: "Audit the current jobs and report errors." },
  { messageId: 102, text: "Fix the Telegram markdown table." },
];

describe("Telegram smart queue routing", () => {
  it("queues an explicit reply behind the referenced message", () => {
    expect(deterministicSmartQueueDecision("please continue", pending, 101)).toEqual({
      kind: "queue",
      messageId: 101,
    });
  });

  it("queues short English and Vietnamese continuations behind the newest message", () => {
    expect(deterministicSmartQueueDecision("fix it please", pending)).toEqual({
      kind: "queue",
      messageId: 102,
    });
    expect(deterministicSmartQueueDecision("vậy sửa đi", pending)).toEqual({
      kind: "queue",
      messageId: 102,
    });
  });

  it("leaves a self-contained new topic for semantic classification", () => {
    expect(deterministicSmartQueueDecision("Review the markdown formatting", pending)).toBeNull();
  });

  it("parallelizes clearly unrelated systems without a model call", () => {
    expect(deterministicSmartQueueDecision("Check tomorrow's Outlook calendar", pending)).toEqual({
      kind: "parallel",
    });
    expect(deterministicSmartQueueDecision("Unrelated: what is the weather tomorrow?", pending)).toEqual({
      kind: "parallel",
    });
  });

  it("parses independent and targeted dependency decisions", () => {
    expect(parseSmartQueueDecision("INDEPENDENT", pending)).toEqual({ kind: "parallel" });
    expect(parseSmartQueueDecision("DEPENDENT:101", pending)).toEqual({
      kind: "queue",
      messageId: 101,
    });
  });

  it("rejects a classifier dependency on an unknown message", () => {
    expect(parseSmartQueueDecision("DEPENDENT:999", pending)).toBeNull();
  });

  it("includes every candidate ID in the classifier prompt", () => {
    const prompt = buildSmartQueuePrompt("<new-message>", pending);
    expect(prompt).toContain("[message_id=101]");
    expect(prompt).toContain("[message_id=102]");
    expect(prompt).toContain("<new-message>");
  });

  it("serializes dependent work on one branch and allows other branches immediately", async () => {
    const sequencer = new TelegramBranchSequencer();
    const first = sequencer.acquire("shared");
    await first.wait;

    const second = sequencer.acquire("shared");
    const independent = sequencer.acquire("independent");
    await independent.wait;

    let secondStarted = false;
    void second.wait.then(() => {
      secondStarted = true;
    });
    await Bun.sleep(0);
    expect(secondStarted).toBeFalse();

    first.release();
    await second.wait;
    expect(secondStarted).toBeTrue();

    second.release();
    independent.release();
  });
});
