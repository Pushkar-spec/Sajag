"""Runtime settings from environment variables. Never hard-code secrets here."""

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    database_url: str
    cors_origins: list[str]


def get_settings() -> Settings:
    origins = os.getenv("CORS_ORIGINS", "http://localhost:5173,https://localhost:5173,http://localhost:5174")
    return Settings(
        database_url=os.getenv("DATABASE_URL", "sqlite:///./sajag.db"),
        cors_origins=[o.strip() for o in origins.split(",") if o.strip()],
    )
