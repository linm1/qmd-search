/**
 * Browser LLM generation flow (M7.2 / M7.3).
 *
 * Assembles the prompt, streams tokens from the generation pipeline, and
 * notifies the caller via callbacks.  The generation is deterministic:
 * do_sample is false.
 *
 * This module is client-only.
 */

import { assemblePrompt } from '@qmd-search/core';
import type { ScoredChunk } from '@qmd-search/core';

import { getGenPipeline } from './transformers';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface GenerateOptions {
  query: string;
  chunks: readonly ScoredChunk[];
  /** Called with each incremental token as it streams. */
  onToken: (token: string) => void;
  /** Called once generation is complete with the full answer text. */
  onDone: (fullText: string) => void;
  /** Called if generation fails. */
  onError: (err: Error) => void;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Extract generated text from the pipeline output. */
function extractGeneratedText(output: unknown, promptLength: number): string {
  // Transformers.js text-generation returns an array of objects:
  // [{ generated_text: string }] or [{ generated_text: [{ role, content }] }]
  if (!Array.isArray(output) || output.length === 0) return '';

  const first = (output as Array<Record<string, unknown>>)[0];
  if (first === undefined) return '';

  const generated = first['generated_text'];

  // Chat template mode: array of message objects
  if (Array.isArray(generated)) {
    const msgs = generated as Array<{ role?: string; content?: string }>;
    const assistantMsg = msgs.find((m) => m.role === 'assistant');
    return assistantMsg?.content ?? '';
  }

  // Plain text mode: strip the input prompt prefix
  if (typeof generated === 'string') {
    return generated.slice(promptLength);
  }

  return '';
}

// ---------------------------------------------------------------------------
// Public generate function
// ---------------------------------------------------------------------------

/**
 * Generate an answer for `query` grounded in `chunks`.
 *
 * Streams tokens via `onToken`, then calls `onDone` with the complete text.
 * If generation fails at any point, `onError` is called instead.
 */
export async function generate(opts: GenerateOptions): Promise<void> {
  const { query, chunks, onToken, onDone, onError } = opts;

  try {
    const { prompt, includedChunks } = assemblePrompt(query, chunks);

    if (includedChunks === 0 && chunks.length > 0) {
      // Query alone too large — generate without sources context
    }

    const pipe = await getGenPipeline();

    let accumulated = '';
    let lastLength = 0;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const output = await (pipe as any)(prompt, {
      max_new_tokens: 512,
      do_sample: false,
      temperature: 1.0,
      repetition_penalty: 1.1,
      // Streaming callback — called with partial output after each token
      callback_function: (partialOutput: unknown) => {
        const partial = extractGeneratedText(partialOutput, prompt.length);
        if (partial.length > lastLength) {
          const newToken = partial.slice(lastLength);
          accumulated = partial;
          lastLength = partial.length;
          onToken(newToken);
        }
      },
    });

    // Final extraction in case callback_function was not called (non-streaming fallback)
    const finalText = extractGeneratedText(output, prompt.length);
    const resolvedText = finalText.length > 0 ? finalText : accumulated;

    onDone(resolvedText);
  } catch (err) {
    onError(err instanceof Error ? err : new Error(String(err)));
  }
}
