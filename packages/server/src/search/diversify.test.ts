/**
 * Tests for diversify() — adaptive file-diversity cap per PRD §9.1 Step 8.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { ScoredChunk } from '@qmd-search/core';

import { diversify } from './diversify.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let idCounter = 0;

function makeChunk(filePath: string, score: number, extraOverrides: Partial<ScoredChunk> = {}): ScoredChunk {
  const id = `${filePath}#${idCounter++}`;
  return {
    id,
    filePath,
    fileMtime: 1_000_000_000_000,
    fileHash: 'abc',
    chunkIndex: 0,
    type: 'prose',
    lang: null,
    headingPath: [],
    docTitle: null,
    text: `chunk ${id}`,
    embedText: `chunk ${id}`,
    tokenCount: 1,
    meta: {},
    score,
    scoreBreakdown: {
      rrfScore: score,
      recencyAdj: 0,
    },
    ...extraOverrides,
  };
}

// ---------------------------------------------------------------------------
// Single-doc domination: top-3 same file with large gap
// ---------------------------------------------------------------------------

test('diversify: single-doc domination — allows all topK from one file', () => {
  // Top 3 all from "doc/a.qmd"; best from different file is 0.40 → gap = 0.70 - 0.40 = 0.30 > 0.10
  const chunks = [
    makeChunk('doc/a.qmd', 0.90),
    makeChunk('doc/a.qmd', 0.80),
    makeChunk('doc/a.qmd', 0.70),
    makeChunk('doc/b.qmd', 0.40),
    makeChunk('doc/c.qmd', 0.35),
  ];

  const result = diversify(chunks, 4);

  assert.equal(result.length, 4, 'should return topK chunks');
  // First 3 must all be from a.qmd (single-doc domination)
  for (let i = 0; i < 3; i++) {
    assert.equal(result[i]!.filePath, 'doc/a.qmd', `result[${i}] should be from doc/a.qmd`);
  }
});

test('diversify: single-doc domination not triggered when gap <= 0.10', () => {
  // Top 3 same file but gap = 0.80 - 0.72 = 0.08 ≤ 0.10 → no single-doc domination.
  // Same gap (0.08) is also ≥ 0.05 so the score-gap exception does NOT apply;
  // the 3rd a.qmd chunk is skipped by the normal per-file cap.
  const chunks = [
    makeChunk('doc/a.qmd', 0.90),
    makeChunk('doc/a.qmd', 0.85),
    makeChunk('doc/a.qmd', 0.80), // sorted[2]; gap = 0.80 - 0.72 = 0.08, NOT > 0.10
    makeChunk('doc/b.qmd', 0.72),
    makeChunk('doc/c.qmd', 0.60),
  ];

  const result = diversify(chunks, 4);

  // Not single-doc domination; normal cap applies → max 2 from any file
  const aCount = result.filter((c) => c.filePath === 'doc/a.qmd').length;
  assert.ok(aCount <= 2, `doc/a.qmd should be capped at 2, got ${aCount}`);
});

// ---------------------------------------------------------------------------
// Normal case: mixed files with per-file cap of 2
// ---------------------------------------------------------------------------

test('diversify: normal case — caps each file at 2 chunks', () => {
  const chunks = [
    makeChunk('doc/a.qmd', 0.90),
    makeChunk('doc/a.qmd', 0.85),
    makeChunk('doc/a.qmd', 0.80), // 3rd from same file; gap matters
    makeChunk('doc/b.qmd', 0.75),
    makeChunk('doc/b.qmd', 0.70),
    makeChunk('doc/c.qmd', 0.65),
  ];

  const result = diversify(chunks, 6);

  const aCount = result.filter((c) => c.filePath === 'doc/a.qmd').length;
  // 3rd a.qmd chunk: score=0.80, best other after it = b.qmd at 0.75 → gap = 0.05 ≥ 0.05
  // gap < 0.05 is the exception; 0.05 is NOT < 0.05 → 3rd chunk should be skipped
  assert.ok(aCount <= 2, `doc/a.qmd capped at 2, got ${aCount}`);
});

test('diversify: normal case — diverse results include multiple files', () => {
  const chunks = [
    makeChunk('doc/a.qmd', 0.90),
    makeChunk('doc/a.qmd', 0.85),
    makeChunk('doc/b.qmd', 0.80),
    makeChunk('doc/b.qmd', 0.75),
    makeChunk('doc/c.qmd', 0.70),
  ];

  const result = diversify(chunks, 5);

  const files = new Set(result.map((c) => c.filePath));
  assert.ok(files.size >= 2, `expected results from at least 2 files, got ${files.size}`);
});

// ---------------------------------------------------------------------------
// Score-gap exception: allow 3rd chunk from same file when gap is tiny
// ---------------------------------------------------------------------------

test('diversify: score-gap exception allows 3rd chunk when gap < 0.05', () => {
  // 3rd chunk from a.qmd at 0.80; next best from different file at 0.761 → gap = 0.039 < 0.05
  const chunks = [
    makeChunk('doc/a.qmd', 0.90),
    makeChunk('doc/a.qmd', 0.85),
    makeChunk('doc/a.qmd', 0.80),  // at cap=2; gap = 0.80 - 0.761 = 0.039 < 0.05 → allowed
    makeChunk('doc/b.qmd', 0.761),
    makeChunk('doc/c.qmd', 0.70),
  ];

  const result = diversify(chunks, 4);

  const aCount = result.filter((c) => c.filePath === 'doc/a.qmd').length;
  assert.equal(aCount, 3, `gap exception should allow 3 chunks from doc/a.qmd`);
});

// ---------------------------------------------------------------------------
// Top-K boundary
// ---------------------------------------------------------------------------

test('diversify: returns at most topK results', () => {
  const chunks = [
    makeChunk('doc/a.qmd', 0.9),
    makeChunk('doc/b.qmd', 0.8),
    makeChunk('doc/c.qmd', 0.7),
    makeChunk('doc/d.qmd', 0.6),
    makeChunk('doc/e.qmd', 0.5),
  ];

  const result = diversify(chunks, 3);
  assert.equal(result.length, 3, 'should not exceed topK');
});

test('diversify: returns all chunks when fewer than topK', () => {
  const chunks = [
    makeChunk('doc/a.qmd', 0.9),
    makeChunk('doc/b.qmd', 0.8),
  ];

  const result = diversify(chunks, 10);
  assert.equal(result.length, 2, 'should return all available chunks');
});

// ---------------------------------------------------------------------------
// Edge cases
// ---------------------------------------------------------------------------

test('diversify: empty input returns empty array', () => {
  const result = diversify([], 5);
  assert.deepEqual(result, []);
});

test('diversify: single chunk always returned', () => {
  const chunks = [makeChunk('doc/a.qmd', 0.9)];
  const result = diversify(chunks, 5);
  assert.equal(result.length, 1);
  assert.equal(result[0]!.filePath, 'doc/a.qmd');
});

test('diversify: results sorted descending by score', () => {
  const chunks = [
    makeChunk('doc/a.qmd', 0.90),
    makeChunk('doc/b.qmd', 0.70),
    makeChunk('doc/a.qmd', 0.85),
    makeChunk('doc/c.qmd', 0.60),
  ];

  const result = diversify(chunks, 4);
  for (let i = 1; i < result.length; i++) {
    assert.ok(
      result[i - 1]!.score >= result[i]!.score,
      `result[${i - 1}].score (${result[i - 1]!.score}) should be >= result[${i}].score (${result[i]!.score})`,
    );
  }
});

test('diversify: immutability — input array not modified', () => {
  const chunks = [
    makeChunk('doc/a.qmd', 0.9),
    makeChunk('doc/b.qmd', 0.5),
  ];
  const originalLength = chunks.length;
  const originalFirst = chunks[0]!.filePath;

  diversify(chunks, 2);

  assert.equal(chunks.length, originalLength, 'input array length unchanged');
  assert.equal(chunks[0]!.filePath, originalFirst, 'input array order unchanged');
});

// ---------------------------------------------------------------------------
// Single-doc domination edge: only 2 chunks from same file → cannot trigger
// ---------------------------------------------------------------------------

test('diversify: single-doc domination requires all of top-3 from same file', () => {
  // Only 2 chunks from a.qmd in top-3; b.qmd is 3rd → no domination
  const chunks = [
    makeChunk('doc/a.qmd', 0.90),
    makeChunk('doc/a.qmd', 0.85),
    makeChunk('doc/b.qmd', 0.80),
    makeChunk('doc/a.qmd', 0.75),
  ];

  const result = diversify(chunks, 4);
  const aCount = result.filter((c) => c.filePath === 'doc/a.qmd').length;
  assert.ok(aCount <= 2, `without domination, a.qmd capped at 2, got ${aCount}`);
});
