from __future__ import annotations

import tempfile
from functools import lru_cache
from pathlib import Path

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEFAULT_MODELS_JSON_PATH = Path(__file__).resolve().parents[4] / "models.json"


def _resolve_from_cwd(value: Path) -> Path:
    return (Path.cwd() / value).resolve()


class ExtractorSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="",
        extra="ignore",
        env_file=str(DEFAULT_MODELS_JSON_PATH.parent / ".env"),
        env_file_encoding="utf-8",
    )

    corpus_root: Path = Field(validation_alias="CORPUS_ROOT")
    host: str = Field(default="127.0.0.1", validation_alias="EXTRACTOR_HOST")
    port: int = Field(default=7333, validation_alias="EXTRACTOR_PORT")
    models_json_path: Path = Field(
        default=DEFAULT_MODELS_JSON_PATH,
        validation_alias="MODELS_JSON",
    )
    # CACHE_DIR defaults to <DB_PATH>/../extractor-cache, or a tmp subdir if unset.
    cache_dir: Path | None = Field(default=None, validation_alias="CACHE_DIR")
    # DB_PATH is read only to derive the cache_dir default; the server owns the DB file.
    db_path: Path | None = Field(default=None, validation_alias="DB_PATH")
    extract_timeout_ms: int = Field(default=120_000, validation_alias="EXTRACT_TIMEOUT_MS")

    @field_validator("corpus_root", "models_json_path", mode="after")
    @classmethod
    def resolve_path(cls, value: Path) -> Path:
        return _resolve_from_cwd(value)

    @model_validator(mode="after")
    def _resolve_cache_dir(self) -> "ExtractorSettings":
        if self.cache_dir is None:
            if self.db_path is not None:
                base = _resolve_from_cwd(self.db_path).parent
            else:
                base = Path(tempfile.gettempdir())
            self.cache_dir = base / "qmd-extractor-cache"
        else:
            self.cache_dir = _resolve_from_cwd(self.cache_dir)
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        return self


@lru_cache(maxsize=1)
def get_settings() -> ExtractorSettings:
    return ExtractorSettings()