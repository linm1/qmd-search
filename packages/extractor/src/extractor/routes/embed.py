from __future__ import annotations

import asyncio

from fastapi import APIRouter
from pydantic import BaseModel

from ..config import get_settings
from ..models import get_embedder

router = APIRouter()


class EmbedRequest(BaseModel):
    texts: list[str]


class EmbedResponse(BaseModel):
    vectors: list[list[float]]


@router.post("/embed", response_model=EmbedResponse)
async def embed(req: EmbedRequest) -> EmbedResponse:
    settings = get_settings()
    embedder = await get_embedder(settings.models_json_path, settings.cache_dir)

    loop = asyncio.get_running_loop()
    embeddings = await loop.run_in_executor(
        None,
        lambda: embedder.encode(req.texts, normalize_embeddings=True),
    )
    return EmbedResponse(vectors=[e.tolist() for e in embeddings])
