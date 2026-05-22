/**
 * Rerank sidecar client and deprecated-status penalty.
 *
 * PRD §9.1 Step 4 (deprecated penalty) and Step 5 (rerank).
 */

import type { ScoredChunk } from '@qmd-search/core';

const DEPRECATED_PENALTY = 0.1;

/**
 * Apply a -0.1 score nudge to any chunk whose meta.status is 'deprecated'.
 * Returns new ScoredChunk objects (immutable).
 */
export function applyDeprecatedPenalty(chunks: ScoredChunk[]): ScoredChunk[] {
  return chunks.map((chunk) => {
    if (chunk.meta['status'] !== 'deprecated') return chunk;
    return {
      ...chunk,
      score: chunk.score - DEPRECATED_PENALTY,
    };
  });
}

interface RerankResponse {
  scores: number[];
}

/**
 * Call the rerank sidecar with the top-20 candidates, apply rerankScore to
 * each chunk's scoreBreakdown, and re-sort by rerankScore DESC.
 *
 * @param chunks      - Up to 20 ScoredChunk objects (must have .text)
 * @param query       - The search query string
 * @param extractorUrl - Base URL of the extractor/rerank sidecar
 * @param timeoutMs   - Timeout for the rerank request in milliseconds (default 5000)
 * @returns New array sorted by rerankScore DESC, with rerankScore populated
 */
export async function rerankChunks(
  chunks: (ScoredChunk & { text: string })[],
  query: string,
  extractorUrl: string,
  timeoutMs: number = 5000,
): Promise<ScoredChunk[]> {
  if (chunks.length === 0) return [];

  const candidates = chunks.map((c) => c.text);

  let json: unknown;
  try {
    const res = await fetch(`${extractorUrl}/rerank`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, candidates }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) throw new Error(`/rerank returned ${res.status}`);
    json = await res.json();
  } catch (err) {
    throw new Error(`rerankChunks: sidecar request failed: ${err}`);
  }

  const data = json as RerankResponse;

  if (!Array.isArray(data.scores) || data.scores.length !== chunks.length) {
    throw new Error(
      `Rerank sidecar returned ${data.scores?.length ?? 'missing'} scores for ${chunks.length} candidates`,
    );
  }

  if (!data.scores.every((s: unknown) => typeof s === 'number')) {
    throw new Error('rerankChunks: sidecar returned non-numeric scores');
  }

  // Build new ScoredChunk objects with rerankScore populated (immutable)
  const reranked: ScoredChunk[] = chunks.map((chunk, i) => ({
    ...chunk,
    scoreBreakdown: {
      ...chunk.scoreBreakdown,
      rerankScore: data.scores[i]!,
    },
  }));

  // Sort descending by rerankScore
  return reranked.sort((a, b) => (b.scoreBreakdown.rerankScore ?? 0) - (a.scoreBreakdown.rerankScore ?? 0));
}
