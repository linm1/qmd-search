/**
 * Tests for applyRecency() — type-aware recency boost per PRD §9.1 Step 7.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { ScoredChunk } from '@qmd-search/core';

import { applyRecency } from './recency.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;
const WINDOW_MS = 180 * DAY_MS;
const NOW_MS = 1_000_000_000_000; // fixed "now" for deterministic tests

function makeChunk(overrides: Partial<ScoredChunk> = {}): ScoredChunk {
  return {
    id: 'doc/file.qmd#0',
    filePath: 'doc/file.qmd',
    fileMtime: NOW_MS - 30 * DAY_MS, // 30 days old
    fileHash: 'abc',
    chunkIndex: 0,
    type: 'prose',
    lang: null,
    headingPath: [],
    docTitle: null,
    text: 'hello',
    embedText: 'hello',
    tokenCount: 1,
    meta: {},
    score: 0.5,
    scoreBreakdown: {
      rrfScore: 0.5,
      recencyAdj: 0,
    },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// meta.date precedence
// ---------------------------------------------------------------------------

test('recency: explicit meta.date wins over file_mtime', () => {
  // file_mtime is 30 days old; meta.date is 10 days old → should use meta.date
  const recentDate = new Date(NOW_MS - 10 * DAY_MS).toISOString();
  const chunk = makeChunk({
    fileMtime: NOW_MS - 30 * DAY_MS,
    meta: { date: recentDate },
  });

  const [result] = applyRecency([chunk], NOW_MS);
  assert.ok(result !== undefined);

  // With 10-day-old meta.date:
  const expectedFreshness = 1 - (10 * DAY_MS) / WINDOW_MS;
  const expectedAdj = 0.02 * expectedFreshness;
  assert.ok(result.scoreBreakdown.recencyAdj > 0, 'recencyAdj should be positive');
  assert.ok(
    Math.abs(result.scoreBreakdown.recencyAdj - expectedAdj) < 1e-10,
    `recencyAdj mismatch: got ${result.scoreBreakdown.recencyAdj}, expected ~${expectedAdj}`,
  );
});

test('recency: explicit meta.date overrides protocol skip rule', () => {
  // protocol docType would normally skip the boost, but meta.date forces it
  const recentDate = new Date(NOW_MS - 5 * DAY_MS).toISOString();
  const chunk = makeChunk({
    meta: { type: 'protocol', date: recentDate },
    fileMtime: NOW_MS - 30 * DAY_MS,
  });

  const [result] = applyRecency([chunk], NOW_MS);
  assert.ok(result !== undefined);
  assert.ok(result.scoreBreakdown.recencyAdj > 0, 'protocol with meta.date should get boost');
  assert.ok(result.score > 0.5, 'score should increase for protocol with meta.date');
});

test('recency: explicit meta.date overrides sap skip rule', () => {
  const recentDate = new Date(NOW_MS - 5 * DAY_MS).toISOString();
  const chunk = makeChunk({ meta: { type: 'sap', date: recentDate } });

  const [result] = applyRecency([chunk], NOW_MS);
  assert.ok(result !== undefined);
  assert.ok(result.scoreBreakdown.recencyAdj > 0, 'sap with meta.date should get boost');
});

test('recency: explicit meta.date overrides spec skip rule', () => {
  const recentDate = new Date(NOW_MS - 5 * DAY_MS).toISOString();
  const chunk = makeChunk({ meta: { type: 'spec', date: recentDate } });

  const [result] = applyRecency([chunk], NOW_MS);
  assert.ok(result !== undefined);
  assert.ok(result.scoreBreakdown.recencyAdj > 0, 'spec with meta.date should get boost');
});

// ---------------------------------------------------------------------------
// DocType skip rules (no meta.date)
// ---------------------------------------------------------------------------

test('recency: protocol without meta.date → skip boost (recencyAdj=0)', () => {
  const chunk = makeChunk({ meta: { type: 'protocol' } });

  const [result] = applyRecency([chunk], NOW_MS);
  assert.ok(result !== undefined);
  assert.equal(result.scoreBreakdown.recencyAdj, 0);
  assert.equal(result.score, 0.5, 'score should be unchanged');
});

test('recency: sap without meta.date → skip boost', () => {
  const chunk = makeChunk({ meta: { type: 'sap' } });

  const [result] = applyRecency([chunk], NOW_MS);
  assert.ok(result !== undefined);
  assert.equal(result.scoreBreakdown.recencyAdj, 0);
});

test('recency: spec without meta.date → skip boost', () => {
  const chunk = makeChunk({ meta: { type: 'spec' } });

  const [result] = applyRecency([chunk], NOW_MS);
  assert.ok(result !== undefined);
  assert.equal(result.scoreBreakdown.recencyAdj, 0);
});

// ---------------------------------------------------------------------------
// status / issue use file_mtime when no meta.date
// ---------------------------------------------------------------------------

test('recency: status without meta.date uses file_mtime', () => {
  const chunk = makeChunk({
    meta: { type: 'status' },
    fileMtime: NOW_MS - 10 * DAY_MS,
  });

  const [result] = applyRecency([chunk], NOW_MS);
  assert.ok(result !== undefined);

  const expectedFreshness = 1 - (10 * DAY_MS) / WINDOW_MS;
  const expectedAdj = 0.02 * expectedFreshness;
  assert.ok(result.scoreBreakdown.recencyAdj > 0, 'status should get boost via file_mtime');
  assert.ok(
    Math.abs(result.scoreBreakdown.recencyAdj - expectedAdj) < 1e-10,
    `recencyAdj mismatch: got ${result.scoreBreakdown.recencyAdj}`,
  );
});

test('recency: issue without meta.date uses file_mtime', () => {
  const chunk = makeChunk({
    meta: { type: 'issue' },
    fileMtime: NOW_MS - 20 * DAY_MS,
  });

  const [result] = applyRecency([chunk], NOW_MS);
  assert.ok(result !== undefined);
  assert.ok(result.scoreBreakdown.recencyAdj > 0, 'issue should get boost via file_mtime');
});

// ---------------------------------------------------------------------------
// Boundary: exactly 180 days old → freshness=0 → recencyAdj=0
// ---------------------------------------------------------------------------

test('recency: freshness=0 at exactly 180 days → recencyAdj=0', () => {
  const chunk = makeChunk({
    fileMtime: NOW_MS - WINDOW_MS,
    meta: {},
  });

  const [result] = applyRecency([chunk], NOW_MS);
  assert.ok(result !== undefined);
  assert.equal(result.scoreBreakdown.recencyAdj, 0);
  assert.equal(result.score, 0.5, 'score should be unchanged at 180 days');
});

test('recency: chunk older than 180 days → recencyAdj=0', () => {
  const chunk = makeChunk({
    fileMtime: NOW_MS - 200 * DAY_MS,
    meta: {},
  });

  const [result] = applyRecency([chunk], NOW_MS);
  assert.ok(result !== undefined);
  assert.equal(result.scoreBreakdown.recencyAdj, 0);
});

// ---------------------------------------------------------------------------
// Score and recencyAdj population
// ---------------------------------------------------------------------------

test('recency: recencyAdj is populated in scoreBreakdown', () => {
  const chunk = makeChunk({
    fileMtime: NOW_MS - 1 * DAY_MS, // very fresh
  });

  const [result] = applyRecency([chunk], NOW_MS);
  assert.ok(result !== undefined);
  assert.ok(result.scoreBreakdown.recencyAdj > 0, 'recencyAdj should be positive for fresh chunk');
  assert.equal(result.score, 0.5 + result.scoreBreakdown.recencyAdj);
});

test('recency: score increases by recencyAdj', () => {
  const chunk = makeChunk({ fileMtime: NOW_MS - 90 * DAY_MS });

  const [result] = applyRecency([chunk], NOW_MS);
  assert.ok(result !== undefined);
  assert.ok(result.score > chunk.score, 'score should increase for fresh chunk');
  assert.ok(
    Math.abs(result.score - (chunk.score + result.scoreBreakdown.recencyAdj)) < 1e-10,
  );
});

test('recency: immutability — original chunk is not modified', () => {
  const chunk = makeChunk({ fileMtime: NOW_MS - 10 * DAY_MS });
  const originalScore = chunk.score;

  applyRecency([chunk], NOW_MS);

  assert.equal(chunk.score, originalScore, 'original chunk score must not be mutated');
  assert.equal(chunk.scoreBreakdown.recencyAdj, 0, 'original recencyAdj must not be mutated');
});

test('recency: empty array returns empty array', () => {
  const result = applyRecency([], NOW_MS);
  assert.deepEqual(result, []);
});
