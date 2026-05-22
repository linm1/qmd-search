from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from ..config import get_settings
from ..models import get_reranker

router = APIRouter()


class RerankRequest(BaseModel):
    query: str
    candidates: list[str]


class RerankResponse(BaseModel):
    scores: list[float]


@router.post("/rerank", response_model=RerankResponse)
async def rerank(req: RerankRequest) -> RerankResponse:
    if not req.candidates:
        raise HTTPException(status_code=400, detail="candidates must not be empty")

    settings = get_settings()
    reranker = await get_reranker(settings.models_json_path)

    pairs = [[req.query, c] for c in req.candidates]
    loop = asyncio.get_running_loop()
    raw_scores = await loop.run_in_executor(
        None,
        lambda: reranker.compute_score(pairs, normalize=True),
    )

    # compute_score returns a float for single pairs or a list for batches.
    if isinstance(raw_scores, (int, float)):
        scores = [float(raw_scores)]
    else:
        scores = [float(s) for s in raw_scores]

    return RerankResponse(scores=scores)
