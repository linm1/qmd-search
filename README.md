# qmd-search

A local document search and Q&A tool for Quarto/Markdown corpora.  It combines BM25 full-text search, dense vector retrieval, cross-encoder reranking, and a browser-side language model to answer questions over your local files without sending data to any external service.

## Workspace layout

- `packages/core` — shared TypeScript types and utilities.
- `packages/server` — Hono server (port 7332) with `/search`, `/index/status`, `/reindex`, `/embed`, and `/open` routes.
- `packages/web` — Next.js 15 web UI with browser LLM generation via WebGPU.
- `packages/extractor` — Python sidecar (port 7333) for embedding and reranking.

## Prerequisites

- Node.js 22+.
- `pnpm` 10+.
- Python 3.11+.
- `uv` 0.10+.
- A browser and GPU stack with WebGPU support for browser-side generation. Without WebGPU the product falls back to search-only mode automatically.

## Setup

```sh
pnpm install
pnpm run setup:python
```

- `pnpm install` installs the monorepo root tooling.
- `pnpm run setup:python` syncs the `packages/extractor` environment with `uv`.

## Development

```sh
pnpm dev
```

Starts the server, web shell, and extractor concurrently.

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `CORPUS_ROOT` | *(required)* | Absolute path to the directory of documents to index. |
| `DB_PATH` | `./qmd-search.db` | SQLite database location. |
| `PORT` | `7332` | Server port. |
| `EXTRACTOR_URL` | `http://127.0.0.1:7333` | Python sidecar base URL. |
| `LIGHT_MODE` | `false` | Skip reranking; uses only BM25 + dense fusion. Faster on CPU-only machines. |
| `LOG_QUERIES` | `false` | Append query logs to `queries.jsonl` (see Logging section). |
| `QUERY_LOG_PATH` | `<DB_DIR>/queries.jsonl` | Override the query log file location. |
| `AUTO_REINDEX_ON_MODEL_CHANGE` | `false` | Automatically trigger a reindex when the embed model fingerprint changes. |
| `RERANK_DTYPE` | `fp16` | dtype for the reranker model (`fp32`, `fp16`, `int8`). `fp16` is the best balance of speed and quality on a modern GPU. |
| `EXTRACT_TIMEOUT_MS` | `120000` | Timeout for individual file extraction (ms). |
| `LOG_LEVEL` | `info` | Server log verbosity (`debug`, `info`, `warn`, `error`). |
| `MODELS_JSON` | `models.json` | Path to the model configuration file. |

## Performance tuning

### Rerank dtype (`RERANK_DTYPE`)

The default `fp16` gives the best speed/quality trade-off on NVIDIA or Apple Silicon hardware.  Use `int8` if memory is constrained or if you are on CPU only.  `fp32` is the most accurate but 2× slower.

### Embed batch size

The extractor sidecar defaults to batches of 32 texts per embed call.  Larger batches improve throughput on GPU but increase latency for the first result.  Adjust via `EMBED_BATCH_SIZE` in the extractor environment.

### `LIGHT_MODE=true`

Disables the reranker entirely.  First-load latency drops from ~2 s (cold reranker) to ~200 ms.  Quality is slightly lower because RRF fusion without cross-encoder reranking relies on rank signals only.  Recommended when running on CPU or when your corpus is small (< 500 documents).

### First-load vs cached-load

- **First load (cold):** The Python sidecar downloads and caches the embed and rerank models from Hugging Face (~1–2 GB total).  Expect 2–5 minutes on a fast connection.
- **Cached load (warm):** Subsequent starts skip the download.  Model warm-up (loading into memory) takes ~5–15 s on a modern machine.
- **Browser LLM:** The browser downloads the generation model (~1 GB) on first use and caches it in IndexedDB.  WebGPU compilation adds ~10 s on first query; subsequent queries are faster.

## Query logging

Query logging is **opt-in** and **local-only**.  No data is sent to any external service.

Enable with:

```sh
LOG_QUERIES=true pnpm dev:server
```

When enabled, the server appends one JSON line per search query to `queries.jsonl` (default: same directory as `DB_PATH`).  Each line contains:

```json
{ "ts": "2026-05-23T10:00:00.000Z", "query": "...", "paths": ["..."] }
```

- `ts` — ISO-8601 timestamp.
- `query` — raw query text.
- `paths` — file paths from the top-K result set.

**Boot-time prune:** On startup, entries older than 30 days are removed automatically so the log file does not grow unboundedly.

Override the log file location:

```sh
QUERY_LOG_PATH=/var/log/qmd-search/queries.jsonl LOG_QUERIES=true pnpm dev:server
```

## Stale-index protection

When you change `models.json` to a different embedding model, the stored index is no longer compatible.  The server detects this at startup and on every `/search` request, returning `503 staleIndex` until a reindex completes.

To reindex manually:

```sh
curl -X POST http://localhost:7332/reindex -H 'Content-Type: application/json' -d '{"confirm":true}'
```

To reindex automatically when the model changes:

```sh
AUTO_REINDEX_ON_MODEL_CHANGE=true pnpm dev:server
```

The UI surfaces both `staleIndex` and `sidecarDown` states with a retry prompt.

## Opening files locally (`POST /open`)

The web UI includes an "open in editor" button on each source card.  This calls `POST /open` with the file path.  The endpoint is **loopback-only** (127.0.0.1 / ::1) and guards against path traversal and symlink escape — the resolved path must be inside `CORPUS_ROOT`.

## Model downloads

`models.json` pins the model IDs and revisions:

- `BAAI/bge-m3` — embed model (1024-dim).
- `BAAI/bge-reranker-v2-m3` — rerank model.
- `onnx-community/Qwen3-1.7B-ONNX` — browser generation model.
- `onnx-community/Qwen3-0.6B-ONNX` — smaller browser model used when `LIGHT_MODE=true`.

The only expected network access after dependency installation is the one-time download of these models from Hugging Face.

## Running tests

```sh
pnpm test          # all packages
pnpm typecheck     # TypeScript strict check
pnpm eval          # retrieval eval metrics (informational, does not block CI)
```

## CI

Two jobs run on every PR and push to `main`:

- **Baseline Checks** (blocking): typecheck, server + web + core tests, Python compile smoke check.
- **Eval Metrics** (non-blocking): runs the eval suite and uploads results as a PR artifact.  Score drift is visible in the GitHub Actions summary but does not block merge.
