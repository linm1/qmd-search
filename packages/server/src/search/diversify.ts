/**
 * Adaptive file-diversity cap — PRD §9.1 Step 8.
 *
 * Allows single-document domination only when the score gap justifies it.
 */

import type { ScoredChunk } from '@qmd-search/core';

const SINGLE_DOC_GAP_THRESHOLD = 0.10;
const PER_FILE_CAP = 2;
const SCORE_GAP_EXCEPTION = 0.05;

/**
 * Return the best score among chunks whose filePath differs from `excludePath`.
 * Returns -Infinity if no such chunk exists.
 */
function bestScoreFromDifferentFile(chunks: ScoredChunk[], excludePath: string): number {
  for (const chunk of chunks) {
    if (chunk.filePath !== excludePath) return chunk.score;
  }
  return -Infinity;
}

/**
 * Determine whether the single-document domination rule applies.
 *
 * Condition: top 3 candidates all share the same filePath AND
 * (score[2] - bestScoreFromDifferentFile) > 0.10
 */
function isSingleDocDomination(sorted: ScoredChunk[]): boolean {
  if (sorted.length < 3) return false;

  const topFile = sorted[0]!.filePath;
  if (sorted[1]!.filePath !== topFile || sorted[2]!.filePath !== topFile) return false;

  const thirdScore = sorted[2]!.score;
  const bestOther = bestScoreFromDifferentFile(sorted, topFile);
  return thirdScore - bestOther > SINGLE_DOC_GAP_THRESHOLD;
}

/**
 * Apply the adaptive file-diversity cap and return the top-K chunks.
 *
 * Single-doc domination: if candidates[0..2] share the same file and the
 * score gap to the best chunk from a different file exceeds 0.10, allow all
 * top-K from that file.
 *
 * Otherwise: walk candidates top-down. Allow a chunk from file F if:
 *   - count(F) < 2, OR
 *   - count(F) == 2 AND score_gap_to_next_best_different_file < 0.05
 *
 * @param chunks - ScoredChunk array (expected to be sorted desc by score already)
 * @param topK   - Maximum number of results to return
 * @returns New array of up to topK diversified results
 */
export function diversify(chunks: ScoredChunk[], topK: number): ScoredChunk[] {
  if (chunks.length === 0) return [];

  // Sort descending by score (defensive; caller should already have sorted)
  const sorted = [...chunks].sort((a, b) => b.score - a.score);

  // Single-doc domination: allow all from same file
  if (isSingleDocDomination(sorted)) {
    return sorted.slice(0, topK);
  }

  // Normal adaptive cap
  const fileCounts = new Map<string, number>();
  const result: ScoredChunk[] = [];

  for (let i = 0; i < sorted.length && result.length < topK; i++) {
    const chunk = sorted[i]!;
    const count = fileCounts.get(chunk.filePath) ?? 0;

    if (count < PER_FILE_CAP) {
      // Under cap: always allow
      fileCounts.set(chunk.filePath, count + 1);
      result.push(chunk);
      continue;
    }

    if (count === PER_FILE_CAP) {
      // At cap: allow only if score gap to the next-best chunk from a different
      // file is small (< 0.05), meaning this chunk is not crowding out diversity.
      const bestOther = bestScoreFromDifferentFile(sorted.slice(i + 1), chunk.filePath);
      const gap = chunk.score - bestOther;
      if (gap < SCORE_GAP_EXCEPTION) {
        fileCounts.set(chunk.filePath, count + 1);
        result.push(chunk);
      }
      // Gap too large: skip this chunk, continue looking at others
    }
    // count > PER_FILE_CAP: never allow beyond the cap exception
  }

  return result;
}
