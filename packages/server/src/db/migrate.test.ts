import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import Database from "better-sqlite3";

const EXPECTED_META = {
  embed_dim: "1024",
  embed_model_id: "BAAI/bge-m3",
  embed_revision: "main",
  schema_version: "1",
} as const;

const EXPECTED_TABLES = [
  "chunks",
  "chunks_fts",
  "chunks_vec",
  "failed_files",
  "jobs",
  "meta",
] as const;

const EXPECTED_TRIGGERS = ["chunks_ad", "chunks_ai", "chunks_au"] as const;

test("migrateDatabase enables WAL and keeps meta seeding idempotent", async () => {
  const tempDir = mkdtempSync(join(tmpdir(), "qmd-search-migrate-"));
  const dbPath = join(tempDir, "qmd-search.sqlite");
  const modelsJsonPath = new URL("../../../../models.json", import.meta.url);
  const previousCorpusRoot = process.env.CORPUS_ROOT;

  try {
    process.env.CORPUS_ROOT = tempDir;

    const { migrateDatabase } = await import("./migrate");

    const firstRun = migrateDatabase({
      dbPath,
      modelsJsonPath,
      schemaVersion: EXPECTED_META.schema_version,
    });
    const secondRun = migrateDatabase({
      dbPath,
      modelsJsonPath,
      schemaVersion: EXPECTED_META.schema_version,
    });

    const db = new Database(dbPath, { readonly: true });

    try {
      const journalMode = (db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode;
      assert.equal(journalMode, "wal");

      const tables = db
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${EXPECTED_TABLES
            .map(() => "?")
            .join(", ")}) ORDER BY name`,
        )
        .all(...EXPECTED_TABLES) as Array<{ name: string }>;
      assert.deepEqual(
        tables.map((row) => row.name),
        [...EXPECTED_TABLES].sort(),
      );

      const triggers = db
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'trigger' AND name IN (${EXPECTED_TRIGGERS
            .map(() => "?")
            .join(", ")}) ORDER BY name`,
        )
        .all(...EXPECTED_TRIGGERS) as Array<{ name: string }>;
      assert.deepEqual(
        triggers.map((row) => row.name),
        [...EXPECTED_TRIGGERS],
      );

      const metaRows = db
        .prepare("SELECT key, value FROM meta ORDER BY key")
        .all() as Array<{ key: keyof typeof EXPECTED_META; value: string }>;
      assert.deepEqual(Object.fromEntries(metaRows.map((row) => [row.key, row.value])), EXPECTED_META);

      const metaCounts = db
        .prepare("SELECT key, COUNT(*) as count FROM meta GROUP BY key ORDER BY key")
        .all() as Array<{ key: string; count: number }>;
      assert.ok(metaCounts.every((row) => row.count === 1));

      assert.deepEqual(firstRun.seededMetaKeys.sort(), Object.keys(EXPECTED_META).sort());
      assert.deepEqual(secondRun.seededMetaKeys, []);
    } finally {
      db.close();
    }
  } finally {
    if (previousCorpusRoot === undefined) {
      delete process.env.CORPUS_ROOT;
    } else {
      process.env.CORPUS_ROOT = previousCorpusRoot;
    }

    rmSync(tempDir, { force: true, recursive: true });
  }
});