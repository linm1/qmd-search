/**
 * Recency boost — type-aware logic per PRD §9.1 Step 7.
 *
 * Key rule: explicit meta.date ALWAYS wins over file_mtime, even for
 * docTypes that would otherwise skip the boost (protocol, sap, spec).
 */

import type { ScoredChunk } from '@qmd-search/core';

const FRESHNESS_WINDOW_MS = 180 * 86_400 * 1_000; // 180 days in ms
const RECENCY_WEIGHT = 0.02;

/** DocTypes that skip the boost when no explicit meta.date is present. */
const SKIP_TYPES = new Set(['protocol', 'sap', 'spec']);

/** DocTypes that fall back to file_mtime when no explicit meta.date is present. */
const MTIME_TYPES = new Set(['status', 'issue']);

/**
 * Compute the age in milliseconds for a chunk, following PRD precedence rules.
 *
 * Returns `undefined` if the boost should be skipped for this chunk.
 */
function computeAgeMs(chunk: ScoredChunk, nowMs: number): number | undefined {
  const metaDate = chunk.meta['date'];
  const docType = typeof chunk.meta['type'] === 'string' ? chunk.meta['type'] : undefined;

  // Explicit meta.date always wins — parse and use it regardless of docType.
  if (metaDate !== undefined && metaDate !== null && metaDate !== '') {
    // Only accept ISO 8601 date strings (YYYY-MM-DD or with time component)
    const dateStr = String(metaDate);
    if (/^\d{4}-\d{2}-\d{2}/.test(dateStr)) {
      const parsed = Date.parse(dateStr);
      if (!Number.isNaN(parsed)) {
        return Math.max(0, nowMs - parsed);
      }
    }
  }

  // No explicit date: apply docType-specific rules.
  if (docType !== undefined && SKIP_TYPES.has(docType)) {
    // protocol, sap, spec → skip boost
    return undefined;
  }

  // status, issue (and all other types) → use file_mtime
  void MTIME_TYPES; // referenced for documentation clarity; all non-skip types use mtime
  return nowMs - chunk.fileMtime;
}

/**
 * Apply recency boost to each chunk per PRD §9.1 Step 7.
 *
 * Mutates a new copy of each chunk (immutable pattern).
 * Populates `scoreBreakdown.recencyAdj`.
 *
 * @param chunks - ScoredChunk array (not yet recency-adjusted)
 * @param nowMs  - Current time in ms; defaults to Date.now()
 * @returns New array with recency adjustments applied
 */
export function applyRecency(chunks: ScoredChunk[], nowMs: number = Date.now()): ScoredChunk[] {
  return chunks.map((chunk) => {
    const ageMs = computeAgeMs(chunk, nowMs);

    // No boost applicable (e.g. protocol/sap/spec with no meta.date)
    if (ageMs === undefined || ageMs > FRESHNESS_WINDOW_MS) {
      return {
        ...chunk,
        scoreBreakdown: {
          ...chunk.scoreBreakdown,
          recencyAdj: 0,
        },
      };
    }

    const freshness = 1 - ageMs / FRESHNESS_WINDOW_MS;
    const recencyAdj = RECENCY_WEIGHT * freshness;

    return {
      ...chunk,
      score: chunk.score + recencyAdj,
      scoreBreakdown: {
        ...chunk.scoreBreakdown,
        recencyAdj,
      },
    };
  });
}
