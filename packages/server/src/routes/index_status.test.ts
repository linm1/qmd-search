/**
 * Route-level integration tests for:
 *   GET /index/status
 *   POST /reindex
 *
 * These tests build the Hono app, seed the DB directly, and drive the routes
 * via Hono's built-in `app.request()` helper — no live HTTP server needed.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import Database from 'better-sqlite3';
import { load as loadSqliteVec } from 'sqlite-vec';

import type { ServerConfig } from '../config.js';
import { upsertJob, type Job } from '../db/repo.js';
import { buildApp } from '../index.js';

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const SCHEMA_SQL = readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface TestContext {
  db: Database.Database;
  config: ServerConfig;
  tempDir: string;
}

function openTestContext(): TestContext {
  const tempDir = mkdtempSync(join(tmpdir(), 'qmd-routes-test-'));
  const dbPath = join(tempDir, 'test.db');

  const db = new Database(dbPath);
  loadSqliteVec(db);
  db.pragma('journal_mode = WAL');
  db.exec(SCHEMA_SQL);

  // Write a minimal models.json so stale-index detection works.
  const modelsJsonPath = join(tempDir, 'models.json');
  writeFileSync(
    modelsJsonPath,
    JSON.stringify({
      embed: { id: 'BAAI/bge-m3', revision: 'main' },
      rerank: { id: 'BAAI/bge-reranker-v2-m3', revision: 'main' },
    }),
    'utf8',
  );

  // Use a corpus root that exists on disk (tempDir itself is fine for tests
  // that do not need real files to be indexed).
  const config: ServerConfig = {
    corpusRoot: tempDir,
    dbPath,
    port: 7332,
    extractorUrl: 'http://127.0.0.1:7333',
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

  return { db, config, tempDir };
}

function closeTestContext(ctx: TestContext): void {
  ctx.db.close();
}

/** Insert a minimal chunk row directly, bypassing the pipeline. */
function seedChunk(
  db: Database.Database,
  filePath: string,
  metaJson: string = '{}',
): void {
  db.prepare(
    `INSERT INTO chunks
       (id, file_path, file_mtime, file_hash, chunk_index, type, lang,
        heading_path, doc_title, text, embed_text, token_count, meta_json)
     VALUES
       (?, ?, ?, ?, 0, 'prose', NULL, '[]', NULL, 'hello', 'hello', 1, ?)`,
  ).run(`${filePath}#0`, filePath, Date.now(), 'deadbeef', metaJson);
}

