# qmd-search

Foundation baseline for Milestone 1 of qmd-search. The workspace layout, shared contracts, migration bootstrap, entrypoint scaffolds, and CI baseline are in place; later milestones will layer on the full server, retrieval pipeline, web UI, and sidecar behavior.

## Workspace layout

- `packages/core`: shared TypeScript package for cross-cutting types and utilities.
- `packages/server`: Node server package.
- `packages/web`: Next.js web package.
- `packages/extractor`: Python sidecar managed by `uv`.

## Prerequisites

- Node.js 22+.
- `pnpm` 10+.
- Python 3.11+.
- `uv` 0.10+.
- A browser and GPU stack with WebGPU support for the later browser-side generation milestone. Without WebGPU, the product is expected to fall back to search-only behavior.

## Setup

```sh
pnpm install
pnpm run setup:python
```

- `pnpm install` installs the monorepo root tooling.
- `pnpm run setup:python` syncs the `packages/extractor` environment with `uv`.
- `pnpm run setup` remains available as a compatibility alias, but the explicit `setup:python` form is the least surprising.
- Bare `pnpm setup` is reserved by pnpm itself in pnpm 10, so it does not invoke the workspace script.

M1.1 intentionally keeps the Python environment light. Docling, embedding, and reranker dependencies are added in M2 when the sidecar implementation lands.

## Development

```sh
pnpm dev
```

`pnpm dev` is placeholder wiring through `concurrently` so later milestones can swap in the real server, web, and extractor processes without restructuring the root scripts.

## Model downloads

`models.json` pins the shared model IDs and revisions used by later milestones:

- `BAAI/bge-m3`
- `BAAI/bge-reranker-v2-m3`
- `onnx-community/Qwen3-1.7B-ONNX`
- `onnx-community/Qwen3-0.6B-ONNX` when `LIGHT_MODE=true`

The intended runtime behavior is local-first. The only expected network access after dependency installation is the one-time download of these models from Hugging Face, after which they are cached locally by the browser and Python tooling.