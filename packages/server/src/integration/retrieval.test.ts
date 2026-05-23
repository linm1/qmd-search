/**
 * M5.5 Retrieval integration tests.
 *
 * Indexes the eval/corpus fixture files into an in-memory SQLite DB,
 * then asserts that BM25 search finds the expected top file for each
 * query in eval/queries.json.
 *
 * The Python sidecar is NOT running — globalThis.fetch is mocked to return
 * zero vectors for embed calls.
 */
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import Database from 'better-sqlite3';
import { load as loadSqliteVec } from 'sqlite-vec';

import { indexFile } from '../indexer/pipeline.js';
import { bm25Search } from '../search/bm25.js';
import { buildFilterClause } from '../search/filters.js';
import type { ServerConfig } from '../config.js';
import type { SearchFilters } from '@qmd-search/core';

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

const __dirname = fileURLToPath(new URL('.', import.meta.url));

// Corpus lives at eval/corpus relative to the monorepo root.
// This file is at packages/server/src/integration/, so we go up 4 levels.
const MONOREPO_ROOT = join(__dirname, '..', '..', '..', '..');
const CORPUS_ROOT = join(MONOREPO_ROOT, 'eval', 'corpus');
const QUERIES_JSON = join(MONOREPO_ROOT, 'eval', 'queries.json');

// ---------------------------------------------------------------------------
// Schema helper
// ---------------------------------------------------------------------------

const SCHEMA_SQL = readFileSync(
  new URL('../db/schema.sql', import.meta.url),
  'utf8',
);

function openTestDb(): { db: Database.Database; cleanup: () => void } {
  const tempDir = mkdtempSync(join(tmpdir(), 'qmd-retrieval-test-'));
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

// ---------------------------------------------------------------------------
// Config helper
// ---------------------------------------------------------------------------

function makeConfig(corpusRoot: string): ServerConfig {
  return {
    corpusRoot,
    dbPath: '/tmp/test.db',
    port: 7332,
    extractorUrl: 'http://127.0.0.1:7333',
    lightMode: false,
    extractTimeoutMs: 5000,
    rerankDtype: 'fp16',
    logQueries: false,
    queryLogPath: '/tmp/queries.jsonl',
    autoReindexOnModelChange: false,
    logLevel: 'info',
    modelsJsonPath: '/tmp/models.json',
    schemaVersion: '1',
    extractorCacheDir: '/tmp/extractor-cache',
  };
}

// ---------------------------------------------------------------------------
// Fetch mock helpers
// ---------------------------------------------------------------------------

type FetchFn = typeof globalThis.fetch;

function mockFetch(
  handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : (input as Request).url;
    return Promise.resolve(handler(url, init));
  };
  return () => {
    globalThis.fetch = original;
  };
}

function makeHealthzResponse(): Response {
  return new Response(JSON.stringify({ ready: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeEmbedResponse(count: number): Response {
  const vectors = Array.from({ length: count }, () => new Array<number>(1024).fill(0));
  return new Response(JSON.stringify({ vectors }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

// ---------------------------------------------------------------------------
// Eval query type
// ---------------------------------------------------------------------------

interface EvalQuery {
  id: string;
  query: string;
  lang: string;
  expectedTopFile: string;
  filters: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Test: index corpus + run BM25 queries
// ---------------------------------------------------------------------------

test('retrieval integration: BM25 finds expected file for each eval query', async () => {
  const { db, cleanup } = openTestDb();

  // Copy corpus into a temp dir so paths are controlled
  const tempCorpus = mkdtempSync(join(tmpdir(), 'qmd-eval-corpus-'));

  const restore = mockFetch((url, init) => {
    if (url.endsWith('/healthz')) return makeHealthzResponse();
    const body = JSON.parse(init?.body as string) as { texts: string[] };
    return makeEmbedResponse(body.texts.length);
  });

  try {
    // Copy all eval/corpus files into tempCorpus
    cpSync(CORPUS_ROOT, tempCorpus, { recursive: true });

    const config = makeConfig(tempCorpus);
    const mtime = Date.now();

    // Walk corpus and index every .md file
    const filesToIndex = collectMarkdownFiles(tempCorpus);
    for (const absPath of filesToIndex) {
      const relPath = relative(tempCorpus, absPath).replace(/\\/g, '/');
      await indexFile(db, absPath, relPath, mtime, config, undefined, []);
    }

    // Load eval queries
    const queries = JSON.parse(readFileSync(QUERIES_JSON, 'utf-8')) as EvalQuery[];

    // Run BM25 for each query and assert expectedTopFile appears in results
    for (const q of queries) {
      const { clause, params } = buildFilterClause(q.filters as SearchFilters);
      const hits = bm25Search(db, q.query, clause, params, 20);

      if (hits.length === 0) {
        // No results at all — retrieve chunk file paths for diagnostics
        const allFiles = db
          .prepare('SELECT DISTINCT file_path FROM chunks')
          .all() as Array<{ file_path: string }>;
        assert.fail(
          `[${q.id}] BM25 returned 0 results. Indexed files: ${allFiles.map((r) => r.file_path).join(', ')}`,
        );
      }

      // Resolve chunk ids back to file paths
      const hitIds = hits.map((h) => h.id);
      const placeholders = hitIds.map(() => '?').join(', ');
      const rows = db
        .prepare(`SELECT id, file_path FROM chunks WHERE id IN (${placeholders})`)
        .all(...hitIds) as Array<{ id: string; file_path: string }>;

      // Build ordered list of file paths matching hit rank order
      const idToFile = new Map(rows.map((r) => [r.id, r.file_path]));
      const resultFiles = hitIds.map((id) => idToFile.get(id) ?? '<unknown>');

      const found = resultFiles.some((fp) => fp === q.expectedTopFile);

      assert.ok(
        found,
        `[${q.id}] Expected "${q.expectedTopFile}" in BM25 top-20 results.\n` +
          `Got: ${resultFiles.slice(0, 10).join(', ')}`,
      );
    }
  } finally {
    restore();
    cleanup();
    rmSync(tempCorpus, { force: true, recursive: true });
  }
});

// ---------------------------------------------------------------------------
// Helper: recursively collect .md files
// ---------------------------------------------------------------------------

function collectMarkdownFiles(dir: string): string[] {
  const results: string[] = [];

  const walk = (current: string) => {
    for (const entry of readdirSync(current)) {
      const full = join(current, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) {
        walk(full);
      } else if (entry.endsWith('.md') || entry.endsWith('.qmd')) {
        results.push(full);
      }
    }
  };

  walk(dir);
  return results;
}
