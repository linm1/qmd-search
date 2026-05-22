from __future__ import annotations

import hashlib
import json
from pathlib import Path


def sha256_of_file(path: Path) -> str:
    """Return the SHA-256 hex digest of a file's contents."""
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for block in iter(lambda: fh.read(65536), b""):
            h.update(block)
    return h.hexdigest()


def cache_read(cache_dir: Path, sha256: str) -> tuple[str, dict] | None:
    """Return (markdown, meta) if both cache files exist, else None."""
    md_path = cache_dir / f"{sha256}.md"
    json_path = cache_dir / f"{sha256}.json"
    if md_path.is_file() and json_path.is_file():
        markdown = md_path.read_text(encoding="utf-8")
        meta = json.loads(json_path.read_text(encoding="utf-8"))
        return markdown, meta
    return None


def cache_write(cache_dir: Path, sha256: str, markdown: str, meta: dict) -> None:
    """Write markdown and JSON metadata to the cache directory."""
    cache_dir.mkdir(parents=True, exist_ok=True)
    (cache_dir / f"{sha256}.md").write_text(markdown, encoding="utf-8")
    (cache_dir / f"{sha256}.json").write_text(
        json.dumps(meta, ensure_ascii=False), encoding="utf-8"
    )
