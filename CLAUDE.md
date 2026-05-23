# qmd-search — CLAUDE.md

## Think Before Coding

Read before touching. This is a 3-package monorepo with a Python sidecar — changes rarely stay in one file.

**Understand the data flow first:**
```
User query → Next.js (3000) → /api/* proxy → Hono server (7332)
           → BM25 (FTS5) + Dense (sqlite-vec) → RRF fusion
           → Rerank POST → Python sidecar (7333) → ScoredChunk[]
           → Web streams LLM via WebGPU (@huggingface/transformers)
```

**Read the relevant module before editing it.** The retrieval pipeline spans:
- `packages/server/src/routes/search.ts` — orchestrates the full pipeline
- `packages/server/src/search/` — BM25, dense, RRF, rerank, recency, diversify, filters
- `packages/server/src/indexer/` — pipeline, watcher, embed, gc
- `packages/extractor/src/extractor/` — Python sidecar (embed, rerank, extract routes)

**Check `models.json` before touching embedding/reranking** — models are pinned by revision.

## Simplicity First

The stack is already chosen. Don't introduce new abstractions.

- **State:** Zustand (`packages/web/store/chat.ts`) — one store, keep it flat
- **HTTP client:** `packages/web/lib/api.ts` fetch wrappers — add endpoints here, not new clients
- **DB access:** `packages/server/src/db/repo.ts` — all SQL goes here
- **Config:** `packages/server/src/config.ts` reads env vars — add new vars here, not inline
- **Types:** `packages/core/src/types.ts` — shared types live in core, not duplicated

Prefer extending existing functions over adding new ones. A new search filter goes in `filters.ts`, not a new file.

## Surgical Changes

Each package has its own test runner. Know which one applies:

```bash
# Server (tsx test runner — all *.test.ts)
pnpm --filter @qmd-search/server test

# Web (vitest)
pnpm --filter @qmd-search/web test

# Extractor (pytest)
uv run --project packages/extractor pytest

# Run all
pnpm test
```

**Type-check before committing:**
```bash
pnpm typecheck
```

**Dev — all three processes together:**
```bash
pnpm dev   # server:7332, web:3000, extractor:7333
```

**Touch only what the task requires.** The chunker, DB migration, and indexer pipeline are load-bearing — a one-line change there can break indexing silently. Verify with `pipeline.test.ts` after touching `src/indexer/` or `src/db/`.

**When adding a route:**
1. Add handler in `packages/server/src/routes/<name>.ts`
2. Register in `packages/server/src/index.ts` (app factory section)
3. Add web client method in `packages/web/lib/api.ts`
4. Mirror in Next.js rewrites if needed (`packages/web/next.config.ts` → `/api/*` → 7332)

**When adding a search modifier** (filter, boost, penalty):
- Post-RRF modifiers belong in `packages/server/src/search/` alongside recency/diversify
- Pre-retrieval filters belong in `packages/server/src/search/filters.ts`
- Expose new filter fields via `SearchFilters` in `packages/core/src/types.ts`

## Goal-Driven Execution

Stay on task. No cleanup, no refactor, no "while I'm here" changes unless asked.

**Commit discipline:** `feat|fix|refactor|test|chore|perf|ci: <description>`

**Env vars that matter:**
| Var | Default | Notes |
|-----|---------|-------|
| `CORPUS_ROOT` | *(required)* | Document root |
| `DB_PATH` | `./qmd-search.db` | SQLite file |
| `PORT` | `7332` | Server port |
| `EXTRACTOR_URL` | `http://127.0.0.1:7333` | Sidecar URL |
| `LIGHT_MODE` | `false` | Skip reranking |
| `LOG_QUERIES` | `false` | JSONL query log |
| `AUTO_REINDEX_ON_MODEL_CHANGE` | `false` | Reindex on model change |

**Milestone docs** (`m1_foundation.md` … `m8_polish.md`) record past decisions — read before re-litigating architecture.

**Eval suite:** `pnpm eval` runs `eval/run-eval.ts` for retrieval quality metrics. Run after touching the search pipeline.
