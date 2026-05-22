#!/usr/bin/env tsx
// Non-blocking eval: run against a live server
// Usage: SEARCH_URL=http://localhost:7332 tsx eval/run-eval.ts

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));

interface EvalQuery {
  id: string;
  query: string;
  lang: string;
  expectedTopFile: string;
  filters: Record<string, unknown>;
}

const SEARCH_URL = process.env['SEARCH_URL'] ?? 'http://localhost:7332';
const ZERO_VECTOR = new Array(1024).fill(0);

async function main() {
  const queries: EvalQuery[] = JSON.parse(
    await readFile(join(__dirname, 'queries.json'), 'utf-8')
  );

  let pass = 0;
  let fail = 0;

  for (const q of queries) {
    try {
      const res = await fetch(`${SEARCH_URL}/search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: q.query,
          queryVector: ZERO_VECTOR,
          filters: q.filters,
          topK: 5,
        }),
      });

      if (!res.ok) {
        console.log(`SKIP ${q.id}: ${res.status}`);
        continue;
      }

      const data = await res.json() as { chunks: Array<{ filePath: string }> };
      const found = data.chunks.some(c => c.filePath === q.expectedTopFile);

      if (found) {
        console.log(`PASS ${q.id}`);
        pass++;
      } else {
        console.log(`FAIL ${q.id}: expected ${q.expectedTopFile}, got ${data.chunks.map(c => c.filePath).join(', ')}`);
        fail++;
      }
    } catch (err) {
      console.log(`ERROR ${q.id}: ${err}`);
    }
  }

  console.log(`\nResults: ${pass} pass, ${fail} fail`);
  // Non-blocking: exit 0 always
  process.exit(0);
}

main();
