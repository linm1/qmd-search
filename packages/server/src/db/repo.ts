import type Database from 'better-sqlite3';

import type { Chunk } from '@qmd-search/core';

// ---------------------------------------------------------------------------
// Re-exported primitives used by migrate.ts
// ---------------------------------------------------------------------------

export const META_KEYS = ['embed_model_id', 'embed_revision', 'embed_dim', 'schema_version'] as const;

export type MetaKey = (typeof META_KEYS)[number];
export type DatabaseHandle = Database.Database;
export type SqliteObjectType = 'table' | 'trigger';

export interface MetaRow {
  key: string;
  value: string;
  updated_at: number;
}

export interface SqliteObjectRow {
  type: SqliteObjectType;
  name: string;
}

// ---------------------------------------------------------------------------
// Domain types
// ---------------------------------------------------------------------------

export type JobStatus = 'queued' | 'running' | 'done' | 'failed';
export type JobKind = 'reindex' | 'incremental';

export interface Job {
  id: string;
  kind: JobKind;
  status: JobStatus;
  totalFiles: number;
  doneFiles: number;
  totalChunks: number;
  currentFile: string | null;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export type JobProgressUpdate = Partial<
  Pick<Job, 'status' | 'totalFiles' | 'doneFiles' | 'totalChunks' | 'currentFile' | 'error' | 'finishedAt'>
>;

export interface FailedFile {
  filePath: string;
  fileMtime: number;
  error: string;
  retryCount: number;
  lastAttemptAt: number;
}

export interface StatusCounts {
  totalFiles: number;
  totalChunks: number;
  lastIndexedAt: number | null;
}

export interface DistinctValues {
  docType: string[];
  study: string[];
  status: string[];
}

// ---------------------------------------------------------------------------
// Raw SQLite row shapes (snake_case from DB)
// ---------------------------------------------------------------------------

interface JobRow {
  id: string;
  kind: string;
  status: string;
  total_files: number;
  done_files: number;
  total_chunks: number;
  current_file: string | null;
  error: string | null;
  started_at: number;
  finished_at: number | null;
}

interface FailedFileRow {
  file_path: string;
  file_mtime: number;
  error: string;
  retry_count: number;
  last_attempt_at: number;
}

// ---------------------------------------------------------------------------
// Row mappers
// ---------------------------------------------------------------------------

function rowToJob(row: JobRow): Job {
  return {
    id: row.id,
    kind: row.kind as JobKind,
    status: row.status as JobStatus,
    totalFiles: row.total_files,
    doneFiles: row.done_files,
    totalChunks: row.total_chunks,
    currentFile: row.current_file,
    error: row.error,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

function rowToFailedFile(row: FailedFileRow): FailedFile {
  return {
    filePath: row.file_path,
    fileMtime: row.file_mtime,
    error: row.error,
    retryCount: row.retry_count,
    lastAttemptAt: row.last_attempt_at,
  };
}

// ---------------------------------------------------------------------------
// Meta helpers (used by migrate.ts)
// ---------------------------------------------------------------------------

export function getJournalMode(db: DatabaseHandle): string {
  const row = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };

  return row.journal_mode.toLowerCase();
}

export function listMetaRows(db: DatabaseHandle): MetaRow[] {
  const rows = db
    .prepare('SELECT key, value, updated_at FROM meta ORDER BY key')
    .all() as Array<Record<string, unknown>>;

  return rows.map((row) => ({
    key: String(row.key),
    value: String(row.value),
    updated_at: Number(row.updated_at),
  }));
}

export function readMetaMap(db: DatabaseHandle): Record<string, string> {
  return Object.fromEntries(listMetaRows(db).map((row) => [row.key, row.value]));
}

export function listSchemaObjects(
  db: DatabaseHandle,
  type: SqliteObjectType,
  names: readonly string[],
): SqliteObjectRow[] {
  if (names.length === 0) {
    return [];
  }

  const placeholders = names.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT type, name FROM sqlite_master WHERE type = ? AND name IN (${placeholders}) ORDER BY name`,
    )
    .all(type, ...names) as Array<Record<string, unknown>>;

  return rows.map((row) => ({
    type: row.type as SqliteObjectType,
    name: String(row.name),
  }));
}

export function seedMetaIfMissing(
  db: DatabaseHandle,
  values: Readonly<Record<MetaKey, string>>,
  updatedAt: number,
): MetaKey[] {
  const insert = db.prepare('INSERT OR IGNORE INTO meta(key, value, updated_at) VALUES (?, ?, ?)');
  const entries = Object.entries(values) as Array<[MetaKey, string]>;
  const seededKeys: MetaKey[] = [];

  for (const [key, value] of entries) {
    const result = insert.run(key, value, updatedAt);

    if (Number(result.changes) > 0) {
      seededKeys.push(key);
    }
  }

  return seededKeys;
}

// ---------------------------------------------------------------------------
// Transaction wrapper
// ---------------------------------------------------------------------------

/**
 * Run `fn` inside a SQLite transaction.  If `fn` throws the transaction is
 * rolled back and the error is re-thrown.  Returns whatever `fn` returns.
 */
export function withTransaction<T>(db: DatabaseHandle, fn: () => T): T {
  return db.transaction(fn)();
}

// ---------------------------------------------------------------------------
// Chunk helpers
// ---------------------------------------------------------------------------

/**
 * Insert a single Chunk row.  The FTS entry is handled automatically by the
 * `chunks_ai` trigger defined in schema.sql.
 */
export function insertChunk(db: DatabaseHandle, chunk: Chunk): void {
  db.prepare(
    `INSERT INTO chunks
       (id, file_path, file_mtime, file_hash, chunk_index, type, lang,
        heading_path, doc_title, text, embed_text, token_count, meta_json)
     VALUES
       (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    chunk.id,
    chunk.filePath,
    chunk.fileMtime,
    chunk.fileHash,
    chunk.chunkIndex,
    chunk.type,
    chunk.lang ?? null,
    JSON.stringify(chunk.headingPath),
    chunk.docTitle ?? null,
    chunk.text,
    chunk.embedText,
    chunk.tokenCount,
    JSON.stringify(chunk.meta),
  );
}

/**
 * Insert a vector row into `chunks_vec`.  The rowid must match the rowid of
 * the corresponding chunk row; we derive it by looking up the chunk's rowid.
 *
 * Note: We query the rowid after inserting the chunk rather than returning it
 * from insertChunk. This is a simple and maintainable approach that works well
 * given the batching pattern used in batchInsertChunksAndVectors.
 */
export function insertVector(db: DatabaseHandle, chunkId: string, embedding: number[]): void {
  const row = db
    .prepare('SELECT rowid FROM chunks WHERE id = ?')
    .get(chunkId) as { rowid: number } | undefined;

  if (row === undefined) {
    throw new Error(`insertVector: chunk '${chunkId}' not found – insert the chunk first`);
  }

  // sqlite-vec requires CAST(? AS INTEGER) for the rowid parameter — passing a
  // plain JS number causes "Only integers are allowed for primary key values".
  // The embedding must be a serialised Float32 buffer.
  db.prepare('INSERT INTO chunks_vec(rowid, embedding) VALUES (CAST(? AS INTEGER), ?)').run(
    row.rowid,
    Buffer.from(new Float32Array(embedding).buffer),
  );
}

/**
 * Delete all chunks (+ FTS + vec entries) that belong to a given file path.
 * FTS deletions are handled by the `chunks_ad` trigger.  Vec rows share the
 * same rowids so we delete them explicitly before removing the chunk rows.
 */
export function deleteChunksByFilePath(db: DatabaseHandle, filePath: string): void {
  // Collect rowids so we can remove vec entries (no FK cascade available for
  // virtual tables).
  const rowids = (
    db
      .prepare('SELECT rowid FROM chunks WHERE file_path = ?')
      .all(filePath) as Array<{ rowid: number }>
  ).map((r) => r.rowid);

  if (rowids.length === 0) {
    return;
  }

  // Delete vec entries one-by-one (sqlite-vec does not support WHERE ... IN)
  const deleteVec = db.prepare('DELETE FROM chunks_vec WHERE rowid = ?');

  for (const rowid of rowids) {
    deleteVec.run(rowid);
  }

  // Delete the chunk rows; the `chunks_ad` trigger cleans up FTS entries.
  db.prepare('DELETE FROM chunks WHERE file_path = ?').run(filePath);
}

/**
 * Atomically insert a batch of chunks and their corresponding embedding
 * vectors inside a single transaction.  If anything fails, the whole batch
 * is rolled back so previously committed batches are not affected.
 *
 * `chunks` and `vectors` must have the same length and be in the same order.
 */
export function batchInsertChunksAndVectors(
  db: DatabaseHandle,
  chunks: Chunk[],
  vectors: number[][],
): void {
  if (chunks.length !== vectors.length) {
    throw new Error(
      `batchInsertChunksAndVectors: chunks.length (${chunks.length}) !== vectors.length (${vectors.length})`,
    );
  }

  withTransaction(db, () => {
    for (let i = 0; i < chunks.length; i++) {
      insertChunk(db, chunks[i]);
      insertVector(db, chunks[i].id, vectors[i]);
    }
  });
}

// ---------------------------------------------------------------------------
// Job helpers
// ---------------------------------------------------------------------------

/**
 * Insert or replace a job row.
 */
export function upsertJob(db: DatabaseHandle, job: Job): void {
  db.prepare(
    `INSERT INTO jobs
       (id, kind, status, total_files, done_files, total_chunks,
        current_file, error, started_at, finished_at)
     VALUES
       (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       kind         = excluded.kind,
       status       = excluded.status,
       total_files  = excluded.total_files,
       done_files   = excluded.done_files,
       total_chunks = excluded.total_chunks,
       current_file = excluded.current_file,
       error        = excluded.error,
       started_at   = excluded.started_at,
       finished_at  = excluded.finished_at`,
  ).run(
    job.id,
    job.kind,
    job.status,
    job.totalFiles,
    job.doneFiles,
    job.totalChunks,
    job.currentFile ?? null,
    job.error ?? null,
    job.startedAt,
    job.finishedAt ?? null,
  );
}

/**
 * Apply a partial update to an existing job row.
 */
export function updateJobProgress(db: DatabaseHandle, id: string, updates: JobProgressUpdate): void {
  const fields: string[] = [];
  const values: unknown[] = [];

  if (updates.status !== undefined) {
    fields.push('status = ?');
    values.push(updates.status);
  }

  if (updates.totalFiles !== undefined) {
    fields.push('total_files = ?');
    values.push(updates.totalFiles);
  }

  if (updates.doneFiles !== undefined) {
    fields.push('done_files = ?');
    values.push(updates.doneFiles);
  }

  if (updates.totalChunks !== undefined) {
    fields.push('total_chunks = ?');
    values.push(updates.totalChunks);
  }

  if (updates.currentFile !== undefined) {
    fields.push('current_file = ?');
    values.push(updates.currentFile ?? null);
  }

  if (updates.error !== undefined) {
    fields.push('error = ?');
    values.push(updates.error ?? null);
  }

  if (updates.finishedAt !== undefined) {
    fields.push('finished_at = ?');
    values.push(updates.finishedAt ?? null);
  }

  if (fields.length === 0) {
    return;
  }

  values.push(id);
  const result = db.prepare(`UPDATE jobs SET ${fields.join(', ')} WHERE id = ?`).run(...values);

  if (result.changes === 0) {
    throw new Error(`updateJobProgress: job '${id}' not found`);
  }
}

/**
 * Return the single active (queued or running) job, or `null` if none.
 */
export function getActiveJob(db: DatabaseHandle): Job | null {
  const row = db
    .prepare(
      `SELECT id, kind, status, total_files, done_files, total_chunks,
              current_file, error, started_at, finished_at
         FROM jobs
        WHERE status IN ('queued', 'running')
        ORDER BY started_at DESC
        LIMIT 1`,
    )
    .get() as JobRow | undefined;

  return row !== undefined ? rowToJob(row) : null;
}

// ---------------------------------------------------------------------------
// Failed-file helpers
// ---------------------------------------------------------------------------

/**
 * Upsert a failed-file record.  When the stored `file_mtime` differs from
 * `mtime` the `retry_count` is reset to 0 (the file has changed on disk).
 * Otherwise `retry_count` is incremented by 1.
 */
export function upsertFailedFile(
  db: DatabaseHandle,
  filePath: string,
  mtime: number,
  error: string,
): void {
  const now = Date.now();

  const existing = db
    .prepare('SELECT file_mtime, retry_count FROM failed_files WHERE file_path = ?')
    .get(filePath) as { file_mtime: number; retry_count: number } | undefined;

  if (existing === undefined) {
    db.prepare(
      `INSERT INTO failed_files(file_path, file_mtime, error, retry_count, last_attempt_at)
       VALUES (?, ?, ?, 0, ?)`,
    ).run(filePath, mtime, error, now);
  } else {
    const newRetryCount = existing.file_mtime !== mtime ? 0 : existing.retry_count + 1;

    db.prepare(
      `UPDATE failed_files
          SET file_mtime      = ?,
              error           = ?,
              retry_count     = ?,
              last_attempt_at = ?
        WHERE file_path = ?`,
    ).run(mtime, error, newRetryCount, now, filePath);
  }
}

/**
 * Remove a file from `failed_files` (used when the file has been successfully
 * processed or when we want to force a fresh retry).
 */
export function resetFailedFile(db: DatabaseHandle, filePath: string): void {
  db.prepare('DELETE FROM failed_files WHERE file_path = ?').run(filePath);
}

// ---------------------------------------------------------------------------
// Read helpers for /index/status
// ---------------------------------------------------------------------------

/**
 * Return aggregate counts used by the status endpoint.
 * `lastIndexedAt` is derived from the highest `file_mtime` seen in chunks.
 */
export function getStatusCounts(db: DatabaseHandle): StatusCounts {
  const chunksRow = db
    .prepare(
      `SELECT COUNT(DISTINCT file_path) AS total_files,
              COUNT(*)                  AS total_chunks,
              MAX(file_mtime)           AS last_indexed_at
         FROM chunks`,
    )
    .get() as { total_files: number; total_chunks: number; last_indexed_at: number | null };

  return {
    totalFiles: chunksRow.total_files,
    totalChunks: chunksRow.total_chunks,
    lastIndexedAt: chunksRow.last_indexed_at,
  };
}

/**
 * Return up to `limit` (default 20) most-recent failed-file records ordered
 * by `last_attempt_at` descending.
 */
export function getRecentFailures(db: DatabaseHandle, limit = 20): FailedFile[] {
  const rows = db
    .prepare(
      `SELECT file_path, file_mtime, error, retry_count, last_attempt_at
         FROM failed_files
        ORDER BY last_attempt_at DESC
        LIMIT ?`,
    )
    .all(limit) as FailedFileRow[];

  return rows.map(rowToFailedFile);
}

/**
 * Fetch full Chunk rows for a list of chunk IDs.
 *
 * Returns only rows that exist in the DB.  Order is not guaranteed.
 * Returns an empty array when `ids` is empty.
 */
export function getChunksByIds(db: DatabaseHandle, ids: string[]): Chunk[] {
  if (ids.length === 0) return [];

  const placeholders = ids.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT id, file_path, file_mtime, file_hash, chunk_index, type, lang,
              heading_path, doc_title, text, embed_text, token_count, meta_json
         FROM chunks
        WHERE id IN (${placeholders})`,
    )
    .all(...ids) as Array<{
    id: string;
    file_path: string;
    file_mtime: number;
    file_hash: string;
    chunk_index: number;
    type: string;
    lang: string | null;
    heading_path: string;
    doc_title: string | null;
    text: string;
    embed_text: string;
    token_count: number;
    meta_json: string;
  }>;

  return rows.map((row) => ({
    id: row.id,
    filePath: row.file_path,
    fileMtime: row.file_mtime,
    fileHash: row.file_hash,
    chunkIndex: row.chunk_index,
    type: row.type as Chunk['type'],
    lang: row.lang as Chunk['lang'],
    headingPath: (() => { try { return JSON.parse(row.heading_path) as string[]; } catch { return []; } })(),
    docTitle: row.doc_title,
    text: row.text,
    embedText: row.embed_text,
    tokenCount: row.token_count,
    meta: (() => { try { return JSON.parse(row.meta_json) as Record<string, unknown>; } catch { return {}; } })(),
  }));
}

/**
 * Return distinct values for faceted filtering (read from meta_json stored in
 * chunk rows).  Keys `docType`, `study`, and `status` correspond to top-level
 * fields inside the JSON object.
 */
export function getDistinctValues(db: DatabaseHandle): DistinctValues {
  const rows = db
    .prepare('SELECT meta_json FROM chunks')
    .all() as Array<{ meta_json: string }>;

  const docTypeSet = new Set<string>();
  const studySet = new Set<string>();
  const statusSet = new Set<string>();

  for (const { meta_json } of rows) {
    let parsed: Record<string, unknown>;

    try {
      parsed = JSON.parse(meta_json) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (typeof parsed.docType === 'string' && parsed.docType) {
      docTypeSet.add(parsed.docType);
    }

    if (typeof parsed.study === 'string' && parsed.study) {
      studySet.add(parsed.study);
    }

    if (typeof parsed.status === 'string' && parsed.status) {
      statusSet.add(parsed.status);
    }
  }

  return {
    docType: Array.from(docTypeSet).sort(),
    study: Array.from(studySet).sort(),
    status: Array.from(statusSet).sort(),
  };
}
