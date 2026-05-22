/**
 * Tests for the query logger (M8.3).
 *
 * Covers:
 *   - pruneQueryLog drops lines older than cutoff and keeps newer ones
 *   - pruneQueryLog is a no-op when the file does not exist
 *   - appendQueryLog writes a valid JSONL line
 *   - appendQueryLog is silent on write failure (read-only path)
 *   - defaultQueryLogPath returns correct sibling path
 */

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  pruneQueryLog,
  appendQueryLog,
  defaultQueryLogPath,
  type QueryLogEntry,
} from './queryLogger.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'qmd-log-test-'));
}

function makeEntry(tsMs: number, query: string = 'test', paths: string[] = []): string {
  const entry: QueryLogEntry = {
    ts: new Date(tsMs).toISOString(),
    query,
    paths,
  };
  return JSON.stringify(entry);
}

const NOW = Date.now();
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const THIRTY_ONE_DAYS_AGO = NOW - 31 * MS_PER_DAY;
const TWENTY_NINE_DAYS_AGO = NOW - 29 * MS_PER_DAY;
const CUTOFF = NOW - 30 * MS_PER_DAY;

// ---------------------------------------------------------------------------
// pruneQueryLog — drops old, keeps new
// ---------------------------------------------------------------------------

test('pruneQueryLog: drops entries older than cutoff and keeps newer ones', async () => {
  const dir = makeTempDir();
  const logPath = join(dir, 'queries.jsonl');

  const oldLine = makeEntry(THIRTY_ONE_DAYS_AGO, 'old query', ['/corpus/old.qmd']);
  const newLine = makeEntry(TWENTY_NINE_DAYS_AGO, 'new query', ['/corpus/new.qmd']);
  const anotherNewLine = makeEntry(NOW, 'current query', ['/corpus/current.qmd']);

  // Write mixed-age entries
  writeFileSync(logPath, [oldLine, newLine, anotherNewLine].join('\n') + '\n', 'utf8');

  const pruned = await pruneQueryLog(logPath, CUTOFF);

  assert.equal(pruned, 1, 'exactly 1 old entry should have been pruned');

  const content = readFileSync(logPath, 'utf8');
  const remaining = content.trim().split('\n').filter((l) => l.trim().length > 0);

  assert.equal(remaining.length, 2, 'two entries should survive');

  const parsed0 = JSON.parse(remaining[0]) as QueryLogEntry;
  const parsed1 = JSON.parse(remaining[1]) as QueryLogEntry;

  assert.equal(parsed0.query, 'new query');
  assert.equal(parsed1.query, 'current query');
});

// ---------------------------------------------------------------------------
// pruneQueryLog — no-op when file is absent
// ---------------------------------------------------------------------------

test('pruneQueryLog: returns 0 and does not throw when log file is absent', async () => {
  const dir = makeTempDir();
  const logPath = join(dir, 'nonexistent.jsonl');

  const pruned = await pruneQueryLog(logPath, CUTOFF);

  assert.equal(pruned, 0, 'should return 0 when file is absent');
});

// ---------------------------------------------------------------------------
// pruneQueryLog — drops malformed lines
// ---------------------------------------------------------------------------

test('pruneQueryLog: drops malformed JSON lines', async () => {
  const dir = makeTempDir();
  const logPath = join(dir, 'queries.jsonl');

  const goodLine = makeEntry(NOW, 'good query', []);
  const badLine = 'this is not json at all';

  writeFileSync(logPath, [badLine, goodLine].join('\n') + '\n', 'utf8');

  const pruned = await pruneQueryLog(logPath, CUTOFF);

  assert.equal(pruned, 1, 'malformed line should be counted as pruned');

  const content = readFileSync(logPath, 'utf8');
  const remaining = content.trim().split('\n').filter((l) => l.trim().length > 0);

  assert.equal(remaining.length, 1);
  const parsed = JSON.parse(remaining[0]) as QueryLogEntry;
  assert.equal(parsed.query, 'good query');
});

// ---------------------------------------------------------------------------
// appendQueryLog — writes a valid JSONL line
// ---------------------------------------------------------------------------

test('appendQueryLog: appends a valid JSONL entry', async () => {
  const dir = makeTempDir();
  const logPath = join(dir, 'queries.jsonl');

  await appendQueryLog(logPath, 'my search query', ['/corpus/a.qmd', '/corpus/b.qmd']);

  const content = readFileSync(logPath, 'utf8');
  const lines = content.trim().split('\n').filter((l) => l.trim().length > 0);

  assert.equal(lines.length, 1);
  const entry = JSON.parse(lines[0]) as QueryLogEntry;

  assert.equal(typeof entry.ts, 'string', 'ts must be a string');
  assert.ok(!Number.isNaN(new Date(entry.ts).getTime()), 'ts must be a valid ISO date');
  assert.equal(entry.query, 'my search query');
  assert.deepEqual(entry.paths, ['/corpus/a.qmd', '/corpus/b.qmd']);
});

// ---------------------------------------------------------------------------
// appendQueryLog — silently ignores write failures
// ---------------------------------------------------------------------------

test('appendQueryLog: does not throw on write failure', async () => {
  // Pass a path in a directory that doesn't exist — this will fail to write
  // but must not propagate the error.
  const nonExistentDir = join(tmpdir(), 'qmd-nonexistent-' + Date.now(), 'nested');
  const logPath = join(nonExistentDir, 'queries.jsonl');

  // Should resolve without throwing
  await assert.doesNotReject(
    () => appendQueryLog(logPath, 'failing query', []),
  );
});

// ---------------------------------------------------------------------------
// defaultQueryLogPath — returns correct sibling path
// ---------------------------------------------------------------------------

test('defaultQueryLogPath: returns queries.jsonl in same directory as dbPath', () => {
  const posixPath = '/home/user/data/qmd-search.db';
  const result = defaultQueryLogPath(posixPath);
  assert.ok(result.endsWith('queries.jsonl'), `Expected to end with queries.jsonl, got: ${result}`);
  assert.ok(result.includes('/home/user/data/'), `Expected to be in /home/user/data/, got: ${result}`);
});
