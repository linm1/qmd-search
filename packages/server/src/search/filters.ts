/**
 * SQL filter clause builder for SearchFilters.
 *
 * Converts a SearchFilters object into a parameterised SQL fragment that can
 * be embedded inside a WHERE clause.  The returned `clause` string has no
 * leading "WHERE" or "AND" keyword — callers are responsible for prepending
 * the appropriate connector.
 *
 * Column mapping:
 *   type, lang          → direct columns on `chunks` (or alias `c`)
 *   docType             → json_extract(meta_json, '$.type')
 *   study               → json_extract(meta_json, '$.study')
 *   status              → json_extract(meta_json, '$.status')
 *   pathPrefix          → file_path LIKE 'prefix/%'
 *   pathGlob            → file_path LIKE <glob-converted pattern>
 *
 * When both pathPrefix and pathGlob are supplied they are combined with AND
 * (intersection), not OR.
 */

import type { SearchFilters } from '@qmd-search/core';

export interface FilterResult {
  /** SQL fragment with no leading WHERE/AND (may be empty string = no filter) */
  clause: string;
  /** Positional parameters matching `?` placeholders in clause */
  params: unknown[];
}

/**
 * Escape literal SQL LIKE special characters (% and _) so they are matched
 * as literals instead of wildcard patterns.
 */
function escapeLike(s: string): string {
  return s.replace(/%/g, '\\%').replace(/_/g, '\\_');
}

/**
 * Convert a glob pattern to a SQL LIKE pattern:
 *   * → %
 *   ? → _
 * Escape existing SQL LIKE special chars (% and _) that appeared in the
 * original glob before substitution so they are treated as literals.
 */
function globToLike(glob: string): string {
  // Escape LIKE special chars that are not glob metacharacters first, then
  // replace glob metacharacters.
  return glob
    .replace(/[%_]/g, (ch) => `\\${ch}`) // escape literal % and _
    .replace(/\*/g, '%')
    .replace(/\?/g, '_');
}

/**
 * Build a parameterised SQL WHERE-clause fragment from the supplied filters.
 *
 * The fragment is designed to be used inside a query that references the
 * `chunks` table (or an alias `c`).  All column references use the unaliased
 * name so the fragment works in both direct and joined contexts:
 *
 *   SELECT … FROM chunks WHERE <clause>
 *   SELECT … FROM chunks_fts JOIN chunks c ON … WHERE <clause>
 *
 * For FTS and vec queries the caller should prefix columns with the table/
 * alias name where needed; for simplicity we keep filter columns unambiguous
 * by referencing `c.` only when the caller aliases chunks as `c`.  Since this
 * function is shared between BM25 (JOIN chunks c …) and dense (JOIN chunks c …)
 * queries, all column references are prefixed with `c.` here.
 */
export function buildFilterClause(filters: SearchFilters): FilterResult {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters.type !== undefined) {
    conditions.push('c.type = ?');
    params.push(filters.type);
  }

  if (filters.lang !== undefined) {
    conditions.push('c.lang = ?');
    params.push(filters.lang);
  }

  if (filters.docType !== undefined) {
    conditions.push("json_extract(c.meta_json, '$.type') = ?");
    params.push(filters.docType);
  }

  if (filters.study !== undefined) {
    conditions.push("json_extract(c.meta_json, '$.study') = ?");
    params.push(filters.study);
  }

  if (filters.status !== undefined) {
    conditions.push("json_extract(c.meta_json, '$.status') = ?");
    params.push(filters.status);
  }

  if (filters.pathPrefix !== undefined) {
    // Normalise: ensure the prefix ends with '/' before appending '%'
    const prefix = filters.pathPrefix.endsWith('/')
      ? filters.pathPrefix
      : `${filters.pathPrefix}/`;
    conditions.push("c.file_path LIKE ? || '%' ESCAPE '\\'");
    params.push(escapeLike(prefix));
  }

  if (filters.pathGlob !== undefined) {
    conditions.push('c.file_path LIKE ? ESCAPE \'\\\'');
    params.push(globToLike(filters.pathGlob));
  }

  return {
    clause: conditions.join(' AND '),
    params,
  };
}
