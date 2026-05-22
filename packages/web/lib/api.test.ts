/**
 * Unit tests for API error parsing (M6.2).
 *
 * These tests verify that SearchApiError is constructed correctly from
 * various server error shapes, and that the apiFetch path surfaces the right
 * code values.  The actual fetch calls are mocked with globalThis.fetch.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SearchApiError } from './api';

// ---------------------------------------------------------------------------
// SearchApiError construction
// ---------------------------------------------------------------------------

describe('SearchApiError', () => {
  it('stores status, code, and message', () => {
    const err = new SearchApiError(503, 'sidecarsLoading', 'not ready');
    expect(err.status).toBe(503);
    expect(err.code).toBe('sidecarsLoading');
    expect(err.message).toBe('not ready');
    expect(err.name).toBe('SearchApiError');
    expect(err instanceof Error).toBe(true);
  });

  it('uses code as message when no message is provided', () => {
    const err = new SearchApiError(400, 'dimMismatch');
    expect(err.message).toBe('dimMismatch');
  });
});

// ---------------------------------------------------------------------------
// fetchIndexStatus — shape parsing
// ---------------------------------------------------------------------------

describe('IndexStatus response shape', () => {
  const validStatus = {
    corpusRoot: '/data',
    totalFiles: 42,
    totalChunks: 1234,
    lastIndexedAt: 1716000000,
    embedDim: 1024,
    staleIndex: false,
    staleReason: null,
    currentJob: null,
    failedFiles: 0,
    recentFailures: [],
    warnings: [],
    distinctValues: { docType: ['analysis'], study: ['s1'], status: ['final'] },
    modelIds: { embed: 'intfloat/e5-large-v2', rerank: null },
  };

  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('resolves to the parsed JSON on 200', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(validStatus),
    } as unknown as Response);

    const { fetchIndexStatus } = await import('./api');
    const result = await fetchIndexStatus();

    expect(result.totalChunks).toBe(1234);
    expect(result.distinctValues.docType).toEqual(['analysis']);
    expect(result.modelIds.embed).toBe('intfloat/e5-large-v2');
  });

  it('throws SearchApiError with correct code on 503', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: () => Promise.resolve({ error: 'sidecarsLoading' }),
    } as unknown as Response);

    const { fetchIndexStatus } = await import('./api');
    await expect(fetchIndexStatus()).rejects.toMatchObject({
      status: 503,
      code: 'sidecarsLoading',
    });
  });

  it('throws SearchApiError with code "networkError" on fetch failure', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'));

    const { fetchIndexStatus } = await import('./api');
    await expect(fetchIndexStatus()).rejects.toMatchObject({
      status: 0,
      code: 'networkError',
    });
  });
});

// ---------------------------------------------------------------------------
// SearchResponse shape
// ---------------------------------------------------------------------------

describe('fetchSearch response shape', () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('resolves to SearchResponse on 200', async () => {
    const mockResponse = {
      chunks: [
        {
          id: 'abc',
          filePath: '/data/doc.qmd',
          fileMtime: 1716000000,
          fileHash: 'deadbeef',
          chunkIndex: 0,
          type: 'prose',
          lang: null,
          headingPath: ['Introduction'],
          docTitle: 'Doc',
          text: 'Hello world',
          embedText: 'Hello world',
          tokenCount: 2,
          meta: {},
          score: 0.95,
          scoreBreakdown: { rrfScore: 0.95, recencyAdj: 0 },
        },
      ],
      rerankUsed: false,
      timingMs: { bm25: 10, dense: 20, rerank: 0, total: 30 },
    };

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(mockResponse),
    } as unknown as Response);

    const { fetchSearch } = await import('./api');
    const result = await fetchSearch('hello', new Array(1024).fill(0));

    expect(result.chunks).toHaveLength(1);
    expect(result.chunks[0]?.score).toBe(0.95);
    expect(result.rerankUsed).toBe(false);
  });
});
