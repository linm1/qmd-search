import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

import type { ServerConfig } from '../config';
import { chunkMarkdownDocument } from '../chunker/markdown';
import {
  batchInsertChunksAndVectors,
  deleteChunksByFilePath,
  resetFailedFile,
  updateJobProgress,
  upsertFailedFile,
  type DatabaseHandle,
} from '../db/repo';
import { embedBatch } from './embed';

// ---------------------------------------------------------------------------
// Sidecar readiness helpers
// ---------------------------------------------------------------------------

const SIDECAR_POLL_INTERVAL_MS = 2_000;
export const EMBED_RETRY_DELAYS_MS = [1_000, 3_000, 9_000];

/**
 * Poll the sidecar /healthz endpoint until `ready === true` or timeout elapses.
 * Resolves normally when ready, throws if the timeout is exceeded.
 */
export async function waitForSidecarReady(
  extractorUrl: string,
  timeoutMs: number = 60_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${extractorUrl}/healthz`);
      if (res.ok) {
        const body = (await res.json()) as { ready?: boolean };
        if (body.ready === true) return;
      }
    } catch {
      // Network not ready yet — keep polling.
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise<void>((resolve) =>
      setTimeout(resolve, Math.min(SIDECAR_POLL_INTERVAL_MS, remaining)),
    );
  }
  throw new Error(`waitForSidecarReady: sidecar at ${extractorUrl} did not become ready within ${timeoutMs}ms`);
}

/**
 * Call embedBatch with up to 3 retries on transient HTTP 500/503 or network errors.
 * Each retry waits an exponentially increasing delay.
 * @param retryDelaysMs - Delays between retries in ms. Override in tests to avoid sleeping.
 */
export async function embedBatchWithRetry(
  texts: string[],
  extractorUrl: string,
  retryDelaysMs: readonly number[] = EMBED_RETRY_DELAYS_MS,
): Promise<number[][]> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
    try {
      return await embedBatch(texts, extractorUrl);
    } catch (err) {
      lastError = err;
      if (attempt < retryDelaysMs.length) {
        await new Promise<void>((resolve) => setTimeout(resolve, retryDelaysMs[attempt]));
      }
    }
  }
  throw lastError;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const NATIVE_EXTENSIONS = new Set(['.md', '.qmd', '.txt']);
const SIDECAR_EXTENSIONS = new Set(['.sas', '.xlsx', '.docx', '.pdf']);
const EMBED_BATCH_SIZE = 16;

// ---------------------------------------------------------------------------
// Public helpers
// ---------------------------------------------------------------------------

/**
 * Compute the SHA-256 hex digest of a file's contents.
 */
export async function computeFileHash(filePath: string): Promise<string> {
  const contents = await readFile(filePath);
  return createHash('sha256').update(contents).digest('hex');
}

/**
 * Check whether the stored file hash for the given path matches `hash`.
 * Returns true when the file has not changed and can be skipped.
 */
function isFileUnchanged(db: DatabaseHandle, filePath: string, hash: string): boolean {
  const row = db
    .prepare('SELECT file_hash FROM chunks WHERE file_path = ? LIMIT 1')
    .get(filePath) as { file_hash: string } | undefined;

  return row !== undefined && row.file_hash === hash;
}

// ---------------------------------------------------------------------------
// Sidecar extract
// ---------------------------------------------------------------------------

export interface SidecarExtractResult {
  markdown: string;
  meta: Record<string, unknown>;
}

/**
 * Send a file to the Python sidecar's /extract endpoint and return the
 * resulting markdown text plus any metadata the sidecar supplies.
 */
async function extractViaSidecar(
  filePath: string,
  hash: string,
  extractorUrl: string,
): Promise<SidecarExtractResult> {
  const url = `${extractorUrl}/extract`;

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: filePath, hash }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '<no body>');
    throw new Error(
      `extractViaSidecar: sidecar returned HTTP ${response.status} from ${url}: ${body}`,
    );
  }

  const json = (await response.json()) as {
    markdown: string;
    meta: Record<string, unknown>;
    cacheHit: boolean;
  };

  return { markdown: json.markdown, meta: json.meta };
}

// ---------------------------------------------------------------------------
// Main per-file indexing function
// ---------------------------------------------------------------------------

/**
 * Index a single file:
 *  1. Compute SHA-256 hash → skip if unchanged.
 *  2. Route by extension to get markdown content.
 *  3. Chunk the markdown.
 *  4. Delete old chunks for this file_path.
 *  5. Embed in batches of 16, each batch in its own SQLite transaction.
 *  6. On sidecar/embed failure: write failed_files row, rethrow.
 *  7. Update job progress row when jobId is supplied.
 * @returns Number of chunks inserted for this file.
 */
export async function indexFile(
  db: DatabaseHandle,
  filePath: string,
  relPath: string,
  mtime: number,
  config: ServerConfig,
  jobId?: string,
  _embedRetryDelaysMs: readonly number[] = EMBED_RETRY_DELAYS_MS,
): Promise<number> {
  // ---- 1. Hash check -------------------------------------------------------
  const hash = await computeFileHash(filePath);

  // Use relPath for DB lookups — that is the key stored in the chunks table.
  if (isFileUnchanged(db, relPath, hash)) {
    resetFailedFile(db, relPath);
    return 0;
  }

  // ---- 2. Route by extension -----------------------------------------------
  const ext = extname(filePath).toLowerCase();
  let markdownContent: string;
  let sidecarMeta: Record<string, unknown> = {};

  if (NATIVE_EXTENSIONS.has(ext)) {
    markdownContent = await readFile(filePath, 'utf8');
  } else if (SIDECAR_EXTENSIONS.has(ext)) {
    try {
      const result = await extractViaSidecar(filePath, hash, config.extractorUrl);
      markdownContent = result.markdown;
      sidecarMeta = result.meta;
    } catch (err) {
      upsertFailedFile(db, relPath, mtime, String(err));
      throw err;
    }
  } else {
    // Unknown extension — skip silently. Clear any stale failure from a prior known-extension run.
    resetFailedFile(db, relPath);
    return 0;
  }

  // ---- 3. Chunk the content ------------------------------------------------
  const { chunks } = chunkMarkdownDocument({
    filePath: relPath,
    fileHash: hash,
    fileMtime: mtime,
    source: markdownContent,
  });

  // Merge any sidecar metadata into each chunk's meta field.
  const chunksWithMeta = chunks.map((chunk) => ({
    ...chunk,
    meta: { ...sidecarMeta, ...chunk.meta },
  }));

  // ---- 4. Delete stale chunks for this file --------------------------------
  deleteChunksByFilePath(db, relPath);

  // ---- 5. Embed in batches of 16, one transaction per batch ----------------
  let chunksThisFile = 0;
  let sidecarReady = false;

  for (let start = 0; start < chunksWithMeta.length; start += EMBED_BATCH_SIZE) {
    const batchChunks = chunksWithMeta.slice(start, start + EMBED_BATCH_SIZE);
    const texts = batchChunks.map((c) => c.embedText);

    // Wait for sidecar readiness before the very first embed call of this run.
    if (!sidecarReady) {
      try {
        await waitForSidecarReady(config.extractorUrl);
        sidecarReady = true;
      } catch (err) {
        upsertFailedFile(db, relPath, mtime, String(err));
        throw err;
      }
    }

    let vectors: number[][];

    try {
      vectors = await embedBatchWithRetry(texts, config.extractorUrl, _embedRetryDelaysMs);
    } catch (err) {
      upsertFailedFile(db, relPath, mtime, String(err));
      throw err;
    }

    // Each batch is committed atomically; earlier successful batches are kept.
    try {
      batchInsertChunksAndVectors(db, batchChunks, vectors);
    } catch (err) {
      upsertFailedFile(db, relPath, mtime, String(err));
      throw err;
    }

    chunksThisFile += batchChunks.length;
  }

  // ---- 6. Update job progress ----------------------------------------------
  // Note: totalChunks is per-file only; callers must accumulate across files.
  if (jobId !== undefined) {
    updateJobProgress(db, jobId, {
      doneFiles: undefined, // caller increments this
      currentFile: relPath,
      totalChunks: chunksThisFile,
    });
  }

  resetFailedFile(db, relPath);
  return chunksThisFile;
}
