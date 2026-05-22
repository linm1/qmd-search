/**
 * BM25 full-text search over chunks_fts (FTS5).
 *
 * FTS5's bm25() function returns negative values where a lower (more negative)
 * score indicates a better match.  We order ASC so the best matches come first
 * and assign rank 0 to the highest-scoring result.
 */

import type { DatabaseHandle } from '../db/repo.js';

export interface SearchHit {
  id: string;
  rank: number;
}

/**
 * Run a BM25 full-text search against `chunks_fts` and return the top-k hits
 * ordered from most to least relevant (rank 0 = best).
 *
 * @param db            - better-sqlite3 database handle (sync)
 * @param query         - FTS5 MATCH expression (e.g. "quarto report")
 * @param filterClause  - SQL WHERE fragment from buildFilterClause (may be empty)
 * @param filterParams  - Positional params for filterClause
 * @param topK          - Maximum number of results to return
 */
export function bm25Search(
  db: DatabaseHandle,
  query: string,
  filterClause: string,
  filterParams: unknown[],
  topK: number,
): SearchHit[] {
  const whereFilter = filterClause.length > 0 ? ` AND ${filterClause}` : '';

  const sql = `
    SELECT c.id, bm25(chunks_fts) AS bm25_score
    FROM chunks_fts
    JOIN chunks c ON chunks_fts.rowid = c.rowid
    WHERE chunks_fts MATCH ?${whereFilter}
    ORDER BY bm25_score
    LIMIT ?
  `;

  const rows = db
    .prepare(sql)
    .all(query, ...filterParams, topK) as Array<{ id: string; bm25_score: number }>;

  return rows.map((row, index) => ({
    id: row.id,
    rank: index,
  }));
}
