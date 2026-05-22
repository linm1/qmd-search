/**
 * Tests for filter compilation, BM25 query shape, and dense query shape.
 *
 * Each test that hits the database opens a fresh on-disk temporary DB
 * (in-memory databases can have issues with sqlite-vec in some builds),
 * applies the production schema, seeds data, and cleans up afterwards.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import Database from 'better-sqlite3';
import { load as loadSqliteVec } from 'sqlite-vec';

import type { Chunk, SearchFilters } from '@qmd-search/core';

import { insertChunk, insertVector } from '../db/repo.js';
import { bm25Search } from './bm25.js';
import { denseSearch } from './dense.js';
import { buildFilterClause } from './filters.js';

// ---------------------------------------------------------------------------
// DB helpers
// ---------------------------------------------------------------------------

const SCHEMA_SQL = readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8');

function openTestDb(): { db: Database.Database; cleanup: () => void } {
  const tempDir = mkdtempSync(join(tmpdir(), 'qmd-search-test-'));
  const db = new Database(join(tempDir, 'test.db'));

  loadSqliteVec(db);
  db.pragma('journal_mode = WAL');
  db.exec(SCHEMA_SQL);

  const cleanup = (): void => {
    db.close();
    rmSync(tempDir, { force: true, recursive: true });
  };

  return { db, cleanup };
}

function makeChunk(overrides: Partial<Chunk> = {}): Chunk {
  return {
    id: 'test/file.qmd#0',
    filePath: 'test/file.qmd',
    fileMtime: 1_700_000_000_000,
    fileHash: 'abc123',
    chunkIndex: 0,
    type: 'prose',
    lang: null,
    headingPath: ['Intro'],
    docTitle: 'Test Doc',
    text: 'Hello world',
    embedText: 'Hello world',
    tokenCount: 2,
    meta: {},
    ...overrides,
  };
}

function zeroVector(): number[] {
  return new Array<number>(1024).fill(0);
}

// ---------------------------------------------------------------------------
// Filter compilation tests (no DB required)
// ---------------------------------------------------------------------------

test('buildFilterClause: empty filters returns empty clause and params', () => {
  const result = buildFilterClause({});
  assert.equal(result.clause, '');
  assert.deepEqual(result.params, []);
});

test('buildFilterClause: type only', () => {
  const filters: SearchFilters = { type: 'code' };
  const result = buildFilterClause(filters);
  assert.equal(result.clause, 'c.type = ?');
  assert.deepEqual(result.params, ['code']);
});

test('buildFilterClause: type and lang', () => {
  const filters: SearchFilters = { type: 'code', lang: 'python' };
  const result = buildFilterClause(filters);
  assert.equal(result.clause, 'c.type = ? AND c.lang = ?');
  assert.deepEqual(result.params, ['code', 'python']);
});

test('buildFilterClause: docType only', () => {
  const filters: SearchFilters = { docType: 'report' };
  const result = buildFilterClause(filters);
  assert.equal(result.clause, "json_extract(c.meta_json, '$.type') = ?");
  assert.deepEqual(result.params, ['report']);
});

test('buildFilterClause: study and status', () => {
  const filters: SearchFilters = { study: 'study-a', status: 'draft' };
  const result = buildFilterClause(filters);
  assert.equal(
    result.clause,
    "json_extract(c.meta_json, '$.study') = ? AND json_extract(c.meta_json, '$.status') = ?",
  );
  assert.deepEqual(result.params, ['study-a', 'draft']);
});

test('buildFilterClause: pathPrefix without trailing slash gets normalised', () => {
  const filters: SearchFilters = { pathPrefix: 'docs/reports' };
  const result = buildFilterClause(filters);
  assert.equal(result.clause, "c.file_path LIKE ? || '%' ESCAPE '\\'");
  assert.deepEqual(result.params, ['docs/reports/']);
});

test('buildFilterClause: pathPrefix with trailing slash is not doubled', () => {
  const filters: SearchFilters = { pathPrefix: 'docs/reports/' };
  const result = buildFilterClause(filters);
  assert.equal(result.clause, "c.file_path LIKE ? || '%' ESCAPE '\\'");
  assert.deepEqual(result.params, ['docs/reports/']);
});

test('buildFilterClause: pathGlob converts glob metacharacters to LIKE', () => {
  const filters: SearchFilters = { pathGlob: 'docs/*.qmd' };
  const result = buildFilterClause(filters);
  assert.equal(result.clause, "c.file_path LIKE ? ESCAPE '\\'");
  assert.deepEqual(result.params, ['docs/%.qmd']);
});

test('buildFilterClause: pathGlob ? becomes _', () => {
  const filters: SearchFilters = { pathGlob: 'docs/?.qmd' };
  const result = buildFilterClause(filters);
  assert.deepEqual(result.params, ['docs/_.qmd']);
});

test('buildFilterClause: pathPrefix and pathGlob are intersected (both applied)', () => {
  const filters: SearchFilters = {
    pathPrefix: 'docs',
    pathGlob: 'docs/*.qmd',
  };
  const result = buildFilterClause(filters);
  // Both conditions must appear joined by AND
  assert.ok(
    result.clause.includes('AND'),
    `expected AND in clause, got: ${result.clause}`,
  );
  assert.ok(
    result.clause.includes("c.file_path LIKE ? || '%'"),
    'pathPrefix condition missing',
  );
  assert.ok(
    result.clause.includes("c.file_path LIKE ? ESCAPE"),
    'pathGlob condition missing',
  );
  // 2 params: one for prefix, one for glob
  assert.equal(result.params.length, 2);
  assert.equal(result.params[0], 'docs/');
  assert.equal(result.params[1], 'docs/%.qmd');
});

test('buildFilterClause: all filters combined', () => {
  const filters: SearchFilters = {
    type: 'prose',
    lang: 'r',
    docType: 'analysis',
    study: 'cohort-1',
    status: 'final',
    pathPrefix: 'reports',
    pathGlob: 'reports/*.qmd',
  };
  const result = buildFilterClause(filters);
  assert.equal(result.params.length, 7);
});

// ---------------------------------------------------------------------------
// BM25 query shape tests
// ---------------------------------------------------------------------------

test('bm25Search: returns top hit for seeded data', () => {
  const { db, cleanup } = openTestDb();

  try {
    // Seed two chunks with distinct text so the FTS query is unambiguous.
    insertChunk(
      db,
      makeChunk({
        id: 'doc/a.qmd#0',
        filePath: 'doc/a.qmd',
        text: 'quarto render document pipeline',
        embedText: 'quarto render document pipeline',
      }),
    );
    insertChunk(
      db,
      makeChunk({
        id: 'doc/b.qmd#0',
        filePath: 'doc/b.qmd',
        text: 'unrelated content about widgets',
        embedText: 'unrelated content about widgets',
      }),
    );

    const hits = bm25Search(db, 'quarto', '', [], 5);

    assert.ok(hits.length >= 1, 'expected at least one hit');
    assert.equal(hits[0]!.id, 'doc/a.qmd#0', 'top hit should be the quarto chunk');
    assert.equal(hits[0]!.rank, 0, 'top hit rank must be 0');
  } finally {
    cleanup();
  }
});

test('bm25Search: filter restricts results', () => {
  const { db, cleanup } = openTestDb();

  try {
    insertChunk(
      db,
      makeChunk({
        id: 'doc/prose.qmd#0',
        filePath: 'doc/prose.qmd',
        type: 'prose',
        text: 'analysis workflow steps',
        embedText: 'analysis workflow steps',
      }),
    );
    insertChunk(
      db,
      makeChunk({
        id: 'doc/code.qmd#0',
        filePath: 'doc/code.qmd',
        type: 'code',
        lang: 'r',
        text: 'analysis code block',
        embedText: 'analysis code block',
      }),
    );

    const { clause, params } = buildFilterClause({ type: 'prose' });
    const hits = bm25Search(db, 'analysis', clause, params, 10);

    // Only the prose chunk should be returned.
    assert.ok(
      hits.every((h) => h.id === 'doc/prose.qmd#0'),
      'filter should exclude code chunk',
    );
    assert.equal(hits.length, 1);
  } finally {
    cleanup();
  }
});

test('bm25Search: returns empty array when no match', () => {
  const { db, cleanup } = openTestDb();

  try {
    insertChunk(db, makeChunk({ id: 'doc/a.qmd#0', filePath: 'doc/a.qmd' }));
    const hits = bm25Search(db, 'xyznonexistent', '', [], 5);
    assert.deepEqual(hits, []);
  } finally {
    cleanup();
  }
});

test('bm25Search: rank is sequential starting at 0', () => {
  const { db, cleanup } = openTestDb();

  try {
    for (let i = 0; i < 3; i++) {
      insertChunk(
        db,
        makeChunk({
          id: `doc/f${i}.qmd#0`,
          filePath: `doc/f${i}.qmd`,
          text: 'common search term repeated',
          embedText: 'common search term repeated',
          chunkIndex: i,
        }),
      );
    }

    const hits = bm25Search(db, 'common', '', [], 10);
    assert.ok(hits.length >= 1);
    hits.forEach((hit, idx) => {
      assert.equal(hit.rank, idx, `rank at position ${idx} should equal ${idx}`);
    });
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// Dense query shape tests
// ---------------------------------------------------------------------------

test('denseSearch: returns result list with correct structure for zero vectors', () => {
  const { db, cleanup } = openTestDb();

  try {
    const chunk = makeChunk({ id: 'doc/vec.qmd#0', filePath: 'doc/vec.qmd' });
    insertChunk(db, chunk);
    insertVector(db, chunk.id, zeroVector());

    const hits = denseSearch(db, zeroVector(), '', [], 5);

    assert.ok(Array.isArray(hits), 'result must be an array');
    assert.ok(hits.length >= 1, 'expected at least one hit');
    assert.equal(typeof hits[0]!.id, 'string', 'hit.id must be a string');
    assert.equal(typeof hits[0]!.rank, 'number', 'hit.rank must be a number');
    assert.equal(hits[0]!.rank, 0, 'first hit rank must be 0');
  } finally {
    cleanup();
  }
});

test('denseSearch: returns empty array when no vectors in DB', () => {
  const { db, cleanup } = openTestDb();

  try {
    // Chunk inserted but no vector
    insertChunk(db, makeChunk({ id: 'doc/novec.qmd#0', filePath: 'doc/novec.qmd' }));
    const hits = denseSearch(db, zeroVector(), '', [], 5);
    assert.deepEqual(hits, []);
  } finally {
    cleanup();
  }
});

test('denseSearch: filter restricts results', () => {
  const { db, cleanup } = openTestDb();

  try {
    const proseChunk = makeChunk({
      id: 'doc/prose.qmd#0',
      filePath: 'doc/prose.qmd',
      type: 'prose',
    });
    const codeChunk = makeChunk({
      id: 'doc/code.qmd#0',
      filePath: 'doc/code.qmd',
      type: 'code',
      lang: 'python',
      chunkIndex: 0,
    });

    insertChunk(db, proseChunk);
    insertVector(db, proseChunk.id, zeroVector());
    insertChunk(db, codeChunk);
    insertVector(db, codeChunk.id, zeroVector());

    const { clause, params } = buildFilterClause({ type: 'code' });
    const hits = denseSearch(db, zeroVector(), clause, params, 10);

    assert.equal(hits.length, 1, 'filter should return only the code chunk');
    assert.equal(hits[0]!.id, 'doc/code.qmd#0');
  } finally {
    cleanup();
  }
});

test('denseSearch: rank is sequential starting at 0', () => {
  const { db, cleanup } = openTestDb();

  try {
    for (let i = 0; i < 3; i++) {
      const c = makeChunk({
        id: `doc/v${i}.qmd#0`,
        filePath: `doc/v${i}.qmd`,
        chunkIndex: i,
      });
      insertChunk(db, c);
      insertVector(db, c.id, zeroVector());
    }

    const hits = denseSearch(db, zeroVector(), '', [], 10);
    assert.ok(hits.length >= 1);
    hits.forEach((hit, idx) => {
      assert.equal(hit.rank, idx, `rank at position ${idx} should be ${idx}`);
    });
  } finally {
    cleanup();
  }
});

test('denseSearch: topK limits result count', () => {
  const { db, cleanup } = openTestDb();

  try {
    for (let i = 0; i < 5; i++) {
      const c = makeChunk({
        id: `doc/lim${i}.qmd#0`,
        filePath: `doc/lim${i}.qmd`,
        chunkIndex: i,
      });
      insertChunk(db, c);
      insertVector(db, c.id, zeroVector());
    }

    const hits = denseSearch(db, zeroVector(), '', [], 3);
    assert.ok(hits.length <= 3, `expected at most 3 hits, got ${hits.length}`);
  } finally {
    cleanup();
  }
});
