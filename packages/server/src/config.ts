import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

export interface ServerConfig {
  corpusRoot: string;
  dbPath: string;
  port: number;
  extractorUrl: string;
  lightMode: boolean;
  extractTimeoutMs: number;
  rerankDtype: string;
  logQueries: boolean;
  /** Absolute path to the query log file (queries.jsonl). */
  queryLogPath: string;
  autoReindexOnModelChange: boolean;
  logLevel: LogLevel;
  modelsJsonPath: string;
  schemaVersion: string;
  extractorCacheDir: string;
}

const DEFAULT_MODELS_JSON_PATH = fileURLToPath(new URL('../../../models.json', import.meta.url));

function parseBoolean(rawValue: string | undefined, defaultValue: boolean): boolean {
  if (rawValue === undefined) {
    return defaultValue;
  }

  const normalized = rawValue.trim().toLowerCase();

  if (normalized === 'true') {
    return true;
  }

  if (normalized === 'false') {
    return false;
  }

  throw new Error(`Expected a boolean value but received ${rawValue}`);
}

function parseInteger(rawValue: string | undefined, defaultValue: number, label: string): number {
  if (rawValue === undefined) {
    return defaultValue;
  }

  const parsed = Number.parseInt(rawValue, 10);

  if (!Number.isFinite(parsed)) {
    throw new Error(`Expected ${label} to be an integer but received ${rawValue}`);
  }

  return parsed;
}

function parseLogLevel(rawValue: string | undefined): LogLevel {
  const candidate = rawValue?.trim().toLowerCase() ?? 'info';

  if (LOG_LEVELS.includes(candidate as LogLevel)) {
    return candidate as LogLevel;
  }

  throw new Error(`Expected LOG_LEVEL to be one of ${LOG_LEVELS.join(', ')} but received ${rawValue}`);
}

function resolveFromCwd(rawValue: string | undefined, fallbackPath: string): string {
  return resolve(process.cwd(), rawValue ?? fallbackPath);
}

function resolveRequiredPath(rawValue: string | undefined, label: string): string {
  if (!rawValue) {
    throw new Error(`${label} is required`);
  }

  return resolve(rawValue);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const dbPath = resolveFromCwd(env.DB_PATH, './qmd-search.db');
  const dbDir = dirname(dbPath);
  const defaultQueryLogPath = resolve(dbDir, 'queries.jsonl');

  return {
    corpusRoot: resolveRequiredPath(env.CORPUS_ROOT, 'CORPUS_ROOT'),
    dbPath,
    port: parseInteger(env.PORT, 7332, 'PORT'),
    extractorUrl: env.EXTRACTOR_URL ?? 'http://127.0.0.1:7333',
    lightMode: parseBoolean(env.LIGHT_MODE, false),
    extractTimeoutMs: parseInteger(env.EXTRACT_TIMEOUT_MS, 120000, 'EXTRACT_TIMEOUT_MS'),
    rerankDtype: env.RERANK_DTYPE ?? 'fp16',
    logQueries: parseBoolean(env.LOG_QUERIES, false),
    queryLogPath: resolveFromCwd(env.QUERY_LOG_PATH, defaultQueryLogPath),
    autoReindexOnModelChange: parseBoolean(env.AUTO_REINDEX_ON_MODEL_CHANGE, false),
    logLevel: parseLogLevel(env.LOG_LEVEL),
    modelsJsonPath: resolveFromCwd(env.MODELS_JSON, DEFAULT_MODELS_JSON_PATH),
    schemaVersion: env.SCHEMA_VERSION ?? '1',
    extractorCacheDir: resolve(dirname(dbPath), 'extractor-cache'),
  };
}