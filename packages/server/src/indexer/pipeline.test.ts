/**
 * Integration tests for the M4.2 indexing pipeline.
 *
 * The Python sidecar is not running in CI, so embed calls are intercepted by
 * monkey-patching the module's internal `embedBatch` dependency via a thin
 * wrapper approach: we override global `fetch` for embed/extract calls.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import Database from 'better-sqlite3';
import { load as loadSqliteVec } from 'sqlite-vec';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

import { computeFileHash, indexFile } from './pipeline.js';
import type { ServerConfig } from '../config.js';

// ---------------------------------------------------------------------------
// Schema helper (mirrors repo.test.ts approach)
// ---------------------------------------------------------------------------

const SCHEMA_SQL_URL = new URL('../db/schema.sql', import.meta.url);
const SCHEMA_SQL = readFileSync(SCHEMA_SQL_URL, 'utf8');

function openTestDb(): { db: Database.Database; cleanup: () => void } {
  const tempDir = mkdtempSync(join(tmpdir(), 'qmd-pipeline-test-'));
  const db = new Database(join(tempDir, 'test.db'));

  loadSqliteVec(db);
  db.pragma('journal_mode = WAL');
  db.exec(SCHEMA_SQL);

  const cleanup = () => {
    db.close();
    rmSync(tempDir, { force: true, recursive: true });
  };

  return { db, cleanup };
}

// ---------------------------------------------------------------------------
// Minimal config for tests
// ---------------------------------------------------------------------------

function makeConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    corpusRoot: '/tmp',
    dbPath: '/tmp/test.db',
    port: 7332,
    extractorUrl: 'http://127.0.0.1:7333',
    lightMode: false,
    extractTimeoutMs: 5000,
    rerankDtype: 'fp16',
    logQueries: false,
    queryLogPath: '/tmp/queries.jsonl',
    autoReindexOnModelChange: false,
    logLevel: 'info',
    modelsJsonPath: '/tmp/models.json',
    schemaVersion: '1',
    extractorCacheDir: '/tmp/extractor-cache',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Fake embed vectors (1024-dim zeros)
// ---------------------------------------------------------------------------

function fakeVector(): number[] {
  return new Array<number>(1024).fill(0);
}

// ---------------------------------------------------------------------------
// Mock fetch helper
// ---------------------------------------------------------------------------

type FetchFn = typeof globalThis.fetch;

/**
 * Replace globalThis.fetch with a mock that returns fake embed vectors.
 * Returns a restore function.
 */
function mockFetch(
  handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url;
    return Promise.resolve(handler(url, init));
  };
  return () => {
    globalThis.fetch = original;
  };
}

