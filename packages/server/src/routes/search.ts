/**
 * POST /search — full retrieval pipeline (M5.4).
 *
 * PRD §9.1 full search pipeline:
 *   Pre-check stale-index guard (meta fingerprint vs models.json)
 *   Pre-check sidecar readiness (GET /healthz → { ready })
 *   Pre-check empty index (503 when totalChunks === 0)
 *   1. Build filter WHERE clause
 *   2. BM25 (top-20) + Dense (top-20) run sequentially (better-sqlite3 is sync)
 *   3. RRF fusion → top-20 fused results
 *   4. Confidence skip check (from fuse())
 *   5. If not skipRerank: POST /rerank
 *   6. Apply deprecated penalty (-0.1)
 *   7. Apply recency boost
 *   8. Apply diversity cap → top-K (default 5)
 *   9. Return SearchResponse
 *
 * PRD §11.1 errors:
 *   400 dimMismatch   — queryVector.length !== 1024
 *   400 missing query — query field absent
 *   503 staleIndex    — embed model mismatch
 *   503 emptyIndex    — zero chunks in DB
 *   503 sidecarsLoading — sidecar /healthz not ready
 *   200 chunks:[]     — valid query but no hits
 */

import { readFile } from 'node:fs/promises';

import type { Context } from 'hono';

import type { SearchRequest, SearchResponse, ScoredChunk } from '@qmd-search/core';

import type { ServerConfig } from '../config.js';
import { getChunksByIds, getStatusCounts, readMetaMap, getActiveJob, type DatabaseHandle } from '../db/repo.js';
import { appendQueryLog } from '../logging/queryLogger.js';
import { bm25Search, type SearchHit } from '../search/bm25.js';
import { denseSearch } from '../search/dense.js';
import { diversify } from '../search/diversify.js';
import { buildFilterClause } from '../search/filters.js';
import { fuse, type FusedResult } from '../search/fuse.js';
import { applyRecency } from '../search/recency.js';
import { applyDeprecatedPenalty, rerankChunks } from '../search/rerank.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ModelsJson {
  embed?: { id?: string; revision?: string };
}

