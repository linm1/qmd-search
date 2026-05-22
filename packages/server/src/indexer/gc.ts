/**
 * Extractor-cache garbage collection (PRD §8.6).
 *
 * The extractor cache lives at `<DB_PATH>/../extractor-cache/<sha256>.{md,json}`.
 * On server boot we collect all `file_hash` values from the `chunks` table and
 * delete any cache file whose stem (sha256) does not appear in that set.
 *
 * Idempotency: a marker file `extractor-cache/.gc-in-progress` is written
 * before the sweep begins and removed only after successful completion.  If the
 * marker is present on boot it means a previous GC was interrupted; we simply
 * re-run the full sweep, which is safe because deleting an already-deleted file
 * is a no-op.
 */

import { mkdir, readdir, unlink, writeFile, rm } from 'node:fs/promises';
import { join, parse } from 'node:path';

import type { DatabaseHandle } from '../db/repo.js';

const MARKER_FILE = '.gc-in-progress';

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Read all distinct `file_hash` values stored in the chunks table.
 */
function loadKnownHashes(db: DatabaseHandle): Set<string> {
  const rows = db
    .prepare('SELECT DISTINCT file_hash FROM chunks')
    .all() as Array<{ file_hash: string }>;

  return new Set(rows.map((r) => r.file_hash));
}

/**
 * Collect the names of every file in `cacheDir` whose stem looks like a
 * SHA-256 hex string (64 lowercase hex chars) and whose extension is `.md` or
 * `.json`.  Returns the absolute path for each candidate.
 */
async function collectCacheFiles(cacheDir: string): Promise<string[]> {
  let entries: string[];

  try {
    entries = await readdir(cacheDir);
  } catch (err: unknown) {
    // Directory does not exist yet — nothing to sweep.
    const nodeErr = err as NodeJS.ErrnoException;
    if (nodeErr.code === 'ENOENT') {
      return [];
    }
    throw err;
  }

  const SHA256_RE = /^[0-9a-f]{64}$/;
  const CACHE_EXTS = new Set(['.md', '.json']);

  return entries
    .filter((name) => {
      const { name: stem, ext } = parse(name);
      return SHA256_RE.test(stem) && CACHE_EXTS.has(ext);
    })
    .map((name) => join(cacheDir, name));
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Sweep the extractor cache directory and delete any file whose sha256 stem
 * does not match a `file_hash` present in the `chunks` table.
 *
 * The function is idempotent: a `.gc-in-progress` marker file guards against
 * interrupted runs; its presence on entry simply means the previous sweep did
 * not finish, so we run the full sweep again.
 *
 * @param db       Open better-sqlite3 database handle.
 * @param cacheDir Absolute path to the extractor-cache directory.
 */
export async function runExtractorCacheGC(db: DatabaseHandle, cacheDir: string): Promise<void> {
  // Ensure the cache directory exists before writing the marker.
  await mkdir(cacheDir, { recursive: true });

  const markerPath = join(cacheDir, MARKER_FILE);

  // Write (or overwrite) the in-progress marker.  If the marker already exists
  // from an interrupted run we simply overwrite it and run the full sweep.
  await writeFile(markerPath, String(Date.now()), 'utf8');

  let knownHashes: Set<string>;
  try {
    knownHashes = loadKnownHashes(db);
  } catch (err) {
    throw new Error(`GC: failed to read known hashes from chunks table (run migrations first): ${err}`);
  }

  const cacheFiles = await collectCacheFiles(cacheDir);

  const deletions: Promise<void>[] = [];

  for (const filePath of cacheFiles) {
    const { name: stem } = parse(filePath);

    if (!knownHashes.has(stem)) {
      deletions.push(
        unlink(filePath).catch((err: unknown) => {
          // If the file was already deleted (race or interrupted previous run)
          // treat it as success.
          const nodeErr = err as NodeJS.ErrnoException;
          if (nodeErr.code !== 'ENOENT') {
            throw err;
          }
        }),
      );
    }
  }

  await Promise.all(deletions);

  // Remove marker only after successful completion.  If an error is thrown
  // above the marker remains on disk; the next boot will detect it and re-run
  // the full sweep (idempotent).
  await rm(markerPath, { force: true });
}
