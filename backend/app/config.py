"""Runtime settings from environment variables. Never hard-code secrets here."""

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    database_url: str
    cors_origins: list[str]
    cors_origin_regex: str | None


def normalize_db_url(url: str) -> str:
    """Accepts the postgres:// URLs hosting providers hand out and selects the psycopg 3 driver."""
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://") :]
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://") :]
    return url


def default_db_url() -> str:
    # Serverless hosts (Vercel) only allow writes to /tmp; that database is temporary.
    return "sqlite:////tmp/sajag.db" if os.getenv("VERCEL") else "sqlite:///./sajag.db"


def get_settings() -> Settings:
    origins = os.getenv("CORS_ORIGINS", "http://localhost:5173,https://localhost:5173,http://localhost:5174")
    return Settings(
        database_url=normalize_db_url(os.getenv("DATABASE_URL") or default_db_url()),
        cors_origins=[o.strip() for o in origins.split(",") if o.strip()],
        # e.g. https://sajag-.*\.vercel\.app for preview deployments
        cors_origin_regex=os.getenv("CORS_ORIGIN_REGEX") or None,
    )
