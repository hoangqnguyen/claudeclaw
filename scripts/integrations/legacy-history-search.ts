import { existsSync } from "node:fs";
import { relative, resolve } from "node:path";

function value(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const rawRoot = value("--root");
const query = value("--query")?.trim();
const maxItems = Number(value("--max-items") ?? 20);
if (!rawRoot) throw new Error("legacy history root is required");
if (!query || query.length < 2 || query.length > 160 || /[\r\n\0]/.test(query)) throw new Error("query must be 2 to 160 printable characters");
if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 50) throw new Error("max-items must be between 1 and 50");

const root = resolve(rawRoot);
if (!existsSync(root)) throw new Error("legacy history archive is unavailable");
const child = Bun.spawn([
  "rg",
  "--no-messages",
  "--ignore-case",
  "--fixed-strings",
  "--line-number",
  "--max-count", "2",
  "--max-columns", "500",
  "--max-columns-preview",
  "--glob", "*.jsonl",
  "--glob", "*.json",
  "--glob", "*.md",
  "--glob", "*.txt",
  "--",
  query,
  root,
], { stdout: "pipe", stderr: "pipe" });
const [stdout, stderr, exitCode] = await Promise.all([
  new Response(child.stdout).text(),
  new Response(child.stderr).text(),
  child.exited,
]);
if (exitCode !== 0 && exitCode !== 1) throw new Error(stderr.replace(/[\r\n]+/g, " ").trim().slice(0, 300) || "legacy history search failed");

const matches: Array<{ path: string; line: number; text: string }> = [];
for (const line of stdout.split(/\r?\n/)) {
  if (matches.length >= maxItems || !line) continue;
  const match = /^(.*):(\d+):(.*)$/.exec(line);
  if (!match) continue;
  const file = resolve(match[1]!);
  const path = relative(root, file);
  if (!path || path.startsWith("..") || path.includes(":")) continue;
  const text = match[3]!.replace(/\s+/g, " ").trim().slice(0, 500);
  if (!text) continue;
  matches.push({ path, line: Number(match[2]), text });
}
console.log(JSON.stringify({ source: "legacy-history", matches }));
