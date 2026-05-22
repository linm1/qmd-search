from __future__ import annotations

from typing import Any

from fastapi import APIRouter

from ..config import get_settings
from ..models import get_health_state

router = APIRouter()


@router.get("/healthz")
async def healthz() -> dict[str, Any]:
    settings = get_settings()
    return get_health_state(settings.models_json_path)
