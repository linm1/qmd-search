from __future__ import annotations

import asyncio
import logging
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from ..config import ExtractorSettings, get_settings
from ..extract.cache import cache_read, cache_write
from ..extract.docling_wrapper import convert_with_timeout
from ..extract.plain import extract_plain
from ..extract.sas import extract_sas
from ..extract.xlsx_post import xlsx_post_process

logger = logging.getLogger(__name__)
router = APIRouter()

_PLAIN_EXTS = frozenset({".md", ".qmd", ".txt"})
_DOCLING_EXTS = frozenset({".docx", ".pdf"})


class ExtractRequest(BaseModel):
    path: str
    hash: str


class ExtractResponse(BaseModel):
    markdown: str
    meta: dict
    cacheHit: bool


def _resolve_path(req_path: str, settings: ExtractorSettings) -> Path:
    """Resolve and validate *req_path* against corpus_root."""
    p = Path(req_path)
    resolved = (settings.corpus_root / p).resolve() if not p.is_absolute() else p.resolve()
    try:
        resolved.relative_to(settings.corpus_root)
    except ValueError:
        raise HTTPException(status_code=400, detail="Path is outside corpus root")
    return resolved


@router.post("/extract", response_model=ExtractResponse)
async def extract(req: ExtractRequest) -> ExtractResponse:
    settings = get_settings()

    # Cache hit — skip extraction entirely.
    cached = cache_read(settings.cache_dir, req.hash)
    if cached is not None:
        markdown, meta = cached
        return ExtractResponse(markdown=markdown, meta=meta, cacheHit=True)

    path = _resolve_path(req.path, settings)
    if not path.is_file():
        raise HTTPException(status_code=404, detail=f"File not found: {req.path}")

    suffix = path.suffix.lower()
    timeout_s = settings.extract_timeout_ms / 1000.0
    loop = asyncio.get_running_loop()

    try:
        if suffix in _PLAIN_EXTS:
            markdown, meta = await loop.run_in_executor(None, extract_plain, path)

        elif suffix == ".sas":
            markdown, meta = await loop.run_in_executor(None, extract_sas, path)

        elif suffix == ".xlsx":
            raw_md = await loop.run_in_executor(
                None, convert_with_timeout, path, timeout_s
            )
            markdown, meta = xlsx_post_process(raw_md, path.name)

        elif suffix in _DOCLING_EXTS:
            markdown = await loop.run_in_executor(
                None, convert_with_timeout, path, timeout_s
            )
            meta = {}

        else:
            raise HTTPException(
                status_code=415, detail=f"Unsupported file type: {suffix!r}"
            )

    except TimeoutError as exc:
        raise HTTPException(status_code=504, detail=str(exc))
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Extraction failed for %s: %s", path, exc)
        raise HTTPException(status_code=500, detail=f"Extraction failed: {exc}")

    cache_write(settings.cache_dir, req.hash, markdown, meta)
    return ExtractResponse(markdown=markdown, meta=meta, cacheHit=False)
