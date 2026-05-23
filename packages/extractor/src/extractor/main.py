from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI

import logging

from .config import ExtractorSettings, get_settings
from .models import get_embedder, get_reranker
from .routes.embed import router as embed_router
from .routes.extract import router as extract_router
from .routes.healthz import router as healthz_router
from .routes.rerank import router as rerank_router

_logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    app.state.settings = settings
    # Eager load — avoids first-request race and makes /healthz accurate.
    try:
        await get_embedder(settings.models_json_path, settings.cache_dir)
        await get_reranker(settings.models_json_path)
    except Exception:
        _logger.exception("Eager model load failed at startup")
    yield


def create_app() -> FastAPI:
    app = FastAPI(title="qmd-search extractor", version="0.0.0", lifespan=lifespan)
    app.include_router(extract_router)
    app.include_router(embed_router)
    app.include_router(rerank_router)
    app.include_router(healthz_router)
    return app


app = create_app()


def main() -> None:
    settings: ExtractorSettings = get_settings()
    uvicorn.run(app, host=settings.host, port=settings.port)


if __name__ == "__main__":
    main()