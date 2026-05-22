from __future__ import annotations

import json
from pathlib import Path

from extractor.extract.cache import cache_read, cache_write, sha256_of_file


def test_sha256_is_hex_64_chars(tmp_path: Path) -> None:
    f = tmp_path / "data.txt"
    f.write_bytes(b"hello world")
    digest = sha256_of_file(f)
    assert len(digest) == 64
    assert all(c in "0123456789abcdef" for c in digest)


def test_sha256_is_deterministic(tmp_path: Path) -> None:
    f = tmp_path / "data.txt"
    f.write_bytes(b"hello world")
    assert sha256_of_file(f) == sha256_of_file(f)


def test_cache_miss_returns_none(tmp_path: Path) -> None:
    assert cache_read(tmp_path, "a" * 64) is None


def test_cache_roundtrip(tmp_path: Path) -> None:
    sha = "b" * 64
    markdown = "# Hello\n\nWorld"
    meta = {"key": "value", "num": 42}

    cache_write(tmp_path, sha, markdown, meta)
    result = cache_read(tmp_path, sha)

    assert result is not None
    read_md, read_meta = result
    assert read_md == markdown
    assert read_meta == meta


def test_cache_write_creates_missing_dir(tmp_path: Path) -> None:
    nested = tmp_path / "a" / "b" / "c"
    sha = "c" * 64
    cache_write(nested, sha, "content", {})
    assert (nested / f"{sha}.md").is_file()
    assert (nested / f"{sha}.json").is_file()


def test_cache_partial_miss_md_only(tmp_path: Path) -> None:
    sha = "d" * 64
    (tmp_path / f"{sha}.md").write_text("md only", encoding="utf-8")
    assert cache_read(tmp_path, sha) is None


def test_cache_partial_miss_json_only(tmp_path: Path) -> None:
    sha = "e" * 64
    (tmp_path / f"{sha}.json").write_text("{}", encoding="utf-8")
    assert cache_read(tmp_path, sha) is None


def test_cache_unicode_meta(tmp_path: Path) -> None:
    sha = "f" * 64
    meta = {"title": "臨床研究 STUDY-001", "status": "final"}
    cache_write(tmp_path, sha, "# 標題", meta)
    _, read_meta = cache_read(tmp_path, sha)
    assert read_meta["title"] == "臨床研究 STUDY-001"


def test_cache_overwrites_existing(tmp_path: Path) -> None:
    sha = "0" * 64
    cache_write(tmp_path, sha, "first", {"v": 1})
    cache_write(tmp_path, sha, "second", {"v": 2})
    md, meta = cache_read(tmp_path, sha)
    assert md == "second"
    assert meta["v"] == 2
