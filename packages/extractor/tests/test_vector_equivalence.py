from __future__ import annotations

from pathlib import Path
import numpy as np
import pytest

from extractor.config import get_settings
from extractor.models import get_embedder

# Simple fixture strings
FIXTURES = [
    "How do I handle LOCF imputation in admiral?",
    "臨床研究 STUDY-001",
    "def proc_ttest(): pass",
]


@pytest.mark.asyncio
async def test_embedding_dimensions_and_normalization() -> None:
    settings = get_settings()
    # Ensure cache folder is resolved
    cache_dir = settings.cache_dir
    models_json = settings.models_json_path

    embedder = await get_embedder(models_json, cache_dir)
    assert embedder is not None

    embeddings = embedder.encode(FIXTURES, normalize_embeddings=True)
    assert len(embeddings) == len(FIXTURES)

    for emb in embeddings:
        assert emb.shape == (1024,)
        # Check normalization (L2 norm should be very close to 1)
        norm = np.linalg.norm(emb)
        assert pytest.approx(norm, abs=1e-5) == 1.0
