/**
 * Tests for fuse() — RRF fusion and confidence skip logic.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { SearchHit } from './bm25.js';
import { fuse } from './fuse.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build a SearchHit array from an ordered list of ids (rank = index). */
function hits(ids: string[]): SearchHit[] {
  return ids.map((id, index) => ({ id, rank: index }));
}

// ---------------------------------------------------------------------------
// skipRerank: true cases
// ---------------------------------------------------------------------------

test('fuse: skipRerank=true when all top-3 overlap (overlap=3)', () => {
  const bm25 = hits(['a', 'b', 'c', 'd', 'e']);
  const dense = hits(['a', 'b', 'c', 'x', 'y']);
  const { skipRerank } = fuse(bm25, dense);
  assert.equal(skipRerank, true);
});

test('fuse: skipRerank=true when overlap=2 and first elements match', () => {
  // overlap: 'a' and 'b' are shared; 'a' is first in both
  const bm25 = hits(['a', 'b', 'c', 'd']);
  const dense = hits(['a', 'b', 'x', 'y']);
  const { skipRerank } = fuse(bm25, dense);
  assert.equal(skipRerank, true);
});

// ---------------------------------------------------------------------------
// skipRerank: false cases
// ---------------------------------------------------------------------------

test('fuse: skipRerank=false when overlap=1', () => {
  const bm25 = hits(['a', 'b', 'c']);
  const dense = hits(['a', 'x', 'y']);
  const { skipRerank } = fuse(bm25, dense);
  assert.equal(skipRerank, false);
});

test('fuse: skipRerank=false when overlap=2 but different first elements', () => {
  // 'b' and 'c' overlap but first elements differ: bm25[0]='a', dense[0]='b'
  const bm25 = hits(['a', 'b', 'c']);
  const dense = hits(['b', 'c', 'x']);
  const { skipRerank } = fuse(bm25, dense);
  assert.equal(skipRerank, false);
});

test('fuse: skipRerank=false when no overlap', () => {
  const bm25 = hits(['a', 'b', 'c']);
  const dense = hits(['x', 'y', 'z']);
  const { skipRerank } = fuse(bm25, dense);
  assert.equal(skipRerank, false);
});

// ---------------------------------------------------------------------------
// Score ordering
// ---------------------------------------------------------------------------

test('fuse: results are sorted descending by rrfScore', () => {
  const bm25 = hits(['a', 'b', 'c', 'd', 'e']);
  const dense = hits(['a', 'b', 'd', 'c', 'e']);
  const { results } = fuse(bm25, dense);

  for (let i = 1; i < results.length; i++) {
    assert.ok(
      results[i - 1].rrfScore >= results[i].rrfScore,
      `results[${i - 1}].rrfScore (${results[i - 1].rrfScore}) should be >= results[${i}].rrfScore (${results[i].rrfScore})`,
    );
  }
});

test('fuse: ids appearing in both lists rank higher than ids in only one list', () => {
  // 'shared' appears in both BM25 and dense at rank 0; 'bm25only' appears only in BM25
  const bm25 = hits(['shared', 'bm25only']);
  const dense = hits(['shared', 'denseonly']);
  const { results } = fuse(bm25, dense);

  const sharedResult = results.find((r) => r.id === 'shared');
  const bm25OnlyResult = results.find((r) => r.id === 'bm25only');
  const denseOnlyResult = results.find((r) => r.id === 'denseonly');

  assert.ok(sharedResult !== undefined);
  assert.ok(bm25OnlyResult !== undefined);
  assert.ok(denseOnlyResult !== undefined);

  assert.ok(
    sharedResult.rrfScore > bm25OnlyResult.rrfScore,
    'shared item should outscore bm25-only item',
  );
  assert.ok(
    sharedResult.rrfScore > denseOnlyResult.rrfScore,
    'shared item should outscore dense-only item',
  );
});

// ---------------------------------------------------------------------------
// Rank bookkeeping
// ---------------------------------------------------------------------------

test('fuse: bm25Rank and denseRank are preserved from input hits', () => {
  // 'a' is rank 0 in BM25, rank 1 in dense
  // 'b' is rank 1 in BM25, rank 0 in dense
  // 'c' is rank 2 in BM25 only
  const bm25 = hits(['a', 'b', 'c']);
  const dense = hits(['b', 'a', 'x']);
  const { results } = fuse(bm25, dense);

  const aResult = results.find((r) => r.id === 'a');
  const bResult = results.find((r) => r.id === 'b');
  const cResult = results.find((r) => r.id === 'c');
  const xResult = results.find((r) => r.id === 'x');

  assert.ok(aResult !== undefined);
  assert.equal(aResult.bm25Rank, 0, 'a: bm25Rank should be 0');
  assert.equal(aResult.denseRank, 1, 'a: denseRank should be 1');

  assert.ok(bResult !== undefined);
  assert.equal(bResult.bm25Rank, 1, 'b: bm25Rank should be 1');
  assert.equal(bResult.denseRank, 0, 'b: denseRank should be 0');

  assert.ok(cResult !== undefined);
  assert.equal(cResult.bm25Rank, 2, 'c: bm25Rank should be 2');
  assert.equal(cResult.denseRank, undefined, 'c: denseRank should be undefined');

  assert.ok(xResult !== undefined);
  assert.equal(xResult.bm25Rank, undefined, 'x: bm25Rank should be undefined');
  assert.equal(xResult.denseRank, 2, 'x: denseRank should be 2');
});

// ---------------------------------------------------------------------------
// Top-20 cap
// ---------------------------------------------------------------------------

test('fuse: results are capped at 20', () => {
  // Create 30 unique ids split across both lists
  const bm25Ids = Array.from({ length: 20 }, (_, i) => `bm25-${i}`);
  const denseIds = Array.from({ length: 20 }, (_, i) => `dense-${i}`);
  const { results } = fuse(hits(bm25Ids), hits(denseIds));
  assert.ok(results.length <= 20, `Expected at most 20 results, got ${results.length}`);
});

// ---------------------------------------------------------------------------
// Edge cases
// ---------------------------------------------------------------------------

test('fuse: handles empty BM25 results', () => {
  const dense = hits(['x', 'y', 'z']);
  const { results, skipRerank } = fuse([], dense);
  assert.ok(results.length > 0);
  assert.equal(skipRerank, false);
  for (const r of results) {
    assert.equal(r.bm25Rank, undefined);
  }
});

test('fuse: handles empty dense results', () => {
  const bm25 = hits(['a', 'b', 'c']);
  const { results, skipRerank } = fuse(bm25, []);
  assert.ok(results.length > 0);
  assert.equal(skipRerank, false);
  for (const r of results) {
    assert.equal(r.denseRank, undefined);
  }
});

test('fuse: handles both lists empty', () => {
  const { results, skipRerank } = fuse([], []);
  assert.equal(results.length, 0);
  assert.equal(skipRerank, false);
});
