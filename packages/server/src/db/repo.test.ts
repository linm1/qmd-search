/**
 * Focused tests for repo.ts helpers.
 *
 * Each test opens a fresh in-memory database that has been migrated with the
 * production schema so the triggers and virtual tables are present.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import Database from 'better-sqlite3';
import { load as loadSqliteVec } from 'sqlite-vec';

import type { Chunk } from '@qmd-search/core';

import {
  batchInsertChunksAndVectors,
  deleteChunksByFilePath,
  getActiveJob,
  getRecentFailures,
  getStatusCounts,
  getDistinctValues,
  insertChunk,
  insertVector,
  resetFailedFile,
  updateJobProgress,
  upsertFailedFile,
  upsertJob,
  withTransaction,
  type Job,
} from './repo.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const SCHEMA_SQL_URL = new URL('./schema.sql', import.meta.url);
import { readFileSync } from 'node:fs';
const SCHEMA_SQL = readFileSync(SCHEMA_SQL_URL, 'utf8');

/**
 * Open a temporary on-disk DB (in-memory databases do not support the
 * sqlite-vec extension in all builds), apply the schema, and return the handle
 * plus a cleanup callback.
 */
function openTestDb(): { db: Database.Database; cleanup: () => void } {
  const tempDir = mkdtempSync(join(tmpdir(), 'qmd-repo-test-'));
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

/** A zeroed-out 1024-element embedding vector. */
function zeroVector(): number[] {
  return new Array<number>(1024).fill(0);
}

// ---------------------------------------------------------------------------
// withTransaction
// ---------------------------------------------------------------------------

test('withTransaction: commits on success and rolls back on throw', () => {
  const { db, cleanup } = openTestDb();

  try {
    // Successful transaction – row should be present afterwards.
    withTransaction(db, () => {
      insertChunk(db, makeChunk({ id: 'a#0', filePath: 'a.qmd' }));
    });

    const countAfterSuccess = (
      db.prepare('SELECT COUNT(*) AS n FROM chunks').get() as { n: number }
    ).n;
    assert.equal(countAfterSuccess, 1);

    // Failing transaction – no new rows should be committed.
    assert.throws(() => {
      withTransaction(db, () => {
        insertChunk(db, makeChunk({ id: 'b#0', filePath: 'b.qmd' }));
        throw new Error('deliberate failure');
      });
    }, /deliberate failure/);

    const countAfterRollback = (
      db.prepare('SELECT COUNT(*) AS n FROM chunks').get() as { n: number }
    ).n;
    assert.equal(countAfterRollback, 1, 'rolled-back row must not persist');
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// Job lifecycle
// ---------------------------------------------------------------------------

test('job lifecycle: queued → running → done', () => {
  const { db, cleanup } = openTestDb();

  try {
    const job: Job = {
      id: 'job-1',
      kind: 'reindex',
      status: 'queued',
      totalFiles: 10,
      doneFiles: 0,
      totalChunks: 0,
      currentFile: null,
      error: null,
      startedAt: Date.now(),
      finishedAt: null,
    };

    upsertJob(db, job);

    const active1 = getActiveJob(db);
    assert.ok(active1 !== null, 'should find queued job');
    assert.equal(active1.id, 'job-1');
    assert.equal(active1.status, 'queued');

    // Transition to running
    updateJobProgress(db, 'job-1', { status: 'running', currentFile: 'file.qmd' });

    const active2 = getActiveJob(db);
    assert.ok(active2 !== null);
    assert.equal(active2.status, 'running');
    assert.equal(active2.currentFile, 'file.qmd');

    // Transition to done
    const finishedAt = Date.now();
    updateJobProgress(db, 'job-1', {
      status: 'done',
      doneFiles: 10,
      totalChunks: 50,
      currentFile: null,
      finishedAt,
    });

    const active3 = getActiveJob(db);
    assert.equal(active3, null, 'no active job after done');

    // Verify stored fields
    const row = db.prepare('SELECT * FROM jobs WHERE id = ?').get('job-1') as {
      status: string;
      done_files: number;
      total_chunks: number;
      current_file: string | null;
      finished_at: number;
    };
    assert.equal(row.status, 'done');
    assert.equal(row.done_files, 10);
    assert.equal(row.total_chunks, 50);
    assert.equal(row.current_file, null);
    assert.equal(row.finished_at, finishedAt);
  } finally {
    cleanup();
  }
});

test('upsertJob replaces an existing job', () => {
  const { db, cleanup } = openTestDb();

  try {
    const base: Job = {
      id: 'job-2',
      kind: 'incremental',
      status: 'queued',
      totalFiles: 0,
      doneFiles: 0,
      totalChunks: 0,
      currentFile: null,
      error: null,
      startedAt: 1000,
      finishedAt: null,
    };

    upsertJob(db, base);
    upsertJob(db, { ...base, status: 'failed', error: 'disk full', finishedAt: 2000 });

    const row = db.prepare('SELECT status, error, finished_at FROM jobs WHERE id = ?').get(
      'job-2',
    ) as { status: string; error: string; finished_at: number };

    assert.equal(row.status, 'failed');
    assert.equal(row.error, 'disk full');
    assert.equal(row.finished_at, 2000);
  } finally {
    cleanup();
  }
});

test('updateJobProgress: throws when job id does not exist', () => {
  const { db, cleanup } = openTestDb();

  try {
    assert.throws(
      () => updateJobProgress(db, 'nonexistent-job', { status: 'running' }),
      /updateJobProgress: job 'nonexistent-job' not found/,
    );
  } finally {
    cleanup();
  }
});

test('getActiveJob returns null when only failed/done jobs exist', () => {
  const { db, cleanup } = openTestDb();

  try {
    upsertJob(db, {
      id: 'j1',
      kind: 'reindex',
      status: 'done',
      totalFiles: 1,
      doneFiles: 1,
      totalChunks: 5,
      currentFile: null,
      error: null,
      startedAt: 1000,
      finishedAt: 2000,
    });

    assert.equal(getActiveJob(db), null);
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// failed_files helpers
// ---------------------------------------------------------------------------

test('upsertFailedFile: inserts new record with retry_count = 0', () => {
  const { db, cleanup } = openTestDb();

  try {
    upsertFailedFile(db, 'a.qmd', 1000, 'parse error');

    const row = db
      .prepare('SELECT retry_count, file_mtime, error FROM failed_files WHERE file_path = ?')
      .get('a.qmd') as { retry_count: number; file_mtime: number; error: string };

    assert.equal(row.retry_count, 0);
    assert.equal(row.file_mtime, 1000);
    assert.equal(row.error, 'parse error');
  } finally {
    cleanup();
  }
});

test('upsertFailedFile: increments retry_count when mtime is unchanged', () => {
  const { db, cleanup } = openTestDb();

  try {
    upsertFailedFile(db, 'b.qmd', 2000, 'err1');
    upsertFailedFile(db, 'b.qmd', 2000, 'err2');
    upsertFailedFile(db, 'b.qmd', 2000, 'err3');

    const row = db
      .prepare('SELECT retry_count FROM failed_files WHERE file_path = ?')
      .get('b.qmd') as { retry_count: number };

    assert.equal(row.retry_count, 2);
  } finally {
    cleanup();
  }
});

test('upsertFailedFile: resets retry_count to 0 when mtime changes', () => {
  const { db, cleanup } = openTestDb();

  try {
    upsertFailedFile(db, 'c.qmd', 3000, 'err');
    upsertFailedFile(db, 'c.qmd', 3000, 'err');
    // retry_count is now 1

    // File changed on disk → new mtime
    upsertFailedFile(db, 'c.qmd', 4000, 'new error');

    const row = db
      .prepare('SELECT retry_count, file_mtime FROM failed_files WHERE file_path = ?')
      .get('c.qmd') as { retry_count: number; file_mtime: number };

    assert.equal(row.retry_count, 0, 'retry_count must reset when mtime changes');
    assert.equal(row.file_mtime, 4000);
  } finally {
    cleanup();
  }
});

test('resetFailedFile: removes the record', () => {
  const { db, cleanup } = openTestDb();

  try {
    upsertFailedFile(db, 'd.qmd', 5000, 'err');
    resetFailedFile(db, 'd.qmd');

    const row = db
      .prepare('SELECT * FROM failed_files WHERE file_path = ?')
      .get('d.qmd');

    assert.equal(row, undefined, 'record should be gone after reset');
  } finally {
    cleanup();
  }
});

test('getRecentFailures: returns most-recent entries up to limit', () => {
  const { db, cleanup } = openTestDb();

  try {
    // Insert three failures with increasing last_attempt_at values
    db.prepare(
      `INSERT INTO failed_files(file_path, file_mtime, error, retry_count, last_attempt_at)
       VALUES ('x.qmd', 1, 'e', 0, 100),
              ('y.qmd', 1, 'e', 0, 200),
              ('z.qmd', 1, 'e', 0, 300)`,
    ).run();

    const all = getRecentFailures(db);
    assert.equal(all.length, 3);
    assert.equal(all[0].filePath, 'z.qmd', 'most recent first');

    const limited = getRecentFailures(db, 2);
    assert.equal(limited.length, 2);
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// deleteChunksByFilePath
// ---------------------------------------------------------------------------

test('deleteChunksByFilePath: removes from chunks, FTS, and vec tables', () => {
  const { db, cleanup } = openTestDb();

  try {
    const chunk = makeChunk();
    insertChunk(db, chunk);
    insertVector(db, chunk.id, zeroVector());

    // Verify presence
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS n FROM chunks').get() as { n: number }).n,
      1,
    );
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS n FROM chunks_vec').get() as { n: number }).n,
      1,
    );

    deleteChunksByFilePath(db, 'test/file.qmd');

    assert.equal(
      (db.prepare('SELECT COUNT(*) AS n FROM chunks').get() as { n: number }).n,
      0,
      'chunk row should be removed',
    );
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS n FROM chunks_vec').get() as { n: number }).n,
      0,
      'vec row should be removed',
    );

    // FTS: query the shadow table directly – the DELETE trigger fires an FTS
    // 'delete' command so the FTS index should contain no matching terms.
    const ftsCount = (
      db
        .prepare("SELECT COUNT(*) AS n FROM chunks_fts WHERE embed_text MATCH 'Hello'")
        .get() as { n: number }
    ).n;
    assert.equal(ftsCount, 0, 'FTS entry should be removed');
  } finally {
    cleanup();
  }
});

test('deleteChunksByFilePath: no-op when file has no chunks', () => {
  const { db, cleanup } = openTestDb();

  try {
    // Should not throw when there are no matching rows
    assert.doesNotThrow(() => deleteChunksByFilePath(db, 'nonexistent.qmd'));
  } finally {
    cleanup();
  }
});

test('deleteChunksByFilePath: only removes chunks for the specified file', () => {
  const { db, cleanup } = openTestDb();

  try {
    insertChunk(db, makeChunk({ id: 'f1.qmd#0', filePath: 'f1.qmd' }));
    insertChunk(db, makeChunk({ id: 'f2.qmd#0', filePath: 'f2.qmd' }));

    deleteChunksByFilePath(db, 'f1.qmd');

    const remaining = (
      db.prepare('SELECT COUNT(*) AS n FROM chunks').get() as { n: number }
    ).n;
    assert.equal(remaining, 1, 'only f1.qmd chunks should be deleted');

    const remaining2 = db
      .prepare('SELECT file_path FROM chunks')
      .get() as { file_path: string };
    assert.equal(remaining2.file_path, 'f2.qmd');
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// batchInsertChunksAndVectors atomicity
// ---------------------------------------------------------------------------

test('batchInsertChunksAndVectors: inserts all rows atomically', () => {
  const { db, cleanup } = openTestDb();

  try {
    const chunks = [
      makeChunk({ id: 'b#0', filePath: 'b.qmd', chunkIndex: 0 }),
      makeChunk({ id: 'b#1', filePath: 'b.qmd', chunkIndex: 1 }),
    ];
    const vectors = [zeroVector(), zeroVector()];

    batchInsertChunksAndVectors(db, chunks, vectors);

    assert.equal(
      (db.prepare('SELECT COUNT(*) AS n FROM chunks').get() as { n: number }).n,
      2,
    );
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS n FROM chunks_vec').get() as { n: number }).n,
      2,
    );
  } finally {
    cleanup();
  }
});

test('batchInsertChunksAndVectors: rolls back on duplicate-key error', () => {
  const { db, cleanup } = openTestDb();

  try {
    // Insert the first chunk so the second batch will violate PRIMARY KEY.
    insertChunk(db, makeChunk({ id: 'dup#0', filePath: 'dup.qmd' }));

    const chunkCount1 = (db.prepare('SELECT COUNT(*) AS n FROM chunks').get() as { n: number }).n;

    // Second batch contains the same id → should be fully rolled back.
    assert.throws(() => {
      batchInsertChunksAndVectors(
        db,
        [makeChunk({ id: 'new#0', filePath: 'new.qmd', chunkIndex: 0 }), makeChunk({ id: 'dup#0', filePath: 'dup.qmd', chunkIndex: 0 })],
        [zeroVector(), zeroVector()],
      );
    });

    const chunkCount2 = (db.prepare('SELECT COUNT(*) AS n FROM chunks').get() as { n: number }).n;
    assert.equal(chunkCount2, chunkCount1, 'partial inserts must be rolled back');
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// getStatusCounts
// ---------------------------------------------------------------------------

test('getStatusCounts: returns zeros on empty database', () => {
  const { db, cleanup } = openTestDb();

  try {
    const counts = getStatusCounts(db);
    assert.equal(counts.totalFiles, 0);
    assert.equal(counts.totalChunks, 0);
    assert.equal(counts.lastIndexedAt, null);
  } finally {
    cleanup();
  }
});

test('getStatusCounts: returns correct aggregates', () => {
  const { db, cleanup } = openTestDb();

  try {
    insertChunk(db, makeChunk({ id: 'f1#0', filePath: 'f1.qmd', fileMtime: 1000 }));
    insertChunk(db, makeChunk({ id: 'f1#1', filePath: 'f1.qmd', fileMtime: 1000 }));
    insertChunk(db, makeChunk({ id: 'f2#0', filePath: 'f2.qmd', fileMtime: 2000 }));

    const counts = getStatusCounts(db);
    assert.equal(counts.totalFiles, 2);
    assert.equal(counts.totalChunks, 3);
    assert.equal(counts.lastIndexedAt, 2000);
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// getDistinctValues
// ---------------------------------------------------------------------------

test('getDistinctValues: extracts meta_json fields correctly', () => {
  const { db, cleanup } = openTestDb();

  try {
    insertChunk(
      db,
      makeChunk({ id: 'g1#0', filePath: 'g1.qmd', meta: { docType: 'report', study: 'STUDY-A', status: 'draft' } }),
    );
    insertChunk(
      db,
      makeChunk({ id: 'g2#0', filePath: 'g2.qmd', meta: { docType: 'protocol', study: 'STUDY-A', status: 'final' } }),
    );
    insertChunk(
      db,
      makeChunk({ id: 'g3#0', filePath: 'g3.qmd', meta: {} }),
    );

    const dv = getDistinctValues(db);
    assert.deepEqual(dv.docType, ['protocol', 'report']);
    assert.deepEqual(dv.study, ['STUDY-A']);
    assert.deepEqual(dv.status, ['draft', 'final']);
  } finally {
    cleanup();
  }
});
