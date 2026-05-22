import { pathToFileURL } from 'node:url';

import { loadConfig, type ServerConfig } from './config';
import { migrateDatabase, type MigrationResult } from './db/migrate';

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

export function main(env: NodeJS.ProcessEnv = process.env): void {
  const bootstrap = bootstrapServer(env);

  process.stdout.write(`${formatBootstrapSummary(bootstrap)}\n`);
}

if (isMainModule(import.meta.url)) {
  try {
    main();
  } catch (error: unknown) {
    process.stderr.write(`${formatError(error)}\n`);
    process.exitCode = 1;
  }
}