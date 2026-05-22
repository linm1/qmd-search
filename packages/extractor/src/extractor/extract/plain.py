from __future__ import annotations

from pathlib import Path


def extract_plain(path: Path) -> tuple[str, dict]:
    """Return file contents as markdown with empty metadata."""
    text = path.read_text(encoding="utf-8", errors="replace")
    return text, {}
