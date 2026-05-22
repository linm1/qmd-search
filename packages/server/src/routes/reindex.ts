/**
 * POST /reindex
 *
 * Enqueues a full corpus rebuild job and immediately returns 202 with the
 * new jobId.  The actual reindex runs asynchronously in the background.
 *
 * PRD §11.3
 */

import { randomUUID } from 'node:crypto';
import { readdir, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';

import type { Context } from 'hono';

import type { ServerConfig } from '../config.js';
import {
  getActiveJob,
  updateJobProgress,
  upsertJob,
  withTransaction,
  type DatabaseHandle,
  type Job,
} from '../db/repo.js';
import { indexFile } from '../indexer/pipeline.js';

// ---------------------------------------------------------------------------
// Corpus walk (mirrors watcher.ts but self-contained)
// ---------------------------------------------------------------------------

const WATCHED_EXTENSIONS = new Set(['.md', '.qmd', '.txt', '.sas', '.xlsx', '.docx', '.pdf']);
const SKIP_DIRS = new Set(['node_modules', '.git', '_site', '.quarto']);

async function* walkCorpus(
  dir: string,
): AsyncGenerator<[absPath: string, mtimeMs: number]> {
  let entries: string[];

  try {
    entries = await readdir(dir);
  } catch (err: unknown) {
    const nodeErr = err as NodeJS.ErrnoException;

    if (nodeErr.code === 'ENOENT') {
      return;
    }

    throw err;
  }

  for (const entry of entries) {
    if (SKIP_DIRS.has(entry)) {
      continue;
    }

    const absPath = join(dir, entry);
    let fileStat: Awaited<ReturnType<typeof stat>>;

    try {
      fileStat = await stat(absPath);
    } catch {
      continue;
    }

    if (fileStat.isDirectory()) {
      yield* walkCorpus(absPath);
    } else if (fileStat.isFile()) {
      const ext = entry.slice(entry.lastIndexOf('.')).toLowerCase();

      if (WATCHED_EXTENSIONS.has(ext)) {
        yield [absPath, fileStat.mtimeMs];
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Full-corpus truncate (chunks + chunks_vec + chunks_fts)
// ---------------------------------------------------------------------------

/**
 * Delete every row from chunks, chunks_vec, and chunks_fts inside a single
 * transaction.  The `chunks_ad` trigger removes FTS entries automatically
 * when chunk rows are deleted, but we also clear chunks_vec explicitly
 * because sqlite-vec virtual tables have no FK cascade.
 */
function truncateAllChunks(db: DatabaseHandle): void {
  withTransaction(db, () => {
    // Collect all rowids for vec cleanup before deleting chunks.
    const rowids = (
      db.prepare('SELECT rowid FROM chunks').all() as Array<{ rowid: number }>
    ).map((r) => r.rowid);

    const deleteVec = db.prepare('DELETE FROM chunks_vec WHERE rowid = ?');

    for (const rowid of rowids) {
      deleteVec.run(rowid);
    }

    // Delete chunk rows; the chunks_ad trigger cleans up FTS entries.
    db.prepare('DELETE FROM chunks').run();
  });
}

// ---------------------------------------------------------------------------
// Background reindex worker
// ---------------------------------------------------------------------------

async function runFullReindex(
  db: DatabaseHandle,
  config: ServerConfig,
  jobId: string,
): Promise<void> {
  try {
    updateJobProgress(db, jobId, { status: 'running' });

    // Step 1: count files for progress reporting.
    let totalFiles = 0;

    for await (const _ of walkCorpus(config.corpusRoot)) {
      totalFiles += 1;
    }

    updateJobProgress(db, jobId, { totalFiles });

    // Step 2: truncate all existing indexed data.
    truncateAllChunks(db);

    // Step 3: walk and index each file.
    let doneFiles = 0;
    let totalChunks = 0;

    for await (const [absPath, mtimeMs] of walkCorpus(config.corpusRoot)) {
      const relPath = relative(config.corpusRoot, absPath).replaceAll('\\', '/');

      updateJobProgress(db, jobId, { currentFile: relPath });

      try {
        const chunkCount = await indexFile(db, absPath, relPath, mtimeMs, config, jobId);
        totalChunks += chunkCount;
      } catch {
        // indexFile records the failure in failed_files; continue with others.
      }

      doneFiles += 1;
      updateJobProgress(db, jobId, { doneFiles, totalChunks });
    }

    updateJobProgress(db, jobId, {
      status: 'done',
      currentFile: null,
      finishedAt: Date.now(),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);

    try {
      updateJobProgress(db, jobId, {
        status: 'failed',
        error: message,
        finishedAt: Date.now(),
      });
    } catch {
      // Job row may have been removed; nothing more we can do.
    }
  }
}

// ---------------------------------------------------------------------------
// Auto-reindex (called by search route on stale-index + AUTO_REINDEX_ON_MODEL_CHANGE)
// ---------------------------------------------------------------------------

/**
 * Fire-and-forget reindex triggered programmatically (e.g. on model mismatch).
 * Idempotent: skips if a job is already active.
 */
export async function triggerAutoReindex(
  db: DatabaseHandle,
  config: ServerConfig,
): Promise<void> {
  const existing = getActiveJob(db);
  if (existing !== null) return;

  const jobId = randomUUID();
  const now = Date.now();

  const job: Job = {
    id: jobId,
    kind: 'reindex',
    status: 'queued',
    totalFiles: 0,
    doneFiles: 0,
    totalChunks: 0,
    currentFile: null,
    error: null,
    startedAt: now,
    finishedAt: null,
  };

  upsertJob(db, job);
  void runFullReindex(db, config, jobId);
}

// ---------------------------------------------------------------------------
// Handler factory
// ---------------------------------------------------------------------------

interface ReindexBody {
  confirm?: unknown;
  _retryFailed?: unknown;
}

/**
 * Build the POST /reindex handler bound to the given DB + config.
 */
export function buildReindexHandler(db: DatabaseHandle, config: ServerConfig) {
  return async (c: Context) => {
    let body: ReindexBody;

    try {
      body = (await c.req.json()) as ReindexBody;
    } catch {
      return c.json({ error: 'Request body must be valid JSON' }, 400);
    }

    if (body.confirm !== true) {
      return c.json(
        { error: 'Request body must include { "confirm": true } to trigger a reindex' },
        400,
      );
    }

    const existing = getActiveJob(db);
    if (existing !== null) {
      return c.json({ error: 'A reindex job is already running', jobId: existing.id }, 409);
    }

    const jobId = randomUUID();
    const now = Date.now();

    const job: Job = {
      id: jobId,
      kind: 'reindex',
      status: 'queued',
      totalFiles: 0,
      doneFiles: 0,
      totalChunks: 0,
      currentFile: null,
      error: null,
      startedAt: now,
      finishedAt: null,
    };

    upsertJob(db, job);

    // Fire-and-forget: run in background without blocking the HTTP response.
    void runFullReindex(db, config, jobId);

    return c.json({ jobId }, 202);
  };
}
