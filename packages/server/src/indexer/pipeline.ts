import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

import type { ServerConfig } from '../config';
import { chunkMarkdownDocument } from '../chunker/markdown';
import {
  batchInsertChunksAndVectors,
  deleteChunksByFilePath,
  updateJobProgress,
  upsertFailedFile,
  type DatabaseHandle,
} from '../db/repo';
import { embedBatch } from './embed';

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
): Promise<number> {
  // ---- 1. Hash check -------------------------------------------------------
  const hash = await computeFileHash(filePath);

  // Use relPath for DB lookups — that is the key stored in the chunks table.
  if (isFileUnchanged(db, relPath, hash)) {
    // File has not changed — nothing to do.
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
    // Unknown extension — skip silently.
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

  for (let start = 0; start < chunksWithMeta.length; start += EMBED_BATCH_SIZE) {
    const batchChunks = chunksWithMeta.slice(start, start + EMBED_BATCH_SIZE);
    const texts = batchChunks.map((c) => c.embedText);

    let vectors: number[][];

    try {
      vectors = await embedBatch(texts, config.extractorUrl);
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

  return chunksThisFile;
}
