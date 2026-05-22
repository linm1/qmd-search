/**
 * Dense (vector) search over chunks_vec using sqlite-vec v0.1.x KNN syntax.
 *
 * sqlite-vec v0.1.x uses the virtual-table MATCH syntax for KNN scans:
 *   WHERE embedding match ? AND k = N
 *
 * Arbitrary JOINs with additional WHERE conditions are not supported inside
 * the KNN scan itself, so we:
 *   1. Run a KNN subquery on chunks_vec to get the top candidates.
 *   2. JOIN to chunks c on rowid.
 *   3. Apply any filter conditions on c columns as a post-filter.
 *   4. Re-order by distance and limit to topK.
 *
 * Because filtering is applied after the KNN scan, the final result set may
 * contain fewer than topK rows when filters are restrictive.  This is the
 * accepted trade-off for sqlite-vec compatibility.
 */

import type { DatabaseHandle } from '../db/repo.js';
import type { SearchHit } from './bm25.js';

/**
 * Serialise a JS number[] as a Float32Array buffer, which is the format
 * expected by sqlite-vec for embedding parameters.
 */
function serializeVector(vector: number[]): Buffer {
  return Buffer.from(new Float32Array(vector).buffer);
}

/**
 * Run a dense KNN search against `chunks_vec` and return the top-k hits
 * ordered from most to least similar (rank 0 = best / lowest cosine distance).
 *
 * @param db            - better-sqlite3 database handle (sync)
 * @param queryVector   - Embedding vector (must be 1024 dimensions)
 * @param filterClause  - SQL WHERE fragment from buildFilterClause (may be empty)
 * @param filterParams  - Positional params for filterClause
 * @param topK          - Maximum number of results to return
 */
export function denseSearch(
  db: DatabaseHandle,
  queryVector: number[],
  filterClause: string,
  filterParams: unknown[],
  topK: number,
): SearchHit[] {
  if (queryVector.length !== 1024) {
    throw new Error(`denseSearch: expected 1024-dim vector, got ${queryVector.length}`);
  }

  const embeddingBuf = serializeVector(queryVector);

  // Over-fetch from the KNN scan (topK * 4, min 80) so that post-filtering
  // still returns topK results in the common case.
  const knnFetch = Math.max(topK * 4, 80);

  const outerWhere = filterClause.length > 0 ? `WHERE ${filterClause}` : '';

  // sqlite-vec v0.1.x KNN syntax: WHERE embedding match ? AND k = N
  const sql = `
    SELECT c.id, knn.distance
    FROM (
      SELECT rowid, distance
      FROM chunks_vec
      WHERE embedding match ?
      AND k = ?
    ) AS knn
    JOIN chunks c ON c.rowid = knn.rowid
    ${outerWhere}
    ORDER BY knn.distance
    LIMIT ?
  `;

  const rows = db
    .prepare(sql)
    .all(embeddingBuf, knnFetch, ...filterParams, topK) as Array<{
    id: string;
    distance: number;
  }>;

  return rows.map((row, index) => ({
    id: row.id,
    rank: index,
  }));
}
