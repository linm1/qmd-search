import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { config as loadDotenv } from 'dotenv';

const __dirname = dirname(fileURLToPath(import.meta.url));
loadDotenv({ path: resolve(__dirname, '../../../.env') });

import { serve } from '@hono/node-server';
import Database from 'better-sqlite3';
import { Hono } from 'hono';
import { load as loadSqliteVec } from 'sqlite-vec';

import { loadConfig, type ServerConfig } from './config.js';
import { migrateDatabase, type MigrationResult } from './db/migrate.js';
import { readMetaMap } from './db/repo.js';
import { runExtractorCacheGC } from './indexer/gc.js';
import { startWatcher } from './indexer/watcher.js';
import { bootPruneQueryLog } from './logging/queryLogger.js';
import { buildEmbedHandler } from './routes/embed.js';
import { buildIndexStatusHandler } from './routes/index_status.js';
import { buildOpenHandler } from './routes/open.js';
import { buildReindexHandler, triggerAutoReindex } from './routes/reindex.js';
import { buildSearchHandler, isStaleIndex, safeReadModelsJson } from './routes/search.js';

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
 * Build and return the Hono application with all routes registered.
 * Separated from `main()` so tests can import the app without starting a
 * live server or watcher.
 */
export function buildApp(
  db: Database.Database,
  config: ServerConfig,
): Hono {
  const app = new Hono();

  app.get('/index/status', buildIndexStatusHandler(db, config));
  app.post('/reindex', buildReindexHandler(db, config));
  app.post('/search', buildSearchHandler(db, config));
  app.post('/embed', buildEmbedHandler(config));
  app.post('/open', buildOpenHandler(config));

  return app;
}


function formatBootstrapSummary(bootstrap: ServerBootstrap): string {
  return [
    'qmd-search server bootstrap complete',
    `port=${bootstrap.config.port}`,
    `dbPath=${bootstrap.migration.dbPath}`,
    `modelsJsonPath=${bootstrap.config.modelsJsonPath}`,
  ].join('\n');
}

export async function main(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const bootstrap = bootstrapServer(env);

  const db = new Database(bootstrap.migration.dbPath);
  db.pragma('journal_mode = WAL');
  loadSqliteVec(db);

  // ---------------------------------------------------------------------------
  // Startup fingerprint check — compare current models.json against the model
  // IDs stored in the index meta table.  Non-blocking: server still starts.
  // ---------------------------------------------------------------------------
  const startupModelsJson = await safeReadModelsJson(bootstrap.config.modelsJsonPath);
  const startupMetaMap = readMetaMap(db);
  if (isStaleIndex(startupMetaMap, startupModelsJson)) {
    if (bootstrap.config.autoReindexOnModelChange) {
      process.stderr.write(
        'qmd-search: stale index detected — AUTO_REINDEX_ON_MODEL_CHANGE is set, triggering reindex\n',
      );
      void triggerAutoReindex(db, bootstrap.config);
    } else {
      process.stderr.write(
        'qmd-search: stale index detected — run reindex or set AUTO_REINDEX_ON_MODEL_CHANGE=true\n',
      );
    }
  }

  await runExtractorCacheGC(db, bootstrap.config.extractorCacheDir);

  // Prune query log entries older than 30 days at boot (no-op when disabled)
  if (bootstrap.config.logQueries) {
    await bootPruneQueryLog(bootstrap.config.queryLogPath);
  }

  const app = buildApp(db, bootstrap.config);
  serve({ fetch: app.fetch, port: bootstrap.config.port });

  process.stdout.write(`${formatBootstrapSummary(bootstrap)}\n`);

  const watcher = await startWatcher(db, bootstrap.config);

  // Graceful shutdown: close watcher first, then DB.
  const shutdown = async (): Promise<void> => {
    await watcher.close();
    db.close();
    process.exit(0);
  };

  process.once('SIGTERM', () => { void shutdown(); });
  process.once('SIGINT', () => { void shutdown(); });
}

