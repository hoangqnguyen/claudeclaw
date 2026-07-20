import { describe, expect, test } from "bun:test";
import { markdownToTelegramHtml } from "../commands/telegram";

describe("Telegram Markdown rendering", () => {
  test("renders CommonMark and Telegram MarkdownV2 bold", () => {
    expect(markdownToTelegramHtml("**CommonMark** / *MarkdownV2* / __bold__"))
      .toBe("<b>CommonMark</b> / <b>MarkdownV2</b> / <b>bold</b>");
  });

  test("renders the compact PHIDR report format", () => {
    const input = "*BÁO CÁO PHIDR — 20/07*\n\n*Hệ thống*\n• Users: 3.020\n\n*Kết luận:* Hệ thống ổn.";
    expect(markdownToTelegramHtml(input)).toBe(
      "<b>BÁO CÁO PHIDR — 20/07</b>\n\n<b>Hệ thống</b>\n• Users: 3.020\n\n<b>Kết luận:</b> Hệ thống ổn.",
    );
  });

  test("removes MarkdownV2 escape backslashes without creating markup", () => {
    const input = "Snapshot: 17:12 \\- 16/07/2026\n*3\\.003*\n@phidr\\_app \\(30 ngày\\)\n\\*literal\\*";
    expect(markdownToTelegramHtml(input)).toBe(
      "Snapshot: 17:12 - 16/07/2026\n<b>3.003</b>\n@phidr_app (30 ngày)\n*literal*",
    );
  });

  test("renders bullets and keeps code literal", () => {
    expect(markdownToTelegramHtml("- item\n`*not bold*`\n```txt\n<a>\n```"))
      .toBe("• item\n<code>*not bold*</code>\n<pre><code>&lt;a&gt;\n</code></pre>");
  });
});
