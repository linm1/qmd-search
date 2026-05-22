/**
 * Targeted tests for the M4.4 startup scan logic.
 *
 * We test `runStartupScan` directly rather than `startWatcher` because the
 * live chokidar watcher requires a running filesystem and is hard to verify
 * deterministically in unit tests.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import Database from 'better-sqlite3';
import { load as loadSqliteVec } from 'sqlite-vec';

import { runStartupScan } from './watcher.js';
import type { ServerConfig } from '../config.js';

// ---------------------------------------------------------------------------
// Schema + DB helpers
// ---------------------------------------------------------------------------

const SCHEMA_SQL_URL = new URL('../db/schema.sql', import.meta.url);
const SCHEMA_SQL = readFileSync(SCHEMA_SQL_URL, 'utf8');

function openTestDb(tempDir: string): Database.Database {
  const db = new Database(join(tempDir, 'test.db'));
  loadSqliteVec(db);
  db.pragma('journal_mode = WAL');
  db.exec(SCHEMA_SQL);
  return db;
}

function makeConfig(corpusRoot: string, overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    corpusRoot,
    dbPath: join(corpusRoot, 'test.db'),
    port: 7332,
    extractorUrl: 'http://127.0.0.1:7333',
    lightMode: false,
    extractTimeoutMs: 5000,
    rerankDtype: 'fp16',
    logQueries: false,
    queryLogPath: join(corpusRoot, 'queries.jsonl'),
    autoReindexOnModelChange: false,
    logLevel: 'info',
    modelsJsonPath: '/tmp/models.json',
    schemaVersion: '1',
    extractorCacheDir: join(corpusRoot, 'extractor-cache'),
    ...overrides,
  };
}

/**
 * Best-effort async cleanup that swallows EPERM on Windows (file handle
 * released slightly after db.close() due to OS buffering).
 */
async function cleanup(dir: string): Promise<void> {
  try {
    await rm(dir, { recursive: true, force: true });
  } catch {
    // Non-fatal: temp dirs are cleaned up by the OS eventually.
  }
}

// ---------------------------------------------------------------------------
// Seed a fake chunk row directly without going through indexFile.
// We only need the file_path and file_mtime columns for startup-scan testing.
// ---------------------------------------------------------------------------

function seedChunkRow(db: Database.Database, relPath: string, mtimeMs: number): void {
  db.prepare(
    `INSERT INTO chunks
       (id, file_path, file_mtime, file_hash, chunk_index, type, lang,
        heading_path, doc_title, text, embed_text, token_count, meta_json)
     VALUES
       (?, ?, ?, ?, 0, 'prose', NULL, '[]', NULL, 'test', 'test', 1, '{}')`,
  ).run(
    `chunk-${Math.random().toString(36).slice(2)}`,
    relPath,
    mtimeMs,
    'deadbeef'.repeat(8), // 64-char fake hash
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('runStartupScan deletes chunk rows for files no longer on disk', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'qmd-watcher-del-'));
  const db = openTestDb(tempDir);
  const corpusRoot = join(tempDir, 'corpus');
  mkdirSync(corpusRoot, { recursive: true });

  try {
    // Seed a chunk row for a non-existent file.
    const ghostRelPath = 'deleted/ghost.md';
    seedChunkRow(db, ghostRelPath, Date.now() - 10_000);

    // Verify the row exists before the scan.
    const before = db
      .prepare('SELECT COUNT(*) AS n FROM chunks WHERE file_path = ?')
      .get(ghostRelPath) as { n: number };
    assert.equal(before.n, 1, 'seed chunk should exist before scan');

    const config = makeConfig(corpusRoot);

    // runStartupScan should remove the ghost row because the file is missing.
    await runStartupScan(db, config);

    const after = db
      .prepare('SELECT COUNT(*) AS n FROM chunks WHERE file_path = ?')
      .get(ghostRelPath) as { n: number };
    assert.equal(after.n, 0, 'ghost chunk should be deleted after scan');
  } finally {
    db.close();
    await cleanup(tempDir);
  }
});

test('runStartupScan skips reindex when file mtime has not changed', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'qmd-watcher-mtime-'));
  const db = openTestDb(tempDir);
  const corpusRoot = join(tempDir, 'corpus');
  mkdirSync(corpusRoot, { recursive: true });

  // Track indexFile calls via a mock fetch that would be hit if embed is called.
  let fetchCallCount = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_input: string | URL | Request) => {
    fetchCallCount += 1;
    return new Response(JSON.stringify({ vectors: [] }), { status: 200 });
  };

  try {
    // Write a real file to disk.
    const absFilePath = join(corpusRoot, 'present.md');
    writeFileSync(absFilePath, '# Hello\n\nsome content', 'utf8');

    const { mtimeMs } = await stat(absFilePath);

    // Seed a chunk row with an mtime HIGHER than the file's current mtime,
    // simulating a "file not changed since last index".
    const relPath = 'present.md';
    seedChunkRow(db, relPath, mtimeMs + 10_000);

    const config = makeConfig(corpusRoot);
    await runStartupScan(db, config);

    // Because disk mtime < stored mtime, indexFile should NOT have been called,
    // meaning no embed fetch occurred.
    assert.equal(fetchCallCount, 0, 'embed should not be called when file is up-to-date');

    // The row should still exist (not deleted, file is on disk).
    const row = db
      .prepare('SELECT COUNT(*) AS n FROM chunks WHERE file_path = ?')
      .get(relPath) as { n: number };
    assert.equal(row.n, 1, 'existing chunk for on-disk file should be preserved');
  } finally {
    globalThis.fetch = originalFetch;
    db.close();
    await cleanup(tempDir);
  }
});

test('runStartupScan preserves chunk rows for files that still exist on disk', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'qmd-watcher-keep-'));
  const db = openTestDb(tempDir);
  const corpusRoot = join(tempDir, 'corpus');
  mkdirSync(corpusRoot, { recursive: true });

  try {
    // Write a real file.
    const absFilePath = join(corpusRoot, 'keep.md');
    writeFileSync(absFilePath, '# Keep\n\nshould survive', 'utf8');

    // Seed a chunk row with mtime in the future (so mtime check skips reindex).
    const relPath = 'keep.md';
    seedChunkRow(db, relPath, Date.now() + 100_000);

    const config = makeConfig(corpusRoot);
    await runStartupScan(db, config);

    // Row should NOT have been deleted because the file exists on disk.
    const row = db
      .prepare('SELECT COUNT(*) AS n FROM chunks WHERE file_path = ?')
      .get(relPath) as { n: number };
    assert.equal(row.n, 1, 'chunk for existing file must not be deleted');
  } finally {
    db.close();
    await cleanup(tempDir);
  }
});
