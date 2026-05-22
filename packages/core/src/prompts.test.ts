/**
 * Unit tests for prompt assembly and overflow guard (M7.2).
 * Uses Node.js built-in test runner (tsx --test).
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { assemblePrompt } from './prompts.js';
import { estimateTokens, MAX_PROMPT_TOKENS } from './tokenize.js';
import type { ScoredChunk } from './types.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeChunk(overrides: Partial<ScoredChunk> = {}): ScoredChunk {
  return {
    id: 'chunk-1',
    filePath: '/data/doc.qmd',
    fileMtime: 1716000000,
    fileHash: 'abc',
    chunkIndex: 0,
    type: 'prose',
    lang: null,
    headingPath: ['Introduction'],
    docTitle: 'Doc',
    text: 'This is a test chunk.',
    embedText: 'This is a test chunk.',
    tokenCount: 5,
    meta: {},
    score: 0.9,
    scoreBreakdown: { rrfScore: 0.9, recencyAdj: 0 },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// estimateTokens
// ---------------------------------------------------------------------------

test('estimateTokens: returns 0 for empty string', () => {
  assert.equal(estimateTokens(''), 0);
});

test('estimateTokens: estimates 4 chars as 1 token', () => {
  assert.equal(estimateTokens('abcd'), 1);
});

test('estimateTokens: rounds up for partial tokens', () => {
  assert.equal(estimateTokens('abc'), 1);
  assert.equal(estimateTokens('abcde'), 2);
});

test('estimateTokens: handles longer text proportionally', () => {
  const text = 'a'.repeat(400);
  assert.equal(estimateTokens(text), 100);
});

// ---------------------------------------------------------------------------
// assemblePrompt — basic structure
// ---------------------------------------------------------------------------

test('assemblePrompt: returns a prompt string for empty chunks', () => {
  const { prompt, includedChunks, wasTruncated } = assemblePrompt('hello', []);
  assert.equal(typeof prompt, 'string');
  assert.ok(prompt.length > 0);
  assert.equal(includedChunks, 0);
  assert.equal(wasTruncated, false);
});

test('assemblePrompt: includes system message', () => {
  const { prompt } = assemblePrompt('hello', [makeChunk()]);
  assert.ok(prompt.includes('research assistant'));
});

test('assemblePrompt: includes user query', () => {
  const query = 'What is the primary endpoint?';
  const { prompt } = assemblePrompt(query, [makeChunk()]);
  assert.ok(prompt.includes(query));
});

test('assemblePrompt: includes think tag for no-think mode', () => {
  const { prompt } = assemblePrompt('hello', [makeChunk()]);
  assert.ok(prompt.includes('<think></think>'));
});

test('assemblePrompt: includes im_start/im_end chat markers', () => {
  const { prompt } = assemblePrompt('hello', [makeChunk()]);
  assert.ok(prompt.includes('<|im_start|>system'));
  assert.ok(prompt.includes('<|im_start|>user'));
  assert.ok(prompt.includes('<|im_start|>assistant'));
  assert.ok(prompt.includes('<|im_end|>'));
});

test('assemblePrompt: includes 1-based citation index for chunks', () => {
  const chunk1 = makeChunk({ id: 'c1', text: 'First chunk text.' });
  const chunk2 = makeChunk({ id: 'c2', text: 'Second chunk text.', filePath: '/b.qmd' });
  const { prompt } = assemblePrompt('query', [chunk1, chunk2]);
  assert.ok(prompt.includes('[1]'));
  assert.ok(prompt.includes('[2]'));
  assert.ok(prompt.includes('First chunk text.'));
  assert.ok(prompt.includes('Second chunk text.'));
});

test('assemblePrompt: wraps chunks in sources block', () => {
  const { prompt } = assemblePrompt('hello', [makeChunk()]);
  assert.ok(prompt.includes('<sources>'));
  assert.ok(prompt.includes('</sources>'));
});

test('assemblePrompt: includes file path and text tags', () => {
  const chunk = makeChunk({ filePath: '/study/analysis.qmd', text: 'Some text here.' });
  const { prompt } = assemblePrompt('hello', [chunk]);
  assert.ok(prompt.includes('<path>/study/analysis.qmd</path>'));
  assert.ok(prompt.includes('<text>Some text here.</text>'));
});

// ---------------------------------------------------------------------------
// assemblePrompt — overflow guard
// ---------------------------------------------------------------------------

test('assemblePrompt: returns prompt within token limit for normal chunks', () => {
  const chunks = Array.from({ length: 5 }, (_, i) =>
    makeChunk({ id: `c${i}`, text: 'Short text.', filePath: `/doc${i}.qmd` }),
  );
  const { prompt } = assemblePrompt('hello', chunks);
  assert.ok(estimateTokens(prompt) <= MAX_PROMPT_TOKENS);
});

test('assemblePrompt: sets wasTruncated=false when no overflow', () => {
  const { wasTruncated } = assemblePrompt('hello', [makeChunk()]);
  assert.equal(wasTruncated, false);
});

test('assemblePrompt: truncates lowest-priority chunk when overflow occurs', () => {
  const longText = 'x'.repeat(2000);
  const chunks = Array.from({ length: 8 }, (_, i) =>
    makeChunk({ id: `c${i}`, text: longText, filePath: `/doc${i}.qmd` }),
  );

  const { prompt, wasTruncated } = assemblePrompt('hello', chunks);
  assert.ok(estimateTokens(prompt) <= MAX_PROMPT_TOKENS);
  assert.equal(wasTruncated, true);
});

test('assemblePrompt: appends truncated marker when chunk text is cut', () => {
  const longText = 'a'.repeat(4000);
  const chunks = [
    makeChunk({ id: 'c1', text: 'Short text.', filePath: '/short.qmd' }),
    makeChunk({ id: 'c2', text: longText, filePath: '/long.qmd' }),
  ];

  const { prompt, wasTruncated } = assemblePrompt('hello', chunks);
  if (wasTruncated) {
    assert.ok(prompt.includes('...[truncated]'));
  }
  assert.ok(estimateTokens(prompt) <= MAX_PROMPT_TOKENS);
});

test('assemblePrompt: preserves high-priority chunks when truncating', () => {
  const longText = 'y'.repeat(3000);
  const chunks = [
    makeChunk({ id: 'priority1', text: 'High priority text.', filePath: '/p1.qmd' }),
    makeChunk({ id: 'priority2', text: 'Second priority text.', filePath: '/p2.qmd' }),
    makeChunk({ id: 'low', text: longText, filePath: '/low.qmd' }),
  ];

  const { prompt } = assemblePrompt('hello', chunks);
  assert.ok(prompt.includes('High priority text.'));
  assert.ok(prompt.includes('Second priority text.'));
});

test('assemblePrompt: handles single very long chunk gracefully', () => {
  const hugText = 'z'.repeat(50000);
  const chunks = [makeChunk({ id: 'huge', text: hugText })];
  const { prompt } = assemblePrompt('hello', chunks);
  assert.ok(estimateTokens(prompt) <= MAX_PROMPT_TOKENS);
});
