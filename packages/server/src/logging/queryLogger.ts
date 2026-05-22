/**
 * Append-only query logger (M8.3).
 *
 * When LOG_QUERIES=true the server appends one JSON line per search query to
 * `queries.jsonl` (default: same directory as dbPath).  On boot, lines older
 * than PRUNE_DAYS are removed in a single pass so the file doesn't grow
 * unboundedly.
 *
 * Format (one JSON object per line):
 *   { "ts": <ISO-8601>, "query": "<text>", "paths": ["<filePath>", ...] }
 *
 * The log is intentionally local-only and opt-in.  It contains query text and
 * matched file paths — no user identifiers, no vectors.
 */

import { appendFile, readFile, writeFile } from 'node:fs/promises';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Lines older than this many days are pruned at boot. */
const PRUNE_DAYS = 30;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface QueryLogEntry {
  /** ISO-8601 timestamp. */
  ts: string;
  /** Raw query text. */
  query: string;
  /** File paths from the top-K result set. */
  paths: string[];
}

// ---------------------------------------------------------------------------
// Boot-time prune
// ---------------------------------------------------------------------------

/**
 * Read `logPath`, drop lines whose `ts` field is older than `pruneBeforeMs`,
 * and write the surviving lines back.  Lines that cannot be parsed are dropped
 * silently to keep the file clean.
 *
 * This is a single-pass operation: the whole file is read into memory, filtered,
 * then written back.  Query log files are expected to be small (one short line
 * per query, pruned to 30 days).
 */
export async function pruneQueryLog(logPath: string, pruneBeforeMs: number): Promise<number> {
  let raw: string;
  try {
    raw = await readFile(logPath, 'utf8');
  } catch (err) {
    const nodeErr = err as NodeJS.ErrnoException;
    if (nodeErr.code === 'ENOENT') {
      // No log file yet — nothing to prune.
      return 0;
    }
    throw err;
  }

  const lines = raw.split('\n').filter((l) => l.trim().length > 0);
  const kept: string[] = [];
  let pruned = 0;

  for (const line of lines) {
    try {
      const entry = JSON.parse(line) as Partial<QueryLogEntry>;
      const entryMs = entry.ts !== undefined ? new Date(entry.ts).getTime() : NaN;

      if (!Number.isFinite(entryMs) || entryMs < pruneBeforeMs) {
        pruned += 1;
        continue;
      }

      kept.push(line);
    } catch {
      // Malformed line — drop it
      pruned += 1;
    }
  }

  // Only rewrite if something changed
  if (pruned > 0) {
    const content = kept.length > 0 ? kept.join('\n') + '\n' : '';
    await writeFile(logPath, content, 'utf8');
  }

  return pruned;
}

/**
 * Run the boot-time prune for the given log path.
 * Call this once during server startup when LOG_QUERIES is enabled.
 */
export async function bootPruneQueryLog(logPath: string): Promise<void> {
  const cutoff = Date.now() - PRUNE_DAYS * MS_PER_DAY;
  await pruneQueryLog(logPath, cutoff);
}

// ---------------------------------------------------------------------------
// Append helper
// ---------------------------------------------------------------------------

/**
 * Append a single query log entry to `logPath`.
 * Failures are silenced — logging must never break search.
 */
export async function appendQueryLog(
  logPath: string,
  query: string,
  paths: string[],
): Promise<void> {
  const entry: QueryLogEntry = {
    ts: new Date().toISOString(),
    query,
    paths,
  };
  const line = JSON.stringify(entry) + '\n';
  try {
    await appendFile(logPath, line, 'utf8');
  } catch {
    // Silently swallow logging failures
  }
}

// ---------------------------------------------------------------------------
// Log path derivation
// ---------------------------------------------------------------------------

/**
 * Return the default query log path: `queries.jsonl` next to `dbPath`.
 */
export function defaultQueryLogPath(dbPath: string): string {
  const lastSep = Math.max(dbPath.lastIndexOf('/'), dbPath.lastIndexOf('\\'));
  const dir = lastSep >= 0 ? dbPath.slice(0, lastSep) : '.';
  return `${dir}/queries.jsonl`;
}
