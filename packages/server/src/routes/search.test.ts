/**
 * Route-level integration tests for POST /search.
 *
 * Tests drive the Hono app via app.request() — no live HTTP server needed.
 * The sidecar fetch calls are intercepted by replacing global.fetch with a
 * mock via globalThis.fetch assignment so we control /healthz and /rerank
 * responses without a running sidecar.
 *
 * Scenarios covered:
 *   - 400 on missing query field
 *   - 400 on wrong vector length (dim mismatch)
 *   - 503 staleIndex when embed model in meta != models.json
 *   - 503 emptyIndex when chunks table is empty
 *   - 503 sidecarsLoading when sidecar /healthz returns ready:false
 *   - 200 empty chunks when search produces no hits (index populated but no match)
 *   - 200 success with seeded data and mocked sidecar
 */

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import Database from 'better-sqlite3';
import { load as loadSqliteVec } from 'sqlite-vec';

import type { Chunk, SearchRequest } from '@qmd-search/core';

import type { ServerConfig } from '../config.js';
import { getActiveJob, insertChunk, insertVector } from '../db/repo.js';
import { buildApp } from '../index.js';

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const SCHEMA_SQL = readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8');

// ---------------------------------------------------------------------------
// Test context helpers
// ---------------------------------------------------------------------------

interface TestContext {
  db: Database.Database;
  config: ServerConfig;
  tempDir: string;
  modelsJsonPath: string;
}

/**
 * Open a fresh test DB + config.  The models.json is pre-seeded with the same
 * embed model id that is written to meta, so the index is not stale by default.
 */
function openTestContext(options: { seedMeta?: boolean } = {}): TestContext {
  const { seedMeta = true } = options;

  const tempDir = mkdtempSync(join(tmpdir(), 'qmd-search-test-'));
  const dbPath = join(tempDir, 'test.db');

  const db = new Database(dbPath);
  loadSqliteVec(db);
  db.pragma('journal_mode = WAL');
  db.exec(SCHEMA_SQL);

  const modelsJsonPath = join(tempDir, 'models.json');
  const embedModelId = 'BAAI/bge-m3';

  writeFileSync(
    modelsJsonPath,
    JSON.stringify({
      embed: { id: embedModelId, revision: 'main' },
      rerank: { id: 'BAAI/bge-reranker-v2-m3', revision: 'main' },
    }),
    'utf8',
  );

  // Seed meta table so stale-index check passes (matching model id)
  if (seedMeta) {
    db.prepare(
      `INSERT INTO meta(key, value, updated_at) VALUES (?, ?, ?)`,
    ).run('embed_model_id', embedModelId, Date.now());
    db.prepare(
      `INSERT INTO meta(key, value, updated_at) VALUES (?, ?, ?)`,
    ).run('embed_revision', 'main', Date.now());
  }

  const config: ServerConfig = {
    corpusRoot: tempDir,
    dbPath,
    port: 7332,
    // Use a URL that won't actually be hit in tests (we mock fetch)
    extractorUrl: 'http://127.0.0.1:19999',
    lightMode: false,
    extractTimeoutMs: 5000,
    rerankDtype: 'fp16',
    logQueries: false,
    queryLogPath: join(tempDir, 'queries.jsonl'),
    autoReindexOnModelChange: false,
    logLevel: 'info',
    modelsJsonPath,
    schemaVersion: '1',
    extractorCacheDir: join(tempDir, 'extractor-cache'),
  };

  return { db, config, tempDir, modelsJsonPath };
}

function closeTestContext(ctx: TestContext): void {
  ctx.db.close();
}

/** Build a 1024-dimension zero vector. */
function zeroVector(): number[] {
  return new Array<number>(1024).fill(0);
}

/** Build a valid SearchRequest body with all required fields. */
function makeSearchBody(overrides: Partial<SearchRequest> = {}): SearchRequest {
  return {
    query: 'test query',
    queryVector: zeroVector(),
    filters: {},
    topK: 5,
    ...overrides,
  };
}

/** Insert a minimal chunk + vector pair so the index is non-empty. */
function seedChunkWithVector(
  db: Database.Database,
  id: string,
  filePath: string,
  text: string = 'sample text for searching',
  meta: Record<string, unknown> = {},
): void {
  const chunk: Chunk = {
    id,
    filePath,
    fileMtime: 1_700_000_000_000,
    fileHash: 'deadbeef',
    chunkIndex: 0,
    type: 'prose',
    lang: null,
    headingPath: ['Intro'],
    docTitle: 'Test Doc',
    text,
    embedText: text,
    tokenCount: text.split(' ').length,
    meta,
  };
  insertChunk(db, chunk);
  insertVector(db, id, zeroVector());
}