function makeJob(overrides: Partial<Job> = {}): Job {
  return {
    id: 'job-test-1',
    kind: 'reindex',
    status: 'queued',
    totalFiles: 10,
    doneFiles: 0,
    totalChunks: 0,
    currentFile: null,
    error: null,
    startedAt: Date.now(),
    finishedAt: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// GET /index/status — empty DB
// ---------------------------------------------------------------------------

test('GET /index/status: returns correct shape on empty DB', async () => {
  const ctx = openTestContext();

  try {
    const app = buildApp(ctx.db, ctx.config);
    const res = await app.request('/index/status');

    assert.equal(res.status, 200);

    const body = (await res.json()) as Record<string, unknown>;

    // Top-level keys must be present.
    assert.ok('corpusRoot' in body, 'missing corpusRoot');
    assert.ok('totalFiles' in body, 'missing totalFiles');
    assert.ok('totalChunks' in body, 'missing totalChunks');
    assert.ok('lastIndexedAt' in body, 'missing lastIndexedAt');
    assert.ok('staleIndex' in body, 'missing staleIndex');
    assert.ok('staleReason' in body, 'missing staleReason');
    assert.ok('currentJob' in body, 'missing currentJob');
    assert.ok('failedFiles' in body, 'missing failedFiles');
    assert.ok('recentFailures' in body, 'missing recentFailures');
    assert.ok('warnings' in body, 'missing warnings');
    assert.ok('distinctValues' in body, 'missing distinctValues');
    assert.ok('modelIds' in body, 'missing modelIds');

    // Empty DB assertions.
    assert.equal(body.totalFiles, 0);
    assert.equal(body.totalChunks, 0);
    assert.equal(body.lastIndexedAt, null);
    assert.equal(body.currentJob, null);
    assert.equal(body.failedFiles, 0);
    assert.deepEqual(body.recentFailures, []);
    assert.deepEqual(body.warnings, []);

    // modelIds should come from models.json.
    const modelIds = body.modelIds as Record<string, unknown>;
    assert.equal(modelIds.embed, 'BAAI/bge-m3');
    assert.equal(modelIds.rerank, 'BAAI/bge-reranker-v2-m3');
  } finally {
    closeTestContext(ctx);
  }
});

// ---------------------------------------------------------------------------
// GET /index/status — running job
// ---------------------------------------------------------------------------

test('GET /index/status: reflects running job in currentJob field', async () => {
  const ctx = openTestContext();

  try {
    const runningJob = makeJob({
      id: 'job-running-1',
      status: 'running',
      totalFiles: 50,
      doneFiles: 12,
      currentFile: 'projects/report.qmd',
    });
    upsertJob(ctx.db, runningJob);

    const app = buildApp(ctx.db, ctx.config);
    const res = await app.request('/index/status');

    assert.equal(res.status, 200);

    const body = (await res.json()) as Record<string, unknown>;
    const currentJob = body.currentJob as Record<string, unknown>;

    assert.ok(currentJob !== null, 'currentJob must not be null while job is running');
    assert.equal(currentJob.id, 'job-running-1');
    assert.equal(currentJob.status, 'running');
    assert.equal(currentJob.totalFiles, 50);
    assert.equal(currentJob.doneFiles, 12);
    assert.equal(currentJob.currentFile, 'projects/report.qmd');
  } finally {
    closeTestContext(ctx);
  }
});

// ---------------------------------------------------------------------------
// GET /index/status — with seeded chunks
// ---------------------------------------------------------------------------

test('GET /index/status: counts seeded chunks correctly', async () => {
  const ctx = openTestContext();

  try {
    seedChunk(ctx.db, 'docs/file-a.qmd', JSON.stringify({ docType: 'spec', study: 'S-001' }));
    seedChunk(ctx.db, 'docs/file-b.qmd', JSON.stringify({ docType: 'sap', status: 'final' }));

    const app = buildApp(ctx.db, ctx.config);
    const res = await app.request('/index/status');

    assert.equal(res.status, 200);

    const body = (await res.json()) as Record<string, unknown>;

    // Two distinct files, two chunks.
    assert.equal(body.totalFiles, 2);
    assert.equal(body.totalChunks, 2);

    // distinctValues should reflect the seeded meta.
    const dv = body.distinctValues as Record<string, string[]>;
    assert.ok(dv.docType.includes('spec'), 'docType must include spec');
    assert.ok(dv.docType.includes('sap'), 'docType must include sap');
    assert.ok(dv.study.includes('S-001'), 'study must include S-001');
    assert.ok(dv.status.includes('final'), 'status must include final');
  } finally {
    closeTestContext(ctx);
  }
});

// ---------------------------------------------------------------------------
// GET /index/status — warnings for missing recommended fields
// ---------------------------------------------------------------------------

test('GET /index/status: emits warnings for missing recommended frontmatter fields', async () => {
  const ctx = openTestContext();

  try {
    // Chunk with no meta fields — should trigger warnings for type, study, status, date.
    seedChunk(ctx.db, 'docs/bare.qmd', '{}');

    const app = buildApp(ctx.db, ctx.config);
    const res = await app.request('/index/status');

    assert.equal(res.status, 200);

    const body = (await res.json()) as Record<string, unknown>;
    const warnings = body.warnings as string[];

    assert.ok(Array.isArray(warnings));
    // At least one warning expected for missing fields.
    assert.ok(
      warnings.some((w) => w.includes('bare.qmd') && w.includes('missing recommended field')),
      `Expected warning for bare.qmd, got: ${JSON.stringify(warnings)}`,
    );
  } finally {
    closeTestContext(ctx);
  }
});

// ---------------------------------------------------------------------------
// POST /reindex — missing confirm
// ---------------------------------------------------------------------------

test('POST /reindex: returns 400 when confirm is missing', async () => {
  const ctx = openTestContext();

  try {
    const app = buildApp(ctx.db, ctx.config);
    const res = await app.request('/reindex', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    assert.equal(res.status, 400);
  } finally {
    closeTestContext(ctx);
  }
});

// ---------------------------------------------------------------------------
// POST /reindex — enqueues job and returns 202
// ---------------------------------------------------------------------------

test('POST /reindex: enqueues job and returns 202 with jobId', async () => {
  const ctx = openTestContext();

  try {
    const app = buildApp(ctx.db, ctx.config);
    const res = await app.request('/reindex', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    });

    assert.equal(res.status, 202);

    const body = (await res.json()) as Record<string, unknown>;
    assert.ok(typeof body.jobId === 'string', 'jobId must be a string');
    assert.ok((body.jobId as string).length > 0, 'jobId must not be empty');

    // The job row should exist in the DB.
    const jobId = body.jobId as string;
    const jobRow = ctx.db.prepare('SELECT status FROM jobs WHERE id = ?').get(jobId) as
      | { status: string }
      | undefined;
    assert.ok(jobRow !== undefined, 'job row must exist in DB');
    // Status will be 'queued' or 'running' immediately after enqueue.
    assert.ok(
      ['queued', 'running'].includes(jobRow.status),
      `unexpected job status: ${jobRow.status}`,
    );

    // Wait for the background reindex to finish before closing the DB to avoid
    // an unhandledRejection from the async task using a closed connection.
    const deadline = Date.now() + 3000;

    while (Date.now() < deadline) {
      const row = ctx.db.prepare('SELECT status FROM jobs WHERE id = ?').get(jobId) as
        | { status: string }
        | undefined;

      if (row !== undefined && (row.status === 'done' || row.status === 'failed')) {
        break;
      }

      await new Promise<void>((resolve) => { setTimeout(resolve, 50); });
    }
  } finally {
    closeTestContext(ctx);
  }
});

// ---------------------------------------------------------------------------
// POST /reindex — full corpus reindex completes (empty corpus)
// ---------------------------------------------------------------------------

test('POST /reindex: full reindex completes on empty corpus', async () => {
  const ctx = openTestContext();

  try {
    // Seed a chunk row that should be wiped by reindex.
    seedChunk(ctx.db, 'docs/old.qmd');

    const app = buildApp(ctx.db, ctx.config);
    const res = await app.request('/reindex', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    });

    assert.equal(res.status, 202);
    const { jobId } = (await res.json()) as { jobId: string };

    // Wait for the background job to finish (poll up to 3 s).
    const deadline = Date.now() + 3000;
    let finalStatus = '';

    while (Date.now() < deadline) {
      const row = ctx.db.prepare('SELECT status FROM jobs WHERE id = ?').get(jobId) as
        | { status: string }
        | undefined;
      if (row !== undefined && (row.status === 'done' || row.status === 'failed')) {
        finalStatus = row.status;
        break;
      }
      // Brief busy-wait (acceptable in tests).
      await new Promise<void>((resolve) => { setTimeout(resolve, 50); });
    }

    assert.equal(finalStatus, 'done', 'reindex job must finish with status=done');

    // The corpusRoot (tempDir) has no indexable files so chunks table stays empty.
    const chunkCount = (
      ctx.db.prepare('SELECT COUNT(*) AS n FROM chunks').get() as { n: number }
    ).n;
    assert.equal(chunkCount, 0, 'chunks must be empty after reindexing an empty corpus');
  } finally {
    closeTestContext(ctx);
  }
});

// ---------------------------------------------------------------------------
// POST /reindex → GET /index/status shows no active job after completion
// ---------------------------------------------------------------------------

test('GET /index/status: currentJob is null after reindex completes', async () => {
  const ctx = openTestContext();

  try {
    const app = buildApp(ctx.db, ctx.config);

    // Kick off reindex.
    const reindexRes = await app.request('/reindex', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    });
    assert.equal(reindexRes.status, 202);
    const { jobId } = (await reindexRes.json()) as { jobId: string };

    // Wait for completion.
    const deadline = Date.now() + 3000;

    while (Date.now() < deadline) {
      const row = ctx.db.prepare('SELECT status FROM jobs WHERE id = ?').get(jobId) as
        | { status: string }
        | undefined;
      if (row !== undefined && (row.status === 'done' || row.status === 'failed')) {
        break;
      }
      await new Promise<void>((resolve) => { setTimeout(resolve, 50); });
    }

    // Now query status — currentJob should be null.
    const statusRes = await app.request('/index/status');
    assert.equal(statusRes.status, 200);
    const body = (await statusRes.json()) as Record<string, unknown>;
    assert.equal(body.currentJob, null, 'currentJob must be null after reindex completes');
  } finally {
    closeTestContext(ctx);
  }
});
