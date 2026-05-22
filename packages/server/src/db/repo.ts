import type Database from 'better-sqlite3';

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

export function getJournalMode(db: DatabaseHandle): string {
  const row = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };

  return row.journal_mode.toLowerCase();
}

export function listMetaRows(db: DatabaseHandle): MetaRow[] {
  const rows = db.prepare('SELECT key, value, updated_at FROM meta ORDER BY key').all() as Array<Record<string, unknown>>;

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
    .prepare(`SELECT type, name FROM sqlite_master WHERE type = ? AND name IN (${placeholders}) ORDER BY name`)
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