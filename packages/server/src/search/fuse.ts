/**
 * RRF fusion of BM25 and dense search results with confidence-skip logic.
 *
 * PRD §9.1 - §9.2
 */

import { rrf } from '@qmd-search/core';

import type { SearchHit } from './bm25.js';

export interface FusedResult {
  id: string;
  rrfScore: number;
  bm25Rank?: number;   // undefined if not in BM25 results
  denseRank?: number;  // undefined if not in dense results
}

export interface FuseOutput {
  results: FusedResult[];   // top-20, sorted by rrfScore DESC
  skipRerank: boolean;
}

const TOP_K = 20;

/**
 * Compute skipRerank per PRD §9.1 confidence skip rule.
 *
 * Let bm25Top3 = first 3 ids from BM25 list
 * Let denseTop3 = first 3 ids from dense list
 * overlap = |bm25Top3 ∩ denseTop3|
 * skipRerank = (overlap == 3) || (overlap == 2 && bm25Top3[0] === denseTop3[0])
 */
function computeSkipRerank(bm25Ids: string[], denseIds: string[]): boolean {
  const bm25Top3 = bm25Ids.slice(0, 3);
  const denseTop3 = denseIds.slice(0, 3);
  const denseSet = new Set(denseTop3);

  const overlap = bm25Top3.filter((id) => denseSet.has(id)).length;

  if (overlap === 3) return true;
  if (overlap === 2 && bm25Top3[0] === denseTop3[0]) return true;
  return false;
}

/**
 * Fuse BM25 and dense results using Reciprocal Rank Fusion and apply the
 * PRD §9.1 confidence skip heuristic.
 *
 * @param bm25Hits  - Ordered hits from bm25Search() (rank 0 = best)
 * @param denseHits - Ordered hits from denseSearch() (rank 0 = best)
 * @returns FuseOutput with top-20 fused results and skipRerank flag
 */
export function fuse(bm25Hits: SearchHit[], denseHits: SearchHit[]): FuseOutput {
  // 1. Extract ordered id lists (hits are already rank-ordered, rank 0 = best)
  const bm25Ids = bm25Hits.map((h) => h.id);
  const denseIds = denseHits.map((h) => h.id);

  // 2. Fuse with RRF
  const scores = rrf([bm25Ids, denseIds]);

  // 3. Confidence skip
  const skipRerank = computeSkipRerank(bm25Ids, denseIds);

  // 4. Build rank lookup maps for O(1) access
  const bm25RankMap = new Map<string, number>(bm25Hits.map((h) => [h.id, h.rank]));
  const denseRankMap = new Map<string, number>(denseHits.map((h) => [h.id, h.rank]));

  // 5. Build FusedResult array preserving rank bookkeeping
  const results: FusedResult[] = Array.from(scores.entries()).map(([id, rrfScore]) => ({
    id,
    rrfScore,
    bm25Rank: bm25RankMap.get(id),
    denseRank: denseRankMap.get(id),
  }));

  // 6. Sort descending by rrfScore, take top-20
  results.sort((a, b) => b.rrfScore - a.rrfScore);
  const top = results.slice(0, TOP_K);

  return { results: top, skipRerank };
}
