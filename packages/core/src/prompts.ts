/**
 * Prompt assembly with overflow guard (M7.2).
 *
 * Assembles a chat prompt from the user query and a ranked list of source
 * chunks.  If the assembled prompt would exceed MAX_PROMPT_TOKENS the
 * lowest-priority chunks are truncated first (reverse-priority truncation).
 *
 * Prompt format:
 *
 *   <|im_start|>system
 *   You are a precise research assistant …
 *   <|im_end|>
 *   <|im_start|>user
 *   <sources>
 *   [1] <path>…</path>\n<text>…</text>
 *   …
 *   </sources>
 *
 *   Question: {query}
 *   <|im_end|>
 *   <|im_start|>assistant
 *   <think></think>
 *
 * The `<think></think>` empty block suppresses the model's chain-of-thought
 * so output begins with the answer immediately (no-think mode).
 */

import { estimateTokens, MAX_PROMPT_TOKENS } from './tokenize.js';
import type { ScoredChunk } from './types.js';

// ---------------------------------------------------------------------------
// System message
// ---------------------------------------------------------------------------

const SYSTEM_MESSAGE = `You are a precise research assistant helping users understand internal documents.
Answer the user's question using ONLY the provided sources.
Cite sources with bracketed numbers like [1] or [2] at the end of each relevant sentence.
If the sources do not contain enough information, say so clearly.
Do not fabricate information that is not in the sources.`.trim();

// ---------------------------------------------------------------------------
// Truncation marker
// ---------------------------------------------------------------------------

const TRUNCATED_MARKER = '...[truncated]';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PromptChunk {
  /** 1-based index matching the citation marker [N] */
  index: number;
  filePath: string;
  text: string;
}

export interface AssembledPrompt {
  /** Full prompt string ready to pass to the model. */
  prompt: string;
  /** Number of chunks included (may be less than input if truncated). */
  includedChunks: number;
  /** Whether any chunk text was truncated due to token overflow. */
  wasTruncated: boolean;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Build the sources block string for a list of prompt chunks.
 */
function buildSourcesBlock(chunks: PromptChunk[]): string {
  const lines = chunks.map(
    ({ index, filePath, text }) =>
      `[${index}] <path>${filePath}</path>\n<text>${text}</text>`,
  );
  return `<sources>\n${lines.join('\n\n')}\n</sources>`;
}

/**
 * Build the full prompt from pre-assembled sources block + query.
 */
function buildFullPrompt(sourcesBlock: string, query: string): string {
  return [
    '<|im_start|>system',
    SYSTEM_MESSAGE,
    '<|im_end|>',
    '<|im_start|>user',
    sourcesBlock,
    '',
    `Question: ${query}`,
    '<|im_end|>',
    '<|im_start|>assistant',
    '<think></think>',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Assemble a prompt from `query` and `chunks`, applying reverse-priority
 * truncation to keep the estimated token count under MAX_PROMPT_TOKENS.
 *
 * Chunks are assumed to arrive in descending priority order (rank 1 = most
 * relevant).  When truncation is needed the last chunk's text is shortened
 * first, then the second-to-last, and so on.
 *
 * @param query     The user's question.
 * @param chunks    Source chunks in descending relevance order (rank 1 first).
 */
export function assemblePrompt(
  query: string,
  chunks: readonly ScoredChunk[],
): AssembledPrompt {
  if (chunks.length === 0) {
    const prompt = buildFullPrompt('<sources>\n</sources>', query);
    return { prompt, includedChunks: 0, wasTruncated: false };
  }

  // Build mutable working copy of chunks (1-based indexing)
  const working: PromptChunk[] = chunks.map((c, i) => ({
    index: i + 1,
    filePath: c.filePath,
    text: c.text,
  }));

  // Calculate overhead tokens (system + user framing + query)
  const framePrompt = buildFullPrompt('<sources>\n</sources>', query);
  const frameTokens = estimateTokens(framePrompt);

  let wasTruncated = false;

  // Iteratively truncate lowest-priority chunks until we fit
  // Work backwards from the last chunk
  let ptr = working.length - 1;

  while (ptr >= 0) {
    const currentPrompt = buildFullPrompt(buildSourcesBlock(working), query);
    const currentTokens = estimateTokens(currentPrompt);

    if (currentTokens <= MAX_PROMPT_TOKENS) break;

    // How many tokens we need to shed
    const excess = currentTokens - MAX_PROMPT_TOKENS;

    // How many characters we need to remove (plus marker length)
    const charsToRemove = excess * 4 + TRUNCATED_MARKER.length;

    const chunk = working[ptr];
    if (chunk === undefined) break;

    if (chunk.text.length <= charsToRemove) {
      // Drop this chunk entirely if it's too short to help
      working.splice(ptr, 1);
      ptr -= 1;
      wasTruncated = true;
    } else {
      // Truncate the end of this chunk's text
      const keepLen = chunk.text.length - charsToRemove;
      working[ptr] = { ...chunk, text: chunk.text.slice(0, keepLen) + TRUNCATED_MARKER };
      wasTruncated = true;
      break; // One truncation should be enough; re-check next iteration
    }
  }

  // Safety net: if we somehow still exceed the limit after all truncations,
  // cap the system overhead framing with an empty sources block
  const finalPrompt = buildFullPrompt(buildSourcesBlock(working), query);
  const finalTokens = estimateTokens(finalPrompt);

  if (finalTokens > MAX_PROMPT_TOKENS && working.length > 0) {
    // Extreme case: query alone is huge. Return minimal prompt.
    const minimalPrompt = buildFullPrompt('<sources>\n</sources>', query);
    return {
      prompt: minimalPrompt,
      includedChunks: 0,
      wasTruncated: true,
    };
  }

  // Ignore the overhead-only calculation; frameTokens is used for reference only.
  void frameTokens;

  return {
    prompt: finalPrompt,
    includedChunks: working.length,
    wasTruncated,
  };
}