interface HealthzResponse {
  ready: boolean;
  models?: unknown;
  modelLoading?: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export async function safeReadModelsJson(modelsJsonPath: string): Promise<ModelsJson> {
  try {
    const text = await readFile(modelsJsonPath, 'utf8');
    return JSON.parse(text) as ModelsJson;
  } catch {
    return {};
  }
}

/**
 * Return true if the embedded index was built with a different model than what
 * models.json currently configures.
 */
export function isStaleIndex(metaMap: Record<string, string>, modelsJson: ModelsJson): boolean {
  const storedId = metaMap['embed_model_id'] ?? null;
  const configId = modelsJson.embed?.id ?? null;

  if (storedId === null || configId === null) {
    // Cannot determine — treat as fresh
    return false;
  }

  if (storedId !== configId) {
    return true;
  }

  const storedRevision = metaMap['embed_revision'] ?? null;
  const configRevision = modelsJson.embed?.revision ?? null;

  if (
    storedRevision !== null &&
    configRevision !== null &&
    storedRevision !== configRevision
  ) {
    return true;
  }

  return false;
}

/**
 * Check sidecar readiness via GET /healthz.
 * Returns { ready: boolean; networkError: boolean } where networkError is true
 * when the sidecar could not be reached at all (vs. returning ready:false).
 */
async function checkSidecarHealth(
  extractorUrl: string,
  extractTimeoutMs: number = 5000,
): Promise<{ ready: boolean; networkError: boolean }> {
  try {
    const res = await fetch(`${extractorUrl}/healthz`, {
      signal: AbortSignal.timeout(extractTimeoutMs),
    });
    if (!res.ok) return { ready: false, networkError: false };
    const json = (await res.json()) as HealthzResponse;
    return { ready: json.ready === true, networkError: false };
  } catch {
    return { ready: false, networkError: true };
  }
}

/**
 * Convert FusedResult array → ScoredChunk array by hydrating full Chunk data
 * from the DB.  Chunks not found in DB are silently dropped.
 */
function hydrateChunks(db: DatabaseHandle, fusedResults: FusedResult[]): ScoredChunk[] {
  if (fusedResults.length === 0) return [];

  const ids = fusedResults.map((r) => r.id);
  const chunkMap = new Map(getChunksByIds(db, ids).map((c) => [c.id, c]));

  const scored: ScoredChunk[] = [];

  for (const fused of fusedResults) {
    const chunk = chunkMap.get(fused.id);
    if (chunk === undefined) continue;

    scored.push({
      ...chunk,
      score: fused.rrfScore,
      scoreBreakdown: {
        bm25Rank: fused.bm25Rank,
        denseRank: fused.denseRank,
        rrfScore: fused.rrfScore,
        recencyAdj: 0,
      },
    });
  }

  return scored;
}

// ---------------------------------------------------------------------------
// Handler factory
// ---------------------------------------------------------------------------

const DEFAULT_TOP_K = 5;
const SEARCH_TOP_K = 20;
const EXPECTED_VECTOR_DIM = 1024;

/**
 * Build the POST /search route handler bound to the given DB + config.
 */
export function buildSearchHandler(db: DatabaseHandle, config: ServerConfig) {
  return async (c: Context): Promise<Response> => {
    const totalStart = Date.now();

    // -----------------------------------------------------------------------
    // Parse and validate request body
    // -----------------------------------------------------------------------

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'badRequest', message: 'Invalid JSON body' }, 400);
    }

    const req = body as Partial<SearchRequest>;

    if (typeof req.query !== 'string' || req.query.trim() === '') {
      return c.json(
        { error: 'badRequest', message: 'Missing required field: query' },
        400,
      );
    }

    if (!Array.isArray(req.queryVector)) {
      return c.json(
        { error: 'badRequest', message: 'Missing required field: queryVector' },
        400,
      );
    }

    if (req.queryVector.length !== EXPECTED_VECTOR_DIM) {
      return c.json(
        {
          error: 'dimMismatch',
          message: `queryVector must be ${EXPECTED_VECTOR_DIM} dimensions, got ${req.queryVector.length}`,
        },
        400,
      );
    }

    const query = req.query.trim();
    const queryVector = req.queryVector as number[];
    const filters = req.filters ?? {};
    const topK = typeof req.topK === 'number' && req.topK > 0 ? req.topK : DEFAULT_TOP_K;

    // -----------------------------------------------------------------------
    // Pre-checks: stale index, empty index, sidecar readiness
    // -----------------------------------------------------------------------

    // Run stale-index detection and empty-index check synchronously (DB reads)
    const metaMap = readMetaMap(db);
    const counts = getStatusCounts(db);

    // Stale-index guard — must come before emptyIndex so the user knows to reindex.
    // If AUTO_REINDEX_ON_MODEL_CHANGE is set and no job is already running, trigger
    // one automatically; then block until it completes (return staleIndex meanwhile).
    const modelsJson = await safeReadModelsJson(config.modelsJsonPath);
    if (isStaleIndex(metaMap, modelsJson)) {
      if (config.autoReindexOnModelChange) {
        const existingJob = getActiveJob(db);
        if (existingJob === null) {
          // Trigger auto-reindex by calling the reindex handler logic inline.
          // We import lazily to avoid circular dependency.
          const { triggerAutoReindex } = await import('./reindex.js');
          void triggerAutoReindex(db, config);
        }
      }
      return c.json(
        {
          error: 'staleIndex',
          message: 'The search index was built with a different embedding model. Please reindex.',
        },
        503,
      );
    }

    // Empty index guard
    if (counts.totalChunks === 0) {
      return c.json(
        {
          error: 'emptyIndex',
          message: 'No documents have been indexed yet. Trigger a reindex first.',
        },
        503,
      );
    }

    // Sidecar readiness guard (only needed when reranking may be used).
    // Distinguish two failure modes:
    //   - sidecarsLoading: sidecar is reachable but not yet ready (warming up)
    //   - sidecarDown: sidecar cannot be reached at all (network/connection error)
    if (!config.lightMode) {
      const { ready, networkError } = await checkSidecarHealth(config.extractorUrl, 5000);
      if (!ready) {
        if (networkError) {
          return c.json(
            {
              error: 'sidecarDown',
              message: 'The embedding sidecar is unavailable. Please restart the server.',
            },
            503,
          );
        }
        return c.json(
          {
            error: 'sidecarsLoading',
            message: 'The embedding sidecar is warming up. Please retry in a few seconds.',
          },
          503,
        );
      }
    }

    // -----------------------------------------------------------------------
    // Step 1 — Build filter clause
    // -----------------------------------------------------------------------

    const { clause: filterClause, params: filterParams } = buildFilterClause(filters);

    // -----------------------------------------------------------------------
    // Step 2 — BM25 + Dense (sequential — better-sqlite3 is synchronous)
    // -----------------------------------------------------------------------

    const bm25Start = Date.now();
    let bm25Hits: SearchHit[] = [];
    try {
      bm25Hits = bm25Search(db, query, filterClause, filterParams, SEARCH_TOP_K);
    } catch {
      // FTS5 parse error on malformed query — degrade to dense-only
    }
    const bm25Ms = Date.now() - bm25Start;

    const denseStart = Date.now();
    const denseHits = denseSearch(db, queryVector, filterClause, filterParams, SEARCH_TOP_K);
    const denseMs = Date.now() - denseStart;

    // BM25 can throw on malformed FTS queries — if no hits, continue gracefully
    // (bm25Search returns [] on no match, so this is already handled)

    // -----------------------------------------------------------------------
    // Step 3 — RRF fusion → top-20 fused results
    // -----------------------------------------------------------------------

    const { results: fusedResults, skipRerank } = fuse(bm25Hits, denseHits);

    // Short-circuit: no results from either search
    if (fusedResults.length === 0) {
      const response: SearchResponse = {
        chunks: [],
        rerankUsed: false,
        timingMs: { bm25: bm25Ms, dense: denseMs, rerank: 0, total: Date.now() - totalStart },
      };
      return c.json(response);
    }

    // -----------------------------------------------------------------------
    // Step 3b — Hydrate full Chunk data from DB
    // -----------------------------------------------------------------------

    let chunks: ScoredChunk[] = hydrateChunks(db, fusedResults);

    if (chunks.length === 0) {
      const response: SearchResponse = {
        chunks: [],
        rerankUsed: false,
        timingMs: { bm25: bm25Ms, dense: denseMs, rerank: 0, total: Date.now() - totalStart },
      };
      return c.json(response);
    }

    // -----------------------------------------------------------------------
    // Step 5 — Rerank (if not skipped and not in light mode)
    // -----------------------------------------------------------------------

    let rerankUsed = false;
    let rerankMs = 0;

    if (!skipRerank && !config.lightMode) {
      const rerankStart = Date.now();
      try {
        chunks = await rerankChunks(
          chunks as (ScoredChunk & { text: string })[],
          query,
          config.extractorUrl,
          5000,
        );
        rerankUsed = true;
      } catch {
        // Rerank failure is non-fatal: continue with fused order
      }
      rerankMs = Date.now() - rerankStart;
    }

    // -----------------------------------------------------------------------
    // Step 6 — Deprecated penalty
    // -----------------------------------------------------------------------

    chunks = applyDeprecatedPenalty(chunks);

    // -----------------------------------------------------------------------
    // Step 7 — Recency boost
    // -----------------------------------------------------------------------

    chunks = applyRecency(chunks);

    // -----------------------------------------------------------------------
    // Step 8 — Diversity cap → top-K
    // -----------------------------------------------------------------------

    chunks = diversify(chunks, topK);

    // -----------------------------------------------------------------------
    // Step 9 — Return SearchResponse
    // -----------------------------------------------------------------------

    const response: SearchResponse = {
      chunks,
      rerankUsed,
      timingMs: {
        bm25: bm25Ms,
        dense: denseMs,
        rerank: rerankMs,
        total: Date.now() - totalStart,
      },
    };

    // -----------------------------------------------------------------------
    // Step 10 — Query logging (fire-and-forget; failures are silenced)
    // -----------------------------------------------------------------------

    if (config.logQueries) {
      const paths = chunks.map((ch) => ch.filePath);
      void appendQueryLog(config.queryLogPath, query, paths);
    }

    return c.json(response);
  };
}
