"""Vercel build step (see [tool.vercel.scripts] in pyproject.toml).

Creates the tables and, when SEED_DEMO=1 and the database has no viewers yet, seeds the synthetic
demo fleet. The fleet's viewer token and invite code come from the SEED_VIEWER_TOKEN and
SEED_INVITE_CODE env vars so nothing secret is printed to the build log. Never fails the build:
the API still deploys if the database is unreachable (check /healthz afterwards).
"""

import os

from sqlalchemy import func, select

from app.auth import hash_secret
from app.config import get_settings
from app.db import Database, Viewer


def main() -> None:
    url = get_settings().database_url
    if url.startswith("sqlite"):
        print("build: sqlite database, nothing to prepare")
        return
    try:
        db = Database(url)
        db.create_all()
        print("build: tables ready")
        token, invite = os.getenv("SEED_VIEWER_TOKEN"), os.getenv("SEED_INVITE_CODE")
        if os.getenv("SEED_DEMO") != "1" or not token or not invite:
            return
        with db.SessionLocal() as s:
            if s.scalar(select(func.count()).select_from(Viewer)):
                print("build: viewers exist, demo seed skipped")
                return
        from app.seed import seed

        seed(db)
        with db.SessionLocal() as s:
            viewer = s.scalar(select(Viewer))
            viewer.token_hash = hash_secret(token)
            viewer.invite_code = invite
            s.commit()
        print("build: demo fleet seeded")
    except Exception as exc:  # noqa: BLE001 - the build must not fail on the database
        print(f"build: database step failed: {type(exc).__name__}: {str(exc)[:300]}")


if __name__ == "__main__":
    main()
