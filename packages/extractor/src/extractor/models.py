from __future__ import annotations

import asyncio
import json
import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Model registry — loaded from models.json
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class _ModelEntry:
    id: str
    revision: str = "main"


@dataclass(frozen=True)
class ModelRegistry:
    embed: _ModelEntry
    rerank: _ModelEntry

    @classmethod
    def from_json(cls, path: Path) -> "ModelRegistry":
        data = json.loads(path.read_text(encoding="utf-8"))
        return cls(
            embed=_ModelEntry(
                id=data["embed"]["id"],
                revision=data["embed"].get("revision", "main"),
            ),
            rerank=_ModelEntry(
                id=data["rerank"]["id"],
                revision=data["rerank"].get("revision", "main"),
            ),
        )


# ---------------------------------------------------------------------------
# Single-flight async loader
# ---------------------------------------------------------------------------


class _SingleFlightLoader:
    """Loads a model exactly once; concurrent callers await the same load."""

    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._done = asyncio.Event()
        self._model: Any = None
        self._loading: bool = False
        self._ready: bool = False
        self._started: bool = False
        self._error: BaseException | None = None

    @property
    def is_ready(self) -> bool:
        return self._ready

    @property
    def is_loading(self) -> bool:
        return self._loading

    async def get(self, loader_fn: Any) -> Any:
        """Return the loaded model, triggering a single load on first call."""
        if self._ready:
            return self._model

        async with self._lock:
            if self._ready:
                return self._model
            if not self._started:
                self._started = True
                self._loading = True
                should_load = True
            else:
                should_load = False

        if should_load:
            old_done = self._done
            try:
                loop = asyncio.get_event_loop()
                self._model = await loop.run_in_executor(None, loader_fn)
                self._ready = True
                logger.info("Model loaded successfully")
            except BaseException as exc:
                self._error = exc
                logger.error("Model load failed: %s", exc)
                # Wake any waiters on the current attempt so they receive the error,
                # then reset state so the next .get() caller can retry.
                old_done.set()
                self._loading = False
                self._started = False
                self._done = asyncio.Event()
                raise
            finally:
                self._loading = False
                self._done.set()
            return self._model

        # Another coroutine is loading; wait for it without holding the lock.
        await self._done.wait()
        if self._error is not None:
            # Clear the cached error before raising so the next caller retries.
            err = self._error
            self._error = None
            raise err
        return self._model


# ---------------------------------------------------------------------------
# Module-level singletons
# ---------------------------------------------------------------------------

_registry: ModelRegistry | None = None
_embedder_loader = _SingleFlightLoader()
_reranker_loader = _SingleFlightLoader()


def _get_registry(models_json_path: Path) -> ModelRegistry:
    global _registry
    if _registry is None:
        _registry = ModelRegistry.from_json(models_json_path)
    return _registry


def _make_embedder_fn(model_id: str, cache_dir: Path):
    def _load() -> Any:
        from sentence_transformers import SentenceTransformer  # noqa: PLC0415

        logger.info("Loading embedder: %s", model_id)
        return SentenceTransformer(model_id, cache_folder=str(cache_dir))

    return _load


def _make_reranker_fn(model_id: str):
    def _load() -> Any:
        from FlagEmbedding import FlagReranker  # noqa: PLC0415

        logger.info("Loading reranker: %s", model_id)
        return FlagReranker(model_id, use_fp16=True)

    return _load


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------


async def get_embedder(models_json_path: Path, cache_dir: Path) -> Any:
    """Return the BGE-M3 SentenceTransformer instance (loads once)."""
    registry = _get_registry(models_json_path)
    return await _embedder_loader.get(_make_embedder_fn(registry.embed.id, cache_dir))


async def get_reranker(models_json_path: Path) -> Any:
    """Return the BGE-reranker-v2-m3 FlagReranker instance (loads once)."""
    registry = _get_registry(models_json_path)
    return await _reranker_loader.get(_make_reranker_fn(registry.rerank.id))


def get_health_state(models_json_path: Path) -> dict[str, Any]:
    """Return health/readiness state for /healthz."""
    registry = _registry  # may be None before first embed/rerank call

    models: dict[str, Any] = {}
    if registry is not None:
        models = {
            "embedder": {"id": registry.embed.id, "ready": _embedder_loader.is_ready},
            "reranker": {"id": registry.rerank.id, "ready": _reranker_loader.is_ready},
        }

    return {
        "ready": _embedder_loader.is_ready and _reranker_loader.is_ready,
        "models": models,
        "modelLoading": _embedder_loader.is_loading or _reranker_loader.is_loading,
    }
