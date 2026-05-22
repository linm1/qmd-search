import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import Database from 'better-sqlite3';
import { load as loadSqliteVec } from 'sqlite-vec';

import { loadConfig, type ServerConfig } from './config.js';
import { migrateDatabase, type MigrationResult } from './db/migrate.js';
import { runExtractorCacheGC } from './indexer/gc.js';

export interface ServerBootstrap {
  config: ServerConfig;
  migration: MigrationResult;
}

export function bootstrapServer(env: NodeJS.ProcessEnv = process.env): ServerBootstrap {
  const config = loadConfig(env);
  const migration = migrateDatabase({
    dbPath: config.dbPath,
    modelsJsonPath: config.modelsJsonPath,
    schemaVersion: config.schemaVersion,
  });

  return {
    config,
    migration,
  };
}

/**
 * Derive the extractor-cache directory from the DB path.
 * Matches `EXTRACTOR_CACHE_DIR = path.join(path.dirname(DB_PATH), 'extractor-cache')`.
 */
function extractorCacheDir(dbPath: string): string {
  return join(dirname(dbPath), 'extractor-cache');
}

function isMainModule(metaUrl: string): boolean {
  const entryPoint = process.argv[1];

  if (!entryPoint) {
    return false;
  }

  return metaUrl === pathToFileURL(entryPoint).href;
}

function formatBootstrapSummary(bootstrap: ServerBootstrap): string {
  return [
    'qmd-search server bootstrap complete',
    `port=${bootstrap.config.port}`,
    `dbPath=${bootstrap.migration.dbPath}`,
    `modelsJsonPath=${bootstrap.config.modelsJsonPath}`,
  ].join('\n');
}

function formatError(error: unknown): string {
  if (error instanceof Error) {
    return error.stack ?? error.message;
  }

  return String(error);
}

export async function main(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const bootstrap = bootstrapServer(env);

  // Run extractor-cache GC after migrations, before the server starts serving.
  // We open a separate short-lived DB handle for the GC sweep.
  const db = new Database(bootstrap.migration.dbPath);

  try {
    loadSqliteVec(db);
    db.pragma('journal_mode = WAL');
    await runExtractorCacheGC(db, extractorCacheDir(bootstrap.migration.dbPath));
  } finally {
    db.close();
  }

  process.stdout.write(`${formatBootstrapSummary(bootstrap)}\n`);
}

if (isMainModule(import.meta.url)) {
  main().catch((error: unknown) => {
    process.stderr.write(`${formatError(error)}\n`);
    process.exitCode = 1;
  });
}