// ---------------------------------------------------------------------------
// Mock fetch helpers
// ---------------------------------------------------------------------------

type MockFetchFn = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/**
 * Replace globalThis.fetch with a mock and restore after the callback.
 */
async function withMockFetch<T>(mockFn: MockFetchFn, callback: () => T | Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = mockFn as typeof fetch;
  try {
    return await Promise.resolve(callback()) as T;
  } finally {
    globalThis.fetch = original;
  }
}

/** Mock that makes /healthz return ready:true, /rerank return equal scores. */
function makeReadySidecarFetch(chunkCount: number = 1): MockFetchFn {
  return async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.toString();

    if (url.endsWith('/healthz')) {
      return new Response(JSON.stringify({ ready: true, modelLoading: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.endsWith('/rerank')) {
      return new Response(
        JSON.stringify({ scores: new Array<number>(chunkCount).fill(0.9) }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    }

    return new Response('Not found', { status: 404 });
  };
}

/** Mock that makes /healthz return ready:false (sidecar loading). */
function makeNotReadySidecarFetch(): MockFetchFn {
  return async (): Promise<Response> => {
    return new Response(JSON.stringify({ ready: false, modelLoading: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}

/** Mock that throws a network error on every fetch (simulates ECONNREFUSED). */
function makeNetworkErrorFetch(): MockFetchFn {
  return async (): Promise<Response> => {
    throw new TypeError('fetch failed: ECONNREFUSED');
  };
}

// ---------------------------------------------------------------------------
// 400 — missing query field
// ---------------------------------------------------------------------------

test('POST /search: 400 on missing query field', async () => {
  const ctx = openTestContext();

  try {
    const app = buildApp(ctx.db, ctx.config);
    const res = await app.request('/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ queryVector: zeroVector() }),
    });

    assert.equal(res.status, 400);
    const body = (await res.json()) as Record<string, unknown>;
    assert.ok(typeof body.error === 'string', 'error field must be present');
  } finally {
    closeTestContext(ctx);
  }
});

// ---------------------------------------------------------------------------
// 400 — wrong vector length (dim mismatch)
// ---------------------------------------------------------------------------

test('POST /search: 400 on wrong vector length', async () => {
  const ctx = openTestContext();

  try {
    const app = buildApp(ctx.db, ctx.config);
    const res = await app.request('/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(makeSearchBody({ queryVector: [0.1, 0.2, 0.3] })),
    });

    assert.equal(res.status, 400);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.error, 'dimMismatch');
  } finally {
    closeTestContext(ctx);
  }
});

// ---------------------------------------------------------------------------
// 503 — stale index (embed model mismatch)
// ---------------------------------------------------------------------------

test('POST /search: 503 staleIndex when embed model in meta differs from models.json', async () => {
  const ctx = openTestContext({ seedMeta: false });

  try {
    // Insert a meta row with a DIFFERENT embed model id than what models.json has
    ctx.db.prepare(
      `INSERT INTO meta(key, value, updated_at) VALUES (?, ?, ?)`,
    ).run('embed_model_id', 'old-model/bge-v1', Date.now());

    // Seed at least one chunk so emptyIndex is not triggered first
    seedChunkWithVector(ctx.db, 'doc/a.qmd#0', 'doc/a.qmd');

    const app = buildApp(ctx.db, ctx.config);
    const res = await withMockFetch(makeReadySidecarFetch(1), () =>
      app.request('/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(makeSearchBody()),
      }),
    );

    assert.equal(res.status, 503);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.error, 'staleIndex');
  } finally {
    closeTestContext(ctx);
  }
});

// ---------------------------------------------------------------------------
// 503 — empty index
// ---------------------------------------------------------------------------

test('POST /search: 503 emptyIndex when chunks table is empty', async () => {
  const ctx = openTestContext();

  try {
    // No chunks seeded — index is empty
    const app = buildApp(ctx.db, ctx.config);
    const res = await withMockFetch(makeReadySidecarFetch(0), () =>
      app.request('/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(makeSearchBody()),
      }),
    );

    assert.equal(res.status, 503);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.error, 'emptyIndex');
  } finally {
    closeTestContext(ctx);
  }
});

// ---------------------------------------------------------------------------
// 503 — sidecars loading
// ---------------------------------------------------------------------------

test('POST /search: 503 sidecarsLoading when sidecar /healthz returns ready:false', async () => {
  const ctx = openTestContext();

  try {
    // Seed a chunk so emptyIndex check passes
    seedChunkWithVector(ctx.db, 'doc/a.qmd#0', 'doc/a.qmd');

    const app = buildApp(ctx.db, ctx.config);
    const res = await withMockFetch(makeNotReadySidecarFetch(), () =>
      app.request('/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(makeSearchBody()),
      }),
    );

    assert.equal(res.status, 503);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.error, 'sidecarsLoading');
  } finally {
    closeTestContext(ctx);
  }
});

