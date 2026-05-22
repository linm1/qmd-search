CREATE TABLE IF NOT EXISTS chunks (
  id            TEXT PRIMARY KEY,
  file_path     TEXT NOT NULL,
  file_mtime    INTEGER NOT NULL,
  file_hash     TEXT NOT NULL,
  chunk_index   INTEGER NOT NULL,
  type          TEXT NOT NULL CHECK (type IN ('prose', 'code')),
  lang          TEXT,
  heading_path  TEXT NOT NULL,
  doc_title     TEXT,
  text          TEXT NOT NULL,
  embed_text    TEXT NOT NULL,
  token_count   INTEGER NOT NULL,
  meta_json     TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_chunks_file_path ON chunks(file_path);
CREATE INDEX IF NOT EXISTS idx_chunks_file_hash ON chunks(file_hash);
CREATE INDEX IF NOT EXISTS idx_chunks_file_mtime ON chunks(file_mtime);
CREATE INDEX IF NOT EXISTS idx_chunks_type_lang ON chunks(type, lang);

CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  embed_text,
  content='chunks',
  content_rowid='rowid',
  tokenize='trigram'
);

CREATE VIRTUAL TABLE IF NOT EXISTS chunks_vec USING vec0(
  embedding float[1024]
);

CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN
  INSERT INTO chunks_fts(rowid, embed_text) VALUES (new.rowid, new.embed_text);
END;

CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, embed_text) VALUES('delete', old.rowid, old.embed_text);
END;

CREATE TRIGGER IF NOT EXISTS chunks_au AFTER UPDATE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, embed_text) VALUES('delete', old.rowid, old.embed_text);
  INSERT INTO chunks_fts(rowid, embed_text) VALUES (new.rowid, new.embed_text);
END;

CREATE TABLE IF NOT EXISTS meta (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  id           TEXT PRIMARY KEY,
  kind         TEXT NOT NULL,
  status       TEXT NOT NULL,
  total_files  INTEGER NOT NULL DEFAULT 0,
  done_files   INTEGER NOT NULL DEFAULT 0,
  total_chunks INTEGER NOT NULL DEFAULT 0,
  current_file TEXT,
  error        TEXT,
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER
);

CREATE TABLE IF NOT EXISTS failed_files (
  file_path       TEXT PRIMARY KEY,
  file_mtime      INTEGER NOT NULL,
  error           TEXT NOT NULL,
  retry_count     INTEGER NOT NULL DEFAULT 0,
  last_attempt_at INTEGER NOT NULL
);