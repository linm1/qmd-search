/**
 * Tests for POST /open (M8.1).
 *
 * Covers:
 *   - 403 when requested path is outside corpus root (traversal attempt)
 *   - 403 for a symlink inside the corpus that points outside it
 *   - 400 for missing path field
 *   - 400 for line on a non-text file
 *   - 404 for non-existent file
 *
 * Note: The loopback-only guard is not tested in unit tests because
 * app.request() calls in tests don't carry a real socket address (the
 * IP string returned by getClientIp will be '' which we allow through
 * in tests). The guard is verified by logic inspection.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import Database from 'better-sqlite3';

import type { ServerConfig } from '../config.js';
import { buildApp } from '../index.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeConfig(corpusRoot: string): ServerConfig {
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
    modelsJsonPath: join(corpusRoot, 'models.json'),
    schemaVersion: '1',
    extractorCacheDir: join(corpusRoot, 'extractor-cache'),
  };
}

/**
 * The open handler doesn't use the DB, but buildApp requires one.
 * We open a minimal in-memory DB to satisfy the factory.
 */
function openMinimalDb(): Database.Database {
  return new Database(':memory:');
}

// ---------------------------------------------------------------------------
// 400 — missing path field
// ---------------------------------------------------------------------------

test('POST /open: 400 on missing path field', async () => {
  const corpusRoot = mkdtempSync(join(tmpdir(), 'qmd-open-test-'));
  const db = openMinimalDb();

  try {
    const app = buildApp(db, makeConfig(corpusRoot));
    const res = await app.request('/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    assert.equal(res.status, 400);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.error, 'badRequest');
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 400 — line on a non-text file
// ---------------------------------------------------------------------------

test('POST /open: 400 when line is provided for a non-text file', async () => {
  const corpusRoot = mkdtempSync(join(tmpdir(), 'qmd-open-test-'));
  const db = openMinimalDb();

  // Create a binary-ish file inside corpus
  const binFile = join(corpusRoot, 'test.pdf');
  writeFileSync(binFile, '%PDF-1.4 binary');

  try {
    const app = buildApp(db, makeConfig(corpusRoot));
    const res = await app.request('/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: binFile, line: 10 }),
    });

    assert.equal(res.status, 400);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.error, 'badRequest');
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 404 — file does not exist
// ---------------------------------------------------------------------------

test('POST /open: 404 for non-existent file inside corpus', async () => {
  const corpusRoot = mkdtempSync(join(tmpdir(), 'qmd-open-test-'));
  const db = openMinimalDb();

  try {
    const app = buildApp(db, makeConfig(corpusRoot));
    const nonExistent = join(corpusRoot, 'does-not-exist.qmd');
    const res = await app.request('/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: nonExistent }),
    });

    assert.equal(res.status, 404);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.error, 'notFound');
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 403 — path traversal (resolved outside corpus root)
// ---------------------------------------------------------------------------

test('POST /open: 403 for path traversal outside corpus root', async () => {
  const corpusRoot = mkdtempSync(join(tmpdir(), 'qmd-open-test-'));
  const db = openMinimalDb();

  // Write a real file in tmpdir parent so realpath() succeeds
  const outsideFile = join(tmpdir(), 'outside-secret.txt');
  writeFileSync(outsideFile, 'secret');

  try {
    const app = buildApp(db, makeConfig(corpusRoot));
    const res = await app.request('/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: outsideFile }),
    });

    assert.equal(res.status, 403);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.error, 'forbidden');
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 403 — symlink inside corpus pointing outside (M8.1 key validation)
// ---------------------------------------------------------------------------

test('POST /open: 403 for symlink inside corpus pointing outside corpus root', async () => {
  const corpusRoot = mkdtempSync(join(tmpdir(), 'qmd-open-test-'));
  const outsideDir = mkdtempSync(join(tmpdir(), 'qmd-outside-'));
  const db = openMinimalDb();

  // Create a real file outside the corpus
  const outsideTarget = join(outsideDir, 'sensitive.txt');
  writeFileSync(outsideTarget, 'sensitive content');

  // Create a symlink inside the corpus that points to the outside file.
  // On Windows without Developer Mode or elevated privileges, symlink() throws
  // EPERM — skip the test in that case rather than failing.
  const symlinkPath = join(corpusRoot, 'escape-link.txt');
  try {
    await symlink(outsideTarget, symlinkPath);
  } catch (err) {
    const nodeErr = err as NodeJS.ErrnoException;
    if (nodeErr.code === 'EPERM' || nodeErr.code === 'ENOSYS') {
      // Symlinks not available without elevated privileges on this platform —
      // skip the test but record it as expected.
      db.close();
      return;
    }
    throw err;
  }

  try {
    const app = buildApp(db, makeConfig(corpusRoot));
    const res = await app.request('/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Request the symlink path — the server must resolve it and reject
      body: JSON.stringify({ path: symlinkPath }),
    });

    assert.equal(res.status, 403, `Expected 403 but got ${res.status}: symlink escape must be rejected`);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.error, 'forbidden');
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// 403 — path traversal via ../.. notation
// ---------------------------------------------------------------------------

test('POST /open: 403 for .. traversal in path', async () => {
  const corpusRoot = mkdtempSync(join(tmpdir(), 'qmd-open-test-'));
  const db = openMinimalDb();

  // Write a real file outside
  const outsideFile = join(tmpdir(), 'outside-secret-2.txt');
  writeFileSync(outsideFile, 'secret');

  try {
    const app = buildApp(db, makeConfig(corpusRoot));
    // Craft a path that uses traversal notation
    const traversalPath = join(corpusRoot, '..', 'outside-secret-2.txt');
    const res = await app.request('/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: traversalPath }),
    });

    assert.equal(res.status, 403);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.error, 'forbidden');
  } finally {
    db.close();
  }
});