// ---------------------------------------------------------------------------
// 200 — empty chunks (valid query, no hits)
// ---------------------------------------------------------------------------

test('POST /search: 200 with empty chunks when query matches nothing', async () => {
  const ctx = openTestContext();

  try {
    // Seed a chunk so emptyIndex check passes
    seedChunkWithVector(ctx.db, 'doc/a.qmd#0', 'doc/a.qmd', 'quarto document analysis');

    const app = buildApp(ctx.db, ctx.config);

    // Use a query that won't match via BM25 (FTS), and a vector that yields
    // zero dense results since there are no vec rows for this query.
    // We need a query that produces no BM25 hits; the dense search will return
    // a hit (same zero-vector), but we test that 200 with data is returned.
    // For an empty result we can use a filter that excludes all chunks.
    const res = await withMockFetch(makeReadySidecarFetch(0), () =>
      app.request('/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          makeSearchBody({
            query: 'xyznonexistent',
            filters: { type: 'code' },  // all seeded chunks are prose
          }),
        ),
      }),
    );

    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.ok(Array.isArray(body.chunks), 'chunks must be an array');
    assert.equal((body.chunks as unknown[]).length, 0, 'chunks must be empty for no-match query');
    assert.ok('rerankUsed' in body, 'rerankUsed must be present');
    assert.ok('timingMs' in body, 'timingMs must be present');
  } finally {
    closeTestContext(ctx);
  }
});

// ---------------------------------------------------------------------------
// 200 — success with seeded data
// ---------------------------------------------------------------------------

test('POST /search: 200 success with seeded data', async () => {
  const ctx = openTestContext();

  try {
    // Seed several chunks
    seedChunkWithVector(ctx.db, 'doc/a.qmd#0', 'doc/a.qmd', 'quarto render document');
    seedChunkWithVector(ctx.db, 'doc/b.qmd#0', 'doc/b.qmd', 'analysis workflow pipeline');
    seedChunkWithVector(ctx.db, 'doc/c.qmd#0', 'doc/c.qmd', 'data processing steps');

    const app = buildApp(ctx.db, ctx.config);

    const res = await withMockFetch(makeReadySidecarFetch(3), () =>
      app.request('/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(makeSearchBody({ query: 'quarto', topK: 5 })),
      }),
    );

    assert.equal(res.status, 200);

    const body = (await res.json()) as Record<string, unknown>;

    // Shape checks
    assert.ok(Array.isArray(body.chunks), 'chunks must be an array');
    assert.ok(typeof body.rerankUsed === 'boolean', 'rerankUsed must be boolean');
    assert.ok(typeof body.timingMs === 'object' && body.timingMs !== null, 'timingMs must be an object');

    const timing = body.timingMs as Record<string, unknown>;
    assert.ok(typeof timing.bm25 === 'number', 'timingMs.bm25 must be a number');
    assert.ok(typeof timing.dense === 'number', 'timingMs.dense must be a number');
    assert.ok(typeof timing.rerank === 'number', 'timingMs.rerank must be a number');
    assert.ok(typeof timing.total === 'number', 'timingMs.total must be a number');

    // At least one chunk returned (there is matching text)
    const chunks = body.chunks as Array<Record<string, unknown>>;
    assert.ok(chunks.length >= 1, 'expected at least one result');

    // Each chunk should have the required fields
    for (const chunk of chunks) {
      assert.ok(typeof chunk.id === 'string', 'chunk.id must be a string');
      assert.ok(typeof chunk.score === 'number', 'chunk.score must be a number');
      assert.ok(typeof chunk.scoreBreakdown === 'object', 'chunk.scoreBreakdown must be an object');
      const sb = chunk.scoreBreakdown as Record<string, unknown>;
      assert.ok(typeof sb.rrfScore === 'number', 'scoreBreakdown.rrfScore must be a number');
      assert.ok(typeof sb.recencyAdj === 'number', 'scoreBreakdown.recencyAdj must be a number');
    }
  } finally {
    closeTestContext(ctx);
  }
});

