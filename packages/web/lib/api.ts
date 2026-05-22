/**
 * Typed fetch wrappers for the qmd-search server API (M6.2).
 *
 * All routes proxy through Next.js rewrites to http://localhost:7332.
 * No secrets are used; error messages come from the server JSON body.
 */

import type { SearchFilters, SearchResponse } from '@qmd-search/core';

// ---------------------------------------------------------------------------
// Server → client types (mirrored from index_status.ts handler shape)
// ---------------------------------------------------------------------------

export interface CurrentJob {
  id: string;
  kind: 'reindex' | 'incremental';
  status: 'queued' | 'running' | 'done' | 'failed';
  totalFiles: number;
  doneFiles: number;
  currentFile: string | null;
}

export interface DistinctValues {
  docType: string[];
  study: string[];
  status: string[];
}

export interface RecentFailure {
  path: string;
  error: string;
  when: number;
}

export interface IndexStatus {
  corpusRoot: string;
  totalFiles: number;
  totalChunks: number;
  lastIndexedAt: number | null;
  embedDim: number | null;
  staleIndex: boolean;
  staleReason: string | null;
  currentJob: CurrentJob | null;
  failedFiles: number;
  recentFailures: RecentFailure[];
  warnings: string[];
  distinctValues: DistinctValues;
  modelIds: { embed: string | null; rerank: string | null };
}

export interface EmbedResponse {
  vector: number[];
}

// ---------------------------------------------------------------------------
// Error type
// ---------------------------------------------------------------------------

export interface ApiError {
  error: string;
  message?: string;
}

export class SearchApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'SearchApiError';
  }
}

// ---------------------------------------------------------------------------
// Base URL — Next.js rewrites /api/* → server
// ---------------------------------------------------------------------------

const BASE = '/api';

// ---------------------------------------------------------------------------
// Internal helper — shared fetch + error parsing
// ---------------------------------------------------------------------------

async function apiFetch<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      ...(init?.body !== undefined ? { headers: { 'Content-Type': 'application/json' } } : {}),
      ...init,
    });
  } catch (err) {
    throw new SearchApiError(0, 'networkError', (err as Error).message);
  }

  if (!res.ok) {
    let code = 'httpError';
    let message: string | undefined;
    try {
      const body = (await res.json()) as Partial<ApiError>;
      code = body.error ?? code;
      message = body.message;
    } catch {
      // ignore parse errors; code stays 'httpError'
    }
    throw new SearchApiError(res.status, code, message);
  }

  return res.json() as Promise<T>;
}

// ---------------------------------------------------------------------------
// Public API wrappers
// ---------------------------------------------------------------------------

/**
 * POST /search
 *
 * Encodes queryVector inline.  The caller must embed the query text before
 * calling this function (M7 responsibility); for M6 search-only mode the
 * vector is omitted and the server will respond with a 400 that the UI
 * surfaces as an "embedding unavailable" notice.
 *
 * When queryVector is provided the full pipeline runs.
 */
export async function fetchSearch(
  query: string,
  queryVector: number[],
  filters?: SearchFilters,
  topK?: number,
): Promise<SearchResponse> {
  return apiFetch<SearchResponse>('/search', {
    method: 'POST',
    body: JSON.stringify({ query, queryVector, filters, topK }),
  });
}

/**
 * GET /index/status
 */
export async function fetchIndexStatus(): Promise<IndexStatus> {
  return apiFetch<IndexStatus>('/index/status');
}

/**
 * POST /reindex  (fire-and-forget — no body expected)
 */
export async function postReindex(): Promise<void> {
  await apiFetch<unknown>('/reindex', { method: 'POST' });
}

/**
 * POST /open — ask the server to open a file path in the host OS.
 *
 * The server route is not yet implemented as of M6; this wrapper is ready
 * for when it lands.  If the route returns 404 the error is surfaced to the
 * caller as a SearchApiError with code "httpError".
 */
export async function postOpenFile(filePath: string): Promise<void> {
  await apiFetch<unknown>('/open', {
    method: 'POST',
    body: JSON.stringify({ path: filePath }),
  });
}

/**
 * POST /embed — ask the Python sidecar to embed a single text string.
 *
 * Used to obtain a query vector during M7 generation.  In M6 the UI calls
 * this lazily so the sidecar warm-up happens on first submit.
 */
export async function fetchEmbed(text: string): Promise<EmbedResponse> {
  return apiFetch<EmbedResponse>('/embed', {
    method: 'POST',
    body: JSON.stringify({ text }),
  });
}