function makeHealthzResponse(): Response {
  return new Response(JSON.stringify({ ready: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeEmbedResponse(count: number): Response {
  const vectors = Array.from({ length: count }, () => fakeVector());
  return new Response(JSON.stringify({ vectors }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Wraps a handler so /healthz always returns ready:true.
 * All other URLs are forwarded to the provided handler.
 */
function withHealthz(
  handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
): (url: string, init: RequestInit | undefined) => Response | Promise<Response> {
  return (url, init) => {
    if (url.endsWith('/healthz')) return makeHealthzResponse();
    return handler(url, init);
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('computeFileHash returns stable sha256 hex', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'qmd-hash-test-'));
  const filePath = join(tmpDir, 'hello.md');

  try {
    writeFileSync(filePath, 'Hello, world!', 'utf8');
    const hash = await computeFileHash(filePath);

    // sha256 of "Hello, world!" is well-known
    const expected = createHash('sha256').update('Hello, world!').digest('hex');
    assert.equal(hash, expected);
    assert.match(hash, /^[0-9a-f]{64}$/);
  } finally {
    rmSync(tmpDir, { force: true, recursive: true });
  }
});

test('indexFile inserts chunks and vectors for a .md file', async () => {
  const { db, cleanup } = openTestDb();
  const tmpDir = mkdtempSync(join(tmpdir(), 'qmd-pipeline-md-'));

  const restore = mockFetch(withHealthz((_url, init) => {
    const body = JSON.parse(init?.body as string) as { texts: string[] };
    return makeEmbedResponse(body.texts.length);
  }));

  try {
    const filePath = join(tmpDir, 'test.md');
    const content = [
      '---',
      'title: Test Document',
      '---',
      '',
      '# Introduction',
      '',
      'This is a test paragraph with some content for chunking.',
      '',
      '## Section Two',
      '',
      'Another paragraph in a second section.',
    ].join('\n');

    writeFileSync(filePath, content, 'utf8');

    const mtime = Date.now();
    const config = makeConfig();

    await indexFile(db, filePath, 'docs/test.md', mtime, config, undefined, []);

    // Verify chunks were inserted
    const chunks = db.prepare('SELECT * FROM chunks WHERE file_path = ?').all('docs/test.md') as Array<Record<string, unknown>>;
    assert.ok(chunks.length >= 1, `Expected at least 1 chunk, got ${chunks.length}`);

    // Verify file hash is stored
    const firstChunk = chunks[0];
    assert.ok(typeof firstChunk['file_hash'] === 'string', 'file_hash should be a string');
    assert.match(firstChunk['file_hash'] as string, /^[0-9a-f]{64}$/);

    // Verify vector rows were inserted (one per chunk)
    const vecCount = (db.prepare('SELECT COUNT(*) AS cnt FROM chunks_vec').get() as { cnt: number }).cnt;
    assert.equal(vecCount, chunks.length, 'Each chunk should have a corresponding vector');
  } finally {
    restore();
    cleanup();
    rmSync(tmpDir, { force: true, recursive: true });
  }
});

test('indexFile skips unchanged file on second call', async () => {
  const { db, cleanup } = openTestDb();
  const tmpDir = mkdtempSync(join(tmpdir(), 'qmd-pipeline-skip-'));

  let embedCallCount = 0;

  const restore = mockFetch(withHealthz((_url, init) => {
    const body = JSON.parse(init?.body as string) as { texts: string[] };
    embedCallCount += 1;
    return makeEmbedResponse(body.texts.length);
  }));

  try {
    const filePath = join(tmpDir, 'unchanged.md');
    const content = '# Stable Doc\n\nThis document does not change between runs.\n';
    writeFileSync(filePath, content, 'utf8');

    const mtime = Date.now();
    const config = makeConfig();

    // First index — should call embed
    await indexFile(db, filePath, 'stable.md', mtime, config, undefined, []);
    const callsAfterFirst = embedCallCount;
    assert.ok(callsAfterFirst >= 1, 'embed should be called on first index');

    // Count chunks after first pass
    const chunksFirst = (db.prepare('SELECT COUNT(*) AS cnt FROM chunks WHERE file_path = ?').get('stable.md') as { cnt: number }).cnt;

    // Second index of the same file without changes — should skip
    await indexFile(db, filePath, 'stable.md', mtime, config, undefined, []);
    assert.equal(embedCallCount, callsAfterFirst, 'embed should NOT be called again for unchanged file');

    // Chunk count should be the same
    const chunksSecond = (db.prepare('SELECT COUNT(*) AS cnt FROM chunks WHERE file_path = ?').get('stable.md') as { cnt: number }).cnt;
    assert.equal(chunksSecond, chunksFirst, 'chunk count should be unchanged after skip');
  } finally {
    restore();
    cleanup();
    rmSync(tmpDir, { force: true, recursive: true });
  }
});

test('indexFile replaces chunks when file content changes', async () => {
  const { db, cleanup } = openTestDb();
  const tmpDir = mkdtempSync(join(tmpdir(), 'qmd-pipeline-update-'));

  const restore = mockFetch(withHealthz((_url, init) => {
    const body = JSON.parse(init?.body as string) as { texts: string[] };
    return makeEmbedResponse(body.texts.length);
  }));

  try {
    const filePath = join(tmpDir, 'changing.md');
    const config = makeConfig();

    // Write v1
    writeFileSync(filePath, '# Version 1\n\nFirst version of the document.\n', 'utf8');
    await indexFile(db, filePath, 'changing.md', Date.now(), config, undefined, []);
    const hashV1 = ((db.prepare('SELECT file_hash FROM chunks WHERE file_path = ? LIMIT 1').get('changing.md')) as { file_hash: string } | undefined)?.file_hash;

    // Write v2 (different content → different hash)
    writeFileSync(filePath, '# Version 2\n\nSecond version with different content.\n', 'utf8');
    await indexFile(db, filePath, 'changing.md', Date.now() + 1, config, undefined, []);
    const hashV2 = ((db.prepare('SELECT file_hash FROM chunks WHERE file_path = ? LIMIT 1').get('changing.md')) as { file_hash: string } | undefined)?.file_hash;

    assert.ok(hashV1 !== undefined, 'v1 hash should be set');
    assert.ok(hashV2 !== undefined, 'v2 hash should be set');
    assert.notEqual(hashV1, hashV2, 'hash should differ after content change');

    // All chunks should now carry the v2 hash
    const staleChunks = db.prepare('SELECT COUNT(*) AS cnt FROM chunks WHERE file_path = ? AND file_hash = ?').get('changing.md', hashV1) as { cnt: number };
    assert.equal(staleChunks.cnt, 0, 'no chunks with old hash should remain');
  } finally {
    restore();
    cleanup();
    rmSync(tmpDir, { force: true, recursive: true });
  }
});

test('indexFile writes failed_files row when embed call fails', async () => {
  const { db, cleanup } = openTestDb();
  const tmpDir = mkdtempSync(join(tmpdir(), 'qmd-pipeline-fail-'));

  const restore = mockFetch(withHealthz((_url) => {
    return new Response('Internal Server Error', { status: 500 });
  }));

  try {
    const filePath = join(tmpDir, 'error.md');
    writeFileSync(filePath, '# Error Doc\n\nContent that will fail to embed.\n', 'utf8');

    const config = makeConfig();
    const mtime = Date.now();

    let caughtError: Error | undefined;
    try {
      await indexFile(db, filePath, 'error.md', mtime, config, undefined, []);
    } catch (err) {
      caughtError = err as Error;
    }

    assert.ok(caughtError !== undefined, 'indexFile should rethrow the embed error');

    // Verify failed_files row was written
    const row = db.prepare('SELECT * FROM failed_files WHERE file_path = ?').get('error.md') as Record<string, unknown> | undefined;
    assert.ok(row !== undefined, 'failed_files should contain a row for the errored file');
    assert.ok(typeof row['error'] === 'string' && (row['error'] as string).length > 0, 'error message should be set');
  } finally {
    restore();
    cleanup();
    rmSync(tmpDir, { force: true, recursive: true });
  }
});

test('indexFile: sidecar embed error mid-batch — earlier batches retained, no partial commit from failed batch', async () => {
  const { db, cleanup } = openTestDb();
  const tmpDir = mkdtempSync(join(tmpdir(), 'qmd-pipeline-midbatch-'));

  // Build a document with enough paragraphs to produce at least 2 embed batches
  // (EMBED_BATCH_SIZE = 16 chunks per batch).  We generate 20 sections so the
  // chunker produces >16 chunks and we hit a second batch.
  const sections = Array.from({ length: 20 }, (_, i) =>
    [`## Section ${i + 1}`, '', `Paragraph ${i + 1}: content for testing mid-batch failure isolation with enough text to form a chunk.`].join('\n'),
  );
  const content = ['# Big Document', '', ...sections].join('\n\n');

  let embedCallCount = 0;

  const restore = mockFetch(withHealthz((_url, init) => {
    embedCallCount += 1;
    const body = JSON.parse(init?.body as string) as { texts: string[] };

    // Succeed on the first embed call, fail on the second (mid-batch).
    if (embedCallCount === 1) {
      return makeEmbedResponse(body.texts.length);
    }

    return new Response('Embed service error', { status: 500 });
  }));

  try {
    const filePath = join(tmpDir, 'big.md');
    writeFileSync(filePath, content, 'utf8');

    const config = makeConfig();
    const mtime = Date.now();

    let caughtError: Error | undefined;
    try {
      await indexFile(db, filePath, 'big.md', mtime, config, undefined, []);
    } catch (err) {
      caughtError = err as Error;
    }

    assert.ok(caughtError !== undefined, 'indexFile should rethrow the embed error');
    assert.ok(embedCallCount >= 2, `Expected at least 2 embed calls, got ${embedCallCount}`);

    // Earlier batches (batch 1) should be committed and retained.
    const chunksAfterFailure = (
      db.prepare('SELECT COUNT(*) AS cnt FROM chunks WHERE file_path = ?').get('big.md') as { cnt: number }
    ).cnt;
    assert.ok(
      chunksAfterFailure > 0,
      `Expected earlier-batch chunks to be retained after mid-batch failure, got ${chunksAfterFailure}`,
    );

    // Vector rows must exactly match retained chunk rows (no partial commits from
    // the failed batch — i.e., no chunk rows without a corresponding vector).
    const vecCount = (db.prepare('SELECT COUNT(*) AS cnt FROM chunks_vec').get() as { cnt: number }).cnt;
    assert.equal(
      vecCount,
      chunksAfterFailure,
      'Vector count must equal chunk count — no partial rows from the failed batch',
    );

    // failed_files must have a row keyed to 'big.md'.
    const failedRow = db
      .prepare('SELECT * FROM failed_files WHERE file_path = ?')
      .get('big.md') as Record<string, unknown> | undefined;
    assert.ok(failedRow !== undefined, 'failed_files should contain a row for big.md');
    assert.ok(
      typeof failedRow['error'] === 'string' && (failedRow['error'] as string).length > 0,
      'error field should be non-empty',
    );
  } finally {
    restore();
    cleanup();
    rmSync(tmpDir, { force: true, recursive: true });
  }
});

test('indexFile clears failed_files entry after successful reindex', async () => {
  const { db, cleanup } = openTestDb();
  const tmpDir = mkdtempSync(join(tmpdir(), 'qmd-pipeline-clear-fail-'));

  let callCount = 0;
  // First call: fail embed; second call: succeed.
  const restore = mockFetch(withHealthz((_url, init) => {
    callCount += 1;
    if (callCount === 1) {
      return new Response('Internal Server Error', { status: 500 });
    }
    const body = JSON.parse(init?.body as string) as { texts: string[] };
    return makeEmbedResponse(body.texts.length);
  }));

  try {
    const filePath = join(tmpDir, 'retry.md');
    writeFileSync(filePath, '# Retry\n\nContent.\n', 'utf8');
    const mtime = Date.now();
    const config = makeConfig();

    // First pass — embed fails → failed_files row written.
    try {
      await indexFile(db, filePath, 'retry.md', mtime, config, undefined, []);
    } catch {
      // expected
    }

    const before = db.prepare('SELECT * FROM failed_files WHERE file_path = ?').get('retry.md') as Record<string, unknown> | undefined;
    assert.ok(before !== undefined, 'failed_files row should exist after failure');

    // Second pass — embed succeeds → failed_files row must be cleared.
    // Write new content so hash changes and isFileUnchanged returns false.
    writeFileSync(filePath, '# Retry Updated\n\nNew content.\n', 'utf8');
    await indexFile(db, filePath, 'retry.md', mtime + 1, config, undefined, []);

    const after = db.prepare('SELECT * FROM failed_files WHERE file_path = ?').get('retry.md') as Record<string, unknown> | undefined;
    assert.equal(after, undefined, 'failed_files row should be cleared after successful reindex');
  } finally {
    restore();
    cleanup();
    rmSync(tmpDir, { force: true, recursive: true });
  }
});

test('indexFile handles mixed corpus with multiple .md files', async () => {
  const { db, cleanup } = openTestDb();
  const tmpDir = mkdtempSync(join(tmpdir(), 'qmd-pipeline-corpus-'));

  const restore = mockFetch(withHealthz((_url, init) => {
    const body = JSON.parse(init?.body as string) as { texts: string[] };
    return makeEmbedResponse(body.texts.length);
  }));

  try {
    const files = [
      { name: 'doc1.md', content: '# Document One\n\nFirst document content.\n' },
      { name: 'doc2.md', content: '# Document Two\n\nSecond document with more content.\n' },
      { name: 'doc3.qmd', content: '---\ntitle: QMD Doc\n---\n\n# QMD Section\n\nQuarto document.\n' },
    ];

    const config = makeConfig();
    const mtime = Date.now();

    for (const { name, content } of files) {
      const filePath = join(tmpDir, name);
      writeFileSync(filePath, content, 'utf8');
      await indexFile(db, filePath, name, mtime, config, undefined, []);
    }

    // All files should be indexed
    const distinctFiles = db.prepare('SELECT COUNT(DISTINCT file_path) AS cnt FROM chunks').get() as { cnt: number };
    assert.equal(distinctFiles.cnt, files.length, `Expected ${files.length} distinct file paths`);

    // Each file should have at least one chunk and vector
    const totalChunks = (db.prepare('SELECT COUNT(*) AS cnt FROM chunks').get() as { cnt: number }).cnt;
    const totalVecs = (db.prepare('SELECT COUNT(*) AS cnt FROM chunks_vec').get() as { cnt: number }).cnt;
    assert.ok(totalChunks >= files.length, 'At least one chunk per file');
    assert.equal(totalVecs, totalChunks, 'Vectors should match chunks');
  } finally {
    restore();
    cleanup();
    rmSync(tmpDir, { force: true, recursive: true });
  }
});