// ---------------------------------------------------------------------------
// 200 — response shape for timing breakdown (all fields present)
// ---------------------------------------------------------------------------

test('POST /search: timingMs has bm25, dense, rerank, total fields', async () => {
  const ctx = openTestContext();

  try {
    seedChunkWithVector(ctx.db, 'doc/timing.qmd#0', 'doc/timing.qmd', 'timing test chunk');

    const app = buildApp(ctx.db, ctx.config);

    const res = await withMockFetch(makeReadySidecarFetch(1), () =>
      app.request('/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(makeSearchBody({ query: 'timing' })),
      }),
    );

    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    const timing = body.timingMs as Record<string, unknown>;

    assert.ok('bm25' in timing, 'timingMs.bm25 must exist');
    assert.ok('dense' in timing, 'timingMs.dense must exist');
    assert.ok('rerank' in timing, 'timingMs.rerank must exist');
    assert.ok('total' in timing, 'timingMs.total must exist');

    assert.ok(typeof timing.total === 'number' && timing.total >= 0, 'total must be >= 0');
  } finally {
    closeTestContext(ctx);
  }
});

// ---------------------------------------------------------------------------
// 503 — stale index with autoReindexOnModelChange:true triggers reindex job
// ---------------------------------------------------------------------------

test('POST /search: stale index with autoReindexOnModelChange triggers reindex and returns 503 staleIndex', async () => {
  // Use a fresh context with mismatched model ID so isStaleIndex returns true
  const ctx = openTestContext({ seedMeta: false });

  // Patch config to enable auto-reindex
  const config: ServerConfig = { ...ctx.config, autoReindexOnModelChange: true };

  try {
    // Seed meta with a different model id than models.json (which has BAAI/bge-m3)
    ctx.db.prepare(
      `INSERT INTO meta(key, value, updated_at) VALUES (?, ?, ?)`,
    ).run('embed_model_id', 'old-model/different-v1', Date.now());

    // Seed a chunk so emptyIndex check doesn't fire first
    seedChunkWithVector(ctx.db, 'doc/a.qmd#0', 'doc/a.qmd');

    const app = buildApp(ctx.db, config);
    const res = await withMockFetch(makeReadySidecarFetch(1), () =>
      app.request('/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(makeSearchBody()),
      }),
    );

    // Must still return 503 staleIndex (reindex runs in background, not blocking)
    assert.equal(res.status, 503);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.error, 'staleIndex', 'error must be staleIndex');

    // Give the fire-and-forget job creation a tick to run
    await new Promise<void>((resolve) => setImmediate(resolve));

    // Verify that triggerAutoReindex enqueued a job in the DB
    const job = getActiveJob(ctx.db);
    assert.ok(job !== null, 'a reindex job must have been enqueued');
    assert.equal(job.kind, 'reindex', 'job kind must be reindex');
  } finally {
    closeTestContext(ctx);
  }
});

// ---------------------------------------------------------------------------
// 503 — sidecar network failure returns sidecarDown (not sidecarsLoading)
// ---------------------------------------------------------------------------

test('POST /search: sidecar network failure returns 503 sidecarDown', async () => {
  const ctx = openTestContext();

  try {
    // Seed a chunk so emptyIndex and staleIndex checks both pass
    seedChunkWithVector(ctx.db, 'doc/a.qmd#0', 'doc/a.qmd');

    const app = buildApp(ctx.db, ctx.config);

    // Simulate sidecar being completely unreachable (ECONNREFUSED)
    const res = await withMockFetch(makeNetworkErrorFetch(), () =>
      app.request('/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(makeSearchBody()),
      }),
    );

    assert.equal(res.status, 503);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.error, 'sidecarDown', 'network failure must return sidecarDown, not sidecarsLoading');
  } finally {
    closeTestContext(ctx);
  }
});
