from __future__ import annotations

import os
import tempfile
from pathlib import Path

# Set environment variables at conftest module load time
# so they are ready before any test files or extractor code is imported.
_temp_corpus = Path(tempfile.gettempdir()) / "qmd_search_test_corpus"
_temp_corpus.mkdir(parents=True, exist_ok=True)

os.environ["CORPUS_ROOT"] = str(_temp_corpus)
os.environ["CACHE_DIR"] = str(_temp_corpus / "cache")
