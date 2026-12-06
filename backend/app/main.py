"""FastAPI app factory: routers, CORS and the health check."""

import logging

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from . import __version__
from .config import get_settings
from .db import Database
from .models import Health
from .routers import dashboard, phone, telegram
from .services.telegram import from_env as telegram_from_env


def create_app(database_url: str | None = None) -> FastAPI:
    settings = get_settings()
    app = FastAPI(title="Sajag API", version=__version__)
    app.state.db = Database(database_url or settings.database_url)
    app.state.telegram = telegram_from_env()  # None unless TELEGRAM_BOT_TOKEN is set
    try:
        app.state.db.create_all()  # Alembic migrations once the schema leaves prototyping
    except Exception as exc:  # keep serving so /healthz can report the database as down
        logging.getLogger("sajag").error("create_all failed: %s", type(exc).__name__)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_origin_regex=settings.cors_origin_regex,
        allow_methods=["GET", "POST", "PUT", "DELETE"],
        allow_headers=["Content-Type", "Authorization", "X-Device-Key"],
    )
    app.include_router(phone.router)
    app.include_router(dashboard.router)
    app.include_router(telegram.router)

    @app.get("/healthz", response_model=Health, tags=["health"])
    def healthz() -> Health:
        try:
            with app.state.db.engine.connect() as c:
                c.execute(text("SELECT 1"))
            db_status = "ok"
        except Exception:  # health must report, not raise
            db_status = "error"
        return Health(status="ok" if db_status == "ok" else "degraded", db=db_status, version=__version__)

    return app


app = create_app()
