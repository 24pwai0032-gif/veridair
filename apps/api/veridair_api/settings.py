from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    environment: Literal["dev", "test", "prod"] = "dev"
    database_url: str = "postgresql+asyncpg://veridair:veridair@localhost:5433/veridair"
    database_ro_url: str = ""
    # "memory://" needs no Redis and no separate worker: this process does both, as on a laptop.
    redis_url: str = "redis://localhost:6380/0"
    object_store_path: Path = Path("data/objects")
    web_origin: str = "http://localhost:3000"

    session_days: int = 7
    max_upload_bytes: int = 50 * 1024 * 1024
    api_key_requests_per_minute: int = 60
    session_requests_per_minute: int = 600
    login_attempts_per_minute: int = 10
    questions_per_minute: int = 10
    public_requests_per_minute: int = 60

    openaq_api_key: str = ""
    mlflow_tracking_uri: str = ""
    llm_provider: Literal["anthropic", "openai", "groq", "fake"] = "fake"
    llm_model: str = ""
    llm_api_key: str = ""

    @property
    def secure_cookies(self) -> bool:
        return self.environment == "prod"


@lru_cache
def get_settings() -> Settings:
    return Settings()
