/**
 * Lightweight token count estimator (M7.2).
 *
 * Uses the standard 4-characters-per-token heuristic, which is accurate
 * enough for a conservative overflow guard.  A real tokenizer is not used
 * here because:
 *   1. It would add 10+ MB to the browser bundle.
 *   2. The guard only needs to be roughly correct — we truncate early.
 *
 * The 3500-token soft ceiling leaves headroom for the model context window
 * (typically 2048–4096 tokens for small quantised models).
 */

/** Characters-per-token ratio used by the heuristic estimator. */
const CHARS_PER_TOKEN = 4;

/** Soft maximum prompt tokens. Truncation begins above this threshold. */
export const MAX_PROMPT_TOKENS = 3500;

/**
 * Estimate the number of tokens in `text` using the 4-char heuristic.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}
