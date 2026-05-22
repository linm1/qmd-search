import assert from 'node:assert/strict';
import { test } from 'node:test';

import { chunkMarkdownDocument } from './markdown';

function longSentence(word: string, repeatCount: number): string {
  return Array.from({ length: repeatCount }, () => word).join(' ');
}

test('chunker keeps heading paths, frontmatter, qmd options, and code separation', () => {
  const source = [
    '---',
    'title: ADSL Spec v3',
    'type: spec',
    'study: STUDY-001',
    'status: draft',
    'authors: [navis]',
    'tags: [admiral, locf]',
    'date: 2026-05-22',
    '---',
    '',
    '# DM Domain',
    '',
    'This is the first paragraph.',
    '',
    'This is the second paragraph that should stay in the same section.',
    '',
    '```{r}',
    '#| label: load-adsl',
    '#| caption: Load ADSL dataset',
    '#| eval: true',
    '',
    'library(admiral)',
    'adsl <- read.csv("adsl.csv")',
    '```',
    '',
    'More prose after code.',
  ].join('\n');

  const result = chunkMarkdownDocument({
    filePath: 'notes/adsl.qmd',
    fileHash: 'hash-1',
    fileMtime: 123,
    source,
  });

  assert.equal(result.warnings.length, 0);
  assert.ok(result.chunks.length >= 3);

  const proseChunk = result.chunks[0];
  assert.equal(proseChunk.type, 'prose');
  assert.deepEqual(proseChunk.headingPath, ['DM Domain']);
  assert.equal(proseChunk.docTitle, 'ADSL Spec v3');
  assert.match(proseChunk.embedText, /frontmatter:/);
  assert.match(proseChunk.embedText, /title: ADSL Spec v3/);

  const codeChunk = result.chunks.find((chunk) => chunk.type === 'code');
  assert.ok(codeChunk);
  assert.deepEqual(codeChunk?.headingPath, ['DM Domain', 'load-adsl']);
  assert.match(codeChunk?.embedText ?? '', /caption: Load ADSL dataset/);
  assert.equal(typeof codeChunk?.meta.chunk_options, 'object');
  assert.equal(codeChunk?.lang, 'r');

  const proseAfterCode = result.chunks[result.chunks.length - 1];
  assert.equal(proseAfterCode.type, 'prose');
  assert.deepEqual(proseAfterCode.headingPath, ['DM Domain']);
});

test('chunker does not carry overlap across heading boundaries', () => {
  const source = [
    '# Heading One',
    '',
    'First paragraph under heading one.',
    '',
    'Second paragraph under heading one.',
    '',
    '# Heading Two',
    '',
    'Paragraph under heading two.',
  ].join('\n');

  const result = chunkMarkdownDocument({
    filePath: 'notes/example.md',
    fileHash: 'hash-2',
    fileMtime: 456,
    source,
  });

  assert.ok(result.chunks.length >= 2);
  assert.deepEqual(result.chunks[0].headingPath, ['Heading One']);
  assert.deepEqual(result.chunks[result.chunks.length - 1].headingPath, ['Heading Two']);
  assert.doesNotMatch(result.chunks[result.chunks.length - 1].embedText, /Second paragraph under heading one/);
});

test('chunker splits oversized code blocks at line boundaries', () => {
  const codeLines = Array.from({ length: 220 }, (_, index) => `put line ${index};`);
  const source = [
    '# Code',
    '',
    '```sas',
    codeLines.join('\n'),
    '```',
  ].join('\n');

  const result = chunkMarkdownDocument({
    filePath: 'notes/example.sas',
    fileHash: 'hash-3',
    fileMtime: 789,
    source,
  });

  const codeChunks = result.chunks.filter((chunk) => chunk.type === 'code');
  assert.ok(codeChunks.length > 1);
  for (const chunk of codeChunks) {
    assert.ok(chunk.tokenCount <= 512);
  }
});

test('chunker falls back to filename prefix when no headings or title exist', () => {
  const source = 'Plain text document with no headings.';
  const result = chunkMarkdownDocument({
    filePath: 'notes/plain.txt',
    fileHash: 'hash-4',
    fileMtime: 1,
    source,
  });

  assert.equal(result.chunks.length, 1);
  assert.equal(result.chunks[0].docTitle, 'plain');
  assert.match(result.chunks[0].embedText, /^plain\n\nPlain text document/);
});

test('chunker splits oversized prose paragraphs with sentence and hard split fallback', () => {
  const source = [
    '# Notes',
    '',
    longSentence('word', 620),
  ].join('\n');

  const result = chunkMarkdownDocument({
    filePath: 'notes/long.md',
    fileHash: 'hash-5',
    fileMtime: 2,
    source,
  });

  assert.ok(result.chunks.length > 1);
  assert.ok(result.chunks.every((chunk) => chunk.tokenCount <= 512));
});