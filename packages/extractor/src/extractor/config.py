from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEFAULT_MODELS_JSON_PATH = Path(__file__).resolve().parents[4] / "models.json"


def _resolve_from_cwd(value: Path) -> Path:
    return (Path.cwd() / value).resolve()


class ExtractorSettings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="", extra="ignore")

    corpus_root: Path = Field(validation_alias="CORPUS_ROOT")
    host: str = Field(default="127.0.0.1", validation_alias="EXTRACTOR_HOST")
    port: int = Field(default=7333, validation_alias="EXTRACTOR_PORT")
    models_json_path: Path = Field(
        default=DEFAULT_MODELS_JSON_PATH,
        validation_alias="MODELS_JSON",
    )

    @field_validator("corpus_root", "models_json_path", mode="after")
    @classmethod
    def resolve_path(cls, value: Path) -> Path:
        return _resolve_from_cwd(value)


@lru_cache(maxsize=1)
def get_settings() -> ExtractorSettings:
    return ExtractorSettings()