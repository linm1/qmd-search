import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';

import { load as loadSqliteVec } from 'sqlite-vec';

import { loadConfig } from '../config';
import { getJournalMode, readMetaMap, seedMetaIfMissing, type MetaKey } from './repo';

const SCHEMA_SQL = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

interface ModelsJson {
  embed?: {
    id?: string;
    revision?: string;
  };
}

interface ResolvedModelsJson {
  embed: {
    id: string;
    revision: string;
  };
}

const EMBED_DIM = 1024;

export interface MigrationOptions {
  dbPath?: string;
  modelsJsonPath?: string | URL;
  schemaVersion?: string;
}

export interface MigrationResult {
  dbPath: string;
  journalMode: string;
  seededMetaKeys: MetaKey[];
  meta: Record<string, string>;
}

function resolvePath(source: string | URL): string {
  return source instanceof URL ? fileURLToPath(source) : source;
}

function readModelsJson(modelsJsonPath: string | URL): ResolvedModelsJson {
  const parsed = JSON.parse(readFileSync(resolvePath(modelsJsonPath), 'utf8')) as ModelsJson;

  if (!parsed.embed?.id || !parsed.embed.revision) {
    throw new Error('models.json must define embed.id and embed.revision');
  }

  return {
    embed: {
      id: parsed.embed.id,
      revision: parsed.embed.revision,
    },
  };
}

export function migrateDatabase(options: MigrationOptions = {}): MigrationResult {
  const needsConfig =
    options.dbPath === undefined ||
    options.modelsJsonPath === undefined ||
    options.schemaVersion === undefined;
  const config = needsConfig ? loadConfig() : null;
  const dbPath = options.dbPath ?? config!.dbPath;
  const modelsJsonPath = options.modelsJsonPath ?? config!.modelsJsonPath;
  const schemaVersion = options.schemaVersion ?? config!.schemaVersion;
  const modelsJson = readModelsJson(modelsJsonPath);
  const db = new Database(dbPath);

  try {
    loadSqliteVec(db);
    let seededMetaKeys: MetaKey[] = [];

    db.pragma('journal_mode = WAL');

    const applyMigration = db.transaction(() => {
      db.exec(SCHEMA_SQL);
      seededMetaKeys = seedMetaIfMissing(
        db,
        {
          embed_model_id: modelsJson.embed.id,
          embed_revision: modelsJson.embed.revision,
          embed_dim: String(EMBED_DIM),
          schema_version: schemaVersion,
        },
        Date.now(),
      );
    });

    applyMigration();

    return {
      dbPath,
      journalMode: getJournalMode(db),
      seededMetaKeys,
      meta: readMetaMap(db),
    };
  } finally {
    db.close();
  }
}