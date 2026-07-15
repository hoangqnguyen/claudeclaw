/**
 * Extract a user-facing error detail from a Codex CLI run result.
 *
 * Codex CLI sometimes returns human-readable auth/quota failures in JSON
 * stdout instead of stderr. Prefer stderr when present, otherwise parse the
 * JSON stdout payload and fall back to raw stdout text.
 */
export function extractErrorDetail(result: { stdout: string; stderr: string }): string {
  const stderr = result.stderr?.trim() || "";
  if (stderr) return stderr;

  const stdout = result.stdout?.trim() || "";
  if (!stdout) return "";

  try {
    const parsed = JSON.parse(stdout);
    if (parsed?.is_error && parsed?.result) return String(parsed.result).trim();
    if (parsed?.error?.message) return String(parsed.error.message).trim();
    if (typeof parsed?.error === "string") return parsed.error.trim();
  } catch {}

  return stdout;
}

function cleanRunMetadata(value: string | undefined): string {
  return (value?.trim() || "default")
    .replace(/[\r\n\[\]]+/g, " ")
    .replace(/\s+/g, " ");
}

/** Append runner-owned model metadata without relying on model-generated text. */
export function appendRunMetadata(text: string, model: string | undefined, reasoning: string | undefined): string {
  const body = text.trimEnd() || "(empty response)";
  return `${body}\n\n${runMetadataFooter(model, reasoning)}`;
}

export function runMetadataFooter(model: string | undefined, reasoning: string | undefined): string {
  return `[${cleanRunMetadata(model)} / ${cleanRunMetadata(reasoning)}]`;
}
