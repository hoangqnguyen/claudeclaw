/**
 * Intelligent model routing based on configurable task modes.
 * Each mode defines a name, model, keywords, and optional phrases.
 */

import type { AgenticMode, ReasoningEffort } from "./config";

interface TaskClassification {
  mode: string;
  model: string;
  confidence: number;
  reasoning: string;
}

const COMPLEXITY_MODES = ["simple", "standard", "complex", "critical"] as const;

function complexityScore(prompt: string): number {
  const text = prompt.toLowerCase();
  let score = text.length > 1800 ? 2 : text.length > 600 ? 1 : 0;
  if (/```|\b(?:multiple files|across the codebase|end[- ]to[- ]end)\b/.test(text)) score++;
  if (/\b(?:architect|migration|concurren|distributed|performance|root cause|refactor|trade-?off)\b/.test(text)) score++;
  if (/\b(?:security|production|data loss|authentication|permission|breaking change)\b/.test(text)) score += 2;
  if (/\b(?:typo|rename|format|one line|quick|simple)\b/.test(text)) score--;
  return Math.max(0, score);
}

function selectComplexityMode(prompt: string, modes: AgenticMode[]): AgenticMode | undefined {
  if (!COMPLEXITY_MODES.every((name) => modes.some((mode) => mode.name === name))) return undefined;
  const score = complexityScore(prompt);
  const name = score === 0 ? "simple" : score <= 2 ? "standard" : score <= 3 ? "complex" : "critical";
  return modes.find((mode) => mode.name === name);
}

/**
 * Classify a prompt against configurable modes.
 * Phrases are checked first (high priority), then keyword scoring.
 */
export function classifyTask(
  prompt: string,
  modes: AgenticMode[],
  defaultMode: string,
): TaskClassification {
  const normalized = prompt.toLowerCase().trim();

  // Phase 1: Check phrases (highest priority)
  for (const mode of modes) {
    if (!mode.phrases) continue;
    for (const phrase of mode.phrases) {
      if (normalized.includes(phrase)) {
        return {
          mode: mode.name,
          model: mode.model,
          confidence: 0.95,
          reasoning: `Matched phrase "${phrase}" → ${mode.name}`,
        };
      }
    }
  }

  // Phase 2: Score keywords per mode
  const scores: { mode: AgenticMode; score: number }[] = modes.map((mode) => {
    let score = 0;
    for (const keyword of mode.keywords) {
      if (normalized.includes(keyword)) score++;
    }
    return { mode, score };
  });

  // Question marks boost modes that have "planning"-style phrases
  const questionMarks = (normalized.match(/\?/g) || []).length;
  if (questionMarks > 0) {
    for (const entry of scores) {
      if (entry.mode.phrases && entry.mode.phrases.length > 0) {
        entry.score += questionMarks * 0.5;
      }
    }
  }

  // Find highest scoring mode
  scores.sort((a, b) => b.score - a.score);
  const top = scores[0];
  const second = scores[1];

  if (top && top.score > 0) {
    if (!second || top.score > second.score) {
      const diff = second ? top.score - second.score : top.score;
      const confidence = Math.min(0.9, 0.6 + diff * 0.1);
      return {
        mode: top.mode.name,
        model: top.mode.model,
        confidence,
        reasoning: `${top.mode.name}: ${top.score}${second ? `, ${second.mode.name}: ${second.score}` : ""}`,
      };
    }

    // Tie — prefer defaultMode among tied candidates, otherwise first in array
    const tied = scores.filter((s) => s.score === top.score);
    const tiedFallback = tied.find((s) => s.mode.name === defaultMode) ?? top;
    return {
      mode: tiedFallback.mode.name,
      model: tiedFallback.mode.model,
      confidence: 0.6,
      reasoning: `Tie between ${tied.map((s) => s.mode.name).join(", ")} (score: ${top.score}), using ${tiedFallback.mode.name}`,
    };
  }

  // Fallback to default mode
  const fallback = modes.find((m) => m.name === defaultMode) ?? modes[0];
  if (!fallback) {
    return { mode: "unknown", model: "", confidence: 0, reasoning: "No modes configured" };
  }

  return {
    mode: fallback.name,
    model: fallback.model,
    confidence: 0.5,
    reasoning: `Ambiguous prompt, defaulting to ${fallback.name}`,
  };
}

/**
 * Select the appropriate model based on task classification.
 */
export function selectModel(
  prompt: string,
  modes: AgenticMode[],
  defaultMode: string,
): { model: string; taskType: string; reasoningEffort: ReasoningEffort; reasoning: string } {
  const complexityMode = selectComplexityMode(prompt, modes);
  if (complexityMode) {
    const score = complexityScore(prompt);
    return { model: complexityMode.model, taskType: complexityMode.name, reasoningEffort: complexityMode.reasoningEffort ?? "medium", reasoning: `complexity score ${score}` };
  }
  const classification = classifyTask(prompt, modes, defaultMode);
  const selected = modes.find((mode) => mode.name === classification.mode);
  return {
    model: classification.model,
    taskType: classification.mode,
    reasoningEffort: selected?.reasoningEffort ?? (complexityScore(prompt) >= 3 ? "high" : "medium"),
    reasoning: classification.reasoning,
  };
}
