/**
 * GET /index/status
 *
 * Returns a comprehensive snapshot of the index: aggregate counts, current
 * job, recent failures, warnings derived from chunk metadata, distinct filter
 * values, stale-index detection, and model IDs from models.json.
 *
 * PRD §11.2
 */

import { readFile } from 'node:fs/promises';

import type { Context } from 'hono';

import type { ServerConfig } from '../config.js';
import {
  getActiveJob,
  getDistinctValues,
  getRecentFailures,
  getStatusCounts,
  readMetaMap,
  type DatabaseHandle,
} from '../db/repo.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ModelsJson {
  embed?: { id?: string; revision?: string };
  rerank?: { id?: string; revision?: string };
}

interface RecentFailureShape {
  path: string;
  error: string;
  when: number;
}

// ---------------------------------------------------------------------------
// Stale-index detection
// ---------------------------------------------------------------------------

/**
 * Read models.json from disk.  Returns a partial object on any read/parse
 * error so the status endpoint never hard-fails due to a missing file.
 */
async function safeReadModelsJson(modelsJsonPath: string): Promise<ModelsJson> {
  try {
    const text = await readFile(modelsJsonPath, 'utf8');
    return JSON.parse(text) as ModelsJson;
  } catch {
    return {};
  }
}

interface StaleResult {
  staleIndex: boolean;
  staleReason: string | null;
}

function detectStale(
  metaMap: Record<string, string>,
  modelsJson: ModelsJson,
): StaleResult {
  const storedId = metaMap['embed_model_id'] ?? null;
  const storedRevision = metaMap['embed_revision'] ?? null;
  const configId = modelsJson.embed?.id ?? null;
  const configRevision = modelsJson.embed?.revision ?? null;

  if (storedId === null || configId === null) {
    return { staleIndex: false, staleReason: null };
  }

  if (storedId !== configId) {
    return {
      staleIndex: true,
      staleReason: `embed model changed: stored=${storedId}, config=${configId}`,
    };
  }

  if (storedRevision !== null && configRevision !== null && storedRevision !== configRevision) {
    return {
      staleIndex: true,
      staleReason: `embed revision changed: stored=${storedRevision}, config=${configRevision}`,
    };
  }

  return { staleIndex: false, staleReason: null };
}

// ---------------------------------------------------------------------------
// Warnings (missing recommended frontmatter fields)
// ---------------------------------------------------------------------------

const RECOMMENDED_FIELDS = ['type', 'study', 'status', 'date'] as const;
const MAX_WARNINGS = 20;

function collectWarnings(db: DatabaseHandle): string[] {
  const rows = db
    .prepare(
      'SELECT DISTINCT file_path, meta_json FROM chunks LIMIT 200',
    )
    .all() as Array<{ file_path: string; meta_json: string }>;

  const warnings: string[] = [];

  for (const { file_path, meta_json } of rows) {
    if (warnings.length >= MAX_WARNINGS) {
      break;
    }

    let parsed: Record<string, unknown>;

    try {
      parsed = JSON.parse(meta_json) as Record<string, unknown>;
    } catch {
      continue;
    }

    for (const field of RECOMMENDED_FIELDS) {
      if (warnings.length >= MAX_WARNINGS) {
        break;
      }

      const value = parsed[field];
      const isMissing =
        value === undefined ||
        value === null ||
        (typeof value === 'string' && value.trim() === '');

      if (isMissing) {
        warnings.push(`${file_path}: missing recommended field '${field}'`);
      }
    }
  }

  return warnings;
}

// ---------------------------------------------------------------------------
// Handler factory
// ---------------------------------------------------------------------------

/**
 * Build the GET /index/status handler bound to the given DB + config.
 */
export function buildIndexStatusHandler(db: DatabaseHandle, config: ServerConfig) {
  return async (c: Context) => {
    const [counts, activeJob, failures, distinctValues, metaMap, modelsJson] = await Promise.all([
      Promise.resolve(getStatusCounts(db)),
      Promise.resolve(getActiveJob(db)),
      Promise.resolve(getRecentFailures(db, 20)),
      Promise.resolve(getDistinctValues(db)),
      Promise.resolve(readMetaMap(db)),
      safeReadModelsJson(config.modelsJsonPath),
    ]);

    const { staleIndex, staleReason } = detectStale(metaMap, modelsJson);

    const embedDimRaw = metaMap['embed_dim'];
    const embedDim = embedDimRaw !== undefined ? Number(embedDimRaw) : null;

    const recentFailures: RecentFailureShape[] = failures.map((f) => ({
      path: f.filePath,
      error: f.error,
      when: f.lastAttemptAt,
    }));

    const warnings = collectWarnings(db);

    const currentJob =
      activeJob !== null
        ? {
            id: activeJob.id,
            kind: activeJob.kind,
            status: activeJob.status,
            totalFiles: activeJob.totalFiles,
            doneFiles: activeJob.doneFiles,
            currentFile: activeJob.currentFile,
          }
        : null;

    return c.json({
      corpusRoot: config.corpusRoot,
      totalFiles: counts.totalFiles,
      totalChunks: counts.totalChunks,
      lastIndexedAt: counts.lastIndexedAt,
      embedDim,
      staleIndex,
      staleReason,
      currentJob,
      failedFiles: failures.length,
      recentFailures,
      warnings,
      distinctValues,
      modelIds: {
        embed: modelsJson.embed?.id ?? null,
        rerank: modelsJson.rerank?.id ?? null,
      },
    });
  };
}
