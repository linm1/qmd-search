/**
 * File-system watcher and startup scan (PRD §8.8, M4.4).
 *
 * Responsibilities:
 *  - Startup mtime scan: reindex files whose mtime ≥ last seen in DB.
 *  - Startup deletion sweep: delete DB rows for files no longer on disk.
 *  - chokidar watcher: debounced reindex on add/change; immediate delete on unlink.
 */

import { readdir, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';

import { watch, type FSWatcher } from 'chokidar';

import type { ServerConfig } from '../config.js';
import { deleteChunksByFilePath, withTransaction, type DatabaseHandle } from '../db/repo.js';
import { indexFile } from './pipeline.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const WATCH_GLOB = '**/*.{md,qmd,txt,sas,xlsx,docx,pdf}';
const IGNORE_GLOBS = ['**/node_modules/**', '**/.git/**', '**/_site/**', '**/.quarto/**'];
const DEBOUNCE_MS = 300;

const WATCHED_EXTENSIONS = new Set(['.md', '.qmd', '.txt', '.sas', '.xlsx', '.docx', '.pdf']);

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Convert an absolute path to a forward-slash relative path (DB key format).
 */
function toRelPath(corpusRoot: string, absPath: string): string {
  return relative(corpusRoot, absPath).replaceAll('\\', '/');
}

/**
 * Walk `dir` recursively and yield absolute paths of all files whose extension
 * matches `WATCHED_EXTENSIONS`.
 */
async function* walkCorpus(dir: string): AsyncGenerator<[absPath: string, mtimeMs: number]> {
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
    // Skip ignored directories quickly (no stat needed for common cases).
    if (
      entry === 'node_modules' ||
      entry === '.git' ||
      entry === '_site' ||
      entry === '.quarto'
    ) {
      continue;
    }

    const absPath = join(dir, entry);
    let fileStat: Awaited<ReturnType<typeof stat>>;

    try {
      fileStat = await stat(absPath);
    } catch {
      // File disappeared between readdir and stat — skip.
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

/**
 * Load the highest `file_mtime` stored in the DB for a given relPath.
 * Returns `null` when no chunks for this path exist.
 */
function getStoredMtime(db: DatabaseHandle, relPath: string): number | null {
  const row = db
    .prepare('SELECT MAX(file_mtime) AS mtime FROM chunks WHERE file_path = ?')
    .get(relPath) as { mtime: number | null } | undefined;

  return row?.mtime ?? null;
}

/**
 * Load all distinct file_path values currently in the chunks table.
 */
function loadKnownFilePaths(db: DatabaseHandle): Set<string> {
  const rows = db
    .prepare('SELECT DISTINCT file_path FROM chunks')
    .all() as Array<{ file_path: string }>;

  return new Set(rows.map((r) => r.file_path));
}

// ---------------------------------------------------------------------------
// Exported startup scan (also called by watcher on boot)
// ---------------------------------------------------------------------------

/**
 * Perform the startup scan:
 *  1. Walk `corpusRoot` and reindex any file whose disk mtime ≥ stored mtime.
 *  2. Delete chunk rows for any file_path in the DB that no longer exists on disk.
 *
 * Exported separately so tests can call it without starting a live watcher.
 */
export async function runStartupScan(db: DatabaseHandle, config: ServerConfig): Promise<void> {
  const { corpusRoot } = config;

  // Collect all on-disk files so we can cross-check against DB paths.
  const onDiskPaths = new Set<string>();

  for await (const [absPath, diskMtime] of walkCorpus(corpusRoot)) {
    const relPath = toRelPath(corpusRoot, absPath);
    onDiskPaths.add(relPath);

    const storedMtime = getStoredMtime(db, relPath);

    if (storedMtime === null || diskMtime >= storedMtime) {
      try {
        await indexFile(db, absPath, relPath, diskMtime, config);
      } catch {
        // Errors are already recorded in failed_files by indexFile.
        // Continue scanning remaining files.
      }
    }
  }

  // Deletion sweep: remove DB rows for paths no longer on disk.
  const knownPaths = loadKnownFilePaths(db);

  for (const relPath of knownPaths) {
    if (!onDiskPaths.has(relPath)) {
      deleteChunksByFilePath(db, relPath);
    }
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Start the corpus file watcher.
 *
 * 1. Runs the startup scan (mtime reindex + deletion sweep).
 * 2. Starts a chokidar watcher on `corpusRoot`.
 * 3. Debounces add/change events (300 ms per file).
 * 4. Handles unlink immediately (no debounce).
 *
 * @returns The chokidar FSWatcher — call `.close()` to stop watching.
 */
export async function startWatcher(db: DatabaseHandle, config: ServerConfig): Promise<FSWatcher> {
  const { corpusRoot } = config;

  // Run startup scan before attaching the live watcher.
  await runStartupScan(db, config);

  // Per-file debounce timers.
  const debounceTimers = new Map<string, NodeJS.Timeout>();

  let _reindexQueue: Promise<void> = Promise.resolve();

  const watcher = watch(join(corpusRoot, WATCH_GLOB), {
    ignored: IGNORE_GLOBS,
    persistent: true,
    ignoreInitial: true, // Startup scan already handled initial state.
  });

  watcher.on('error', (err: unknown) => {
    console.error('[watcher] filesystem error:', err);
    // don't rethrow — watcher errors (e.g. EACCES on a subdirectory) should not crash the server
  });

  watcher.on('add', (absPath: string) => {
    scheduleReindex(absPath);
  });

  watcher.on('change', (absPath: string) => {
    scheduleReindex(absPath);
  });

  watcher.on('unlink', (absPath: string) => {
    // Cancel any pending debounce for this path.
    const existing = debounceTimers.get(absPath);
    if (existing !== undefined) {
      clearTimeout(existing);
      debounceTimers.delete(absPath);
    }

    const relPath = toRelPath(corpusRoot, absPath);
    withTransaction(db, () => {
      deleteChunksByFilePath(db, relPath);
    });
  });

  return watcher;

  // ---- Inner helpers (close over db/config/debounceTimers) -----------------

  function scheduleReindex(absPath: string): void {
    const existing = debounceTimers.get(absPath);
    if (existing !== undefined) {
      clearTimeout(existing);
    }

    const timer = setTimeout(() => {
      debounceTimers.delete(absPath);
      reindexFile(absPath);
    }, DEBOUNCE_MS);

    debounceTimers.set(absPath, timer);
  }

  function reindexFile(absPath: string): void {
    const relPath = toRelPath(corpusRoot, absPath);

    _reindexQueue = _reindexQueue.then(() =>
      stat(absPath)
        .then((s) => indexFile(db, absPath, relPath, s.mtimeMs, config))
        .then(() => undefined)
        .catch(() => {}),
    );
  }
}
